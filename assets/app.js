/* SONIC DSTAT — app.js v4
   Perbaikan: format angka ringkas, collapse grup tanpa re-render,
   leaderboard dengan bar, modal bottom-sheet + copy IP, pause refresh
   saat tab tersembunyi (hemat baterai di Android), retry saat gagal. */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const state = {
    hosts: [],
    l7: [],
    groupsOpen: {},
    chart: null,
    modalChart: null,
    modal: null,
    refTs: 0,
    loading: false,
    loaded: false
  };

  /* ---------- helpers ---------- */

  const nf = (v, d = 2) =>
    Number.isFinite(v)
      ? v.toLocaleString('en-US', { maximumFractionDigits: d })
      : '—';

  const nfCompact = v =>
    Number.isFinite(v)
      ? new Intl.NumberFormat('en-US', {
          notation: 'compact',
          maximumFractionDigits: 1
        }).format(v)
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

  const bwHtml = v => {
    const p = bwParts(v);
    return p.unit ? `${p.num} <em>${p.unit}</em>` : p.num;
  };

  const ppsParts = v => {
    if (v == null || v === '') return { num: '—', unit: '' };
    v = Number(v);
    if (!Number.isFinite(v)) return { num: '—', unit: '' };
    if (v === 0) return { num: '0', unit: 'pps' };
    const tiers = [[1e12, 'tpps'], [1e9, 'gpps'], [1e6, 'mpps'], [1e3, 'kpps']];
    for (const [scale, unit] of tiers) {
      if (Math.abs(v) >= scale) {
        const x = Math.abs(v) / scale;
        return { num: nf(x, tierDec(x)), unit };
      }
    }
    return { num: nf(v, tierDec(v)), unit: 'pps' };
  };

  const fmtPps = v => {
    const p = ppsParts(v);
    return p.unit ? `${p.num} ${p.unit}` : p.num;
  };

  const ppsHtml = v => {
    const p = ppsParts(v);
    return p.unit ? `${p.num} <em>${p.unit}</em>` : p.num;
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

  /* Set nilai + satuan dinamis pada header chart (unit ada di <em> tetangga). */
  const setBwHead = (selector, v) => {
    const node = $(selector);
    if (!node) return;
    const p = bwParts(v);
    node.textContent = p.num;
    const unit = node.parentElement?.querySelector('em');
    if (unit) unit.textContent = p.unit;
  };

  const norm = v => String(v ?? '').toLowerCase().trim();
  const asArray = v => (Array.isArray(v) ? v : []);
  const safeText = v => String(v ?? '');
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);

  /* Node dianggap offline bila sample terakhirnya sudah tertinggal
     terlalu jauh dari sample termutakhir di payload — saat node mati,
     sumber tetap mengirim series lamanya (data beku) tanpa menghapus
     node-nya. */
  const STALE_AFTER = 30;

  const lastSampleTs = series => {
    if (!Array.isArray(series)) return 0;
    for (let i = series.length - 1; i >= 0; i--) {
      const t = Number(series[i]?.[0]);
      if (Number.isFinite(t) && t > 0) return t;
    }
    return 0;
  };

  function categoryGroup(category) {
    const c = norm(category);
    if (c.includes('massive')) return 'Massive';
    if (c.includes('non') || c.includes('unprotected')) return 'Non Protected';
    if (c.includes('protect')) return 'Protected';
    return c
      ? c.replace(/\b\w/g, ch => ch.toUpperCase())
      : 'Uncategorized';
  }

  function normalizeHost(host, index = 0) {
    const h = host && typeof host === 'object' ? host : {};
    const id = h.id ?? h.ip ?? h.host ?? h.address ?? `server-${index + 1}`;

    return {
      ...h,
      id: safeText(id),
      label: safeText(h.label ?? h.name ?? h.hostname ?? id),
      provider: safeText(h.provider ?? h.org ?? h.organization ?? ''),
      category: safeText(h.category ?? h.group ?? h.protection ?? 'Uncategorized'),
      bandwidth: num(h.bandwidth ?? h.inbound ?? h.mbps ?? h.traffic),
      pps: num(h.pps ?? h.packets),
      cpu: h.cpu ?? null,
      cpu_cores: h.cpu_cores ?? h.cores ?? null,
      mem_used: h.mem_used ?? null,
      mem_total: h.mem_total ?? null,
      tcp_established: h.tcp_established ?? h.connections ?? null,
      capacity: h.capacity ?? null,
      series: asArray(h.series)
    };
  }

  function normalizeL7(row, index = 0) {
    const r = row && typeof row === 'object' ? row : {};

    return {
      ...r,
      name: safeText(r.name ?? r.host ?? r.label ?? `Unknown source ${index + 1}`),
      host: safeText(r.host ?? r.url ?? ''),
      provider: safeText(r.provider ?? r.org ?? ''),
      category: safeText(r.category ?? r.group ?? 'Other'),
      active: r.active ?? null,
      total: r.total ?? null,
      rqps: num(r.rqps ?? r.req_s ?? r.requests_per_second),
      series: asArray(r.series).filter(s =>
        Array.isArray(s) && s.length >= 2 &&
        Number.isFinite(Number(s[0])) && Number.isFinite(Number(s[1])))
    };
  }

  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };

  function setHtml(selector, html) {
    const node = $(selector);
    if (node) node.innerHTML = html;
  }

  function setText(selector, value) {
    const node = $(selector);
    if (node) node.textContent = String(value ?? '—');
  }

  /* ---------- render: host list ---------- */

  function hostRow(host) {
    const h = normalizeHost(host);
    const dead = !h.bandwidth;

    const row = el('div', `host-row${dead ? ' dead' : ''}`);
    row.tabIndex = 0;
    row.setAttribute('role', 'button');

    const dot = el('i', `host-dot${dead ? ' red' : ''}`);
    dot.setAttribute('aria-hidden', 'true');

    const info = el('div', 'host-info');
    info.append(
      el('div', 'host-ip', h.label || h.id || 'Unknown server'),
      el('div', 'host-provider', h.provider || h.id || '—')
    );

    const meta = el('div', 'host-meta');

    if (h.capacity != null && h.capacity !== '') {
      meta.append(el('span', 'tag', `${nf(h.capacity, 2)} gbps`));
    }

    const speed = el('div', `host-speed${dead ? ' dead' : ''}`);
    const bw = bwParts(h.bandwidth);
    speed.append(
      document.createTextNode(bw.num + ' '),
      el('small', null, bw.unit)
    );
    meta.append(speed);

    row.append(dot, info, meta);

    const open = () => openDetail(h);

    row.addEventListener('click', open);
    row.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });

    return row;
  }

  function chevronEl() {
    const chev = document.createElementNS(
      'http://www.w3.org/2000/svg', 'svg');
    chev.setAttribute('class', 'chev');
    chev.setAttribute('viewBox', '0 0 24 24');
    chev.setAttribute('fill', 'none');
    chev.setAttribute('stroke', 'currentColor');
    chev.setAttribute('stroke-width', '2.4');
    chev.setAttribute('stroke-linecap', 'round');
    chev.setAttribute('stroke-linejoin', 'round');
    chev.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(
      'http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M6 9l6 6 6-6');
    chev.append(path);
    return chev;
  }

  function renderHosts(hosts) {
    const root = $('#hostGroups');
    if (!root) return;

    const groups = {};

    asArray(hosts).forEach((host, i) => {
      const h = normalizeHost(host, i);
      const g = categoryGroup(h.category);
      (groups[g] ||= []).push(h);
    });

    const preferred = ['Massive', 'Non Protected', 'Protected'];
    const keys = [
      ...preferred.filter(k => groups[k]?.length),
      ...Object.keys(groups).filter(k => !preferred.includes(k))
    ];

    root.replaceChildren();

    if (!keys.length) {
      root.append(
        el('div', 'loading-card',
          'No host records match the current filter.')
      );
      return;
    }

    keys.forEach(name => {
      const items = groups[name]
        .slice()
        .sort((a, b) => num(b.bandwidth) - num(a.bandwidth));

      const section = el('section', 'host-group');
      const key = name.toLowerCase();
      const isOpen = state.groupsOpen[key] ?? true;

      if (!isOpen) section.classList.add('collapsed');

      const head = el('div', 'group-head');
      head.setAttribute('role', 'button');
      head.tabIndex = 0;
      head.setAttribute('aria-expanded', String(isOpen));

      const chev = chevronEl();

      head.append(
        chev,
        el('span', 'group-title', name),
        el('span', 'count', String(items.length))
      );

      const toggle = () => {
        const now = !section.classList.contains('collapsed');
        section.classList.toggle('collapsed', now);
        head.setAttribute('aria-expanded', String(!now));
        state.groupsOpen[key] = !now;
      };

      head.addEventListener('click', toggle);
      head.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
      });

      const list = el('div', 'host-list');
      items.forEach(host => list.append(hostRow(host)));

      section.append(head, list);
      root.append(section);
    });
  }

  /* ---------- render: Layer 7 ---------- */

  function renderL7(rows) {
    const root = $('#l7Groups');
    if (!root) return;

    const safeRows = asArray(rows).map(normalizeL7);

    root.replaceChildren();

    if (!safeRows.length) {
      root.append(el('div', 'loading-card', 'No Layer 7 records found in source data.'));
      return;
    }

    const groups = {};
    safeRows.forEach(r => {
      const g = categoryGroup(r.category);
      (groups[g] ||= []).push(r);
    });

    Object.entries(groups)
      .sort((a, b) => b[1].length - a[1].length)
      .forEach(([name, items]) => {
        items = items
          .slice()
          .sort((a, b) => num(b.rqps) - num(a.rqps));

        const card = el('section', 'l7-card');
        const key = name.toLowerCase();
        const isOpen = state.groupsOpen[key] ?? true;

        if (!isOpen) card.classList.add('collapsed');

        const head = el('div', 'group-head l7-head');
        head.setAttribute('role', 'button');
        head.tabIndex = 0;
        head.setAttribute('aria-expanded', String(isOpen));

        head.append(
          chevronEl(),
          el('span', 'group-title', `${name} · Layer 7`),
          el('span', 'count', String(items.length))
        );

        const toggle = () => {
          const now = !card.classList.contains('collapsed');
          card.classList.toggle('collapsed', now);
          head.setAttribute('aria-expanded', String(!now));
          state.groupsOpen[key] = !now;
        };

        head.addEventListener('click', toggle);
        head.addEventListener('keydown', e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggle();
          }
        });

        const list = el('div', 'l7-list');

        items
          .forEach(item => {
            const row = el('div', `l7-row${!num(item.rqps) ? ' dead' : ''}`);
            row.tabIndex = 0;
            row.setAttribute('role', 'button');
            row.setAttribute(
              'aria-label', `Detail Layer 7: ${item.name || 'source'}`);

            row.append(el('i',
              `host-dot${!num(item.rqps) ? ' red' : ''}`));

            const info = el('div', 'host-info');
            info.append(
              el('div', 'host-ip', item.name || 'Unknown source'),
              el('div', 'host-provider',
                item.provider || item.category || 'Layer 7 source')
            );
            row.append(info);

            row.append(el('b', 'l7-rqps', `${fmtL7(num(item.rqps))} req/s`));

            const open = () => openL7Detail(item);

            row.addEventListener('click', open);
            row.addEventListener('keydown', e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                open();
              }
            });

            list.append(row);
          });

        card.append(head, list);
        root.append(card);
      });
  }

  /* ---------- render: leaderboard ---------- */

  function renderLeaderboard(hosts) {
    const root = $('#leaderboardRows');
    if (!root) return;

    const sorted = asArray(hosts)
      .map((h, i) => normalizeHost(h, i))
      .sort((a, b) => num(b.bandwidth) - num(a.bandwidth))
      .slice(0, 8);

    root.replaceChildren();

    if (!sorted.length) {
      root.append(el('p', 'muted', 'No leaderboard data.'));
      return;
    }

    const max = Math.max(...sorted.map(h => num(h.bandwidth)), 1);

    sorted.forEach((h, i) => {
      const row = el('div', 'leader-row');

      row.append(el('span', `rank rank-${i + 1}`, String(i + 1).padStart(2, '0')));

      const info = el('div', 'host-info');
      info.append(
        el('div', 'host-ip', h.label || h.id),
        el('div', 'host-provider', h.provider || '—')
      );
      row.append(info);

      const value = el('div', 'leader-value');
      value.append(el('b', null, fmtBw(h.bandwidth)));

      const bar = el('div', 'leader-bar');
      const fill = el('i');
      fill.style.width = `${Math.max(4, num(h.bandwidth) / max * 100)}%`;
      bar.append(fill);
      value.append(bar);

      row.append(value);
      root.append(row);
    });
  }

  /* ---------- render: preview overview ---------- */

  function renderTopPreview(hosts) {
    const root = $('#topPreview');
    if (!root) return;

    const sorted = asArray(hosts)
      .map((h, i) => normalizeHost(h, i))
      .sort((a, b) => num(b.bandwidth) - num(a.bandwidth))
      .slice(0, 5);

    root.replaceChildren();

    if (!sorted.length) {
      root.append(el('p', 'muted', 'No leaderboard data.'));
      return;
    }

    const max = Math.max(...sorted.map(h => num(h.bandwidth)), 1);

    sorted.forEach((h, i) => {
      const link = el('a', 'leader-row preview-link');
      link.href = `detail.html?id=${encodeURIComponent(h.id)}`;

      link.append(
        el('span', `rank rank-${i + 1}`, String(i + 1).padStart(2, '0'))
      );

      const info = el('div', 'host-info');
      info.append(
        el('div', 'host-ip', h.label || h.id),
        el('div', 'host-provider', h.provider || h.id || '—')
      );
      link.append(info);

      const value = el('div', 'leader-value');
      value.append(el('b', null, fmtBw(h.bandwidth)));

      const bar = el('div', 'leader-bar');
      const fill = el('i');
      fill.style.width = `${Math.max(4, num(h.bandwidth) / max * 100)}%`;
      bar.append(fill);
      value.append(bar);

      link.append(value);
      root.append(link);
    });
  }

  function renderL7Preview(rows) {
    const root = $('#l7Preview');
    if (!root) return;

    const sorted = asArray(rows)
      .map((r, i) => normalizeL7(r, i))
      .sort((a, b) => num(b.rqps) - num(a.rqps))
      .slice(0, 5);

    root.replaceChildren();

    if (!sorted.length) {
      root.append(el('p', 'muted', 'No Layer 7 records found.'));
      return;
    }

    sorted.forEach(r => {
      const dead = !num(r.rqps);

      const link = el('a', `l7-row preview-link${dead ? ' dead' : ''}`);
      link.href =
        `detail.html?type=l7&id=${encodeURIComponent(r.host || r.name)}`;

      link.append(el('i', `host-dot${dead ? ' red' : ''}`));

      const info = el('div', 'host-info');
      info.append(
        el('div', 'host-ip', r.name || 'Unknown source'),
        el('div', 'host-provider', r.provider || r.category || 'Layer 7 source')
      );
      link.append(info);

      link.append(el('b', 'l7-rqps', `${fmtL7(num(r.rqps))} req/s`));
      root.append(link);
    });
  }

  /* ---------- modal detail ---------- */

  function buildMetricGrid(pairs) {
    const grid = el('div', 'metric-grid');

    pairs.forEach(([label, value]) => {
      const box = el('div', 'metric-box');
      box.append(el('small', null, label));

      const strong = el('strong');
      strong.innerHTML = value;
      box.append(strong);
      grid.append(box);
    });

    return grid;
  }

  function destroyModalChart() {
    if (state.modalChart) {
      try { state.modalChart.destroy(); } catch { /* already gone */ }
      state.modalChart = null;
    }
  }

  function openDetail(host) {
    if (!host || typeof host !== 'object') return;

    const h = normalizeHost(host);
    const modal = $('#detailModal');
    const root = $('#detailContent');
    if (!modal || !root) return;

    state.modal = { kind: 'l4', key: String(h.id), last: h };

    destroyModalChart();
    root.replaceChildren();

    root.append(
      el('h2', 'detail-title', h.label || h.id || 'Unknown server'),
      el('div', 'detail-sub',
        [h.provider || h.id, h.category].filter(Boolean).join(' · '))
    );

    root.append(buildMetricGrid([
      ['INBOUND', bwHtml(h.bandwidth)],
      ['PACKETS/S', ppsHtml(num(h.pps))],
      ['CPU', h.cpu == null ? '—' : `${nf(h.cpu, 1)}<em>%</em>`],
      ['CPU CORES', h.cpu_cores == null ? '—' : nf(h.cpu_cores, 0)],
      ['RAM USED', h.mem_used == null ? '—' : `${nf(h.mem_used)} <em>GB</em>`],
      ['RAM TOTAL', h.mem_total == null ? '—' : `${nf(h.mem_total)} <em>GB</em>`],
      ['TCP ESTABLISHED', h.tcp_established == null ? '—' : nfCompact(num(h.tcp_established))],
      ['CAPACITY', h.capacity == null ? '—' : `${nf(h.capacity, 2)} <em>gbps</em>`],
      ['STATUS', h.stale
        ? '<span class="st-off">OFFLINE</span>'
        : '<span class="st-on">ONLINE</span>']
    ]));

    const actions = el('div', 'modal-actions');

    const openBtn = el('a', 'small-btn', 'Open full detail →');
    openBtn.href = `detail.html?id=${encodeURIComponent(h.id)}`;
    actions.append(openBtn);

    const copyBtn = el('button', 'ghost-btn', `Copy IP · ${h.id}`);
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', async () => {
      const ok = await copyText(h.id);
      copyBtn.textContent = ok ? 'Copied ✓' : `Copy IP · ${h.id}`;
      if (ok) setTimeout(() => {
        copyBtn.textContent = `Copy IP · ${h.id}`;
      }, 1600);
    });
    actions.append(copyBtn);

    root.append(actions);
    root.append(
      el('p', 'muted modal-note',
        'Values are shown only when provided by the source JSON.')
    );

    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    document.body.classList.add('no-scroll');
  }

  function openL7Detail(item) {
    if (!item || typeof item !== 'object') return;

    const r = normalizeL7(item);
    const modal = $('#detailModal');
    const root = $('#detailContent');
    if (!modal || !root) return;

    state.modal = { kind: 'l7', key: String(r.host || r.name), last: r };

    destroyModalChart();
    root.replaceChildren();

    root.append(
      el('h2', 'detail-title', r.name || 'Layer 7 source'),
      el('div', 'detail-sub',
        [r.host, `${r.category} · Layer 7`].filter(Boolean).join(' · '))
    );

    const online = !!num(r.rqps);

    root.append(buildMetricGrid([
      ['REQ/S', fmtL7(num(r.rqps))],
      ['ACTIVE CONNS', r.active == null ? '—' : fmtL7(num(r.active))],
      ['TOTAL REQUESTS', r.total == null ? '—' : fmtL7(num(r.total))],
      ['STATUS', online
        ? '<span class="st-on">ONLINE</span>'
        : '<span class="st-off">OFFLINE</span>']
    ]));

    const series = r.series
      .map(s => ({ t: Number(s[0]), v: Number(s[1]) }))
      .slice(-90);

    if (series.length > 1 && window.Chart) {
      const wrap = el('div', 'modal-chart-wrap');
      const canvas = document.createElement('canvas');
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `Grafik req/s ${r.name}`);
      wrap.append(canvas);
      root.append(wrap);

      state.modalChart = new Chart(canvas, {
        type: 'line',
        data: {
          labels: series.map(p =>
            new Date(p.t * 1000).toLocaleTimeString([], {
              hour: '2-digit', minute: '2-digit', second: '2-digit'
            })),
          datasets: [{
            label: 'req/s',
            data: series.map(p => Number(p.v.toFixed(2))),
            borderColor: '#f4589b',
            backgroundColor: 'rgba(244,88,155,.10)',
            fill: true,
            tension: .38,
            pointRadius: 0,
            borderWidth: 2
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          interaction: { intersect: false, mode: 'index' },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: '#1c1730',
              borderColor: '#3b3155',
              borderWidth: 1,
              titleColor: '#e9e2f6',
              bodyColor: '#b6adc9',
              padding: 10
            }
          },
          scales: {
            x: {
              ticks: {
                color: '#7e7692',
                maxTicksLimit: 4,
                maxRotation: 0,
                font: { size: 10 }
              },
              grid: { color: 'rgba(255,255,255,.04)' }
            },
            y: {
              beginAtZero: true,
              ticks: {
                color: '#7e7692',
                callback: v => fmtL7(v),
                font: { size: 10 }
              },
              grid: { color: 'rgba(255,255,255,.06)' }
            }
          }
        }
      });
    }

    const actions = el('div', 'modal-actions');

    const openBtn = el('a', 'small-btn', 'Open full detail →');
    openBtn.href =
      `detail.html?type=l7&id=${encodeURIComponent(r.host || r.name)}`;
    actions.append(openBtn);

    const copyBtn = el('button', 'ghost-btn', 'Copy host');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', async () => {
      const ok = await copyText(r.host || r.name);
      copyBtn.textContent = ok ? 'Copied ✓' : 'Copy host';
      if (ok) setTimeout(() => {
        copyBtn.textContent = 'Copy host';
      }, 1600);
    });
    actions.append(copyBtn);

    root.append(actions);
    root.append(
      el('p', 'muted modal-note',
        'Values are shown only when provided by the source JSON.')
    );

    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    document.body.classList.add('no-scroll');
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

  /* Modal yang terbuka ikut di-refresh tiap detik. Bila node
     hilang dari data sumber (offline), modal menampilkan status
     OFFLINE alih-alih membekukan data terakhir. */
  function refreshModal() {
    if (!state.modal) return;
    const modal = $('#detailModal');
    if (!modal || !modal.classList.contains('open')) return;

    if (state.modal.kind === 'l7') {
      const fresh = state.l7.find(r =>
        String(r.host) === state.modal.key ||
        String(r.name) === state.modal.key);
      if (fresh) openL7Detail(fresh);
      else renderOfflineModal();
      return;
    }

    const fresh = state.hosts.find(h =>
      String(h.id) === state.modal.key);
    if (fresh) openDetail(fresh);
    else renderOfflineModal();
  }

  function renderOfflineModal() {
    const m = state.modal;
    const last = m?.last;
    if (!last) return;

    destroyModalChart();
    const root = $('#detailContent');
    if (!root) return;
    root.replaceChildren();

    if (m.kind === 'l7') {
      root.append(
        el('h2', 'detail-title', last.name || 'Layer 7 source'),
        el('div', 'detail-sub',
          [last.host, `${last.category} · Layer 7`]
            .filter(Boolean).join(' · ')),
        buildMetricGrid([
          ['REQ/S', '0'],
          ['ACTIVE CONNS', '—'],
          ['TOTAL REQUESTS', '—'],
          ['STATUS', '<span class="st-off">OFFLINE</span>']
        ]),
        el('p', 'muted modal-note',
          'Node sedang offline — tidak ada di data sumber. Menunggu node kembali online…')
      );
      return;
    }

    root.append(
      el('h2', 'detail-title', last.label || last.id || 'Unknown server'),
      el('div', 'detail-sub',
        [last.provider || last.id, last.category]
          .filter(Boolean).join(' · ')),
      buildMetricGrid([
        ['INBOUND', '0 <em>kbps</em>'],
        ['PACKETS/S', '0 <em>pps</em>'],
        ['CPU', '—'],
        ['CPU CORES', '—'],
        ['RAM USED', '—'],
        ['RAM TOTAL', '—'],
        ['TCP ESTABLISHED', '—'],
        ['CAPACITY', '—'],
        ['STATUS', '<span class="st-off">OFFLINE</span>']
      ]),
      el('p', 'muted modal-note',
        'Node sedang offline — tidak ada di data sumber. Menunggu node kembali online…')
    );
  }

  function closeModal() {
    const modal = $('#detailModal');
    if (!modal) return;
    state.modal = null;
    destroyModalChart();
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('no-scroll');
  }

  /* ---------- traffic chart ---------- */

  function renderTrafficChart() {
    const canvas = $('#trafficChart');
    if (!canvas || !window.Chart) return;

    const points = new Map();

    state.hosts.forEach(host => {
      asArray(host.series).forEach(sample => {
        if (!Array.isArray(sample) || sample.length < 3) return;

        const ts = Number(sample[0]);
        if (!Number.isFinite(ts)) return;

        const key = Math.round(ts);
        const cur = points.get(key) || { in: 0, out: 0 };

        cur.in += Number.isFinite(Number(sample[1])) ? Number(sample[1]) : 0;
        cur.out += Number.isFinite(Number(sample[2])) ? Number(sample[2]) : 0;
        points.set(key, cur);
      });
    });

    const samples = [...points.entries()]
      .sort((a, b) => a[0] - b[0])
      .slice(-60);

    const labels = samples.map(([ts]) =>
      new Date(ts * 1000).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
    );

    const incoming = samples.map(([, v]) => Number(v.in.toFixed(2)));
    const outgoing = samples.map(([, v]) => Number(v.out.toFixed(2)));

    setBwHead('#chartInbound', incoming.length ? incoming.at(-1) : null);
    setBwHead('#chartOutbound', outgoing.length ? outgoing.at(-1) : null);
    setText(
      '#chartSample',
      labels.length ? labels.at(-1) : 'No history'
    );

    const config = {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: 'Inbound',
            data: incoming,
            borderColor: '#a78bfa',
            backgroundColor: 'rgba(167,139,250,.14)',
            fill: true,
            tension: .38,
            pointRadius: 0,
            borderWidth: 2
          },
          {
            label: 'Outbound',
            data: outgoing,
            borderColor: '#f4589b',
            backgroundColor: 'rgba(244,88,155,.06)',
            fill: true,
            tension: .38,
            pointRadius: 0,
            borderWidth: 2
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { intersect: false, mode: 'index' },
        plugins: {
          legend: {
            labels: {
              color: '#b6adc9',
              usePointStyle: true,
              pointStyle: 'circle',
              boxWidth: 7,
              font: { size: 11 }
            }
          },
          tooltip: {
            backgroundColor: '#1c1730',
            borderColor: '#3b3155',
            borderWidth: 1,
            titleColor: '#e9e2f6',
            bodyColor: '#b6adc9',
            padding: 10,
            displayColors: true,
            usePointStyle: true
          }
        },
        scales: {
          x: {
            ticks: {
              color: '#7e7692',
              maxTicksLimit: 6,
              maxRotation: 0,
              font: { size: 10 }
            },
            grid: { color: 'rgba(255,255,255,.04)' }
          },
          y: {
            beginAtZero: true,
            ticks: {
              color: '#7e7692',
              callback: v => fmtBw(v),
              font: { size: 10 }
            },
            grid: { color: 'rgba(255,255,255,.06)' }
          }
        }
      }
    };

    if (!state.chart) {
      state.chart = new Chart(canvas, config);
    } else {
      state.chart.data.labels = labels;
      state.chart.data.datasets[0].data = incoming;
      state.chart.data.datasets[1].data = outgoing;
      state.chart.update('none');
    }
  }

  /* ---------- status ---------- */

  function setStatus(kind, text) {
    const pulse = $('#statusPulse');
    setText('#statusText', text);
    if (pulse) {
      pulse.classList.remove('warn', 'err');
      if (kind === 'stale') pulse.classList.add('warn');
      if (kind === 'error') pulse.classList.add('err');
    }
  }

  /* ---------- load ---------- */

  async function load() {
    if (state.loading) return;
    state.loading = true;

    try {
      const response = await fetch(
        `/api/data?_=${Date.now()}`,
        {
          cache: 'no-store',
          headers: { Accept: 'application/json' }
        }
      );

      const body = await response.text();
      let data;

      try {
        data = JSON.parse(body);
      } catch {
        throw new Error(`API returned invalid JSON. HTTP ${response.status}.`);
      }

      if (!response.ok || !data || data.ok !== true) {
        throw new Error(data?.error || `API error HTTP ${response.status}`);
      }

      state.hosts = asArray(data.hosts)
        .filter(h => h && typeof h === 'object')
        .map((h, i) => normalizeHost(h, i));

      state.l7 = asArray(data.l7)
        .filter(r => r && typeof r === 'object')
        .map((r, i) => normalizeL7(r, i));

      /* "Jam hidup" payload = timestamp sample termutakhir di seluruh
         data. Node yang tertinggal > STALE_AFTER detik dari jam itu
         sudah tidak melapor: metrik live-nya dinolkan supaya tidak
         tampil sebagai data beku yang seolah masih online. */
      state.refTs = Math.max(
        state.hosts.reduce((m, h) => Math.max(m, lastSampleTs(h.series)), 0),
        state.l7.reduce((m, r) => Math.max(m, lastSampleTs(r.series)), 0)
      );

      const reporting = ts => ts > 0 && state.refTs - ts <= STALE_AFTER;

      state.hosts = state.hosts.map(h => reporting(lastSampleTs(h.series))
        ? h
        : {
            ...h,
            bandwidth: 0,
            pps: 0,
            cpu: null,
            cpu_cores: null,
            mem_used: null,
            mem_total: null,
            tcp_established: null,
            stale: true
          });

      state.l7 = state.l7.map(r => reporting(lastSampleTs(r.series))
        ? r
        : { ...r, rqps: 0, stale: true });

      setText('#totalHosts', state.hosts.length);
      setText('#totalL7', state.l7.length);
      setText('#hostCount', state.hosts.length);
      setText('#l7Count', state.l7.length);
      setText('#sideHosts', state.hosts.length);
      setText('#sideL7', state.l7.length);

      const totalIn = state.hosts.reduce((s, h) => s + num(h.bandwidth), 0);
      setHtml('#totalInbound', bwHtml(totalIn));

      const update = data.updated_at ? new Date(data.updated_at) : new Date();
      const timeStr = Number.isNaN(update.getTime())
        ? '—'
        : update.toLocaleTimeString();

      setText('#lastUpdate', timeStr);
      setText('#statusClock', timeStr);
      setStatus(data.stale ? 'stale' : 'ok', data.stale ? 'Cached data' : 'Live · updating');

      renderTrafficChart();
      renderHosts(state.hosts);
      renderL7(state.l7);
      renderLeaderboard(state.hosts);
      renderTopPreview(state.hosts);
      renderL7Preview(state.l7);
      refreshModal();

      state.loaded = true;

    } catch (error) {
      console.error('[Sonic DSTAT]', error);

      setStatus('error', 'Source unavailable');

      if (!state.loaded) {
        const root = $('#hostGroups');
        if (root) {
          const card = el('div', 'error-card');
          card.append(
            el('b', null, 'Unable to load source data'),
            document.createTextNode(
              String(error.message || 'Please try again.')
            )
          );
          const retry = el('button', 'small-btn', 'Retry now');
          retry.type = 'button';
          retry.dataset.retry = '1';
          card.append(retry);
          root.replaceChildren(card);
        }

        ['#topPreview', '#l7Preview'].forEach(sel => {
          const node = $(sel);
          if (node) {
            node.replaceChildren(
              el('p', 'muted', 'Unable to load source data.')
            );
          }
        });
      }
    } finally {
      state.loading = false;
    }
  }

  /* ---------- events ---------- */

  document.addEventListener('click', e => {
    if (e.target?.closest('[data-close]')) closeModal();
    if (e.target?.closest('[data-retry]')) load();
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeModal();
  });

  /* Refresh loop — pause saat tab tersembunyi supaya hemat
     baterai dan data di perangkat mobile. */
  let timer = null;

  const stop = () => {
    if (timer) { clearInterval(timer); timer = null; }
  };

  const start = () => {
    stop();
    load();
    timer = setInterval(load, 1000);
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else start();
  });

  start();

})();
