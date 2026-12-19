# Akordium Webhook Router

Cloudflare Worker berbasis [Hono](https://hono.dev/) untuk memusatkan dan merutekan webhook dari Payment Gateway (**Piti**, **doit.id**, **Xendit**, **Midtrans**, **DOKU**, **Duitku**) ke berbagai produk & layanan SaaS di bawah ekosistem Akordium Lab. Gateway-gateway ini dapat **diganti-ganti per produk** (misalnya satu SaaS pindah dari Xendit ke Piti, SaaS lain tetap di Midtrans) lewat arsitektur adapter — lihat [Arsitektur Multi-Gateway](#arsitektur-multi-gateway-adapter).

## Fitur Utama

- **Single Webhook URL**: Gunakan 1 URL callback di dashboard payment gateway untuk seluruh SaaS Akordium.
- **Dynamic Prefix-based Routing**: Tanpa perlu mengubah kode saat ada SaaS baru! Cukup tambahkan environment variable di Cloudflare Workers:
  - Pola: `${PREFIX.toUpperCase()}_WEBHOOK_URL`
  - Contoh: Prefix `dompiku-*` atau `dompiku_*` akan otomatis dirutekan ke `DOMPIKU_WEBHOOK_URL`.
  - Contoh: Prefix `layangan-*` akan otomatis dirutekan ke `LAYANGAN_WEBHOOK_URL`.
- **ROUTES_CONFIG JSON Fallback**: Mendukung konfigurasi routing table via JSON string `ROUTES_CONFIG` (opsional jika ingin memetakan banyak produk sekaligus dalam 1 env var).
- **Default / Legacy Fallback**: Tetap mendukung rute bawaan (`visteo`, `crm`).
- **Multi Gateway**: 6 gateway terdaftar sebagai adapter (`/piti`, `/doit`, `/xendit`, `/midtrans`, `/doku`, `/duitku`), semua berbagi satu pipeline routing/forwarding yang sama.
- **Signature Verification**: Tiap adapter memverifikasi tanda tangan gateway-nya sendiri (HMAC/token/SHA512 — lihat tabel di bawah) di level edge worker sebelum request diteruskan. Body diteruskan **verbatim (raw)** supaya downstream bisa verifikasi ulang tanda tangannya. Bila secret suatu gateway belum diset di env, verifikasinya dilewati (dev fallback) — **production wajib set secret**.
- **Test / Simulation Friendly**: Event `webhook.test` (Piti & doit) dan tes dummy simulasi (`invoice_123*`) dari dashboard Xendit dibalas `200 OK` tanpa diteruskan ke SaaS.
- **Zero Cold Start**: Berjalan di atas Cloudflare Workers global V8 isolate.

## Arsitektur Multi-Gateway (Adapter)

Setiap gateway adalah satu file adapter `src/gateways/<id>.ts` yang mengimplementasikan interface `GatewayAdapter` (`src/gateways/types.ts`):

```ts
export interface GatewayAdapter {
  id: string          // "piti", "doku", ...
  label: string       // "DOKU"
  path: string        // "/doku"
  parse(rawBody: string): ParsedWebhook | null   // { payload, routingId, eventType, eventId, isTest? }
  verify(input: WebhookInput, parsed: ParsedWebhook | null, env: Bindings): Promise<boolean>
  allowDefaultFallback?: boolean                 // event tanpa routingId -> <ID>_DEFAULT_WEBHOOK_URL
}
```

Handler generik di `src/index.ts` menjalankan pipeline yang sama untuk semua adapter: **parse → verify → ACK event test → resolve prefix routing (`<produk>-…`) → forward raw body**. Payload diteruskan **native apa adanya** (tidak dinormalisasi), supaya downstream tetap bisa memverifikasi signature atas raw body dan tiap SaaS bisa mengganti gateway kapan pun tanpa mengubah router.

**Menambah gateway baru:** buat adapter di `src/gateways/<id>.ts`, daftarkan di `src/gateways/index.ts`, lalu dokumentasikan env secret-nya di tabel bawah.

**Mengganti gateway untuk satu produk:** (1) buat order/reference dengan field routing gateway baru berprefix sama (`<produk>-<id>`), (2) set secret gateway baru di env, (3) arahkan URL webhook di dashboard gateway baru ke `POST /<gateway>`. Gateway lama bisa tetap aktif berdampingan selama masa transisi.

| Gateway | Endpoint | Routing field | Verifikasi (docs resmi) | Secret env (global) |
|---|---|---|---|---|
| **Piti** (Layerbeat Pay) | `POST /piti` | `data.reference` | `LayerbeatPay-Signature: t=…,v1=HMAC-SHA256(secret, t+"."+body)` hex, toleransi 5 menit — [docs](https://docs.piti.id/id/webhooks/) | `PITI_WEBHOOK_SECRET` (+`PITI_WEBHOOK_SECRET_TEST`) |
| **doit.id** | `POST /doit` | `data.reference` | `PayBridge-Signature: t=…,v1=HMAC-SHA256(secret, t+"."+body)` hex (docs tidak menetapkan toleransi timestamp) — [docs](https://doit.id/docs/#signature) | `DOIT_WEBHOOK_SECRET` |
| **Xendit** | `POST /xendit` | `external_id` | Header `x-callback-token` == token dashboard (tanpa signature body). Juga melayani callback mode kompatibel Xendit dari Piti/doit.id | `XENDIT_WEBHOOK_TOKEN` |
| **Midtrans** | `POST /midtrans` | `order_id` | `signature_key == SHA512(order_id+status_code+gross_amount+serverKey)` — [docs](https://docs.midtrans.com/docs/https-notification-webhooks) | `MIDTRANS_SERVER_KEY` |
| **DOKU** | `POST /doku` | `order.invoice_number` | `Signature: HMACSHA256=<base64>` atas komponen `Client-Id/Request-Id/Request-Timestamp/Request-Target/Digest` (Digest = base64 SHA256 body) — [docs](https://developers.doku.com/get-started-with-doku-api/notification/best-practice) | `DOKU_SECRET_KEY` (+ opsional `DOKU_CLIENT_ID`) |
| **Duitku** | `POST /duitku` | `merchantOrderId` (body `form-urlencoded`) | Field `signature` = HMAC-SHA256 hex, V1 `merchantCode+amount+merchantOrderId` / V2 `…+reference+paymentCode+resultCode+publisherOrderId` — [docs](https://docs.duitku.com/api/id/#callback). MD5 legacy sudah deprecated Duitku (Apr 2026) dan **tidak** diterima; callback mode kompat Duitku di doit.id memakai MD5, pakai adapter native `/doit` untuk itu | `DUITKU_API_KEY` |

Semua secret di atas juga bisa diset **per produk** dengan pola `<PREFIX>_<NAMA_SECRET>` (mis. `DOMPIKU_DOKU_SECRET_KEY`, `DOMPIKU_PITI_WEBHOOK_SECRET`), yang dicoba lebih dulu dari secret global — untuk kasus tiap SaaS punya aplikasi/merchant account sendiri di gateway yang sama. Routing dan secret per-produk sama-sama diturunkan dari prefix routing id (mis. `dompiku-INV-1` → produk `dompiku`).

## Piti (Layerbeat Pay)

Dokumentasi resmi: <https://docs.piti.id/id/> ([webhook](https://docs.piti.id/id/webhooks/), [mulai cepat](https://docs.piti.id/id/quickstart/)). Panduan langkah demi langkah (test → live): [`docs/piti-setup.md`](docs/piti-setup.md). Integrasi native `/v1` (bukan mode kompatibel Xendit):

1. **Routing key = `reference`.** Setiap pembayaran dibuat dengan `reference` berpola `<produk>-<id_transaksi>`, misalnya `dompiku-INV-1042` (sama seperti `external_id` Xendit / `order_id` Midtrans sebelumnya). Prefix sebelum `-`/`_` menentukan SaaS tujuan. Untuk tagihan berulang, prefix yang sama dipakai di `reference` langganan — tagihan per periode menjadi `<reference langganan>-<nomor periode>`.
2. **Daftarkan URL webhook.** Di dashboard Piti: **Developer → pilih aplikasi → tab Webhook**, isi URL worker `https://webhook.akordium.id/piti` (atau URL staging Anda), lalu simpan. Piti menampilkan signing secret (`whsec_...`) sekali dan langsung mengirim event `webhook.test` — router membalas `200 OK` untuk event ini.
3. **Set secret di Cloudflare Worker** (lihat `.dev.vars.example`):
   - `PITI_WEBHOOK_SECRET` — secret mode live.
   - `PITI_WEBHOOK_SECRET_TEST` — secret mode test, bila berbeda.
   - `<PREFIX>_PITI_WEBHOOK_SECRET` — bila tiap SaaS punya aplikasi Piti sendiri (dicoba lebih dulu dari secret global).
   - `PITI_DEFAULT_WEBHOOK_URL` — hanya untuk event tanpa `reference` (lihat batasan di bawah).
4. **Downstream menerima event Piti apa adanya**: envelope `{id, type, mode, created_at, data}` dengan `type` antara lain `payment.paid`, `payment.expired`, `invoice.created`, `refund.succeeded`, `refund.failed`, `subscription.*`, `merchant.*`. Dedupe memakai `event.id` (pengiriman bersifat *at-least-once*); `data.reference` adalah order id Anda. Header `LayerbeatPay-Signature` ikut diteruskan agar downstream dapat memverifikasi ulang.

Format verifikasi (per [dokumentasi webhook Piti](https://docs.piti.id/id/webhooks/#memeriksa-tanda-tangan)): header `t=<unix>,v1=<hex>`, `v1 = HMAC-SHA256(secret, t + "." + bodyMentah)`, tolak bila `t` berbeda lebih dari 5 menit dari jam server.

> **Catatan event tanpa `reference`:** objek `refund.*` hanya memuat `payment_id` (tidak ada `reference`), dan `subscription.*`/`merchant.*` hanya bisa dirutekan bila referensinya berpola `<produk>-…`. Event tanpa reference yang bisa dirutekan hanya diteruskan bila `PITI_DEFAULT_WEBHOOK_URL` diset; selain itu dibalas `404`. Event dengan `reference` berprefix tidak dikenal juga selalu `404` agar salah konfigurasi terlihat (Piti akan retry sampai 9 kali).

> **Mode kompatibel Xendit di Piti:** bila aplikasi Piti Anda memakai [mode kompatibel Xendit](https://docs.piti.id/id/compat/xendit/) (callback gaya Xendit Invoice API, header `x-callback-token`, tanpa signature), arahkan callback-nya ke `POST /xendit` di router ini — formatnya identik dengan Xendit. Satu aplikasi Piti hanya bisa memakai native webhook **atau** satu mode kompatibel, bukan keduanya.

## Konfigurasi Routing Dinamis

Ketika Akordium Lab membuat SaaS baru (misal **Dompiku**):
1. Pastikan setiap transaksi membuat routing id sesuai gateway yang dipakai — `reference` (Piti, doit.id), `external_id` (Xendit), `order_id` (Midtrans), `invoice_number` (DOKU), atau `merchantOrderId` (Duitku) — dengan format:
   ```
   dompiku-<id_transaksi>  atau  dompiku_<id_transaksi>
   ```
2. Tambahkan Environment Variable di Cloudflare Worker (via dashboard Cloudflare atau `wrangler.toml` / secrets):
   ```bash
   DOMPIKU_WEBHOOK_URL="https://dompiku.akordium.id/api/webhooks/piti"
   ```
3. Selesai! Webhook router langsung mengenali dan meneruskan request tanpa redeploy kode.

Alternatifnya, jika ingin menggunakan 1 variabel JSON `ROUTES_CONFIG`:
```json
{
  "dompiku": "https://dompiku.akordium.id/api/webhooks/piti",
  "visteo": "https://visteo.akordium.id/api/webhooks/piti",
  "crm": "https://crm.akordium.id/api/payment/webhook"
}
```

## Endpoints

- `GET /health` — Health check endpoint (memuat daftar gateway aktif)
- `POST /piti` — Piti (Layerbeat Pay): `LayerbeatPay-Signature`, routing dari `data.reference`
- `POST /doit` — doit.id: `PayBridge-Signature`, routing dari `data.reference`
- `POST /xendit` — Xendit Invoices & Payments (termasuk callback mode kompatibel Xendit di Piti/doit.id): `x-callback-token`, routing dari `external_id`
- `POST /midtrans` — Midtrans Notifications: `SHA512(order_id+status_code+gross_amount+serverKey)`, routing dari `order_id`
- `POST /doku` — DOKU Notifications: `HMACSHA256=` atas komponen header + Digest, routing dari `order.invoice_number`
- `POST /duitku` — Duitku Callbacks (`form-urlencoded`): HMAC-SHA256 field `signature`, routing dari `merchantOrderId`

## Setup & Local Development

1. **Install Dependencies**:
   ```bash
   pnpm install
   ```

2. **Atur Environment Variables Lokal**:
   Salin `.dev.vars.example` menjadi `.dev.vars`:
   ```bash
   cp .dev.vars.example .dev.vars
   ```

3. **Jalankan Secara Lokal**:
   ```bash
   pnpm dev
   ```

4. **Jalankan Unit Tests**:
   ```bash
   pnpm test
   ```

## Deployment ke Cloudflare Workers

1. **Set Secret di Cloudflare Workers** (sesuai gateway yang dipakai, lihat tabel adapter):
   ```bash
   npx wrangler secret put PITI_WEBHOOK_SECRET
   npx wrangler secret put DOIT_WEBHOOK_SECRET
   npx wrangler secret put XENDIT_WEBHOOK_TOKEN
   npx wrangler secret put MIDTRANS_SERVER_KEY
   npx wrangler secret put DOKU_SECRET_KEY
   npx wrangler secret put DUITKU_API_KEY
   ```

2. **Deploy**:
   ```bash
   pnpm deploy
   ```

3. **Atur Webhook URL** di dashboard gateway masing-masing ke `https://webhook.akordium.id/<gateway>` (`/piti`, `/doit`, `/xendit`, `/midtrans`, `/doku`, `/duitku`). Untuk Duitku, URL callback diset per transaksi lewat parameter `callbackUrl` saat inquiry.

## Lisensi

Apache-2.0 © [Akordium Lab](https://akordium.id)
