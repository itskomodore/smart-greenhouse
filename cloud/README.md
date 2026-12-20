# Sprout Cloud

Unified **Cloudflare Workers + D1 + React 19** greenhouse monitoring cloud combining the **Sprout Cloud UI** and `main`'s exact `edge/` sync protocol (`v1.reading`, `v1.irrigation`, `v1.alarm` + UUID receipts) with multi-user accounts, per-user greenhouse ownership, DB-backed settings (zero Worker secrets), and per-user Telegram alerts.

Managed with the **`cf` CLI** and **`@cloudflare/vite-plugin`** (no `wrangler`).

## 1. Local development

```sh
cd cloud
pnpm install
pnpm exec cf d1 migrations apply smart-greenhouse-cloud --local
pnpm dev
```

Open the local URL, create the initial **admin** account on first run, then configure Telegram, your Pi edge (`CLOUD_TOKEN`), and any additional users in **Settings**.

## 2. Deploy to Cloudflare

```sh
cd cloud
pnpm exec cf auth login
pnpm exec cf d1 migrations apply 160aff79-df5a-4bc2-9fbd-d6779c2a9ffe
pnpm deploy
```

## 3. Connect a Raspberry Pi edge

1. Open **Settings → Greenhouses** in the web app.
2. Enter an edge ID (e.g. `greenhouse-1`) and display name, then click **Add / rotate token**.
3. Copy the generated block into `/etc/greenhouse/edge.env` on the Pi (`CLOUD_ENABLED`, `CLOUD_URL`, `CLOUD_EDGE_ID`, `CLOUD_TOKEN`) and restart `greenhouse-edge`.
