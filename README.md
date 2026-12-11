# Akordium Webhook Router

Cloudflare Worker berbasis [Hono](https://hono.dev/) untuk memusatkan dan merutekan webhook dari Payment Gateway (**Piti** / Layerbeat Pay, **Xendit**, **Midtrans**) ke berbagai produk & layanan SaaS di bawah ekosistem Akordium Lab.

## Fitur Utama

- **Single Webhook URL**: Gunakan 1 URL callback di dashboard payment gateway untuk seluruh SaaS Akordium.
- **Dynamic Prefix-based Routing**: Tanpa perlu mengubah kode saat ada SaaS baru! Cukup tambahkan environment variable di Cloudflare Workers:
  - Pola: `${PREFIX.toUpperCase()}_WEBHOOK_URL`
  - Contoh: Prefix `dompiku-*` atau `dompiku_*` akan otomatis dirutekan ke `DOMPIKU_WEBHOOK_URL`.
  - Contoh: Prefix `layangan-*` akan otomatis dirutekan ke `LAYANGAN_WEBHOOK_URL`.
- **ROUTES_CONFIG JSON Fallback**: Mendukung konfigurasi routing table via JSON string `ROUTES_CONFIG` (opsional jika ingin memetakan banyak produk sekaligus dalam 1 env var).
- **Default / Legacy Fallback**: Tetap mendukung rute bawaan (`visteo`, `crm`).
- **Multi Gateway**: Endpoint terpisah untuk `/piti` (native), `/xendit`, dan `/midtrans`.
- **Signature Verification**: Memverifikasi `LayerbeatPay-Signature` (HMAC-SHA256, toleransi 5 menit) untuk Piti dan `x-callback-token` untuk Xendit di level edge worker sebelum request diteruskan. Body diteruskan **verbatim (raw)** supaya downstream bisa verifikasi ulang tanda tangannya.
- **Test / Simulation Friendly**: Event `webhook.test` Piti dan tes dummy simulasi (`invoice_123*`) dari dashboard Xendit dibalas `200 OK` tanpa diteruskan ke SaaS.
- **Zero Cold Start**: Berjalan di atas Cloudflare Workers global V8 isolate.

## Piti (Layerbeat Pay) — Gateway Utama

Dokumentasi resmi: <https://docs.piti.id/id/> ([webhook](https://docs.piti.id/id/webhooks/), [mulai cepat](https://docs.piti.id/id/quickstart/)). Integrasi native `/v1` (bukan mode kompatibel Xendit):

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
1. Pastikan setiap transaksi membuat `reference` (Piti), `external_id` (Xendit), atau `order_id` (Midtrans) dengan format:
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
  "visteo": "https://visteo-app.akordium.id/api/payment/webhook",
  "crm": "https://crm.akordium.id/api/payment/webhook"
}
```

## Endpoints

- `GET /health` — Health check endpoint
- `POST /piti` — Webhook endpoint native Piti (Layerbeat Pay): verifikasi `LayerbeatPay-Signature`, routing dari `data.reference`
- `POST /xendit` — Webhook endpoint untuk Xendit Invoices & Payments (termasuk callback mode kompatibel Xendit di Piti)
- `POST /midtrans` — Webhook endpoint untuk Midtrans Notifications

## Setup & Local Development

1. **Install Dependencies**:
   ```bash
   npm install
   ```

2. **Atur Environment Variables Lokal**:
   Salin `.dev.vars.example` menjadi `.dev.vars`:
   ```bash
   cp .dev.vars.example .dev.vars
   ```

3. **Jalankan Secara Lokal**:
   ```bash
   npm run dev
   ```

4. **Jalankan Unit Tests**:
   ```bash
   npm test
   ```

## Deployment ke Cloudflare Workers

1. **Set Secret di Cloudflare Workers**:
   ```bash
   npx wrangler secret put PITI_WEBHOOK_SECRET
   # opsional, bila masih memakai Xendit / mode kompatibel Xendit:
   npx wrangler secret put XENDIT_WEBHOOK_TOKEN
   ```

2. **Deploy**:
   ```bash
   npm run deploy
   ```

3. **Atur Webhook URL**:
   - Piti native: dashboard Piti → **Developer → aplikasi → tab Webhook** → `https://webhook.akordium.id/piti`
   - Xendit / mode kompatibel Xendit di Piti: dashboard masing-masing → `https://webhook.akordium.id/xendit`

## Lisensi

Apache-2.0 © [Akordium Lab](https://akordium.id)
