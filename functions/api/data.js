/* SONIC DSTAT — functions/api/data.js (Cloudflare Pages Function)
   Endpoint /api/data — pengganti api.php versi PHP.

   - Mengambil JSON dari sumber; URL sumber TIDAK PERNAH dikirim
     ke browser — hanya ada di file ini (server-side) atau di
     environment variable SOURCE_URL.
   - Transform payload sama seperti buildPayload() di api.php.
   - Cache edge 1 detik per colo (paritas cache 1 detik PHP).
   - Bila sumber gagal: sajikan data terakhir dengan flag `stale`.
     Salinan "last good" juga disimpan di edge cache (TTL 1 jam)
     supaya isolate yang baru/dingin punya cadangan — tanpa ini,
     sumber gagal + isolate baru = 502 ke semua klien.
   - Fetch sumber di-retry sekali dan dibatasi waktu (default 4
     detik, env SOURCE_TIMEOUT_MS) — proteksi bot di sumber sering
     menolak sesaat dan sumber yang hang tidak boleh menggantung
     request.
   - Bila tidak ada cadangan sama sekali: respons error 502
     (JSON) + tombol Retry di UI. */

const DEFAULT_SOURCE_URL = 'https://lucid.st/data';
const DEFAULT_TTL = 1; /* detik */
const FALLBACK_TTL = 3600; /* detik — umur salinan last-good */

/* Salinan payload terakhir untuk fallback stale (per isolate). */
const state = { lastGood: null };

function sourceHost(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function buildPayload(data, stale, sourceUrl) {
  const source = sourceHost(sourceUrl);

  /* Baris host yang mengandung domain sumber disembunyikan
     (paritas isSourceRow() di api.php). Entri Layer 7 tetap
     ditampilkan apa adanya. */
  const isSourceRow = fields =>
    source !== '' &&
    fields.some(field =>
      field != null && String(field).toLowerCase().includes(source));

  const hosts = [];

  for (const host of data.hosts ?? []) {
    const meta = host.meta ?? {};
    const series = host.series ?? [];
    const latest = Array.isArray(series) && series.length
      ? series[series.length - 1]
      : [];

    const label = meta.label ?? '';
    const ip = meta.ip ?? '';

    if (isSourceRow([label, ip, meta.provider ?? ''])) continue;

    hosts.push({
      id: ip !== '' ? ip : (meta.ipport ?? ''),
      label: label !== '' ? label : ip,
      provider: meta.provider ?? '',
      category: meta.category ?? 'Other',

      bandwidth: latest[1] != null ? Number(latest[1]) : 0,
      pps: latest[2] != null ? Number(latest[2]) : 0,

      cpu: meta.cpu ?? null,
      cpu_cores: meta.cores ?? null,

      mem_used: meta.mem_used != null
        ? Math.round((meta.mem_used / 1073741824) * 100) / 100
        : null,
      mem_total: meta.mem_total != null
        ? Math.round((meta.mem_total / 1073741824) * 100) / 100
        : null,

      tcp_established: meta.conns_estab ?? null,

      capacity: meta.speed != null
        ? Math.round(meta.speed / 1000000000)
        : null,

      series
    });
  }

  const l7 = [];

  for (const item of data.l7?.sources ?? []) {
    l7.push({
      name: item.name ?? item.host ?? 'Unknown',
      host: item.host ?? item.url ?? item.id ?? '',
      category: item.category ?? 'Other',
      provider: item.provider ?? '',
      rqps: item.rqps ?? item.req_s ?? 0,
      active: item.active ?? null,
      total: item.total ?? null,
      series: item.series ?? []
    });
  }

  return {
    ok: true,
    hosts,
    l7,
    categories: data.categories ?? [],
    counts: { hosts: hosts.length, l7: l7.length },
    updated_at: new Date().toISOString(),
    stale
  };
}

export async function onRequestGet(context) {
  const { request, env, waitUntil } = context;

  const sourceUrl = env.SOURCE_URL || DEFAULT_SOURCE_URL;
  const ttl = Math.max(
    1, Number.parseInt(env.CACHE_TTL, 10) || DEFAULT_TTL);
  const timeoutMs = Math.max(
    1000, Number.parseInt(env.SOURCE_TIMEOUT_MS, 10) || 4000);

  const cache = caches.default;
  const origin = new URL(request.url).origin;

  /* Key dinormalisasi (tanpa cache-buster ?_=) supaya semua visitor
     dalam 1 detik berbagi satu respons edge. */
  const key = new Request(origin + '/api/data', { method: 'GET' });

  /* Key khusus salinan "last good" (TTL panjang, lintas isolate). */
  const fbKey = new Request(origin + '/api/data/__lastgood',
    { method: 'GET' });

  const hit = await cache.match(key);
  if (hit) return hit;

  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': `public, max-age=${ttl}`,
    'X-Content-Type-Options': 'nosniff'
  };

  const serveStale = payload => new Response(
    JSON.stringify({ ...payload, stale: true }),
    {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      }
    }
  );

  /* Fetch sumber: di-retry sekali (proteksi bot sumber kadang
     menolak sesaat), tiap percobaan dibatasi timeout supaya
     sumber yang hang tidak menggantung request. */
  async function fetchSource() {
    let lastErr;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const res = await fetch(sourceUrl, {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'SonicDSTAT/2.0'
          },
          signal: ac.signal
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch (e) {
        lastErr = e;
        if (attempt < 2) await new Promise(r => setTimeout(r, 400));
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr;
  }

  try {
    const payload = buildPayload(await fetchSource(), false, sourceUrl);

    state.lastGood = payload;

    const body = JSON.stringify(payload);
    const response = new Response(body, { headers });

    waitUntil(cache.put(key, response.clone()));
    waitUntil(cache.put(fbKey, new Response(body, {
      headers: {
        ...headers,
        'Cache-Control': `public, max-age=${FALLBACK_TTL}`
      }
    })));

    return response;
  } catch {
    /* Sumber gagal — sajikan data terakhir dengan flag stale. */
    if (state.lastGood) return serveStale(state.lastGood);

    /* Isolate dingin — pulihkan last good dari edge cache
       (ditulis isolate sebelumnya, umur sampai 1 jam). */
    try {
      const fb = await cache.match(fbKey);
      if (fb) {
        const payload = JSON.parse(await fb.text());
        if (payload && Array.isArray(payload.hosts)) {
          return serveStale(payload);
        }
      }
    } catch { /* cadangan rusak — lanjut ke error. */ }

    return new Response(
      JSON.stringify({
        ok: false,
        error: 'Gagal mengambil data. Coba beberapa saat lagi.'
      }),
      {
        status: 502,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store'
        }
      }
    );
  }
}
  
