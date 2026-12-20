# Smart Greenhouse Cloud

Multi-user remote monitoring dashboard and per-user Telegram alerting service built on **Cloudflare Workers + D1 + React**, managed with the **`cf` CLI** and **@cloudflare/vite-plugin** (no `wrangler`).

All configuration — user accounts, Telegram bot tokens/chat IDs, offline thresholds, and Raspberry Pi edge tokens — is stored in D1 and managed directly in the web app (no Cloudflare Worker secrets or `.dev.vars` required).

## 1. Local development

```sh
cd cloud-cf
pnpm install
pnpm exec cf d1 migrations apply smart-greenhouse-cloud --local
pnpm dev
```

Open the local URL, create the initial **admin** account (username + password) on the first-run setup screen, then configure Telegram, your Pi edge, and any additional users in **Settings**.

## 2. Deploy to Cloudflare

```sh
cd cloud-cf
pnpm exec cf auth login
pnpm exec cf d1 create --name smart-greenhouse-cloud
pnpm exec cf d1 migrations apply <database-id>
pnpm deploy
```

(Optionally set `id: '<DATABASE_UUID>'` on `DB: bindings.d1(...)` in [cloudflare.config.ts](cloudflare.config.ts).)

## 3. Configure in the web app

1. Open your deployed `*.workers.dev` URL.
2. Complete the **first-run setup** to create the initial **admin** account (stored as a PBKDF2-SHA256 hash in D1).
3. In **Settings**:
   - **Telegram alerts (per user):** enable alerts, enter your Bot Token and Chat ID, set your offline threshold, click **Save settings**, and test with **Send test alert**.
   - **Greenhouses (per user):** enter an edge ID (e.g. `greenhouse-1`) and name, click **Add / rotate edge token**, copy the generated `CLOUD_*` block into `/etc/greenhouse/edge.env` on the Pi, and restart `greenhouse-edge`.
   - **Accounts (admin only):** create user accounts, disable/enable accounts, or remove accounts. Each user owns and sees only their own greenhouses and receives alerts only for them.
