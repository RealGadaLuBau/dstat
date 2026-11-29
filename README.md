# Sonic DSTAT — Cloudflare Pages

Versi static + Pages Function dari dashboard SONIC DSTAT — tanpa PHP, tanpa database, siap dijalankan di Cloudflare Pages (gratis).

## Cara kerja
- Semua halaman adalah HTML statis: `index.html` (overview), `servers.html` (Layer 4), `layer7.html` (Layer 7), `leaderboard.html`, `detail.html`.
- Endpoint `/api/data` ditangani **Cloudflare Pages Function** di `functions/api/data.js`: mengambil JSON dari sumber (di-retry sekali, tiap percobaan dibatasi 4 detik), men-transform ke payload dashboard, cache edge 1 detik per colo. Bila sumber gagal: sajikan data terakhir dengan flag `stale` — dari memori isolate, atau dari **salinan last-good di edge cache (umur 1 jam)** supaya isolate yang baru/dingin punya cadangan (tanpa ini sumber gagal + isolate baru = 502 ke semua klien). 502 hanya sebagai jalan terakhir saat tidak ada cadangan sama sekali.
- URL sumber **tidak pernah dikirim ke browser** — hanya ada di file Function (server-side, tidak pernah di-serve sebagai aset statis) atau di environment variable `SOURCE_URL`.

## Deploy

### A. Upload langsung (paling cepat)
1. Login ke Cloudflare dashboard → **Workers & Pages** → **Create application** → **Pages** → **Upload assets** (Direct Upload).
2. Beri nama project (mis. `sonic-dstat`).
3. Drag & drop seluruh isi folder ini.
4. Klik **Deploy** — dashboard online di `https://<nama-project>.pages.dev`.

Folder `functions/` otomatis ter-deploy sebagai Pages Function (endpoint `/api/data` langsung aktif).

### B. Wrangler CLI
```bash
npx wrangler login
npx wrangler pages deploy . --project-name=sonic-dstat
```

### C. Git integration (auto-deploy tiap push)
1. Push isi folder ini ke repo GitHub/GitLab.
2. Cloudflare dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git** → pilih repo.
3. Build command: *(kosongkan)* · Framework preset: **None** · Build output directory: `/`
4. **Save and Deploy**.

## Environment variables (opsional)
Di **Settings → Variables**, boleh diisi untuk mengubah perilaku tanpa mengubah kode:

| Nama | Default | Keterangan |
| --- | --- | --- |
| `SOURCE_URL` | tertanam di `functions/api/data.js` | URL JSON sumber |
| `CACHE_TTL` | `1` | Durasi cache edge dalam detik |
| `SOURCE_TIMEOUT_MS` | `4000` | Batas waktu (ms) tiap percobaan fetch sumber |

## Testing lokal
```bash
npx wrangler pages dev .
```
Buka `http://localhost:8788` — Functions ikut berjalan, `/api/data` aktif.

## Bot Discord
Folder `bot/` berisi bot Discord (Node.js ≥ 18) untuk monitoring dari Discord: `/dstat` (ringkasan live), `/node <nama|IP>` (detail + status online/offline), `/nodes` (leaderboard), `/l7`, dan `/watch` (notifikasi otomatis node offline/online di channel). Deteksi offline memakai logika yang sama dengan dashboard (sample beku >30 detik = OFFLINE).

Bot **tidak dijalankan di Cloudflare Pages** — jalankan di VPS/komputer kamu, cukup arahkan `API_URL` ke deployment Pages (mis. `https://dstat-dr2.pages.dev/api/data`). Panduan lengkap: `bot/README.md`.

## Struktur file
```
functions/api/data.js   Endpoint /api/data (proxy sumber + transform + cache 1s + fallback stale)
index.html               Overview: stat kartu, grafik agregat, preview
servers.html             Layer 4: daftar server lengkap, tab kategori, pencarian, panel samping
layer7.html              Monitor Layer 7
leaderboard.html         Leaderboard bandwidth
detail.html              Detail server (?id=...) dan Layer 7 (?type=l7&id=...)
assets/                  CSS + JS
bot/                     Bot Discord (dijalankan terpisah, bukan di Pages)
_headers                 Cache header aset statis
```

## Keamanan & privasi
- URL sumber hanya ada di sisi server (file Function / env var) — tidak muncul di HTML, JS, maupun respons API.
- Entri Layer 7 ditampilkan apa adanya sesuai data sumber.
- Nilai penting di `functions/api/data.js`: jangan menaruh file ini di folder yang di-serve statis; struktur `functions/` Cloudflare Pages memang tidak pernah di-serve sebagai aset publik.

## Catatan
- Pages Functions free plan: 100.000 request/hari — cukup untuk dashboard pribadi hingga traffic menengah.
- Sumber (lucid.st) memakai proteksi bot Cloudflare yang **flakty** — kadang menolak fetch Function (403 challenge) walaupun browser biasa bisa membukanya. Karena itu endpoint ini punya tiga lapis: retry fetch, cadangan last-good 1 jam di edge cache (per colo), dan 502 hanya sebagai jalan terakhir.
- Cadangan per colo terisi setelah request sukses pertama di colo tersebut — tepat setelah deploy ulang, request pertama dari colo yang belum terisi bisa saja 502 kalau sumber sedang menolak; begitu colo punya satu keberhasilan, endpointnya tahan gangguan sumber sampai 1 jam.
- Kalau sumber sering menolak, pertimbangkan ganti `SOURCE_URL` ke sumber yang lebih stabil.
