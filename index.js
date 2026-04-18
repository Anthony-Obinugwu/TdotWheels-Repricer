import { scrapeProduct } from './scraper.js'
import { supabase } from './supabaseClient.js'
import { syncShopifyPrice } from './shopifyService.js'
import { fileURLToPath } from 'url'
import path from 'path'

// Targets are now fetched dynamically from Supabase `price_tracking` table

// You can also enter URLs manually here to run them directly from terminal 
// without needing to use the UI dashboard first.
const MANUAL_TARGETS = [
    { url: 'https://www.bestbuy.ca/en-ca/product/segway-f3-pro-electric-scooter-1200-w-motor-70km-range-32km-h-top-speed-grey-only-at-best-buy/19217791', productId: 'gid://shopify/Product/9307159429308' }
];
const DELAY_MS = 1500
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

async function syncProduct(result, targetConfig) {
    const adjustedPrice = result.price > 0 ? parseFloat(Math.max(0, result.price - 1).toFixed(2)) : result.price;


    const { data: existing, error: fetchError } = await supabase
        .from('price_tracking')
        .select('*')
        .eq('external_id', result.external_id)
        .single()

    if (fetchError && fetchError.code !== 'PGRST116') {
        console.error('  ⚠️  Fetch error:', fetchError.message)
        return
    }

    let dbRecord = existing;

    // 🆕 STEP 2: First time seeing this product — insert fresh row
    if (!dbRecord) {
        console.log(`  🆕 New product — inserting as $${adjustedPrice} (scraped $${result.price})`)
        const newRow = {
            external_id: result.external_id,
            title: result.title,
            current_price: adjustedPrice,
            last_synced_price: null,
            price_changed: false,
            last_checked_at: new Date(),
            last_sync_status: 'new',
            shopify_product_id: targetConfig.productId || null,
            stock_status: result.stock_status || 'unknown'
        }

        const { error } = await supabase.from('price_tracking').insert(newRow)
        if (error) {
            console.error('  ⚠️  Insert error:', error.message)
            return
        }
        console.log('  💾 Inserted into price_tracking')
        dbRecord = newRow;
    } else {
        // If it exists in DB, but the code passes a new productId that the DB is missing, auto-attach it
        if (targetConfig.productId && !dbRecord.shopify_product_id) {
            dbRecord.shopify_product_id = targetConfig.productId;
            await supabase.from('price_tracking').update({ shopify_product_id: targetConfig.productId }).eq('external_id', result.external_id);
            console.log('Auto-linked newly provided Product ID into Supabase.')
        }
    }

    // 🔁 STEP 3: Compare prices
    const oldPrice = dbRecord.current_price !== null ? parseFloat(dbRecord.current_price) : adjustedPrice
    const newPrice = adjustedPrice
    const priceChanged = oldPrice !== newPrice

    // Also consider it needs syncing if it was never synced, or if it failed to sync previously
    const lastSyncedPrice = dbRecord.last_synced_price
    const needsSync = priceChanged || dbRecord.price_changed || lastSyncedPrice == null || parseFloat(lastSyncedPrice) !== newPrice || dbRecord.last_sync_status !== 'synced'

    // 🛑 STEP 4: Safety check — skip if swing is > 40% (likely bad scrape)
    if (oldPrice > 0) {
        const diff = Math.abs(newPrice - oldPrice) / oldPrice
        if (diff > 0.4) {
            console.log(`  ⚠️  Suspicious price change (${(diff * 100).toFixed(1)}%) — skipping update`)
            return
        }
    }

    // 🔄 STEP 5: Update DB & Sync to Shopify if needed
    if (needsSync) {
        if (priceChanged) {
            console.log(`  📈 Price changed: $${oldPrice} → $${newPrice} → updating Shopify`)
        } else {
            console.log(`  🔄 Price requires sync: $${newPrice} → updating Shopify`)
        }

        const syncPayload = {
            shopify_product_id: dbRecord.shopify_product_id,
            shopify_variant_id: dbRecord.shopify_variant_id,
            scraped_price: newPrice
        }

        const syncResult = await syncShopifyPrice(syncPayload)

        if (syncResult.status === 'mapping_missing' || syncResult.status === 'mapping_broken') {
            const updateObj = {
                current_price: newPrice,
                price_changed: true,
                last_sync_status: syncResult.status,
                last_sync_error: syncResult.error,
                last_checked_at: new Date()
            }
            if (!dbRecord?.manual_stock) {
                updateObj.stock_status = result.stock_status || 'unknown'
            }
            const { error: upError } = await supabase.from('price_tracking')
                .update(updateObj).eq('external_id', result.external_id)
            if (upError) console.error('  ⚠️  DB Update Error:', upError.message)
        } else if (syncResult.status === 'synced') {
            const updatePayload = {
                current_price: newPrice,
                last_synced_price: syncResult.synced_price,
                price_changed: false,
                last_sync_status: 'synced',
                last_sync_error: null,
                last_checked_at: new Date()
            }
            if (!dbRecord?.manual_stock) {
                updatePayload.stock_status = result.stock_status || 'unknown'
            }
            if (syncResult.discovered_variant_id) {
                updatePayload.shopify_variant_id = syncResult.discovered_variant_id
            }

            const { error: upError } = await supabase.from('price_tracking')
                .update(updatePayload).eq('external_id', result.external_id)
            if (upError) console.error('  ⚠️  DB Update Error:', upError.message)
        } else {
            const updateObj = {
                current_price: newPrice,
                price_changed: true,
                last_sync_status: 'sync_failed',
                last_sync_error: syncResult.error,
                last_checked_at: new Date()
            }
            if (!dbRecord?.manual_stock) {
                updateObj.stock_status = result.stock_status || 'unknown'
            }
            const { error: upError } = await supabase.from('price_tracking')
                .update(updateObj).eq('external_id', result.external_id)
            if (upError) console.error('  ⚠️  DB Update Error:', upError.message)
        }
    } else {
        // Even if no Shopify sync is needed, we MUST ensure the local DB 
        // has the correct current_price and stock status.
        const updateObj = {
            current_price: newPrice,
            last_checked_at: new Date()
        }
        if (!dbRecord?.manual_stock) {
            updateObj.stock_status = result.stock_status || 'unknown'
        }
        const { error: upError } = await supabase.from('price_tracking')
            .update(updateObj)
            .eq('external_id', result.external_id)

        if (upError) {
            console.error('  ⚠️  DB Update Error:', upError.message)
        } else {
            console.log(`  ✅ Price verified at $${newPrice} and already synced`)
        }
    }
}

export async function run() {
    console.log('Fetching targets from Supabase...');
    const { data: targets, error } = await supabase.from('price_tracking').select('*');

    let compiledTargets = [];

    if (error) {
        console.error('Failed to fetch targets from Supabase:', error.message);
    } else if (targets && targets.length > 0) {
        compiledTargets = targets.map(t => ({
            url: t.external_id,
            productId: t.shopify_product_id
        }));
    }

    // Merge manual overrides from the terminal script
    if (MANUAL_TARGETS.length > 0) {
        console.log(`Adding ${MANUAL_TARGETS.length} manual target(s) from script configuration.`);
        for (const mt of MANUAL_TARGETS) {
            const existingIndex = compiledTargets.findIndex(t => t.url === mt.url);
            if (existingIndex !== -1) {
                if (mt.productId) Object.assign(compiledTargets[existingIndex], mt);
            } else {
                compiledTargets.push(mt);
            }
        }
    }

    if (compiledTargets.length === 0) {
        console.log('No tracking targets found in the database or scripts. Add some via the UI or MANUAL_TARGETS array!');
        return;
    }

    for (let i = 0; i < compiledTargets.length; i++) {
        const target = compiledTargets[i]
        const urlStr = target.url

        console.log(`\n[${i + 1}/${compiledTargets.length}] Scraping: ${urlStr}`)

        // Set status to syncing so UI can show progress
        await supabase.from('price_tracking').update({ last_sync_status: 'syncing' }).eq('external_id', urlStr);

        const result = await scrapeProduct(urlStr)

        if (!result || result.price == null) {
            console.log('  ❌ Invalid scrape result — skipping')
        } else {
            console.log(`  ✅ ${result.title} — ${result.currency} $${result.price}`)
            await syncProduct(result, target)
        }

        if (i < compiledTargets.length - 1) await sleep(DELAY_MS)
    }

    console.log('\n--- Done ---')
}

// --- Main execution guard ---
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isMain) {
    run().catch(err => {
        console.error('Fatal execution error:', err);
        process.exit(1);
    });
}