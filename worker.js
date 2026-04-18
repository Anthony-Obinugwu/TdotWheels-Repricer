import { run } from './index.js';

/**
 * worker.js
 * 
 * One-shot script intended to be run by a scheduler (like macOS launchd).
 * It triggers the full scrape and sync workflow and then exits.
 */

console.log(`[${new Date().toISOString()}] Starting daily scrape worker...`);

run()
    .then(() => {
        console.log(`[${new Date().toISOString()}] Daily scrape worker completed successfully.`);
        process.exit(0);
    })
    .catch((err) => {
        console.error(`[${new Date().toISOString()}] Daily scrape worker failed with error:`, err);
        process.exit(1);
    });
