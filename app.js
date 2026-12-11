(function () {
  'use strict';

  /* ---------- Project icons (24×24, stroke) ----------
     Use one of these names in projects.json "icon".
     Unknown or missing icons fall back to the project's first letter. */
  var ICONS = {
    weather: '<path d="M12 2v2M4.9 4.9l1.4 1.4M20 12h2M19.1 4.9l-1.4 1.4"/><path d="M15.9 12.6a4 4 0 0 0-5.9-4.1"/><path d="M13 22H7a5 5 0 1 1 4.9-6H13a3 3 0 0 1 0 6Z"/>',
    mountain: '<path d="m8 3 4 8 5-5 5 15H2L8 3z"/>',
    ball: '<circle cx="12" cy="12" r="9"/><path d="M12 8.2l3.2 2.3-1.2 3.8h-4l-1.2-3.8z"/><path d="M12 3v5.2M15.2 10.5l5-1.6M14 14.3l3 4.2M10 14.3l-3 4.2M8.8 10.5l-5-1.6"/>',
    translate: '<path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/>',
    teleport: '<path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/>',
    pdf: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8M16 17H8M10 9H8"/>',
    record: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5" fill="currentColor"/>',
    compress: '<path d="m15 15 6 6M15 15v4.8M15 15h4.8"/><path d="M9 19.8V15m0 0H4.2M9 15l-6 6"/><path d="M15 4.2V9m0 0h4.8M15 9l6-6"/><path d="M9 4.2V9m0 0H4.2M9 9 3 3"/>',
    code: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
    regex: '<path d="M17 3v10"/><path d="m12.67 5.5 8.66 5"/><path d="m12.67 10.5 8.66-5"/><rect x="3" y="15" width="6" height="6" rx="2"/>',
    contrast: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor"/>',
    path: '<path d="M15.7 21.3a1 1 0 0 1-1.4 0l-1.6-1.6a1 1 0 0 1 0-1.4l5.6-5.6a1 1 0 0 1 1.4 0l1.6 1.6a1 1 0 0 1 0 1.4z"/><path d="m18 13-1.4-6.9a1 1 0 0 0-.7-.8L3.2 2a1 1 0 0 0-1.2 1.2l3.3 12.7a1 1 0 0 0 .8.7L13 18"/><path d="m2.3 2.3 7.3 7.3"/><circle cx="11" cy="11" r="2"/>',
    glass: '<path d="M12.8 2.2a2 2 0 0 0-1.7 0L2.6 6.1a1 1 0 0 0 0 1.8l8.6 3.9a2 2 0 0 0 1.7 0l8.6-3.9a1 1 0 0 0 0-1.8Z"/><path d="m22 17.6-9.2 4.2a2 2 0 0 1-1.7 0L2 17.6"/><path d="m22 12.6-9.2 4.2a2 2 0 0 1-1.7 0L2 12.6"/>',
    ratio: '<rect x="6" y="2" width="12" height="20" rx="2"/><rect x="2" y="6" width="20" height="12" rx="2"/>',
    forge: '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="M12 7.25 13.4 10.6 16.75 12 13.4 13.4 12 16.75 10.6 13.4 7.25 12 10.6 10.6Z"/>',
    colors: '<circle cx="9" cy="9" r="6.5"/><circle cx="15" cy="15" r="6.5"/>',
    timezone: '<path d="M21 12a9 9 0 1 0-9 9"/><path d="M3.6 9h16.8M3.6 15H11"/><path d="M12 3a15 15 0 0 0 0 18M12 3a15 15 0 0 1 4 8"/><circle cx="18" cy="18" r="4"/><path d="M18 16.5V18l1 1"/>',
    wod: '<path d="M10 2h4"/><path d="M12 2v3"/><circle cx="12" cy="14" r="8"/><path d="m18.5 7.5 1.5-1.5"/><path d="M13 10l-3 4h4l-3 4"/>',
    diff: '<rect x="3" y="3" width="8" height="18" rx="2"/><rect x="13" y="3" width="8" height="18" rx="2"/><path d="M5.5 8h3M15.5 8h3M17 6.5v3M5.5 13h3M15.5 13h3M5.5 17h2M15.5 17h3"/>',
    subs: '<rect x="3" y="4" width="18" height="17" rx="2.5"/><path d="M3 9h18M8 2v4M16 2v4"/><path d="M15.5 15a3.5 3.5 0 1 1-3.5-3.5"/><path d="m10.5 10 1.5 1.5-1.5 1.5"/>',
    trip: '<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/><path d="m8.5 13.5 2.5 2.5 4.5-5"/>',
    car: '<path d="M5 11l1.6-4.3A2 2 0 0 1 8.5 5.5h7a2 2 0 0 1 1.9 1.2L19 11"/><rect x="3" y="11" width="18" height="6" rx="2"/><path d="M6 17v2M18 17v2M7 14h.01M17 14h.01"/>',
    fuel: '<path d="M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16"/><path d="M2.5 21h13"/><path d="M7 7h4v3.5H7z"/><path d="M14 12h2a1.5 1.5 0 0 1 1.5 1.5v3a1.5 1.5 0 0 0 3 0V9l-3-3.5"/>',
    scale: '<path d="M7 8h10l3.2 11.2A1.5 1.5 0 0 1 18.8 21H5.2a1.5 1.5 0 0 1-1.4-1.8Z"/><circle cx="12" cy="5" r="2.5"/><path d="m13.5 12-3 6"/>',
    receipt: '<path d="M6.5 2h11A1.5 1.5 0 0 1 19 3.5V22l-3-2-2 2-2-2-2 2-2-2-3 2V3.5A1.5 1.5 0 0 1 6.5 2z"/><path d="m9 10 2 2 4-4"/><path d="M9 16h6"/>',
    energy: '<circle cx="12" cy="12" r="9.5"/><path d="m13 6.5-4 6h5l-3.5 5.5"/>',
    salary: '<rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M16 9.2a3.6 3.6 0 1 0 0 5.6"/><path d="M8.5 11h5M8.5 13h5"/>',
    mortgage: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9"/><path d="m9.5 17 5-5"/><circle cx="9.7" cy="12.2" r=".6"/><circle cx="14.3" cy="16.8" r=".6"/>',
    cards: '<rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M6 9v6M9 9v6M11.5 9v6M15 9v6M18 9v6"/>',
    homecheck: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9v11h14V9"/><path d="m9 14 2 2 4-4"/>',
    recipe: '<path d="M5 4h11l-1.2 15.2a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8Z"/><path d="M15.7 7h1.8a2.5 2.5 0 0 1 0 5h-2.2"/><path d="M8 9h3M8 13h3M8 17h3"/>',
    scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/><rect x="7.5" y="6.5" width="9" height="11" rx="1"/><path d="M10 10h4M10 13h4"/>',
    holidays: '<rect x="3" y="4.5" width="18" height="16.5" rx="2.5"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/><circle cx="12" cy="15" r="2"/><path d="M12 11.5v.5M12 18v.5M8.5 15h.5M15 15h.5"/>',
    paw: '<path d="M12 12c-3 0-5.5 2.6-5.5 5 0 1.7 1.3 2.8 3 2.8 1 0 1.6-.5 2.5-.5s1.5.5 2.5.5c1.7 0 3-1.1 3-2.8 0-2.4-2.5-5-5.5-5z"/><circle cx="5.5" cy="10" r="1.8"/><circle cx="9.5" cy="5.8" r="1.8"/><circle cx="14.5" cy="5.8" r="1.8"/><circle cx="18.5" cy="10" r="1.8"/>',
    book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/><path d="M9 2v7.5l2.5-1.6L14 9.5V2"/>',
    watch: '<rect x="2" y="4" width="20" height="14" rx="2.5"/><path d="M8 21.5h8"/><path d="M10 8.2v5.6l4.8-2.8z"/>',
    tool: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>'
  };

  var ARROW = '<svg class="go" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9"/></svg>';
  var GH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/></svg>';
  var STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8l2.8 5.8 6.4.9-4.6 4.5 1.1 6.3L12 17.3l-5.7 3 1.1-6.3-4.6-4.5 6.4-.9z"/></svg>';

  var DAY = 864e5;
  var NEW_DAYS = 30;       // "New" badge: repo created (or "added") in the last 30 days
  var UPDATED_DAYS = 14;   // "Updated" badge: repo pushed in the last 14 days
  var STALE_DAYS = 3;      // status older than this is treated as unknown
  var RECENT_SHOWN = 4;

  var main = document.getElementById('main');
  var chipsEl = document.getElementById('chips');
  var q = document.getElementById('q');
  var subtitle = document.getElementById('subtitle');

  var projects = [];
  var byHref = {};
  var categories = [];
  var active = 'All';
  var status = null; // contents of status.json, written by the daily GitHub job

  /* ---------- Saved per device ---------- */
  function load(key) {
    try {
      var v = JSON.parse(localStorage.getItem(key));
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }
  function save(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }
  var favs = load('favs');
  var recent = load('recent');

  /* ---------- Helpers ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function safeUrl(u) {
    try {
      var url = new URL(u, location.href);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    } catch (e) { return null; }
  }

  function hostLabel(u) {
    var h = new URL(u).hostname;
    if (h.endsWith('github.io')) return 'GitHub Pages';
    if (h.endsWith('vercel.app')) return 'Vercel';
    if (h.endsWith('netlify.app')) return 'Netlify';
    return h.replace(/^www\./, '');
  }

  function safeColor(c) {
    return /^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '#0f766e';
  }

  function daysAgo(iso) {
    var t = Date.parse(iso);
    return isNaN(t) ? Infinity : (Date.now() - t) / DAY;
  }

  function fmtDate(iso) {
    try {
      return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    } catch (e) { return iso; }
  }

  function relDays(iso) {
    var d = Math.floor(daysAgo(iso));
    return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago';
  }

  /* ---------- Status & freshness (from status.json) ---------- */
  function info(p) {
    return status && status.tools && status.tools[p.url] || null;
  }

  function statusOf(p) {
    var s = info(p);
    if (!s || typeof s.ok !== 'boolean' || daysAgo(status.checkedAt) > STALE_DAYS) return null;
    return s;
  }

  function freshness(p) {
    var s = info(p) || {};
    if (daysAgo(p.added) <= NEW_DAYS || daysAgo(s.createdAt) <= NEW_DAYS) return { cls: 'new', label: 'New' };
    if (daysAgo(s.pushedAt) <= UPDATED_DAYS) return { cls: 'updated', label: 'Updated', title: 'Updated ' + relDays(s.pushedAt) };
    return null;
  }

  /* ---------- Rendering ---------- */
  function tileHtml(p) {
    var svg = ICONS[p.icon];
    if (svg) return '<svg viewBox="0 0 24 24" aria-hidden="true">' + svg + '</svg>';
    return '<span class="mono" aria-hidden="true">' + esc((p.name || '?').trim().charAt(0).toUpperCase()) + '</span>';
  }

  function cardHtml(p) {
    var isFav = favs.indexOf(p.href) !== -1;
    var st = statusOf(p);
    var fresh = freshness(p);

    var dotCls = st ? (st.ok ? ' up' : ' down') : '';
    var dotTitle = st
      ? (st.ok ? 'Online' : 'Down' + (st.since ? ' since ' + fmtDate(st.since) : '')) + ' · checked ' + fmtDate(status.checkedAt)
      : '';
    var badge = '<span class="badge' + dotCls + '"' + (dotTitle ? ' title="' + esc(dotTitle) + '"' : '') + '>' +
      esc(hostLabel(p.href)) +
      (st ? '<span class="sr-only">, ' + (st.ok ? 'online' : 'down') + '</span>' : '') +
      '</span>' +
      (st && !st.ok ? '<span class="down-label">Down</span>' : '');

    var code = p.repo && !p.private && safeUrl(p.repo)
      ? '<a class="code-link" href="' + esc(safeUrl(p.repo)) + '" target="_blank" rel="noopener" aria-label="Source code for ' + esc(p.name) + '">' + GH + 'Code</a>'
      : '';

    var pill = fresh
      ? '<span class="pill ' + fresh.cls + '"' + (fresh.title ? ' title="' + esc(fresh.title) + '"' : '') + '>' + fresh.label + '</span>'
      : '';

    return (
      '<article class="card" style="--accent:' + safeColor(p.accent) + '">' +
        '<div class="tile">' + tileHtml(p) + '</div>' +
        '<div class="card-body">' +
          '<h3><a class="card-link" href="' + esc(p.href) + '" target="_blank" rel="noopener">' + esc(p.name) + ARROW + '</a>' + pill + '</h3>' +
          '<p>' + esc(p.description) + '</p>' +
          '<div class="meta">' + badge + code + '</div>' +
        '</div>' +
        '<button class="star" type="button" data-fav="' + esc(p.href) + '" aria-pressed="' + isFav + '" ' +
          'aria-label="' + (isFav ? 'Remove ' : 'Add ') + esc(p.name) + (isFav ? ' from' : ' to') + ' favorites" ' +
          'title="' + (isFav ? 'Remove from favorites' : 'Add to favorites') + '">' + STAR + '</button>' +
      '</article>'
    );
  }

  function sectionHtml(key, title, items, extra) {
    var id = 'g-' + key;
    return '<section class="group" data-sec="' + key + '" aria-labelledby="' + id + '">' +
      '<div class="group-head"><h2 id="' + id + '">' + esc(title) + '<span class="n">' + items.length + '</span></h2>' + (extra || '') + '</div>' +
      '<div class="grid">' + items.map(cardHtml).join('') + '</div></section>';
  }

  function slugify(s) {
    return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }

  function matches(p, term) {
    if (!term) return true;
    var hay = (p.name + ' ' + (p.description || '') + ' ' + p.category + ' ' + (p.keywords || '')).toLowerCase();
    return term.split(/\s+/).every(function (w) { return hay.indexOf(w) !== -1; });
  }

  function renderChips() {
    var term = q.value.trim().toLowerCase();
    var all = ['All'].concat(categories);
    chipsEl.innerHTML = all.map(function (c) {
      var n = projects.filter(function (p) { return (c === 'All' || p.category === c) && matches(p, term); }).length;
      return '<button type="button" class="chip" data-cat="' + esc(c) + '" aria-pressed="' + (c === active) + '">' +
        esc(c) + '<span class="n">' + n + '</span></button>';
    }).join('');
  }

  function render() {
    var term = q.value.trim().toLowerCase();
    var html = '';
    var total = 0;

    // Favorites and Recent only on the unfiltered view
    if (active === 'All' && !term) {
      var favItems = favs.map(function (h) { return byHref[h]; }).filter(Boolean);
      if (favItems.length) html += sectionHtml('favorites', 'Favorites', favItems);
      var recItems = recent
        .filter(function (h) { return favs.indexOf(h) === -1; })
        .map(function (h) { return byHref[h]; })
        .filter(Boolean)
        .slice(0, RECENT_SHOWN);
      if (recItems.length) {
        html += sectionHtml('recent', 'Recent', recItems, '<button type="button" class="text-btn" data-clear-recent>Clear</button>');
      }
    }

    categories.forEach(function (c) {
      if (active !== 'All' && active !== c) return;
      var items = projects.filter(function (p) { return p.category === c && matches(p, term); });
      if (!items.length) return;
      total += items.length;
      html += sectionHtml('cat-' + slugify(c), c, items);
    });

    main.innerHTML = total ? html : '<p class="status">No tools match “' + esc(q.value.trim()) + '”.</p>';
    renderChips();
  }

  /* ---------- Interactions ---------- */
  function toggleFav(href, btn) {
    var i = favs.indexOf(href);
    if (i === -1) favs.push(href); else favs.splice(i, 1);
    save('favs', favs);
    var sec = btn.closest('section') && btn.closest('section').getAttribute('data-sec');
    render();
    // Keep keyboard focus on the same star (or the copy in its category if its section went away)
    var sel = '.star[data-fav="' + (window.CSS && CSS.escape ? CSS.escape(href) : href) + '"]';
    var again = main.querySelector('[data-sec="' + sec + '"] ' + sel) || main.querySelector('[data-sec^="cat-"] ' + sel);
    if (again) again.focus();
  }

  var renderTimer;
  function remember(href) {
    recent = [href].concat(recent.filter(function (h) { return h !== href; })).slice(0, 8);
    save('recent', recent);
    // Re-render a moment later, so the list doesn't jump under the click
    clearTimeout(renderTimer);
    renderTimer = setTimeout(render, 800);
  }

  main.addEventListener('click', function (e) {
    var star = e.target.closest('.star');
    if (star) { toggleFav(star.getAttribute('data-fav'), star); return; }
    if (e.target.closest('[data-clear-recent]')) { recent = []; save('recent', recent); render(); q.focus(); return; }
    var link = e.target.closest('.card-link');
    if (link) remember(link.getAttribute('href'));
  });

  main.addEventListener('auxclick', function (e) {
    var link = e.button === 1 && e.target.closest('.card-link');
    if (link) remember(link.getAttribute('href'));
  });

  // Another tab (or the home-screen shortcut page) may have changed favorites/recent
  window.addEventListener('storage', function (e) {
    if (e.key === 'favs' || e.key === 'recent') { favs = load('favs'); recent = load('recent'); render(); }
  });

  chipsEl.addEventListener('click', function (e) {
    var btn = e.target.closest('.chip');
    if (!btn) return;
    active = btn.getAttribute('data-cat');
    render();
  });

  q.addEventListener('input', render);

  document.addEventListener('keydown', function (e) {
    var tag = (document.activeElement && document.activeElement.tagName) || '';
    if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      q.focus();
      q.select();
    } else if (e.key === 'Escape' && document.activeElement === q) {
      q.value = '';
      render();
      q.blur();
    }
  });

  /* ---------- Load data ---------- */
  var statusReq = fetch('status.json', { cache: 'no-cache' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .catch(function () { return null; });

  fetch('projects.json', { cache: 'no-cache' })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (list) {
      projects = list
        .map(function (p) {
          return Object.assign({}, p, { href: safeUrl(p.url), category: p.category || 'Other' });
        })
        .filter(function (p) { return p.name && p.href && !p.hidden; });
      projects.forEach(function (p) {
        byHref[p.href] = p;
        if (categories.indexOf(p.category) === -1) categories.push(p.category);
      });
      subtitle.textContent = projects.length + ' web tools, one link';
      render();
      return statusReq;
    })
    .then(function (s) {
      if (s && s.tools) { status = s; render(); }
    })
    .catch(function () {
      main.innerHTML = '<p class="status">Couldn’t load the tool list. Check your connection and reload.</p>';
    });
  /* ---------- Theme: system → light → dark ---------- */
  var root = document.documentElement;
  var themeBtn = document.getElementById('theme');
  var MODES = ['system', 'light', 'dark'];
  var ICON = { system: '#i-system', light: '#i-sun', dark: '#i-moon' };
  var metas = Array.prototype.slice.call(document.querySelectorAll('meta[name="theme-color"]'));
  var metaDefaults = metas.map(function (m) { return m.content; });

  function currentMode() {
    return root.dataset.theme === 'light' || root.dataset.theme === 'dark' ? root.dataset.theme : 'system';
  }

  function applyMode(mode) {
    if (mode === 'system') delete root.dataset.theme;
    else root.dataset.theme = mode;
    try {
      if (mode === 'system') localStorage.removeItem('theme');
      else localStorage.setItem('theme', mode);
    } catch (e) {}
    themeBtn.querySelector('use').setAttribute('href', ICON[mode]);
    var next = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
    themeBtn.setAttribute('aria-label', 'Theme: ' + mode + '. Switch to ' + next);
    themeBtn.title = 'Theme: ' + mode;
    metas.forEach(function (m, i) {
      m.content = mode === 'system' ? metaDefaults[i] : (mode === 'dark' ? '#0b0f17' : '#f6f7f9');
    });
  }

  themeBtn.addEventListener('click', function () {
    applyMode(MODES[(MODES.indexOf(currentMode()) + 1) % MODES.length]);
  });
  applyMode(currentMode());

  /* ---------- Sticky toolbar divider ---------- */
  var toolbar = document.querySelector('.toolbar');
  var header = document.querySelector('.site-header');
  function onScroll() { toolbar.classList.toggle('stuck', window.scrollY > header.offsetHeight); }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* ---------- Install as app ---------- */
  var installBtn = document.getElementById('install');
  var deferred = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
    installBtn.hidden = false;
  });
  installBtn.addEventListener('click', function () {
    if (!deferred) return;
    deferred.prompt();
    deferred.userChoice.finally(function () { deferred = null; installBtn.hidden = true; });
  });
  window.addEventListener('appinstalled', function () { installBtn.hidden = true; });

  var isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var standalone = window.navigator.standalone === true ||
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  if (isIOS && !standalone) document.getElementById('ios-hint').hidden = false;

  /* ---------- Offline support ---------- */
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    });
  }
})();
