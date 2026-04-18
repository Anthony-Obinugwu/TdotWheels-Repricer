import express from 'express';
import cors from 'cors';
import axios from 'axios';
import dotenv from 'dotenv';
import { scrapeProduct } from './scraper.js';
import { supabase } from './supabaseClient.js';
import { syncShopifyPrice, getShopifyVariantData } from './shopifyService.js';

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

const rawDomain = process.env.SHOPIFY_STORE_DOMAIN || '';
const cleanDomain = rawDomain.replace(/^https?:\/\//, '').replace(/\/$/, '');
const apiVersion = process.env.SHOPIFY_API_VERSION || '2026-01';
const BASE_URL = `https://${cleanDomain}/admin/api/${apiVersion}/graphql.json`;
const HEADERS = {
    'X-Shopify-Access-Token': process.env.SHOPIFY_ADMIN_ACCESS_TOKEN,
    'Content-Type': 'application/json'
};

app.get('/api/shopify-price', async (req, res) => {
    const variantId = req.query.variantId;
    
    if (!variantId) {
        return res.status(400).json({ error: 'Missing variantId parameter' });
    }

    try {
        const query = `
        query GetVariantPrice($id: ID!) {
            productVariant(id: $id) {
                price
            }
        }`;

        const response = await axios.post(
            BASE_URL,
            { query, variables: { id: variantId.includes('gid://') ? variantId : `gid://shopify/ProductVariant/${variantId}` } },
            { headers: HEADERS }
        );

        const variant = response.data?.data?.productVariant;
        
        if (variant) {
            res.json({ price: variant.price });
        } else {
            res.status(404).json({ error: 'Variant not found' });
        }
    } catch (error) {
        console.error('Error fetching Shopify price:', error.message);
        res.status(500).json({ error: 'Internal server error' });
    }
});


// Track active scrapes so we can cancel them
const activeScrapes = new Map();

app.post('/api/scrape-single', async (req, res) => {
    const { url, productId } = req.body;

    if (!url) {
        return res.status(400).json({ error: 'Missing url parameter' });
    }

    // If already scraping this URL, return conflict
    if (activeScrapes.has(url)) {
        return res.status(409).json({ error: 'Scrape already in progress for this URL' });
    }

    // Mark as active
    const controller = new AbortController();
    activeScrapes.set(url, controller);

    try {
        // Set status to syncing
        await supabase.from('price_tracking').update({ last_sync_status: 'syncing' }).eq('external_id', url);

        const result = await scrapeProduct(url);

        if (!result || result.price == null) {
            await supabase.from('price_tracking').update({
                last_sync_status: 'sync_failed',
                last_sync_error: 'Failed to extract price from the page',
                last_checked_at: new Date()
            }).eq('external_id', url);

            activeScrapes.delete(url);
            return res.json({ success: false, error: 'Could not extract price' });
        }

        const adjustedPrice = result.price > 0 ? parseFloat(Math.max(0, result.price - 1).toFixed(2)) : result.price;

        // Fetch existing record
        const { data: existing } = await supabase
            .from('price_tracking')
            .select('*')
            .eq('external_id', url)
            .single();

        if (!existing) {
            activeScrapes.delete(url);
            return res.status(404).json({ error: 'Target not found in database' });
        }

        // Try Shopify sync
        const syncPayload = {
            shopify_product_id: existing.shopify_product_id,
            shopify_variant_id: existing.shopify_variant_id,
            scraped_price: adjustedPrice
        };

        const syncResult = await syncShopifyPrice(syncPayload);

        const updateObj = {
            title: result.title || existing.title,
            current_price: adjustedPrice,
            last_checked_at: new Date()
        };

        if (!existing.manual_stock) {
            updateObj.stock_status = result.stock_status || 'unknown';
        }

        if (syncResult.status === 'synced') {
            // Store the price that WAS on Shopify before we updated it (Our Price)
            updateObj.last_synced_price = syncResult.previous_price || existing.last_synced_price;
            updateObj.price_changed = false;
            updateObj.last_sync_status = 'synced';
            updateObj.last_sync_error = null;
            if (syncResult.discovered_variant_id) {
                updateObj.shopify_variant_id = syncResult.discovered_variant_id;
            }
        } else if (syncResult.status === 'mapping_missing' || syncResult.status === 'mapping_broken') {
            updateObj.price_changed = true;
            updateObj.last_sync_status = syncResult.status;
            updateObj.last_sync_error = syncResult.error;
        } else {
            updateObj.price_changed = true;
            updateObj.last_sync_status = 'sync_failed';
            updateObj.last_sync_error = syncResult.error;
        }

        await supabase.from('price_tracking').update(updateObj).eq('external_id', url);

        activeScrapes.delete(url);
        res.json({ success: true, result: { ...result, adjustedPrice }, syncStatus: syncResult.status });

    } catch (error) {
        console.error(`Scrape error for ${url}:`, error.message);
        await supabase.from('price_tracking').update({
            last_sync_status: 'sync_failed',
            last_sync_error: error.message,
            last_checked_at: new Date()
        }).eq('external_id', url);
        activeScrapes.delete(url);
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/scrape-cancel', (req, res) => {
    const { url } = req.body;
    if (activeScrapes.has(url)) {
        activeScrapes.delete(url);
        // Reset status back
        supabase.from('price_tracking').update({ last_sync_status: 'new' }).eq('external_id', url);
        res.json({ success: true, message: 'Scrape cancelled' });
    } else {
        res.json({ success: false, message: 'No active scrape for this URL' });
    }
});

const PORT = process.env.PORT || process.env.PROXY_PORT || 3001;
// --- New Refresh Endpoints ---

// 1. Refresh a single target's Shopify data
app.post('/api/refresh-shopify', async (req, res) => {
    const { id } = req.body;
    if (!id) return res.status(400).json({ error: 'Missing target external_id' });

    try {
        // Fetch current data from DB
        const { data: target, error: fetchError } = await supabase
            .from('price_tracking')
            .select('*')
            .eq('external_id', id)
            .single();

        if (fetchError || !target) throw new Error('Target not found');

        // Fetch live data from Shopify
        const info = await getShopifyVariantData(target.shopify_product_id, target.shopify_variant_id);
        
        if (info.status !== 'success') {
            return res.json({ status: info.status, error: info.error });
        }

        // Update DB
        const updateData = {
            last_synced_price: info.variantData.price,
            last_checked_at: new Date()
        };

        if (info.discovered_variant_id) {
            updateData.shopify_variant_id = info.discovered_variant_id;
        }

        const { data: updated, error: updateError } = await supabase
            .from('price_tracking')
            .update(updateData)
            .eq('external_id', id)
            .select()
            .single();

        if (updateError) throw updateError;
        res.json({ status: 'success', data: updated });

    } catch (error) {
        console.error('[Refresh] Error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// 2. Refresh ALL targets (bulk auto-refresh)
app.post('/api/refresh-all-shopify', async (req, res) => {
    try {
        const { data: targets, error: fetchError } = await supabase
            .from('price_tracking')
            .select('external_id, shopify_product_id, shopify_variant_id');

        if (fetchError) throw fetchError;

        console.log(`[Auto-Refresh] Starting update for ${targets.length} targets...`);
        const results = [];

        for (const t of targets) {
            try {
                const info = await getShopifyVariantData(t.shopify_product_id, t.shopify_variant_id);
                if (info.status === 'success') {
                    const updateData = {
                        last_synced_price: info.variantData.price,
                        last_checked_at: new Date()
                    };
                    if (info.discovered_variant_id) updateData.shopify_variant_id = info.discovered_variant_id;
                    
                    await supabase.from('price_tracking').update(updateData).eq('external_id', t.external_id);
                    results.push({ id: t.external_id, status: 'updated' });
                } else {
                    results.push({ id: t.external_id, status: 'skipped', error: info.error });
                }
            } catch (err) {
                results.push({ id: t.external_id, status: 'error', error: err.message });
            }
        }

        res.json({ status: 'success', results });
    } catch (error) {
        console.error('[Refresh-All] Error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

app.listen(PORT, () => {
    console.log(`Proxy server listening on port ${PORT}`);
});
