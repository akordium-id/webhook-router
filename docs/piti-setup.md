# Tutorial Memasang Piti di Akordium Webhook Router

Panduan langkah demi langkah mengaktifkan webhook **Piti (Layerbeat Pay)** di worker ini, dari mode test sampai live. Referensi resmi: <https://docs.piti.id/id/> ([quickstart](https://docs.piti.id/id/quickstart/), [webhook](https://docs.piti.id/id/webhooks/), [kunci API & mode](https://docs.piti.id/id/authentication/), [mode test](https://docs.piti.id/id/testing/)).

> **Catatan arsitektur:** worker ini hanya menerima, memverifikasi, dan meneruskan webhook. Pembuatan pembayaran (`POST https://pay.piti.id/v1/payments`) tetap dilakukan di server masing-masing SaaS dengan API key Piti.

Asumsi: worker sudah ter-deploy di `https://webhook.akordium.id` (ganti dengan domain worker Anda), dan aplikasi SaaS tujuan sudah punya endpoint webhook.

## 0. Prasyarat

- Akses repo `webhook-router` + sudah login Wrangler (`pnpm exec wrangler whoami`, atau set `CLOUDFLARE_API_TOKEN`).
- Akun Piti di <https://pay.piti.id/dashboard>.
- Endpoint webhook di SaaS tujuan, misalnya `https://dompiku.akordium.id/api/webhooks/piti`.

## 1. Pastikan worker & adapter Piti aktif

```bash
pnpm install
pnpm test
pnpm deploy
curl https://webhook.akordium.id/health
```

Respons `/health` harus memuat `"piti"` di array `gateways`. Endpoint Piti ada di `POST /piti`.

## 2. Tambahkan routing produk di Cloudflare Worker

Ini plain var (bukan secret). Bisa lewat **Cloudflare Dashboard → Workers & Pages → webhook-router → Settings → Variables and Secrets** (bagian **Runtime**), atau tambahkan di `wrangler.jsonc` lalu `pnpm deploy`:

```
DOMPIKU_WEBHOOK_URL = "https://dompiku.akordium.id/api/webhooks/piti"
```

> **Catatan `keep_vars` (repo public):** `wrangler.jsonc` sudah mengaktifkan `"keep_vars": true` agar plain variable yang dikelola di Cloudflare Dashboard tidak terhapus setiap kali `wrangler deploy` berjalan, tanpa perlu menuliskan URL/config ke repo. (Hanya berlaku untuk Wrangler — `cf` CLI belum mendukung `keep_vars`.)

Aturan: prefix di `reference` (mis. `dompiku-INV-1042`) dipetakan ke `<PREFIX>_WEBHOOK_URL`. Kalau satu produk menangani banyak event dari gateway berbeda, URL-nya boleh sama.

> **Catatan `PITI_DEFAULT_WEBHOOK_URL` (multi-SaaS):** Jangan arahkan `PITI_DEFAULT_WEBHOOK_URL` ke salah satu produk saja kalau worker dipakai bersama banyak SaaS, karena event tanpa `reference` (`refund.*`, `merchant.*`) akan nyasar ke produk itu. Biarkan kosong, atau pakai endpoint per produk **`POST /piti/<produk>`** (contoh: `https://webhook.akordium.id/piti/dompiku`) bila tiap SaaS punya aplikasi Piti terpisah.

## 3. Daftarkan URL webhook di dashboard Piti (mode Test)

1. Buka <https://pay.piti.id/dashboard>, pastikan toggle kanan atas di **Test**.
2. Masuk **Developer → pilih aplikasi → tab Webhook**.
3. Isi URL: `https://webhook.akordium.id/piti`, lalu **Simpan URL**.
4. Piti langsung mengirim event `webhook.test`; worker membalas `200 OK` (event test tidak diteruskan ke SaaS).
5. Salin signing secret `whsec_...` yang ditampilkan (hanya muncul sekali; bisa dilihat lagi via **Tampilkan secret**).

> Kalau URL disimpan ulang, Piti merotasi secret. Selalu update env worker setelah menyimpan URL.

## 4. Set secret di Cloudflare Worker

```bash
# Secret mode test (dari langkah 3)
pnpm exec wrangler secret put PITI_WEBHOOK_SECRET_TEST

# Secret mode live (nanti setelah verifikasi bisnis disetujui)
pnpm exec wrangler secret put PITI_WEBHOOK_SECRET

# Opsional: aplikasi Piti terpisah per produk (dicoba lebih dulu dari secret global)
pnpm exec wrangler secret put DOMPIKU_PITI_WEBHOOK_SECRET

# Opsional: fallback event tanpa reference (refund.*, merchant.*)
pnpm exec wrangler secret put PITI_DEFAULT_WEBHOOK_URL
```

Cek dengan `pnpm exec wrangler secret list`.

> **Fail-closed:** Kalau tidak ada secret Piti yang diset di env, worker **menolak request dengan `401`** (tidak lagi skip otomatis). Untuk development lokal tanpa secret, set eksplisit `ALLOW_UNVERIFIED_WEBHOOKS="true"` di `.dev.vars`.
> Adapter mencoba `<PREFIX>_PITI_WEBHOOK_SECRET` dulu, lalu `PITI_WEBHOOK_SECRET`, lalu `PITI_WEBHOOK_SECRET_TEST` — jadi aman kalau test & live memakai URL worker yang sama.

## 5. Buat pembayaran dari aplikasi SaaS

Pembuatan transaksi **tidak dilakukan di worker**, tapi di server SaaS memakai API key Piti (`lbp_test_...` dari Developer → Buat kunci; simpan sebagai `PITI_API_KEY` di SaaS):

```bash
curl https://pay.piti.id/v1/payments \
  -H "Authorization: Bearer lbp_test_xxxxxxxx" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-1042-1" \
  -d '{
    "amount": 150000,
    "reference": "dompiku-INV-1042",
    "method": "qris",
    "description": "Pesanan 1042",
    "return_url": "https://dompiku.akordium.id/orders/1042"
  }'
```

Poin penting:

- `reference` **wajib berprefix produk** (`dompiku-...` / `dompiku_...`). Tanpa prefix dikenal, worker membalas `404` dan Piti retry sampai 9x.
- Gunakan `Idempotency-Key` unik per pembayaran.
- Arahkan customer ke `checkout_url` dari respons.

## 6. Uji end-to-end (mode Test)

Simulasikan pembayaran lewat salah satu cara:

- tombol **Simulasikan pembayaran** di halaman `checkout_url`, atau
- **Simulasikan dibayar** di detail pembayaran dashboard, atau

```bash
curl -X POST https://pay.piti.id/v1/payments/<payment_id>/simulate \
  -H "Authorization: Bearer lbp_test_xxxxxxxx"
```

Lalu cek alur:

1. Di dashboard Piti: menu **Webhook** / `GET /v1/events` → event `payment.paid` berstatus `delivered`.
2. Di worker: `pnpm exec wrangler tail` → lihat request masuk ke `/piti` dan forward ke SaaS.
3. Di SaaS: harus menerima POST berisi envelope `{id, type:"payment.paid", mode, created_at, data:{reference:"dompiku-INV-1042", ...}}` dengan header `LayerbeatPay-Signature` utuh. Dedupe berdasarkan `event.id`.

## 7. Naik ke Live

1. Owner akun isi **Verifikasi bisnis** di dashboard Piti (data usaha, dokumen, rekening pencairan) setelah email dikonfirmasi. Tunggu disetujui.
2. Buat kunci live `lbp_live_...`, ganti `PITI_API_KEY` di server SaaS.
3. Di dashboard Piti, toggle ke **Live** → **Developer → aplikasi → tab Webhook** → isi URL yang sama `https://webhook.akordium.id/piti` → simpan → salin `whsec_...` baru.
4. Update secret worker: `pnpm exec wrangler secret put PITI_WEBHOOK_SECRET`.
5. Opsional uji dengan transaksi kecil sungguhan.

## Troubleshooting cepat

| Gejala | Penyebab & solusi |
|---|---|
| `401 Invalid signature` | Secret worker tidak sama dengan `whsec_` dashboard (sering tertukar test/live, atau secret ter-rotate setelah simpan ulang URL). Salin ulang dari dashboard, update secret. Pastikan tidak ada spasi/quote ikut tersimpan. |
| `404 Target service not found` | `reference` tanpa prefix produk, atau `<PREFIX>_WEBHOOK_URL` belum di-set/salah nama (harus UPPERCASE). |
| `404` untuk `refund.*` / `merchant.*` | Event tidak punya `reference` → set `PITI_DEFAULT_WEBHOOK_URL`. |
| `400 Invalid request body` | Body bukan JSON valid. |
| Event tidak sampai sama sekali | Cek mode Test/Live di dashboard, cek log **Webhook** Piti, atau klik **Kirim event test** (`POST /v1/webhooks/test`). Pastikan aplikasi Piti tidak memakai mode kompatibel Xendit — kalau iya, arahkan ke `/xendit` + `XENDIT_WEBHOOK_TOKEN`. |
| URL ditolak saat disimpan | Piti menolak `localhost`/IP privat; wajib HTTPS di live (test boleh HTTP). |
| Downstream ingin verifikasi signature sendiri | Set secret `whsec_...` yang sama di SaaS dan verifikasi header `LayerbeatPay-Signature` atas raw body (router meneruskan body verbatim). |

## Uji lokal

```bash
cp .dev.vars.example .dev.vars
# isi PITI_WEBHOOK_SECRET_TEST (atau PITI_WEBHOOK_SECRET) + DOMPIKU_WEBHOOK_URL
pnpm dev
```

Untuk menerima webhook Piti saat development lokal, gunakan tunnel (ngrok / Cloudflare Tunnel) karena Piti menolak alamat `localhost`.
