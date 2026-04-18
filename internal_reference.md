# Repricer - Project Index & AI Reference

## Overview
This is a Node.js-based web scraping and repricing system. It periodically scrapes product prices from various target websites (using Playwright for robust extraction) and tracks them in a **Supabase** database. If a price change is detected, it automatically syncs the new price to the corresponding product variant in a **Shopify** store via the Admin GraphQL API.
 
## Tech Stack
- **Runtime**: Node.js (ES Modules - `"type": "module"`)
- **Browser Automation**: `playwright-extra` with `puppeteer-extra-plugin-stealth` (to bypass anti-bot detections).
- **Database**: Supabase (`@supabase/supabase-js`).
- **Web Server**: Express (Proxy server for UI interaction).
- **Scheduling (Local)**: macOS `launchd` (runs `worker.js` daily at 22:07).

## Project Structure

### `index.js`
The core logic library and orchestrator.
- **Logic**: Fetches targets from Supabase, loops through them with `DELAY_MS`, and triggers the scrape/sync workflow.
- **Guard**: Contains a main module guard so it can be imported as a library by `worker.js` or `server.js` without auto-executing.

### `worker.js` [NEW]
A clean, one-shot entry point for scheduled tasks.
- Used by `launchd` or system cron.
- Imports `run()` from `index.js` and handles process exit codes/logging.

### `server.js`
The Express backend.
- Provides an API for the UI dashboard (e.g., fetching Shopify prices, manual scrapes).
- Acts as a proxy to circumvent CORS issues when the UI needs to talk to Shopify or Supabase.

### `scraper.js`
The extraction engine.
- Uses `chromium` (Playwright) with stealth.
- Implements multiple strategies (Shopify scripts, meta tags, JSON-LD, DOM classes) to find the product price and stock status.

### `shopifyService.js`
Shopify integration layer.
- Handles GraphQL mutations (`productVariantsBulkUpdate`) and queries.
- Discovers `shopify_variant_id` automatically if only `shopify_product_id` is provided.

### `supabaseClient.js`
Configuration for the `@supabase/supabase-js` client.

### `package.json`
Dependencies: `@shopify/shopify-api`, `@supabase/supabase-js`, `playwright-extra`, `express`, etc.

## Database Schema (Supabase)
Table: `price_tracking`
- `external_id`: String (Primary identifier, usually the target product URL).
- `title`: String.
- `current_price`: Numeric (The last scraped price, adjusted).
- `last_synced_price`: Numeric (The price currently live on Shopify).
- `price_changed`: Boolean (True if the scraped price differs from the synced price).
- `last_checked_at`: Timestamp.
- `last_sync_status`: Enum/String (`synced`, `syncing`, `sync_failed`, `mapping_missing`).
- `shopify_product_id`: String (Gid for the Shopify product).
- `shopify_variant_id`: String (Gid for the specific variant).
- `stock_status`: String (`in_stock`, `out_of_stock`, `unknown`).

## Automation (Local)
- **Script**: `worker.js`
- **Scheduler**: `com.youdumbfuck.repricer.scrape.plist` in `~/Library/LaunchAgents/`.
- **Frequency**: Daily at 10:07 PM (22:07 local time).
- **Logs**: `~/logs/repricer.log`.

## Key Rules & Idiosyncrasies
- **Safety Cutoff**: Skips updates if the price swings by >40% (to protect against bad scrapes).
- **Price Adjustment**: Scraped prices are automatically decreased by $1 (configurable in `index.js`).
- **ES Modules**: Always use `.js` extensions in imports.
