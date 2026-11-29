/* SONIC DSTAT — nav.js v10
   Tombol hamburger + drawer navigasi, dipasang otomatis di
   setiap halaman (overview, servers, layer7, leaderboard, detail). */
(() => {
  'use strict';

  const topbar = document.querySelector('.topbar');
  if (!topbar) return;

  const pages = [
    ['Overview', 'index.html'],
    ['Layer 4', 'servers.html'],
    ['Layer 7', 'layer7.html'],
    ['Leaderboard', 'leaderboard.html']
  ];

  /* Tombol hamburger (3 garis → X saat terbuka). */
  const btn = document.createElement('button');
  btn.className = 'menu-btn';
  btn.type = 'button';
  btn.setAttribute('aria-label', 'Buka menu navigasi');
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-controls', 'navDrawer');
  for (let i = 0; i < 3; i++) btn.append(document.createElement('span'));
  topbar.append(btn);

  /* Overlay + drawer. */
  const overlay = document.createElement('div');
  overlay.className = 'nav-overlay';

  const drawer = document.createElement('nav');
  drawer.className = 'nav-drawer';
  drawer.id = 'navDrawer';
  drawer.setAttribute('aria-label', 'Menu navigasi');
  drawer.innerHTML = `
    <div class="drawer-head">
      <span class="drawer-brand">SONIC<span class="purple">.DSTAT</span></span>
      <button class="drawer-close" type="button" aria-label="Tutup menu">×</button>
    </div>
    <div class="drawer-links">
      ${pages.map(([name, path]) =>
        `<a class="drawer-link" href="${path}" data-path="${path}">
          <i class="dot" aria-hidden="true"></i>${name}
        </a>`).join('')}
    </div>
    <div class="drawer-foot">
      <span>SONIC DSTAT · LIVE NETWORK STATS</span>
    </div>
  `;

  document.body.append(overlay, drawer);

  /* Tandai halaman aktif berdasarkan path. */
  const current =
    location.pathname.split('/').pop().toLowerCase() || 'index.html';

  drawer.querySelectorAll('.drawer-link').forEach(link => {
    if ((link.dataset.path || '').toLowerCase() === current) {
      link.classList.add('active');
      link.setAttribute('aria-current', 'page');
    }
  });

  const openDrawer = () => {
    drawer.classList.add('open');
    overlay.classList.add('open');
    btn.classList.add('open');
    btn.setAttribute('aria-expanded', 'true');
    document.body.classList.add('no-scroll');
    drawer.querySelector('.drawer-close')?.focus();
  };

  const closeDrawer = () => {
    drawer.classList.remove('open');
    overlay.classList.remove('open');
    btn.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('no-scroll');
    if (document.activeElement === drawer) btn.focus();
  };

  const isOpen = () => drawer.classList.contains('open');

  btn.addEventListener('click', () => {
    isOpen() ? closeDrawer() : openDrawer();
  });

  overlay.addEventListener('click', closeDrawer);

  drawer.addEventListener('click', e => {
    if (e.target?.closest('[data-nav-close], .drawer-close, .drawer-link')) {
      closeDrawer();
    }
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && isOpen()) closeDrawer();
  });

  window.addEventListener('pagehide', () => {
    if (isOpen()) document.body.classList.remove('no-scroll');
  });
})();
