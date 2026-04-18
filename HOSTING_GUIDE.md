# Hosting Guide - Repricer Online

Moving your Repricer from a local macOS environment to the cloud requires a persistent server and a scheduling mechanism to replace `launchd`.

## 🚀 Recommended Hosting Tiers

### 1. The "Easy" Way: Railway or Render (PaaS)
Ideal for developers who want "Push to Deploy" without managing a Linux server.

- **Pros**: Automated SSL, easy environment variable management, built-in cron UI (on Render or via Railway's `cron` jobs).
- **Cons**: Slightly higher cost ($5-10/mo); resource limits can sometimes throttle Playwright.
- **Setup**:
    1. Connect your GitHub repository.
    2. Add your `.env` variables to the platform dashboard.
    3. Use a **Dockerfile** to ensure Playwright dependencies (like Chromium) are installed correctly.

### 2. The "Pro" Way: DigitalOcean or AWS (VPS)
Best for performance, reliability, and full control over the IP address.

- **Pros**: Dedicated resources (no throttling), fixed cost ($4-6/mo), easiest environment for Playwright stability.
- **Cons**: Requires basic Linux command line knowledge (Ubuntu).
- **Setup**:
    1. Spin up a $6/mo Ubuntu Droplet.
    2. Install Node.js and Playwright.
    3. Use **PM2** to keep `server.js` running.
    4. Move your `launchd` schedule to a **Linux Crontab** (`crontab -e`).

### 3. The "Budget" Way: GitHub Actions
A free alternative for the scheduling part only.

- **Pros**: Free for public/personal repos.
- **Cons**: Only handles the `worker.js` (scraping); you still need a home for `server.js` and the UI.
- **Setup**:
    - Create a `.github/workflows/scrape.yml` file.
    - Set its schedule to `cron: '7 22 * * *'`.

---

## 🐳 The Secret Sauce: Docker
To avoid the "it works on my machine but not on the server" problem with Playwright, you should use Docker.

**Example `Dockerfile`:**
```dockerfile
FROM mcr.microsoft.com/playwright:v1.42.1-jammy

WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .

# Start the proxy server
CMD ["node", "server.js"]
```

---

## ⏰ Cron Migration
When moving to Linux (Ubuntu), you will replace the macOS `.plist` with a `crontab` entry.

**Task**: Run `crontab -e` and add this line:
```bash
# Every day at 22:07 (Server Time)
7 22 * * * /usr/bin/node /path/to/repricer/worker.js >> /path/to/logs/repricer.log 2>&1
```

---

## 🔑 Environment Secrets
Ensure the following are added to your hosting provider's "Secrets" or "Environment Variables" section:
- `SHOPIFY_ADMIN_ACCESS_TOKEN`
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `PROXY_PORT` (usually 80 or 443 for web)

---

## 🛠️ Next Steps
1. **Choose a provider**: I recommend **Railway** for its simplicity or **DigitalOcean** for its power.
2. **Push your code to GitHub**: This is required for almost all modern hosting workflows.
3. **Ask me for a Dockerfile**: Once you choose a provider, I can generate the perfect Docker config for your specific setup.
