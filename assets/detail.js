/* SONIC DSTAT — detail.js v4
   Perbaikan: chart canvas dengan gradient + grid rapi, layout
   responsif, pause refresh saat tab tersembunyi, copy IP. */
(() => {
  'use strict';

  const root = document.querySelector('#detailPage');
  if (!root) return;

  const serverId =
    new URLSearchParams(location.search).get('id') ||
    root.dataset.id ||
    '';

  const isL7 =
    (new URLSearchParams(location.search).get('type') ||
      root.dataset.type ||
      'l4') === 'l7';

  /* Back-link header mengikuti tipe halaman (Layer 7 / Layer 4).
     Ekstensi ikut deployment: .php (hosting) atau .html (static). */
  const backLink = document.querySelector('.back-link');
  if (backLink) {
    const current = backLink.getAttribute('href') || '';
    const ext = current.endsWith('.html') ? 'html' : 'php';
    backLink.setAttribute(
      'href', `${isL7 ? 'layer7' : 'servers'}.${ext}`);
    const backLabel = backLink.querySelector('.back-label');
    if (backLabel) {
      backLabel.textContent = isL7 ? 'All Layer 7 sources' : 'All servers';
    }
  }

  let chartCanvas = null;
  let chartContext = null;
  let lastHost = null;
  let busy = false;
  let resizeObserver = null;

  /* Node dianggap offline bila sample terakhirnya sudah tertinggal
     terlalu jauh dari sample termutakhir di payload — saat node mati,
     sumber tetap mengirim series lamanya (data beku) tanpa menghapus
     node-nya. */
  const STALE_AFTER = 30;

  let refTs = 0;

  const lastSampleTs = series => {
    if (!Array.isArray(series)) return 0;
    for (let i = series.length - 1; i >= 0; i--) {
      const t = Number(series[i]?.[0]);
      if (Number.isFinite(t) && t > 0) return t;
    }
    return 0;
  };

  const nf = (v, d = 2) =>
    Number.isFinite(Number(v))
      ? Number(v).toLocaleString('en-US', { maximumFractionDigits: d })
      : '—';

  const nfCompact = v =>
    Number.isFinite(Number(v))
      ? new Intl.NumberFormat('en-US', {
          notation: 'compact',
          maximumFractionDigits: 1
        }).format(Number(v))
      : '—';

  /* Satuan dinamis — Layer 4 bandwidth: kbps/mbps/gbps/tbps (input Mbps);
     Layer 4 paket: pps/kpps/mpps/gpps/tpps; Layer 7: k/m. */
  const tierDec = x => (x >= 100 ? 0 : (x >= 10 ? 1 : 2));

  const bwParts = v => {
    if (v == null || v === '') return { num: '—', unit: '' };
    v = Number(v);
    if (!Number.isFinite(v)) return { num: '—', unit: '' };
    if (v === 0) return { num: '0', unit: 'kbps' };
    if (Math.abs(v) < 1) {
      const k = Math.abs(v) * 1000;
      return { num: nf(k, tierDec(k)), unit: 'kbps' };
    }
    if (Math.abs(v) < 1000) {
      return { num: nf(v, tierDec(v)), unit: 'mbps' };
    }
    const g = v / 1000;
    if (g < 1000) return { num: nf(g, tierDec(g)), unit: 'gbps' };
    const t = g / 1000;
    return { num: nf(t, tierDec(t)), unit: 'tbps' };
  };

  const fmtBw = v => {
    const p = bwParts(v);
    return p.unit ? `${p.num} ${p.unit}` : p.num;
  };

  const fmtPps = v => {
    if (v == null || v === '') return '—';
    v = Number(v);
    if (!Number.isFinite(v)) return '—';
    if (v === 0) return '0 pps';
    const tiers = [[1e12, 'tpps'], [1e9, 'gpps'], [1e6, 'mpps'], [1e3, 'kpps']];
    for (const [scale, unit] of tiers) {
      if (Math.abs(v) >= scale) {
        const x = Math.abs(v) / scale;
        return `${nf(x, tierDec(x))} ${unit}`;
      }
    }
    return `${nf(v, tierDec(v))} pps`;
  };

  /* Layer 7: k / m */
  const fmtL7 = v => {
    if (v == null || v === '') return '—';
    v = Number(v);
    if (!Number.isFinite(v)) return '—';
    if (Math.abs(v) < 1000) return nf(v, tierDec(v));
    if (Math.abs(v) < 1e6) {
      const x = v / 1e3;
      return `${nf(x, x >= 10 ? 1 : 2)}k`;
    }
    if (Math.abs(v) < 1e9) {
      const x = v / 1e6;
      return `${nf(x, x >= 10 ? 1 : 2)}m`;
    }
    const x = v / 1e9;
    return `${nf(x, x >= 10 ? 1 : 2)}b`;
  };

  const el = (id) => document.getElementById(id);

  const set = (id, value) => {
    const node = el(id);
    if (node) node.textContent = value ?? '—';
  };

  function renderLayout() {
    root.innerHTML = isL7 ? `
      <div class="eyebrow"><span class="pulse"></span> LIVE LAYER 7 SOURCE</div>
      <h1 class="detail-title" id="serverName">Loading…</h1>
      <p class="detail-sub" id="serverProvider">Connecting to source…</p>

      <div class="metric-grid">
        <div class="metric-box"><small>REQ/S</small><strong id="metricRqps">—</strong></div>
        <div class="metric-box"><small>ACTIVE CONNS</small><strong id="metricActive">—</strong></div>
        <div class="metric-box"><small>TOTAL REQUESTS</small><strong id="metricTotal">—</strong></div>
        <div class="metric-box"><small>STATUS</small><strong id="metricStatus">—</strong></div>
      </div>

      <div class="panel detail-panel">
        <div class="detail-live-head">
          <h3>LIVE REQ/S · LAST 90 SAMPLES</h3>
          <span class="live-pill"><i class="pulse"></i> LIVE</span>
        </div>

        <div class="detail-legend">
          <span><i style="background:#f4589b"></i>Requests / s</span>
        </div>

        <div class="detail-chart-wrap">
          <canvas id="serverTrafficChart"></canvas>
        </div>

        <div class="chart-status" id="chartStatus">Waiting for traffic data…</div>
      </div>

      <div class="panel detail-panel">
        <h3>SOURCE INFORMATION</h3>
        <div class="info-grid">
          <div class="info-cell"><small>HOST</small><b id="infoIp">—</b></div>
          <div class="info-cell"><small>PROVIDER</small><b id="infoProvider">—</b></div>
          <div class="info-cell"><small>CATEGORY</small><b id="infoCategory">—</b></div>
          <div class="info-cell"><small>LAST UPDATE</small><b id="infoUpdated">—</b></div>
        </div>
        <div class="modal-actions" style="margin-top:14px">
          <a class="small-btn" href="layer7.html">← Back to Layer 7</a>
          <button class="ghost-btn" type="button" id="copyIpBtn">Copy host</button>
        </div>
      </div>
    ` : `
      <div class="eyebrow"><span class="pulse"></span> LIVE SERVER NODE</div>
      <h1 class="detail-title" id="serverName">Loading…</h1>
      <p class="detail-sub" id="serverProvider">Connecting to source…</p>

      <div class="metric-grid">
        <div class="metric-box"><small>INBOUND</small><strong id="metricBandwidth">—</strong></div>
        <div class="metric-box"><small>PACKETS/S</small><strong id="metricPps">—</strong></div>
        <div class="metric-box"><small>CPU</small><strong id="metricCpu">—</strong></div>
        <div class="metric-box"><small>CPU CORES</small><strong id="metricCores">—</strong></div>
        <div class="metric-box"><small>RAM USED</small><strong id="metricRamUsed">—</strong></div>
        <div class="metric-box"><small>RAM TOTAL</small><strong id="metricRamTotal">—</strong></div>
        <div class="metric-box"><small>TCP ESTABLISHED</small><strong id="metricTcp">—</strong></div>
        <div class="metric-box"><small>CAPACITY</small><strong id="metricCapacity">—</strong></div>
        <div class="metric-box"><small>STATUS</small><strong id="metricStatus">—</strong></div>
      </div>

      <div class="panel detail-panel">
        <div class="detail-live-head">
          <h3>LIVE TRAFFIC · LAST 60 SAMPLES</h3>
          <span class="live-pill"><i class="pulse"></i> LIVE</span>
        </div>

        <div class="detail-legend">
          <span><i style="background:#f4589b"></i>Bandwidth</span>
          <span><i style="background:#a78bfa"></i>Packets / s</span>
        </div>

        <div class="detail-chart-wrap">
          <canvas id="serverTrafficChart"></canvas>
        </div>

        <div class="chart-status" id="chartStatus">Waiting for traffic data…</div>
      </div>

      <div class="panel detail-panel">
        <h3>SERVER INFORMATION</h3>
        <div class="info-grid">
          <div class="info-cell"><small>IP ADDRESS</small><b id="infoIp">—</b></div>
          <div class="info-cell"><small>PROVIDER</small><b id="infoProvider">—</b></div>
          <div class="info-cell"><small>CATEGORY</small><b id="infoCategory">—</b></div>
          <div class="info-cell"><small>LAST UPDATE</small><b id="infoUpdated">—</b></div>
        </div>
        <div class="modal-actions" style="margin-top:14px">
          <a class="small-btn" href="servers.html">← Back to servers</a>
          <button class="ghost-btn" type="button" id="copyIpBtn">Copy IP</button>
        </div>
      </div>
    `;

    chartCanvas = el('serverTrafficChart');
    chartContext = chartCanvas?.getContext('2d');

    const copyBtn = el('copyIpBtn');
    copyBtn?.addEventListener('click', async () => {
      const ok = await copyText(serverId);
      copyBtn.textContent = ok ? 'Copied ✓' : (isL7 ? 'Copy host' : 'Copy IP');
      if (ok) setTimeout(() => {
        copyBtn.textContent = isL7 ? 'Copy host' : 'Copy IP';
      }, 1600);
    });

    if (window.ResizeObserver && chartCanvas) {
      resizeObserver = new ResizeObserver(drawChart);
      resizeObserver.observe(chartCanvas.parentElement);
    }

    drawChart();
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { /* fall through */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  function drawChart() {
    if (!chartCanvas || !chartContext) return;

    const rect = chartCanvas.getBoundingClientRect();
    const width = Math.max(280, rect.width);
    const height = Math.max(170, rect.height);
    const ratio = Math.min(window.devicePixelRatio || 1, 2);

    chartCanvas.width = Math.round(width * ratio);
    chartCanvas.height = Math.round(height * ratio);

    const ctx = chartContext;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const series = Array.isArray(lastHost?.series)
      ? lastHost.series
          .filter(row =>
            Array.isArray(row) &&
            row.length >= (isL7 ? 2 : 3) &&
            Number.isFinite(Number(row[0])) &&
            Number.isFinite(Number(row[1])) &&
            (isL7 || Number.isFinite(Number(row[2])))
          )
          .slice(isL7 ? -90 : -60)
      : [];

    const status = el('chartStatus');

    if (!series.length) {
      ctx.fillStyle = '#7e7692';
      ctx.font = '12px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No traffic history available', width / 2, height / 2);
      if (status) status.textContent = 'Source has not supplied traffic samples.';
      return;
    }

    const bandwidth = series.map(r => Number(r[1]));
    const pps = isL7 ? [] : series.map(r => Number(r[2]));

    const left = 58;
    const right = 14;
    const top = 16;
    const bottom = 28;
    const plotWidth = width - left - right;
    const plotHeight = height - top - bottom;

    const maxBandwidth = Math.max(1, ...bandwidth) * 1.15;
    const maxPps = Math.max(1, ...pps) * 1.15;

    /* Grid + label Y */
    ctx.strokeStyle = 'rgba(255,255,255,.06)';
    ctx.lineWidth = 1;
    ctx.font = '10px Inter, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillStyle = '#7e7692';

    for (let i = 0; i <= 4; i++) {
      const y = top + plotHeight * i / 4;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(width - right, y);
      ctx.stroke();

      ctx.fillText(
        isL7 ? fmtL7(maxBandwidth * (1 - i / 4))
             : fmtBw(maxBandwidth * (1 - i / 4)),
        left - 7, y + 3
      );
    }

    /* Label X */
    ctx.textAlign = 'center';
    const firstTime = Number(series[0][0]);
    const lastTime = Number(series[series.length - 1][0]);

    for (let i = 0; i <= 4; i++) {
      const x = left + plotWidth * i / 4;
      const time = firstTime + (lastTime - firstTime) * i / 4;
      ctx.fillText(
        new Date(time * 1000).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        }),
        Math.min(Math.max(x, left + 30), width - right - 30),
        height - 8
      );
    }

    function plot(values, max, color, fill) {
      if (!values.length) return;

      const points = values.map((value, i) => ({
        x: left + (values.length === 1 ? 0 : i / (values.length - 1) * plotWidth),
        y: top + plotHeight * (1 - value / max)
      }));

      if (fill) {
        const grad = ctx.createLinearGradient(0, top, 0, top + plotHeight);
        grad.addColorStop(0, fill);
        grad.addColorStop(1, 'rgba(0,0,0,0)');

        ctx.beginPath();
        points.forEach((p, i) => {
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.lineTo(points[points.length - 1].x, top + plotHeight);
        ctx.lineTo(points[0].x, top + plotHeight);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
      }

      ctx.beginPath();
      points.forEach((p, i) => {
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    plot(bandwidth, maxBandwidth, '#f4589b', 'rgba(244,88,155,.22)');
    if (!isL7) plot(pps, maxPps, '#a78bfa', null);

    if (status) {
      status.textContent =
        `${series.length} samples · Latest: ${new Date(lastTime * 1000).toLocaleTimeString()}`;
    }
  }

  function updateMetrics(h) {
    if (isL7) {
      const online = Number(h.rqps) > 0;

      set('serverName', h.name || h.host || 'Layer 7 source');
      document.title =
        `${h.name || h.host || 'Layer 7 source'} — SONIC DSTAT`;
      set('serverProvider',
        [h.host, `${h.category || 'Other'} · Layer 7`]
          .filter(Boolean).join(' · '));

      set('metricRqps', fmtL7(Number(h.rqps)));
      set('metricActive', h.active == null ? '—' : fmtL7(Number(h.active)));
      set('metricTotal', h.total == null ? '—' : fmtL7(Number(h.total)));

      const st = el('metricStatus');
      if (st) {
        st.textContent = online ? 'ONLINE' : 'OFFLINE';
        st.classList.toggle('st-on', online);
        st.classList.toggle('st-off', !online);
      }

      set('infoIp', h.host || h.name || '—');
      set('infoProvider', h.provider || '—');
      set('infoCategory', h.category || 'Other');
      set('infoUpdated', new Date().toLocaleTimeString());
      return;
    }

    set('serverName', h.label || h.id);
    document.title = `${h.label || h.id} — SONIC DSTAT`;
    set('serverProvider', [h.provider || h.id, h.category].filter(Boolean).join(' · '));

    set('metricBandwidth', fmtBw(h.bandwidth));
    set('metricPps', fmtPps(h.pps));
    set('metricCpu', h.cpu == null ? '—' : `${nf(h.cpu, 1)}%`);
    set('metricCores', h.cpu_cores == null ? '—' : nf(h.cpu_cores, 0));

    set('metricRamUsed', h.mem_used == null ? '—' : `${nf(h.mem_used)} GB`);
    set('metricRamTotal', h.mem_total == null ? '—' : `${nf(h.mem_total)} GB`);
    set('metricTcp', h.tcp_established == null ? '—' : nfCompact(h.tcp_established));
    set('metricCapacity', h.capacity == null ? '—' : `${nf(h.capacity, 2)} gbps`);

    const st = el('metricStatus');
    if (st) {
      const online = !h.offline &&
        (Array.isArray(h.series) ? h.series.length : 0) > 0;
      st.textContent = online ? 'ONLINE' : 'OFFLINE';
      st.classList.toggle('st-on', online);
      st.classList.toggle('st-off', !online);
    }

    set('infoIp', h.id);
    set('infoProvider', h.provider || '—');
    set('infoCategory', h.category || 'Other');
    set('infoUpdated', new Date().toLocaleTimeString());
  }

  /* Node tidak ada di data sumber (offline / terputus).
     Identitas node dipertahankan supaya pengguna tahu node mana
     yang dipantau, tapi semua metrik live dinolkan — jelas
     offline, bukan data beku. */
  function renderOfflineState() {
    const known = lastHost;
    const status = el('chartStatus');

    if (!known) {
      set('serverName', isL7 ? 'Source not found' : 'Server not found');
      set('serverProvider',
        `${serverId || '—'} · tidak ada di data sumber`);
      if (status) status.textContent =
        'Node tidak ditemukan di data sumber.';
      return;
    }

    lastHost = {
      ...known,
      bandwidth: 0,
      pps: 0,
      rqps: 0,
      cpu: null,
      cpu_cores: null,
      mem_used: null,
      mem_total: null,
      tcp_established: null,
      series: []
    };

    updateMetrics(lastHost);
    drawChart();

    if (status) status.textContent =
      'Node sedang offline — tidak ada di data sumber. Menunggu node kembali online…';
  }

  async function loadDetail() {
    if (busy) return;
    busy = true;

    try {
      const response = await fetch(
        `/api/data?_=${Date.now()}`,
        {
          cache: 'no-store',
          headers: { Accept: 'application/json' }
        }
      );

      const data = await response.json();

      if (!response.ok || data.ok !== true) {
        throw new Error(data.error || 'API request failed');
      }

      let h = null;

      const rows = Array.isArray(data.l7) ? data.l7 : [];
      const hosts = Array.isArray(data.hosts) ? data.hosts : [];

      /* "Jam hidup" payload = timestamp sample termutakhir di seluruh
         data (host + Layer 7). */
      refTs = [...hosts, ...rows].reduce(
        (m, x) => Math.max(m, lastSampleTs(x?.series)), 0);

      h = isL7
        ? rows.find(r =>
            r && (String(r.host) === String(serverId) ||
                  String(r.name) === String(serverId)))
        : hosts.find(host =>
            host && String(host.id) === String(serverId));

      /* Node hilang dari data sumber (offline) — jangan biarkan
         data lama tampil beku: tampilkan status OFFLINE dan tetap
         menunggu node kembali. */
      if (!h) {
        renderOfflineState();
        return;
      }

      const ts = lastSampleTs(h.series);

      if (ts > 0 && refTs - ts <= STALE_AFTER) {
        lastHost = h;
        updateMetrics(h);
        drawChart();
      } else {
        /* Node ada tapi sudah tidak melapor — data source-nya beku.
           Identitas & histori chart dipertahankan, semua metrik live
           dinolkan dan STATUS jadi OFFLINE. */
        lastHost = {
          ...h,
          bandwidth: 0,
          pps: 0,
          rqps: 0,
          active: null,
          cpu: null,
          cpu_cores: null,
          mem_used: null,
          mem_total: null,
          tcp_established: null,
          offline: true
        };

        updateMetrics(lastHost);
        drawChart();

        const status = el('chartStatus');
        if (status) status.textContent = ts > 0
          ? `Node sedang offline — tidak ada sample baru dari sumber (terakhir ${new Date(ts * 1000).toLocaleTimeString()}).`
          : 'Node sedang offline — tidak ada sample dari sumber.';
      }

    } catch (error) {
      console.error('[SONIC DSTAT]', error);
      const status = el('chartStatus');
      if (status) status.textContent = 'Update error: ' + error.message;
    } finally {
      busy = false;
    }
  }

  renderLayout();

  /* Refresh loop — pause saat tab tersembunyi. */
  let timer = null;

  const stop = () => {
    if (timer) { clearInterval(timer); timer = null; }
  };

  const start = () => {
    stop();
    loadDetail();
    timer = setInterval(loadDetail, 1000);
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else start();
  });

  window.addEventListener('pagehide', () => {
    stop();
    if (resizeObserver) resizeObserver.disconnect();
  });

  window.addEventListener('resize', drawChart);

  start();
})();
