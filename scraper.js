import { chromium } from 'playwright-extra'
import StealthPlugin from 'puppeteer-extra-plugin-stealth'

// Apply stealth to bypass bot detection (Best Buy, Cloudflare, etc.)
chromium.use(StealthPlugin())

let browser = null

async function getBrowser() {
    if (!browser || !browser.isConnected()) {
        browser = await chromium.launch({ headless: true })
    }
    return browser
}

export async function scrapeProduct(url) {
    let page = null
    try {
        const b = await getBrowser()
        const context = await b.newContext({
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            locale: 'en-US',
            extraHTTPHeaders: {
                'Accept-Language': 'en-US,en;q=0.9',
            }
        })
        page = await context.newPage()

        // Block unnecessary resources to speed up scraping
        await page.route('**/*.{png,jpg,jpeg,gif,svg,webp,woff,woff2,ttf,otf}', route => route.abort())
        await page.route('**/{analytics,tracking,gtag,fbevents,hotjar}**', route => route.abort())

        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })

        // Give JS-rendered content a moment to settle
        await page.waitForTimeout(3000)

        const html = await page.content()

        // --- Extract title ---
        const title = await page.$eval('h1', el => el.textContent.trim()).catch(() => '')

        // --- Price extraction ---
        let price = null
        let currency = null
        let stockStatus = 'unknown'

        // Strategy 1: ShopifyAnalytics script tags (price in cents)
        const shopifyData = await page.evaluate(() => {
            let price = null
            let currency = null
            let available = null
            const scripts = document.querySelectorAll('script')
            for (const script of scripts) {
                const src = script.textContent || ''
                if (src.includes('ShopifyAnalytics') && src.includes('variants')) {
                    const priceMatch = src.match(/"price"\s*:\s*(\d+)/)
                    if (priceMatch) price = parseInt(priceMatch[1], 10) / 100

                    const availMatch = src.match(/"available"\s*:\s*(true|false)/)
                    if (availMatch) available = availMatch[1] === 'true'
                }
                const currencyMatch = src.match(/meta\.currency\s*=\s*'([A-Z]{3})'/)
                if (currencyMatch) currency = currencyMatch[1]
            }
            return { price, currency, available }
        })

        if (shopifyData.price !== null) {
            price = shopifyData.price
            currency = shopifyData.currency
            if (shopifyData.available !== null) {
                stockStatus = shopifyData.available ? 'in_stock' : 'out_of_stock'
            }
        }

        // Strategy 2: OpenGraph & Product metatags
        if (price === null) {
            const metaPrice = await page.evaluate(() => {
                const el = document.querySelector('meta[property="product:price:amount"]') ||
                           document.querySelector('meta[property="og:price:amount"]') ||
                           document.querySelector('meta[itemprop="price"]')
                return el ? el.getAttribute('content') : null
            })
            if (metaPrice) {
                price = parseFloat(metaPrice.replace(/[^0-9.]/g, ''))
            }
        }

        // Strategy 3: JSON-LD Schema
        if (price === null) {
            const jsonLdData = await page.evaluate(() => {
                const scripts = document.querySelectorAll('script[type="application/ld+json"]')
                for (const script of scripts) {
                    try {
                        const json = JSON.parse(script.textContent)
                        let items = Array.isArray(json) ? json : [json]
                        if (json && json['@graph']) items = json['@graph']

                        for (const item of items) {
                            if ((item['@type'] === 'Product' || item['@type'] === 'ProductGroup') && item.offers) {
                                const offer = Array.isArray(item.offers) ? item.offers[0] : item.offers
                                if (offer && offer.price) {
                                    return {
                                        price: parseFloat(offer.price),
                                        inStock: offer.availability ? offer.availability.includes('InStock') : null
                                    }
                                }
                            }
                        }
                    } catch (e) {
                        // Ignore JSON parsing errors
                    }
                }
                return null
            })
            if (jsonLdData) {
                price = jsonLdData.price
                if (jsonLdData.inStock !== null) {
                    stockStatus = jsonLdData.inStock ? 'in_stock' : 'out_of_stock'
                }
            }
        }

        // Strategy 4: Standard e-commerce DOM classes
        if (price === null) {
            const priceText = await page.evaluate(() => {
                const el = document.querySelector('.price, [data-price-amount], .price-wrapper, .product-price, .price__regular, .price-item, [data-automation="product-price"] span')
                return el ? el.textContent : null
            })
            if (priceText) {
                const match = priceText.match(/[\d,]+\.\d{2}/)
                if (match) price = parseFloat(match[0].replace(/,/g, ''))
            }
        }

        // Strategy 5: Deep Next.js / PWA state blobs
        if (price === null) {
            const magentoMatch = html.match(/"minimalPrice"\s*:\s*\{"amount"\s*:\s*\{"value"\s*:\s*([\d.]+)/) ||
                                 html.match(/"final_price"\s*:\s*\{"value"\s*:\s*([\d.]+)/)
            if (magentoMatch) {
                price = parseFloat(magentoMatch[1])
            }
        }

        // Strategy 6: Broad regex fallback on full rendered HTML
        if (price === null) {
            // Look for common price patterns like $999.99 or $1,299.00 in the body
            const priceMatch = html.match(/\$\s*([\d,]+\.\d{2})/)
            if (priceMatch) {
                price = parseFloat(priceMatch[1].replace(/,/g, ''))
            }
        }

        // Final stock status fallback — check page body text
        if (stockStatus === 'unknown') {
            const bodyText = await page.evaluate(() => document.body.textContent.toLowerCase())
            if (bodyText.includes('not in stock') || bodyText.includes('out of stock') || bodyText.includes('sold out') || bodyText.includes('coming soon')) {
                stockStatus = 'out_of_stock'
            } else if (price !== null) {
                stockStatus = 'in_stock'
            }
        }

        await context.close()

        return {
            external_id: url,
            title,
            price,
            currency,
            stock_status: stockStatus
        }

    } catch (error) {
        console.error('Scraping error:', error.message)
        if (page) {
            try { await page.context().close() } catch (e) { /* ignore */ }
        }
    }
}

// Graceful shutdown — close browser when process exits
process.on('exit', () => { if (browser) browser.close().catch(() => {}) })
process.on('SIGINT', async () => { if (browser) await browser.close().catch(() => {}); process.exit() })
process.on('SIGTERM', async () => { if (browser) await browser.close().catch(() => {}); process.exit() })