'use strict';

(() => {
  const IC = window.IC;
  const Charts = window.Charts;

  const state = {
    user: null,
    settings: { brand_name: 'VPanel Cloud', currency_symbol: '₹', currency_code: 'INR' },
    mode: 'admin',
    theme: localStorage.getItem('vp_theme') || 'light',
    route: window.location.pathname || '/',
    instTab: 'overview',
    instFilter: { status: 'all', engine: 'all', q: '' },
    ipv4Tab: 'addresses', // 'addresses' | 'pools' | 'providers' | 'deployments'
    ipv4Filter: { status: 'all', pool_id: 'all', q: '' },
    billingTab: 'orders', // 'orders' | 'invoices' | 'wallet'
    settingsTab: 'general', // 'general' | 'pricing' | 'provisioning' | 'security' | 'payments'
    accountTab: 'profile', // 'profile' | 'security'
    pricingTab: 'kvm', // 'kvm' | 'lxc' | 'custom' | 'addons'
    pricingCycle: 'monthly',
    customSpec: { vcpu: 4, ram_gb: 8, disk_gb: 60, bw_tb: 4, ipv4: 1, engine: 'kvm' },
    planFilter: 'all',
    tplFilter: 'all',
    userFilter: 'all',
    activeTicketId: null,
    sidebarOpen: false,
    termHistory: [],
  };

  if (state.theme === 'dark') document.body.classList.add('theme-dark');

  const appEl = document.getElementById('app');
  const modalRoot = document.getElementById('modalRoot');
  const toastRoot = document.getElementById('toastRoot');

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function toast(msg, type = 'ok') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    toastRoot.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  function copyText(text) {
    const val = String(text || '');
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(val).then(() => toast('Copied to clipboard')).catch(() => fallbackCopy(val));
      return;
    }
    fallbackCopy(val);
  }
  function fallbackCopy(val) {
    const ta = document.createElement('textarea');
    ta.value = val;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast('Copied to clipboard');
    } catch {
      toast('Copy failed — select and copy manually', 'err');
    }
    ta.remove();
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function money(n, decimals = 2) {
    const sym = state.settings.currency_symbol || '₹';
    return `${sym}${Number(n || 0).toFixed(decimals)}`;
  }

  function statusPill(st) {
    const s = String(st || '').toLowerCase();
    if (['running', 'active', 'online', 'completed', 'paid', 'available', 'ready', 'operational'].includes(s)) return `<span class="pill pill-green">${esc(s)}</span>`;
    if (['assigned', 'enabled', 'pending_enroll', 'answered'].includes(s)) return `<span class="pill pill-orange pill-plain">${esc(s.replace('_', ' '))}</span>`;
    if (['suspended', 'reserved', 'overdue', 'pending', 'degraded', 'open'].includes(s)) return `<span class="pill pill-amber pill-plain">${esc(s)}</span>`;
    if (['error', 'failed', 'offline'].includes(s)) return `<span class="pill pill-red pill-plain">${esc(s)}</span>`;
    return `<span class="pill pill-gray pill-plain">${esc(s || 'idle')}</span>`;
  }

  function timeAgo(iso) {
    if (!iso) return 'Never';
    const diff = Math.max(0, Date.now() - new Date(iso).getTime());
    const mins = Math.floor(diff / 60000);
    if (mins < 2) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function passwordStrength(pw) {
    let score = 0;
    if (pw.length >= 8) score += 25;
    if (/[A-Z]/.test(pw)) score += 25;
    if (/[0-9]/.test(pw)) score += 25;
    if (/[^A-Za-z0-9]/.test(pw)) score += 25;
    const color = score <= 25 ? '#EF4444' : score <= 50 ? '#F59E0B' : score <= 75 ? '#3B82F6' : '#10B981';
    const label = score <= 25 ? 'Weak' : score <= 50 ? 'Fair' : score <= 75 ? 'Good' : 'Strong';
    return { score, color, label };
  }

  function navigate(path) {
    if (window.location.pathname !== path) window.history.pushState({}, '', path);
    state.route = path;
    state.sidebarOpen = false;
    render();
  }

  window.addEventListener('popstate', () => {
    state.route = window.location.pathname;
    render();
  });

  document.addEventListener('click', (e) => {
    const link = e.target.closest('a[data-nav]');
    if (link) {
      e.preventDefault();
      navigate(link.getAttribute('href'));
    }
  });

  // Global Cmd+K / Ctrl+K shortcut
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (state.user) openCommandPalette();
    }
  });

  function toggleTheme() {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('vp_theme', state.theme);
    document.body.classList.toggle('theme-dark', state.theme === 'dark');
    render();
  }

  function openModal(title, bodyHtml, footHtml = '', maxWidth = '560px') {
    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="modalBackdrop">
        <div class="modal" style="max-width:${maxWidth}">
          <div class="modal-head">
            <h3>${esc(title)}</h3>
            <button type="button" class="btn btn-sm" id="modalCloseBtn">${IC.close}</button>
          </div>
          <div class="modal-body">${bodyHtml}</div>
          ${footHtml ? `<div class="modal-foot">${footHtml}</div>` : ''}
        </div>
      </div>
    `;
    document.getElementById('modalCloseBtn').onclick = closeModal;
    document.getElementById('modalBackdrop').onclick = (e) => { if (e.target.id === 'modalBackdrop') closeModal(); };
  }

  function confirmModal(title, message, confirmLabel = 'Confirm', onConfirm) {
    openModal(
      title,
      `<p style="margin:0;color:var(--text-muted);line-height:1.55;">${esc(message)}</p>`,
      `<button class="btn" id="cfmCancel">Cancel</button><button class="btn btn-danger" id="cfmOk">${esc(confirmLabel)}</button>`,
      '440px'
    );
    document.getElementById('cfmCancel').onclick = closeModal;
    document.getElementById('cfmOk').onclick = async () => {
      closeModal();
      await onConfirm();
    };
  }

  function closeModal() {
    modalRoot.innerHTML = '';
  }

  function openCommandPalette() {
    const isStaff = ['admin', 'staff'].includes(state.user?.role);
    const items = [
      ['Overview', '/overview', IC.overview, 'Dashboard'],
      ['Instances', '/instances', IC.server, 'Fleet'],
      ['Pricing & Custom Builder', '/pricing', IC.layers, 'Plans'],
      ['Support Tickets', '/tickets', IC.ticket, 'Helpdesk'],
      ['Account & Password', '/account', IC.lock, 'Security'],
      ['System Status', '/status', IC.heart, 'Public'],
      ['Billing & Invoices', '/billing', IC.billing, 'Finance'],
      ['API Keys', '/api-keys', IC.key, 'Automation'],
      ...(isStaff ? [
        ['Nodes', '/nodes', IC.nodes, 'Admin'],
        ['IPv4 Manager', '/ipv4', IC.globe, 'Admin'],
        ['Templates & ISO', '/templates', IC.disc, 'Admin'],
        ['Manage Plans', '/plans', IC.layers, 'Admin'],
        ['Clients & Team', '/clients', IC.users, 'Admin'],
        ['Panel Settings', '/settings', IC.settings, 'Admin'],
      ] : []),
    ];
    openModal('Quick jump (⌘K)', `
      <input class="input" id="cmdSearch" placeholder="Type a page or action..." style="margin-bottom:12px;" autofocus />
      <div id="cmdList" style="display:flex;flex-direction:column;gap:2px;max-height:300px;overflow-y:auto;"></div>
    `, '', '480px');
    const renderList = (q = '') => {
      const f = items.filter(([l, , , t]) => (l + ' ' + t).toLowerCase().includes(q.toLowerCase()));
      const list = document.getElementById('cmdList');
      list.innerHTML = f.map(([label, href, ic, tag]) => `
        <button type="button" class="cmd-item" data-cmd="${href}">
          <span class="cmd-item-left">${ic}<b>${esc(label)}</b></span>
          <span class="pill pill-gray pill-plain">${esc(tag)}</span>
        </button>
      `).join('') || '<div style="padding:14px;color:var(--text-muted);text-align:center;">No matches</div>';
      list.querySelectorAll('[data-cmd]').forEach((b) => b.onclick = () => { closeModal(); navigate(b.dataset.cmd); });
    };
    renderList();
    const inp = document.getElementById('cmdSearch');
    inp.oninput = () => renderList(inp.value);
    setTimeout(() => inp.focus(), 20);
  }

  // =========================================================================
  // PUBLIC NAV HEADER (shared across /, /pricing, /status)
  // =========================================================================
  function brandLogoHtml() {
    if (state.settings.brand_logo) {
      return `<img src="${esc(state.settings.brand_logo)}" alt="Logo" style="width:28px;height:28px;border-radius:8px;object-fit:cover;border:1px solid rgba(255,255,255,0.18);flex-shrink:0;" />`;
    }
    const initials = (state.settings.brand_name || 'VP').slice(0, 2).toUpperCase();
    return `<div class="brand-badge">${esc(initials)}</div>`;
  }

  function applyBranding() {
    const bg = state.settings.bg_wallpaper || '';
    if (bg) {
      document.body.style.backgroundImage = `linear-gradient(rgba(14,14,13,0.72), rgba(14,14,13,0.78)), url('${bg.replace(/'/g, "\\'")}')`;
      document.body.style.backgroundSize = 'cover';
      document.body.style.backgroundAttachment = 'fixed';
      document.body.style.backgroundPosition = 'center';
    } else {
      document.body.style.backgroundImage = '';
    }
    if (state.settings.brand_logo) {
      let fav = document.querySelector("link[rel='icon']");
      if (!fav) {
        fav = document.createElement('link');
        fav.rel = 'icon';
        document.head.appendChild(fav);
      }
      fav.href = state.settings.brand_logo;
    }
  }

  function publicHeader(brandName) {
    return `
      <header class="lp-nav">
        <div class="lp-nav-inner">
          <a href="/" data-nav class="lp-brand">
            ${brandLogoHtml()}
            <span>${esc(brandName)}</span>
          </a>
          <nav class="lp-links">
            <a href="/" data-nav>Platform</a>
            <a href="/pricing" data-nav>Pricing</a>
            <a href="/status" data-nav>System Status</a>
          </nav>
          <div class="lp-nav-actions">
            <button type="button" class="btn btn-ghost-dark btn-sm" id="pubThemeBtn" title="Toggle theme">${state.theme === 'dark' ? IC.sun : IC.moon}</button>
            ${state.user
              ? `<a href="/overview" data-nav class="btn btn-primary btn-sm">Open console ${IC.arrowRight}</a>`
              : `<a href="/login" data-nav class="btn btn-ghost-dark btn-sm">Sign in</a>
                 <a href="/register" data-nav class="btn btn-primary btn-sm">Get started ${IC.arrowRight}</a>`}
          </div>
        </div>
      </header>
    `;
  }

  // =========================================================================
  // LANDING PAGE (/) — Upgraded VPanel Cloud
  // =========================================================================
  async function renderLanding() {
    const [data, caps] = await Promise.all([
      api('/api/v1/public/catalog'),
      api('/api/v1/system/capabilities').catch(() => ({ selected_container_engine: 'incus', decision_summary: 'LXC auto-check ready on Linux VPS' })),
    ]);
    const brand = data.brand;
    const stats = data.stats;

    const matrixCells = Array.from({ length: 32 }, (_, idx) => {
      const cls = idx % 7 === 0 ? 'res' : idx % 4 === 0 ? 'ok' : idx < 22 ? 'used' : '';
      const delay = ((idx % 8) * 0.28).toFixed(2);
      return `<div class="ip-cell ${cls}" style="animation-delay:${delay}s;"></div>`;
    }).join('');

    const packets = [
      ['bad3', 18, 2.2, 0.0], ['clean', 32, 3.1, 0.2], ['bad4', 46, 2.5, 0.4],
      ['bad3', 62, 1.9, 0.9], ['clean', 74, 3.4, 1.1], ['bad7', 88, 2.8, 0.6],
      ['bad4', 112, 2.3, 1.3], ['clean', 128, 3.0, 0.7], ['bad3', 148, 2.1, 0.3],
      ['bad7', 166, 2.9, 1.5], ['clean', 182, 3.6, 1.8], ['bad4', 100, 2.7, 1.9],
    ].map(([c, top, dur, del]) => `<div class="pkt ${c}" style="top:${top}px;animation-duration:${dur}s;animation-delay:${del}s;"></div>`).join('');

    appEl.innerHTML = `
      <div class="lp-wrap">
        ${publicHeader(brand.name)}

        <section class="lp-hero">
          <div class="lp-watermark">${esc(brand.name.toUpperCase())}</div>
          <div class="lp-hero-inner">
            <div class="anim-rise">
              <div class="lp-eyebrow"><span class="tag">V5.0</span> LXC-FIRST · INCUS AUTO-FALLBACK · KVM</div>
              <h1>Cloud infrastructure,<br/>built to scale clean.</h1>
              <p class="lead">One vibrant, animated control platform for KVM VMs, native LXC containers (with automatic Incus fallback when LXC isn't supported), routed IPv4 tunnels, billing, tickets and live telemetry.</p>
              <div class="lp-hero-cta">
                <a href="${state.user ? '/overview' : '/register'}" data-nav class="btn btn-primary btn-lg">Launch a server ${IC.arrowRight}</a>
                <a href="/pricing" data-nav class="btn btn-ghost-dark btn-lg">Explore plans &amp; builder</a>
              </div>
              <div class="lp-hero-stats">
                <div class="anim-rise d1"><b>${stats.instances}</b><span>Active instances</span></div>
                <div class="anim-rise d2"><b>${stats.nodesOnline}</b><span>Nodes online</span></div>
                <div class="anim-rise d3"><b>${stats.clients}</b><span>Registered clients</span></div>
                <div class="anim-rise d4"><b>99.98%</b><span>Platform uptime</span></div>
              </div>
            </div>

            <div class="hero-console-wrap anim-rise d2">
              <div class="hero-console">
                <div class="hc-top">
                  <div class="hc-dots">
                    <i style="background:#EF4444"></i><i style="background:#F59E0B"></i><i style="background:#10B981"></i>
                    <span style="margin-left:8px;">vpanel / live cluster</span>
                  </div>
                  <span class="pill pill-green">OPERATIONAL</span>
                </div>
                <div class="hc-metrics">
                  <div class="hc-metric"><small>CPU</small><b>14.2%</b><span style="display:block;font-size:10px;color:#34D399;">UNL policy</span></div>
                  <div class="hc-metric"><small>ENGINE</small><b style="text-transform:uppercase;">${esc(caps.selected_container_engine)}</b><span style="display:block;font-size:10px;color:#FF8A5B;">auto-detected</span></div>
                  <div class="hc-metric"><small>TUNNELS</small><b>WG+TLS</b><span style="display:block;font-size:10px;color:#A78BFA;">Port 443</span></div>
                </div>
                <div class="hc-chart-box">
                  <div style="display:flex;justify-content:space-between;font-size:10px;color:rgba(255,255,255,0.48);margin-bottom:4px;">
                    <span>CLUSTER THROUGHPUT</span><span style="color:#FF8A5B;">680 Mbps peak</span>
                  </div>
                  ${Charts.heroWave()}
                </div>
                <table class="hc-table">
                  <thead><tr><th>SERVICE</th><th>ENGINE</th><th>STATE</th><th>ROUTING</th></tr></thead>
                  <tbody>
                    <tr><td>notyet-kvm</td><td><span class="pill pill-orange pill-plain">KVM</span></td><td><span class="pill pill-green">LIVE</span></td><td class="mono">routed /32</td></tr>
                    <tr><td>edge-proxy</td><td><span class="pill pill-gray pill-plain" style="background:#2A2825;color:#D4D4D8;">LXC</span></td><td><span class="pill pill-green">LIVE</span></td><td class="mono">TLS 1.3</td></tr>
                    <tr><td>api-core</td><td><span class="pill pill-blue pill-plain">INCUS</span></td><td><span class="pill pill-green">LIVE</span></td><td class="mono">NAT 1:1</td></tr>
                  </tbody>
                </table>
              </div>
              <div class="hc-float-badge">
                <small>IPV4 POOL</small>
                <b>23 <span style="color:rgba(255,255,255,0.4);font-size:14px;">/ 28</span></b>
                <div style="font-size:10px;color:#34D399;">atomic lock ready</div>
              </div>
              <div class="hc-toast">
                <div style="width:24px;height:24px;border-radius:50%;background:rgba(16,185,129,0.2);color:#34D399;display:grid;place-items:center;font-size:12px;">✓</div>
                <div>
                  <div style="font-size:12px;font-weight:700;">Engine ready</div>
                  <div style="font-size:10px;color:rgba(255,255,255,0.55);">${esc(caps.selected_container_engine.toUpperCase())} selected automatically</div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="ddos-section">
          <div class="ddos-inner">
            <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap;">
              <div>
                <div class="lp-eyebrow"><span class="tag">SHIELD</span> L3 · L4 · L7 FILTERING</div>
                <h2 style="font-size:clamp(28px,3.6vw,44px);letter-spacing:-0.03em;margin:0;">Attacks stop at the gate.<br/>Your traffic keeps moving.</h2>
              </div>
              <div style="font-size:12px;color:rgba(255,255,255,0.65);display:flex;gap:16px;">
                <span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#10B981;margin-right:6px;"></i>Clean traffic</span>
                <span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#EF4444;margin-right:6px;"></i>Dropped at filter</span>
              </div>
            </div>
            <div class="ddos-canvas">
              <div class="ddos-gate" style="left:33%;"><div class="ddos-gate-label">L3</div></div>
              <div class="ddos-gate" style="left:58%;"><div class="ddos-gate-label">L4</div></div>
              <div class="ddos-gate" style="left:82%;"><div class="ddos-gate-label">L7</div></div>
              ${packets}
            </div>
            <div class="ddos-cards">
              <div class="ddos-card"><small>L3</small><h4>Address</h4><p>Bogon, spoofed sources and malformed packets drop immediately via nftables.</p></div>
              <div class="ddos-card"><small>L4</small><h4>Transport</h4><p>SYN floods and amplification UDP bursts are filtered before reaching your guest.</p></div>
              <div class="ddos-card"><small>L7</small><h4>Protocol</h4><p>Rate-limited auth, HMAC session guards and clean API traffic isolation.</p></div>
            </div>
          </div>
        </section>

        <div class="marquee-wrap">
          <div class="marquee-track">
            <span>LXC-FIRST / INCUS AUTO-FALLBACK</span>
            <span>AUTOMATED IPV4 POOLS</span>
            <span>WIREGUARD + TLS 443</span>
            <span>BILLING &amp; RENEWALS</span>
            <span>FIREWALL AS CODE</span>
            <span>SNAPSHOTS &amp; BACKUPS</span>
            <span>REST API</span>
            <span>LXC-FIRST / INCUS AUTO-FALLBACK</span>
            <span>AUTOMATED IPV4 POOLS</span>
            <span>WIREGUARD + TLS 443</span>
            <span>BILLING &amp; RENEWALS</span>
            <span>FIREWALL AS CODE</span>
            <span>SNAPSHOTS &amp; BACKUPS</span>
            <span>REST API</span>
          </div>
        </div>

        <section class="lp-section">
          <div class="sec-kicker">— SMART VPS ENGINE LOGIC</div>
          <div class="sec-head">
            <h2>One panel. The right engine automatically.</h2>
            <p>When you run our installer on any VPS: if native <b>LXC is supported</b>, Incus is <b>not installed</b>. If <b>LXC is NOT supported</b>, Incus is installed automatically to create VPS instances.</p>
          </div>
          <div class="compare-grid">
            <div class="cmp-card anim-rise d1">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
                <span class="pill pill-orange pill-plain">KVM</span>
                <span style="font-family:var(--font-mono);font-size:12px;color:#FF8A5B;">~34s boot</span>
              </div>
              <h3 style="font-size:24px;margin:0 0 6px;">Full hardware virtualisation</h3>
              <p style="color:rgba(255,255,255,0.62);margin:0;">Dedicated kernel, Windows/Linux ISOs, custom networking and strict isolation via <code>/dev/kvm</code>.</p>
              <ul class="cmp-list">
                <li>${IC.check} Dedicated virtual kernel via KVM</li>
                <li>${IC.check} Cloud-init templates &amp; bootable ISOs</li>
                <li>${IC.check} Live CPU / RAM / Disk resizing</li>
              </ul>
            </div>
            <div class="cmp-card lxc-card anim-rise d2">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
                <span class="pill pill-green">LXC / INCUS</span>
                <span style="font-family:var(--font-mono);font-size:12px;color:#34D399;">&lt; 1s boot</span>
              </div>
              <h3 style="font-size:24px;margin:0 0 6px;">Smart container engine</h3>
              <p style="color:rgba(255,255,255,0.62);margin:0;">Automatically uses native <b>LXC</b> when supported (skips Incus). Falls back to <b>Incus</b> when LXC is unavailable.</p>
              <ul class="cmp-list">
                <li>${IC.check} LXC supported → Incus NOT installed</li>
                <li>${IC.check} LXC not supported → Incus auto-installed</li>
                <li>${IC.check} Docker-ready nesting &amp; ultra-low overhead</li>
              </ul>
            </div>
          </div>
        </section>

        <section class="lp-section" style="padding-top:10px;">
          <div class="bento-grid">
            <div class="bento-card anim-rise d1">
              <span class="pill pill-orange pill-plain" style="margin-bottom:10px;">ONE-COMMAND VPS INSTALL</span>
              <h3>Real Linux VPS provisioning built in.</h3>
              <p>Run the included smart installer on Debian or Ubuntu to auto-detect LXC vs Incus, configure systemd and launch on port 3080.</p>
              <div class="code-mock">
                <div>$ sudo bash scripts/install-vpanel.sh</div>
                <div style="color:#34D399;">[CHECK] Testing native LXC support...</div>
                <div style="color:#FF8A5B;">→ LXC supported: skip Incus · LXC unsupported: install Incus</div>
              </div>
            </div>
            <div class="bento-card dark anim-rise d2">
              <span class="pill pill-dark" style="margin-bottom:10px;">LIVE IPV4 MATRIX</span>
              <h3>Every address, accounted for.</h3>
              <p>Real-time visual subnet allocation with optimistic locking.</p>
              <div class="ip-matrix">${matrixCells}</div>
            </div>
          </div>
        </section>

        <section class="cta-orange">
          <div class="cta-orange-inner">
            <div>
              <div style="font-family:var(--font-mono);font-size:11px;opacity:0.85;letter-spacing:0.08em;">PUBLIC-READY PLATFORM</div>
              <h2>Transparent pricing.<br/>Vibrant control room.</h2>
              <p>Explore dedicated tabs for KVM VMs, LXC containers, Custom Builder, Support Tickets and System Status.</p>
            </div>
            <div style="display:flex;gap:12px;flex-wrap:wrap;">
              <a href="/pricing" data-nav class="btn btn-dark btn-lg">Open Pricing Tabs ${IC.arrowRight}</a>
              <a href="/register" data-nav class="btn btn-lg" style="background:rgba(255,255,255,0.18);color:#fff;border-color:rgba(255,255,255,0.4);">Create account</a>
            </div>
          </div>
        </section>
      </div>
    `;
    document.getElementById('pubThemeBtn').onclick = toggleTheme;
  }

  // =========================================================================
  // DEDICATED PRICING PAGE (/pricing) — Separate Tabs!
  // =========================================================================
  async function renderPricingPage() {
    const data = await api('/api/v1/public/catalog');
    const brand = data.brand;
    const cycleMult = { monthly: 1, quarterly: 0.95, semiannual: 0.9, annual: 0.83 }[state.pricingCycle] || 1;
    const cs = state.customSpec;
    const customPrice = Math.round(
      (cs.vcpu * brand.rate_vcpu + cs.ram_gb * brand.rate_ram_gb + cs.disk_gb * brand.rate_disk_gb + cs.bw_tb * brand.rate_tb + cs.ipv4 * brand.rate_ipv4) * cycleMult * 100
    ) / 100;

    let tabBody = '';
    if (state.pricingTab === 'kvm' || state.pricingTab === 'lxc') {
      const plans = data.plans.filter((p) => p.engine === state.pricingTab);
      tabBody = `
        <div class="pricing-grid">
          ${plans.map((p) => {
            const price = Math.round(p.price_monthly * cycleMult);
            return `
              <div class="price-card ${p.featured ? 'featured' : ''}">
                <div>
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <h3>${esc(p.name)}</h3>
                    <span class="pill ${p.engine==='kvm'?'pill-orange':'pill-blue'} pill-plain">${esc(p.engine)}</span>
                  </div>
                  <div class="desc">${esc(p.description)}</div>
                  <div class="price-big">${esc(brand.currency_symbol)}${price}<span> /mo</span></div>
                  <div style="font-size:11px;color:var(--text-faint);">Billed ${state.pricingCycle}</div>
                  <ul class="price-list">
                    <li>${IC.check} ${p.vcpu} vCPU threads</li>
                    <li>${IC.check} ${Math.round(p.ram_mb/1024*10)/10} GiB RAM</li>
                    <li>${IC.check} ${p.disk_gb} GB NVMe</li>
                    <li>${IC.check} ${p.bandwidth_tb} TB transfer</li>
                    <li>${IC.check} ${p.ipv4_count} Dedicated IPv4</li>
                    <li>${IC.check} ${p.backup_slots} backups · ${p.snapshot_slots} snapshots</li>
                  </ul>
                </div>
                ${state.user
                  ? `<button type="button" class="btn ${p.featured ? 'btn-primary' : 'btn-dark'} btn-full" data-add-cart="${p.id}">Add to Cart &amp; Deploy</button>`
                  : `<a href="/register" data-nav class="btn ${p.featured ? 'btn-primary' : 'btn-dark'} btn-full">Deploy ${esc(p.name)}</a>`}
              </div>
            `;
          }).join('')}
        </div>
      `;
    } else if (state.pricingTab === 'custom') {
      tabBody = `
        <div class="grid-main-side">
          <div class="card">
            <h3 class="card-title" style="margin-bottom:4px;">Interactive Custom Builder</h3>
            <p class="card-sub" style="margin-bottom:18px;">Slide to configure your exact KVM or LXC instance resources.</p>
            <div class="field">
              <label>Engine</label>
              <div class="seg-group">
                <button type="button" class="seg-btn ${cs.engine==='kvm'?'active':''}" id="cbKvm">KVM VM</button>
                <button type="button" class="seg-btn ${cs.engine==='lxc'?'active':''}" id="cbLxc">LXC Container</button>
              </div>
            </div>
            <div class="field"><label>vCPU cores <b id="cbVcpuVal">${cs.vcpu}</b></label><input class="vp-range" type="range" min="1" max="32" value="${cs.vcpu}" id="cbVcpu" /></div>
            <div class="field"><label>Memory (GB RAM) <b id="cbRamVal">${cs.ram_gb} GB</b></label><input class="vp-range" type="range" min="1" max="128" value="${cs.ram_gb}" id="cbRam" /></div>
            <div class="field"><label>NVMe Storage (GB) <b id="cbDiskVal">${cs.disk_gb} GB</b></label><input class="vp-range" type="range" min="15" max="1000" step="5" value="${cs.disk_gb}" id="cbDisk" /></div>
            <div class="field"><label>Bandwidth (TB) <b id="cbBwVal">${cs.bw_tb} TB</b></label><input class="vp-range" type="range" min="1" max="50" value="${cs.bw_tb}" id="cbBw" /></div>
            <div class="field"><label>Dedicated IPv4 <b id="cbIpVal">${cs.ipv4}</b></label><input class="vp-range" type="range" min="1" max="8" value="${cs.ipv4}" id="cbIp" /></div>
          </div>
          <div class="card dark" style="display:flex;flex-direction:column;justify-content:space-between;">
            <div>
              <div class="kpi-label">ESTIMATED TOTAL (${esc(state.pricingCycle.toUpperCase())})</div>
              <div style="font-size:44px;font-weight:800;letter-spacing:-0.03em;margin:8px 0;" id="cbTotal">${esc(brand.currency_symbol)}${customPrice.toFixed(2)}</div>
              <div style="font-size:12px;color:rgba(255,255,255,0.6);margin-bottom:18px;">per month · billed ${state.pricingCycle}</div>
              <div style="font-size:13px;display:flex;flex-direction:column;gap:8px;border-top:1px solid rgba(255,255,255,0.1);padding-top:14px;">
                <div style="display:flex;justify-content:space-between;"><span>CPU (${cs.vcpu} × ${brand.currency_symbol}${brand.rate_vcpu})</span><b>${brand.currency_symbol}${(cs.vcpu*brand.rate_vcpu).toFixed(2)}</b></div>
                <div style="display:flex;justify-content:space-between;"><span>RAM (${cs.ram_gb} × ${brand.currency_symbol}${brand.rate_ram_gb})</span><b>${brand.currency_symbol}${(cs.ram_gb*brand.rate_ram_gb).toFixed(2)}</b></div>
                <div style="display:flex;justify-content:space-between;"><span>NVMe (${cs.disk_gb} × ${brand.currency_symbol}${brand.rate_disk_gb})</span><b>${brand.currency_symbol}${(cs.disk_gb*brand.rate_disk_gb).toFixed(2)}</b></div>
                <div style="display:flex;justify-content:space-between;"><span>Bandwidth (${cs.bw_tb} × ${brand.currency_symbol}${brand.rate_tb})</span><b>${brand.currency_symbol}${(cs.bw_tb*brand.rate_tb).toFixed(2)}</b></div>
                <div style="display:flex;justify-content:space-between;"><span>IPv4 (${cs.ipv4} × ${brand.currency_symbol}${brand.rate_ipv4})</span><b>${brand.currency_symbol}${(cs.ipv4*brand.rate_ipv4).toFixed(2)}</b></div>
              </div>
            </div>
            <a href="${state.user ? '/instances' : '/register'}" data-nav class="btn btn-primary btn-lg btn-full" style="margin-top:24px;">Deploy this configuration ${IC.arrowRight}</a>
          </div>
        </div>
      `;
    } else {
      tabBody = `
        <div class="grid-3">
          <div class="card">
            <span class="pill pill-orange pill-plain" style="margin-bottom:8px;">NETWORKING</span>
            <h3 class="card-title">Dedicated IPv4 (/32)</h3>
            <div class="price-big" style="margin:8px 0;">${esc(brand.currency_symbol)}${brand.rate_ipv4}<span> /mo</span></div>
            <p class="card-sub">Routed via WireGuard UDP with automatic TCP/TLS 1.3 port 443 fallback and nftables isolation.</p>
          </div>
          <div class="card">
            <span class="pill pill-blue pill-plain" style="margin-bottom:8px;">STORAGE</span>
            <h3 class="card-title">Extra NVMe Storage</h3>
            <div class="price-big" style="margin:8px 0;">${esc(brand.currency_symbol)}${brand.rate_disk_gb}<span> /GB/mo</span></div>
            <p class="card-sub">High-IOPS enterprise NVMe block volumes attached live to KVM or LXC instances.</p>
          </div>
          <div class="card">
            <span class="pill pill-green" style="margin-bottom:8px;">INCLUDED</span>
            <h3 class="card-title">DDoS Shield &amp; API</h3>
            <div class="price-big" style="margin:8px 0;">Free</div>
            <p class="card-sub">Automated L3/L4 filtering, full REST API access, snapshots, and 24/7 ticket support.</p>
          </div>
        </div>
      `;
    }

    const inner = `
      <div class="page-header">
        <div>
          <div class="page-kicker">PLANS &amp; PRICING</div>
          <h1 class="page-title">Transparent pricing.</h1>
          <p class="page-sub">Switch tabs between KVM VMs, LXC containers, Custom Builder, and IPv4 Add-ons.</p>
        </div>
        <div class="cycle-pills">
          ${[['monthly','Monthly'],['quarterly','Quarterly -5%'],['semiannual','Semi-annual -10%'],['annual','Annual -17%']].map(([id, label]) => `
            <button type="button" class="cycle-pill ${state.pricingCycle===id?'active':''}" data-pcycle="${id}">${label}</button>
          `).join('')}
        </div>
      </div>

      <div class="subtabs">
        ${[['kvm','KVM Virtual Machines'],['lxc','LXC Containers'],['custom','Custom Builder'],['addons','IPv4 & Add-ons']].map(([id, label]) => `
          <button type="button" class="subtab ${state.pricingTab===id?'active':''}" data-ptab="${id}">${label}</button>
        `).join('')}
      </div>

      ${tabBody}
    `;

    if (state.user) {
      renderShell('PRICING', 'Pricing & Builder', inner);
    } else {
      appEl.innerHTML = `<div class="lp-wrap">${publicHeader(brand.name)}<div class="lp-section" style="padding-top:40px;">${inner}</div></div>`;
      document.getElementById('pubThemeBtn').onclick = toggleTheme;
    }

    appEl.querySelectorAll('[data-ptab]').forEach((b) => b.onclick = () => { state.pricingTab = b.dataset.ptab; renderPricingPage(); });
    appEl.querySelectorAll('[data-pcycle]').forEach((b) => b.onclick = () => { state.pricingCycle = b.dataset.pcycle; renderPricingPage(); });
    appEl.querySelectorAll('[data-add-cart]').forEach((b) => b.onclick = async () => {
      try {
        await api('/api/v1/cart', { method: 'POST', body: { plan_id: Number(b.dataset.addCart), billing_cycle: state.pricingCycle } });
        toast('Added plan to Cart!');
        navigate('/cart');
      } catch (err) { toast(err.message, 'err'); }
    });
    const bindRange = (id, key) => {
      const el = document.getElementById(id);
      if (el) el.onchange = () => { state.customSpec[key] = Number(el.value); renderPricingPage(); };
    };
    bindRange('cbVcpu', 'vcpu');
    bindRange('cbRam', 'ram_gb');
    bindRange('cbDisk', 'disk_gb');
    bindRange('cbBw', 'bw_tb');
    bindRange('cbIp', 'ipv4');
    const cbKvm = document.getElementById('cbKvm');
    if (cbKvm) cbKvm.onclick = () => { state.customSpec.engine = 'kvm'; renderPricingPage(); };
    const cbLxc = document.getElementById('cbLxc');
    if (cbLxc) cbLxc.onclick = () => { state.customSpec.engine = 'lxc'; renderPricingPage(); };
  }

  // =========================================================================
  // PUBLIC STATUS PAGE (/status)
  // =========================================================================
  async function renderStatusPage() {
    const data = await api('/api/v1/public/status');
    const inner = `
      <div class="page-header">
        <div>
          <div class="page-kicker">PUBLIC HEALTH</div>
          <h1 class="page-title">System status.</h1>
          <p class="page-sub">Real-time operational status across control plane, nodes and Layer-3 gateways.</p>
        </div>
        ${statusPill(data.overall)}
      </div>
      <div class="card" style="margin-bottom:16px;">
        <div class="card-head"><h3 class="card-title">Core Services</h3><span class="card-sub">Updated ${timeAgo(data.checked_at)}</span></div>
        ${data.services.map((s) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 0;border-bottom:1px solid var(--border-light);flex-wrap:wrap;gap:8px;">
            <div><b>${esc(s.name)}</b><div class="card-sub">${s.latency_ms} ms latency · ${s.uptime} uptime</div></div>
            ${statusPill(s.status)}
          </div>
        `).join('')}
      </div>
      <div class="card">
        <h3 class="card-title" style="margin-bottom:12px;">Hypervisor Nodes</h3>
        <div class="grid-3">
          ${data.nodes.map((n) => `
            <div style="border:1px solid var(--border-light);border-radius:12px;padding:14px;">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;"><b>${esc(n.name)}</b>${statusPill(n.maintenance?'degraded':n.status)}</div>
              <div class="card-sub">${esc(n.region)} · ${esc(n.pve_version)} · uptime ${esc(n.uptime)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
    if (state.user) renderShell('STATUS', 'System Status', inner);
    else {
      appEl.innerHTML = `<div class="lp-wrap">${publicHeader(data.brand_name)}<div class="lp-section" style="padding-top:40px;">${inner}</div></div>`;
      document.getElementById('pubThemeBtn').onclick = toggleTheme;
    }
  }

  // =========================================================================
  // AUTH SPLIT SCREEN (public-ready: NO pre-filled passwords!)
  // =========================================================================
  function renderAuth(isRegister = false) {
    appEl.innerHTML = `
      <div class="auth-split">
        <div class="auth-left">
          <a href="/" data-nav class="lp-brand">
            ${brandLogoHtml()}
            <span>${esc(state.settings.brand_name || 'VPanel Cloud')}</span>
          </a>
          <div>
            <div class="lp-eyebrow"><span class="tag">${isRegister ? 'CREATE ACCOUNT' : 'SECURE SIGN IN'}</span> ${isRegister ? 'READY IN SECONDS' : 'RATE-LIMITED AUTH'}</div>
            <h1>${isRegister ? 'Start deploying in under a minute.' : 'Control your fleet securely.'}</h1>
            <p class="sub">Sign in with your encrypted credentials to manage KVM/LXC instances, IPv4 routing pools, firewall rules, backups and support tickets.</p>
            <div class="prov-log">
              <div class="prov-log-head"><span>• SECURITY STATUS</span><span style="color:#34D399;">• PROTECTED</span></div>
              <div class="prov-log-body">
                <div><span class="t">HASH</span><span class="k">scrypt</span>salted password storage</div>
                <div><span class="t">AUTH</span><span class="k">HMAC</span>signed HttpOnly session cookies</div>
                <div><span class="t">RATE</span><span class="k">guard</span>brute-force login throttling active</div>
                <div><span class="t">L3</span><span class="k ok">TLS 1.3</span>WireGuard + port 443 fallback<span class="cursor-blink"></span></div>
              </div>
            </div>
          </div>
          <div style="font-family:var(--font-mono);font-size:10.5px;color:rgba(255,255,255,0.4);">
            RBAC · AUDIT LOG · AES-256-GCM BACKUPS
          </div>
        </div>

        <div class="auth-right">
          <a href="/" data-nav class="auth-back">← Back to home</a>
          <div class="auth-box">
            <h2>${isRegister ? 'Create your account.' : 'Sign in to console.'}</h2>
            <div class="switch-line">
              ${isRegister
                ? 'Already have an account? <a href="/login" data-nav>Sign in</a>'
                : 'New here? <a href="/register" data-nav>Create an account</a>'}
            </div>

            <form id="authForm">
              ${isRegister ? `
                <div class="grid-2" style="gap:10px;">
                  <div class="field"><label>Full name</label><input class="input" name="name" placeholder="Jane Doe" required /></div>
                  <div class="field"><label>Username</label><input class="input" name="username" placeholder="janedoe" required /></div>
                </div>
                <div class="field"><label>Email address</label><input class="input" type="email" name="email" placeholder="you@company.com" autocomplete="email" required /></div>
              ` : `
                <div class="field">
                  <label>Username or Email</label>
                  <input class="input" type="text" name="identifier" placeholder="admin or you@company.com" autocomplete="username" required />
                </div>
              `}
              <div class="field">
                <label>Password</label>
                <input class="input" type="password" name="password" id="authPw" placeholder="Enter your password" autocomplete="${isRegister ? 'new-password' : 'current-password'}" required />
                ${isRegister ? `<div class="pw-meter"><i id="pwBar" style="width:0%;"></i></div><div id="pwLabel" style="font-size:11px;color:var(--text-faint);margin-top:4px;">Minimum 8 characters</div>` : ''}
              </div>
              <button type="submit" class="btn btn-primary btn-lg btn-full" style="margin-top:6px;">
                ${isRegister ? 'Create account' : 'Sign in'}
              </button>
            </form>

            <div class="auth-note">
              ${isRegister
                ? 'Your account is protected with salted scrypt hashing and rate-limited authentication.'
                : 'Need access? Contact your administrator or register a new client account above.'}
            </div>

            ${(state.settings.oauth_google_enabled !== 'false' || state.settings.oauth_discord_enabled !== 'false' || state.settings.oauth_github_enabled !== 'false') ? `
              <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border-light);">
                <div style="text-align:center;font-size:11px;color:var(--text-faint);margin-bottom:10px;text-transform:uppercase;letter-spacing:0.06em;">Or continue with</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  ${state.settings.oauth_google_enabled !== 'false' ? `<button type="button" class="btn btn-sm" style="flex:1;" data-oauth="google">Google</button>` : ''}
                  ${state.settings.oauth_discord_enabled !== 'false' ? `<button type="button" class="btn btn-sm" style="flex:1;" data-oauth="discord">Discord</button>` : ''}
                  ${state.settings.oauth_github_enabled !== 'false' ? `<button type="button" class="btn btn-sm" style="flex:1;" data-oauth="github">GitHub</button>` : ''}
                </div>
              </div>
            ` : ''}
          </div>
        </div>
      </div>
    `;

    appEl.querySelectorAll('[data-oauth]').forEach((b) => b.onclick = async () => {
      try {
        const res = await api(`/api/v1/auth/oauth/${b.dataset.oauth}`);
        toast(`${res.provider} OAuth ready.`);
      } catch (err) { toast(err.message, 'err'); }
    });

    const pwEl = document.getElementById('authPw');
    if (isRegister && pwEl) {
      pwEl.oninput = () => {
        const st = passwordStrength(pwEl.value);
        const bar = document.getElementById('pwBar');
        const lbl = document.getElementById('pwLabel');
        bar.style.width = st.score + '%';
        bar.style.background = st.color;
        lbl.textContent = `Strength: ${st.label}`;
      };
    }

    document.getElementById('authForm').onsubmit = async (e) => {
      e.preventDefault();
      const payload = Object.fromEntries(new FormData(e.target).entries());
      try {
        const res = await api(isRegister ? '/api/v1/auth/register' : '/api/v1/auth/login', { method: 'POST', body: payload });
        state.user = res.user;
        state.mode = ['admin', 'staff'].includes(res.user.role) ? 'admin' : 'client';
        toast(`Welcome, ${res.user.name}.`);
        navigate('/overview');
      } catch (err) {
        toast(err.message, 'err');
      }
    };
  }

  // =========================================================================
  // CONSOLE SHELL (Dark sidebar + cream/dark canvas + fixed crisp icons)
  // =========================================================================
  function renderShell(crumb, title, contentHtml) {
    const isStaff = state.user && ['admin', 'staff'].includes(state.user.role);
    const inAdmin = isStaff && state.mode === 'admin';
    const navItems = inAdmin
      ? [
          ['overview', '/overview', IC.overview, 'Overview'],
          ['instances', '/instances', IC.server, 'Instances'],
          ['nodes', '/nodes', IC.nodes, 'Nodes'],
          ['ipv4', '/ipv4', IC.globe, 'IPv4 Manager'],
          ['templates', '/templates', IC.disc, 'Templates & ISO'],
          ['plans', '/plans', IC.layers, 'Plans'],
          ['pricing', '/pricing', IC.billing, 'Pricing & Builder'],
          ['cart', '/cart', IC.plus, 'Cart'],
          ['tickets', '/tickets', IC.ticket, 'Order Tickets'],
          ['clients', '/clients', IC.users, 'Clients & Team'],
          ['redeem', '/redeem', IC.ticket, 'Redeem'],
          ['api-keys', '/api-keys', IC.key, 'API Keys'],
          ['activity', '/activity', IC.activity, 'Activity'],
          ['status', '/status', IC.heart, 'System Status'],
          ['settings', '/settings', IC.settings, 'Settings'],
          ['account', '/account', IC.lock, 'Account & Password'],
        ]
      : [
          ['overview', '/overview', IC.overview, 'Overview'],
          ['instances', '/instances', IC.server, 'My Instances'],
          ['pricing', '/pricing', IC.layers, 'Pricing & Builder'],
          ['cart', '/cart', IC.plus, 'Cart'],
          ['tickets', '/tickets', IC.ticket, 'Order Tickets'],
          ['redeem', '/redeem', IC.ticket, 'Redeem'],
          ['api-keys', '/api-keys', IC.key, 'API Keys'],
          ['status', '/status', IC.heart, 'System Status'],
          ['activity', '/activity', IC.activity, 'Activity'],
          ['account', '/account', IC.lock, 'Account & Password'],
        ];

    const activeKey = state.route.startsWith('/instances/') ? 'instances' : state.route.replace(/^\//, '').split('/')[0] || 'overview';
    const initials = (state.user?.name || 'U')[0].toUpperCase();

    appEl.innerHTML = `
      <div class="console-shell">
        <div class="sidebar-scrim ${state.sidebarOpen ? 'open' : ''}" id="sidebarScrim"></div>
        <aside class="sidebar ${state.sidebarOpen ? 'open' : ''}" id="sidebar">
          <div class="sidebar-top">
            <a href="/" data-nav class="sb-brand">
              ${brandLogoHtml()}
              <span class="sb-brand-name">${esc(state.settings.brand_name || 'VPanel Cloud')}</span>
            </a>
            <div class="sb-section">
              <span>${inAdmin ? 'OPERATOR CONSOLE' : 'CLIENT PORTAL'}</span>
              ${inAdmin ? '<span class="badge-staff">STAFF</span>' : ''}
            </div>
            <nav class="sb-nav">
              ${navItems.map(([key, href, icon, label]) => `
                <a href="${href}" data-nav class="sb-link ${activeKey === key ? 'active' : ''}">${icon}<span>${label}</span></a>
              `).join('')}
            </nav>
          </div>
          <div class="sidebar-bottom">
            <div class="sb-status">
              <div class="sb-status-head">
                <span>PLATFORM STATUS</span>
                <span class="sb-status-live"><i></i>LIVE</span>
              </div>
              <p>Orchestrator, Layer-3 gateway and billing worker online.</p>
            </div>
            ${inAdmin ? `<button type="button" class="btn btn-primary btn-full btn-sm" id="sbProvisionBtn" style="padding:9px;">${IC.plus} Provision instance</button>` : `<a href="/pricing" data-nav class="btn btn-primary btn-full btn-sm" style="padding:9px;">${IC.plus} Order a VPS</a>`}
            <div class="sb-user">
              <a href="/account" data-nav class="sb-user-info">
                <div class="avatar">${esc(initials)}</div>
                <div style="min-width:0;">
                  <div class="sb-user-name">${esc(state.user?.name)}</div>
                  <div class="sb-user-role">${esc(state.user?.role === 'admin' ? 'Administrator' : state.user?.role)}</div>
                </div>
              </a>
              <button type="button" class="icon-btn-dark" id="logoutBtn" title="Sign out">${IC.logout}</button>
            </div>
          </div>
        </aside>

        <div class="console-main">
          <header class="topbar">
            <div class="tb-left">
              <button type="button" class="mobile-menu" id="mobileMenuBtn">${IC.menu}</button>
              <div>
                <div class="tb-crumb">${esc(inAdmin ? 'ADMIN' : 'CLIENT')} / ${esc(crumb)}</div>
                <div class="tb-title">${esc(title)}</div>
              </div>
            </div>
            <div class="tb-right">
              <button type="button" class="tb-search" id="cmdTrigger" style="cursor:pointer;">
                ${IC.search}
                <span style="flex:1;text-align:left;">Search...</span>
                <kbd>⌘K</kbd>
              </button>
              <button type="button" class="tb-bell" id="themeToggleBtn" title="Switch light / dark theme">
                ${state.theme === 'dark' ? IC.sun : IC.moon}
              </button>
              ${isStaff ? `
                <button type="button" class="tb-mode-btn" id="modeToggleBtn">
                  ${IC.userSwitch}
                  <span>${inAdmin ? 'Client view' : 'Admin view'}</span>
                </button>
              ` : ''}
              <button type="button" class="tb-bell" id="notifBtn" title="Notifications">${IC.bell}<span class="dot"></span></button>
              <a href="/account" data-nav class="tb-user-pill">
                <div class="avatar light" style="width:24px;height:24px;font-size:11px;">${esc(initials)}</div>
                <span>${esc(state.user?.name)}</span>
              </a>
            </div>
          </header>

          ${state.settings.maintenance_banner ? `
            <div style="background:#FFF0E9;border-bottom:1px solid #FFD3C2;color:#9A3412;padding:8px 26px;font-size:12.5px;font-weight:500;">
              ${esc(state.settings.maintenance_banner)}
            </div>
          ` : ''}

          <main class="page-content" id="pageBody">${contentHtml}</main>
        </div>
      </div>
    `;

    const sbProv = document.getElementById('sbProvisionBtn');
    if (sbProv) sbProv.onclick = () => openProvisionModal();
    document.getElementById('cmdTrigger').onclick = () => openCommandPalette();
    const notifBtn = document.getElementById('notifBtn');
    if (notifBtn) notifBtn.onclick = async () => {
      const data = await api('/api/v1/notifications');
      openModal(`Notifications (${data.unread} unread)`, `
        <div style="display:flex;flex-direction:column;gap:8px;max-height:340px;overflow-y:auto;">
          ${data.notifications.length ? data.notifications.map((n) => `
            <a href="${esc(n.link || '/tickets')}" data-nav class="card" style="padding:12px;border-color:${n.is_read?'var(--border-light)':'var(--orange)'};" onclick="document.getElementById('modalCloseBtn').click()">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <b style="font-size:13px;">${esc(n.title)}</b>
                <span class="card-sub">${timeAgo(n.created_at)}</span>
              </div>
              <div class="card-sub" style="margin-top:4px;">${esc(n.message)}</div>
            </a>
          `).join('') : '<p class="card-sub">No notifications yet.</p>'}
        </div>
      `, `<button class="btn" id="ntfReadAll">Mark all read</button><button class="btn btn-primary" id="ntfClose">Close</button>`, '480px');
      document.getElementById('ntfClose').onclick = closeModal;
      document.getElementById('ntfReadAll').onclick = async () => {
        await api('/api/v1/notifications/read-all', { method: 'POST' });
        toast('All notifications marked read');
        closeModal();
      };
    };
    document.getElementById('themeToggleBtn').onclick = toggleTheme;
    document.getElementById('logoutBtn').onclick = async () => {
      await api('/api/v1/auth/logout', { method: 'POST' });
      state.user = null;
      navigate('/');
    };
    const mobileBtn = document.getElementById('mobileMenuBtn');
    if (mobileBtn) mobileBtn.onclick = () => { state.sidebarOpen = true; document.getElementById('sidebar').classList.add('open'); document.getElementById('sidebarScrim').classList.add('open'); };
    document.getElementById('sidebarScrim').onclick = () => { state.sidebarOpen = false; document.getElementById('sidebar').classList.remove('open'); document.getElementById('sidebarScrim').classList.remove('open'); };
    const modeBtn = document.getElementById('modeToggleBtn');
    if (modeBtn) modeBtn.onclick = () => {
      state.mode = state.mode === 'admin' ? 'client' : 'admin';
      toast(`Switched to ${state.mode} view`);
      navigate('/overview');
    };
  }

  // =========================================================================
  // OVERVIEW
  // =========================================================================
  async function renderOverview() {
    const [data, caps] = await Promise.all([
      api(`/api/v1/overview?mode=${state.mode}`),
      api('/api/v1/system/capabilities').catch(() => null),
    ]);
    const sym = state.settings.currency_symbol || '₹';
    const engineBanner = caps ? `
      <div class="engine-banner anim-rise">
        <div>
          <b>Host VPS Engine: <span style="color:#FF8A5B;text-transform:uppercase;">${esc(caps.selected_container_engine)}</span> ${caps.kvm.supported ? '· KVM Ready' : ''}</b>
          <span class="sub">${esc(caps.decision_summary)} · ${caps.cpu_count} CPU · ${caps.mem_total_gb} GB RAM</span>
        </div>
        <span class="pill ${caps.lxc.supported ? 'pill-green' : 'pill-blue'}">${caps.lxc.supported ? 'LXC SUPPORTED (NO INCUS)' : 'INCUS FALLBACK ACTIVE'}</span>
      </div>
    ` : '';

    if (data.mode === 'client') {
      const html = `
        <div class="page-header">
          <div>
            <div class="page-kicker">CLIENT OVERVIEW</div>
            <h1 class="page-title">Welcome back, ${esc(state.user.name)}.</h1>
            <p class="page-sub">Manage your KVM &amp; LXC instances, IPv4 addresses, tickets and invoices.</p>
          </div>
          <div class="page-actions">
            <a href="/pricing" data-nav class="btn btn-primary">${IC.plus} Order a VPS</a>
          </div>
        </div>
        <div class="grid-4" style="margin-bottom:18px;">
          <div class="card dark"><div class="kpi-label">ACCOUNT BALANCE</div><div class="kpi-value">${money(data.stats.balance)}</div><div class="kpi-foot">${data.stats.openInvoices} open invoice(s)</div></div>
          <div class="card"><div class="kpi-label">INSTANCES</div><div class="kpi-value">${data.stats.instancesTotal}</div><div class="kpi-foot">${data.stats.instancesRunning} running</div></div>
          <div class="card"><div class="kpi-label">ALLOCATED VCPU</div><div class="kpi-value">${data.stats.totalVcpu}</div><div class="kpi-foot">Across KVM &amp; LXC</div></div>
          <div class="card"><div class="kpi-label">RAM / STORAGE</div><div class="kpi-value">${data.stats.totalRamGb} GB</div><div class="kpi-foot">${data.stats.totalDiskGb} GB NVMe disk</div></div>
        </div>
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">Your instances</h3><p class="card-sub">Open any server for console, firewall, snapshots or resize.</p></div></div>
          ${data.instances.length ? `
            <div class="table-wrap"><table class="table">
              <thead><tr><th>INSTANCE</th><th>SPEC</th><th>IPV4</th><th>NODE</th><th>STATUS</th><th></th></tr></thead>
              <tbody>${data.instances.map((i) => `<tr><td><b>${esc(i.hostname)}</b><div class="card-sub">${esc(i.os_name)}</div></td><td><span class="pill pill-orange pill-plain">${i.engine}</span> ${i.vcpu} vCPU · ${Math.round(i.ram_mb/1024)} GB · ${i.disk_gb} GB</td><td class="mono">${esc(i.primary_ipv4)}</td><td>${esc(i.node_name)}</td><td>${statusPill(i.status)}</td><td style="text-align:right;"><a href="/instances/${i.id}" data-nav class="btn btn-sm">Manage →</a></td></tr>`).join('')}</tbody>
            </table></div>
          ` : `<p class="card-sub">No instances deployed yet.</p>`}
        </div>
      `;
      renderShell('OVERVIEW', 'Overview', html);
      const ovP = document.getElementById('ovProvBtn');
      if (ovP) ovP.onclick = () => openProvisionModal();
      return;
    }

    const s = data.stats;
    const cap = data.capacity;
    const html = `
      <div class="page-header">
        <div>
          <div class="page-kicker">OPERATOR OVERVIEW</div>
          <h1 class="page-title">Good morning, ${esc(state.user.name)}.</h1>
          <p class="page-sub">Fleet health, capacity and connected nodes across your control plane.</p>
        </div>
        <div class="page-actions">
          <a href="/nodes" data-nav class="btn">${IC.nodes} Nodes</a>
          <button class="btn btn-primary" id="ovProvBtn">${IC.plus} Provision instance</button>
        </div>
      </div>

      <div class="grid-4" style="margin-bottom:16px;">
        <div class="card dark"><div class="kpi-label">MONTHLY RECURRING REVENUE</div><div class="kpi-value">${money(s.mrr)}</div><div class="kpi-foot">${s.instancesTotal} billable · ${s.instancesRunning} running</div></div>
        <div class="card"><div class="kpi-label">INSTANCES</div><div class="kpi-value">${s.instancesTotal}</div><div class="kpi-foot">${s.instancesRunning} running · ${s.instancesStopped} stopped · ${s.instancesSuspended} suspended</div></div>
        <div class="card"><div class="kpi-label">ACTIVE CLIENTS</div><div class="kpi-value">${s.activeClients}</div><div class="kpi-foot">${s.suspendedClients} suspended · ${s.activeApiKeys} API keys</div></div>
        <div class="card"><div class="kpi-label">COLLECTED THIS MONTH</div><div class="kpi-value">${money(s.collectedThisMonth)}</div><div class="kpi-foot">${money(s.collectedThisMonth)} last 6 months</div></div>
      </div>

      <div class="grid-main-side" style="margin-bottom:16px;">
        <div class="card">
          <div class="card-head">
            <div><div class="kpi-label" style="margin-bottom:2px;">CASH COLLECTED</div><h3 class="card-title">Revenue · last 6 months</h3></div>
            <div style="text-align:right;"><b style="font-size:20px;">${money(s.collectedThisMonth)}</b><div class="card-sub">settled invoices</div></div>
          </div>
          ${Charts.barChart(data.revenueSeries, sym)}
          <div class="grid-4" style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border-light);gap:10px;">
            <div><div class="kpi-label" style="margin-bottom:3px;">OPEN INVOICES</div><b style="font-size:17px;">${money(s.openInvoicesAmt)}</b><div class="card-sub">${s.openInvoicesCount} awaiting</div></div>
            <div><div class="kpi-label" style="margin-bottom:3px;">OVERDUE</div><b style="font-size:17px;">${money(s.overdueAmt)}</b><div class="card-sub">${s.overdueCount} past due</div></div>
            <div><div class="kpi-label" style="margin-bottom:3px;">PENDING ORDERS</div><b style="font-size:17px;">${s.pendingOrders}</b><div class="card-sub">in queue</div></div>
            <div><div class="kpi-label" style="margin-bottom:3px;">SUSPENDED</div><b style="font-size:17px;">${s.suspendedClients}</b><div class="card-sub">${s.instancesSuspended} instances</div></div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div><div class="kpi-label" style="margin-bottom:2px;">INVENTORY</div><h3 class="card-title">Fleet composition</h3></div></div>
          ${Charts.donut(data.statusCounts)}
          <div style="margin-top:18px;padding-top:14px;border-top:1px solid var(--border-light);display:flex;flex-direction:column;gap:12px;">
            <div><div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:5px;"><span>vCPU allocated</span><b>${cap.vcpuAllocated} / ${cap.vcpuTotal}</b></div><div class="progress green"><i style="width:${Math.min(100, Math.round(cap.vcpuAllocated / cap.vcpuTotal * 100))}%"></i></div></div>
            <div><div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:5px;"><span>Memory allocated</span><b>${cap.ramAllocatedGb} GB / ${cap.ramTotalGb} GB</b></div><div class="progress amber"><i style="width:${Math.min(100, Math.round(cap.ramAllocatedGb / cap.ramTotalGb * 100))}%"></i></div></div>
            <div><div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:5px;"><span>Storage allocated</span><b>${cap.diskAllocatedGb} GB / ${cap.diskTotalGb} GB</b></div><div class="progress"><i style="width:${Math.min(100, Math.round(cap.diskAllocatedGb / cap.diskTotalGb * 100))}%"></i></div></div>
          </div>
        </div>
      </div>

      <div class="grid-main-side">
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">Hypervisor nodes</h3><p class="card-sub">${data.nodes.length} online</p></div><a href="/nodes" data-nav class="btn btn-sm">Manage nodes →</a></div>
          ${data.nodes.map((n) => `
            <div style="border:1px solid var(--border-light);border-radius:12px;padding:14px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:10px;">
              <div style="display:flex;align-items:center;gap:12px;">
                <div style="width:36px;height:36px;border-radius:10px;background:var(--green-soft);color:#059669;display:grid;place-items:center;">${IC.nodes}</div>
                <div><div style="display:flex;align-items:center;gap:7px;"><b>${esc(n.name)}</b> ${statusPill(n.status)}</div><div class="card-sub">${esc(n.region)} · ${esc(n.pve_version)} · UNL</div></div>
              </div>
              <div style="display:grid;grid-template-columns:repeat(3,82px);gap:12px;font-size:11px;">
                <div><div style="display:flex;justify-content:space-between;"><span>CPU</span><b>${n.cpu_pct}%</b></div><div class="progress green" style="margin-top:4px;"><i style="width:${Math.max(4,n.cpu_pct)}%"></i></div></div>
                <div><div style="display:flex;justify-content:space-between;"><span>RAM</span><b>${n.ram_pct}%</b></div><div class="progress blue" style="margin-top:4px;"><i style="width:${Math.max(4,n.ram_pct)}%"></i></div></div>
                <div><div style="display:flex;justify-content:space-between;"><span>DISK</span><b>${n.disk_pct}%</b></div><div class="progress amber" style="margin-top:4px;"><i style="width:${Math.max(4,n.disk_pct)}%"></i></div></div>
              </div>
            </div>
          `).join('')}
        </div>
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">Latest orders</h3><p class="card-sub">Recent deployments &amp; renewals.</p></div><a href="/billing" data-nav class="btn btn-sm">All orders →</a></div>
          ${data.orders.slice(0, 4).map((o) => `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--border-light);">
              <div><div style="font-weight:700;font-size:13px;">${esc(o.plan_name)} <span class="pill pill-gray pill-plain">${esc(o.engine)}</span></div><div style="font-size:11px;color:var(--text-faint);">${esc(o.order_code)} · ${esc(o.client_name||'')}</div></div>
              <div style="text-align:right;"><b style="font-size:13px;">${money(o.amount)}</b><div style="margin-top:2px;">${statusPill(o.status)}</div></div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
    renderShell('OVERVIEW', 'Overview', html);
    document.getElementById('ovProvBtn').onclick = () => openProvisionModal();
    appEl.querySelectorAll('[data-retry-order]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/v1/orders/${btn.dataset.retryOrder}/retry`, { method: 'POST' });
          toast('Order fulfilled successfully.');
          renderOverview();
        } catch (err) { toast(err.message, 'err'); }
      };
    });
  }

  // =========================================================================
  // INSTANCES LIST & DETAIL (all 7 tabs, zero alert()/confirm())
  // =========================================================================
  async function renderInstances() {
    const f = state.instFilter;
    const qs = new URLSearchParams({ mode: state.mode, status: f.status, engine: f.engine, q: f.q }).toString();
    const { instances } = await api(`/api/v1/instances?${qs}`);

    const html = `
      <div class="page-header">
        <div>
          <div class="page-kicker">${state.mode==='admin'?'ADMIN':'CLIENT'} / FLEET</div>
          <h1 class="page-title">Instances.</h1>
          <p class="page-sub">Every KVM virtual machine and LXC container across your cluster.</p>
        </div>
        ${['admin', 'staff'].includes(state.user?.role) && state.mode === 'admin'
          ? `<button class="btn btn-primary" id="instProvBtn">${IC.plus} Provision instance</button>`
          : `<a href="/pricing" data-nav class="btn btn-primary">${IC.plus} Order a VPS</a>`}
      </div>
      <div class="filter-bar">
        <div class="tab-pills">
          ${['all','running','stopped','suspended','error'].map((st) => `<button class="tab-pill ${f.status===st?'active':''}" data-ist="${st}">${st[0].toUpperCase()+st.slice(1)}</button>`).join('')}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <input class="input" id="instSearch" placeholder="Search host, IP, VMID..." value="${esc(f.q)}" style="width:210px;padding:7px 11px;" />
          <select class="select" id="instEngine" style="width:130px;padding:7px 10px;">
            <option value="all" ${f.engine==='all'?'selected':''}>All engines</option>
            <option value="kvm" ${f.engine==='kvm'?'selected':''}>KVM VM</option>
            <option value="lxc" ${f.engine==='lxc'?'selected':''}>LXC</option>
          </select>
        </div>
      </div>
      <div class="card" style="padding:0;overflow:hidden;">
        <div class="table-wrap"><table class="table">
          <thead><tr><th>INSTANCE</th><th>CLIENT</th><th>SPEC</th><th>PLACEMENT</th><th>STATUS</th><th>RENEWS</th><th style="text-align:right;">ACTION</th></tr></thead>
          <tbody>
            ${instances.length ? instances.map((i) => `
              <tr>
                <td><a href="/instances/${i.id}" data-nav style="font-weight:700;">${esc(i.hostname)}</a><div class="card-sub">${esc(i.engine)} · ${esc(i.os_name)}</div></td>
                <td><b>${esc(i.client_name||'—')}</b><div class="card-sub">${esc(i.client_email||'')}</div></td>
                <td><span class="pill pill-orange pill-plain">${esc(i.engine)}</span> <b>${i.vcpu}</b> · <b>${Math.round(i.ram_mb/1024)} GB</b> · <b>${i.disk_gb} GB</b></td>
                <td><b>${esc(i.node_name)}</b><div class="mono card-sub">${esc(i.primary_ipv4)} · #${i.vmid}</div></td>
                <td>${statusPill(i.status)}</td>
                <td style="font-size:12px;color:var(--text-muted);">${fmtDate(i.renews_at)}</td>
                <td style="text-align:right;"><a href="/instances/${i.id}" data-nav class="btn btn-sm">Manage →</a></td>
              </tr>
            `).join('') : `<tr><td colspan="7" style="text-align:center;padding:34px;color:var(--text-muted);">No matching instances found.</td></tr>`}
          </tbody>
        </table></div>
      </div>
    `;
    renderShell('INSTANCES', 'Instances', html);
    const ipb = document.getElementById('instProvBtn');
    if (ipb) ipb.onclick = () => openProvisionModal();
    appEl.querySelectorAll('[data-ist]').forEach((b) => b.onclick = () => { state.instFilter.status = b.dataset.ist; renderInstances(); });
    document.getElementById('instEngine').onchange = (e) => { state.instFilter.engine = e.target.value; renderInstances(); };
    document.getElementById('instSearch').onkeydown = (e) => { if (e.key === 'Enter') { state.instFilter.q = e.target.value; renderInstances(); } };
  }

  async function renderInstanceDetail(id) {
    const data = await api(`/api/v1/instances/${id}`);
    const i = data.instance;
    const isStaff = ['admin', 'staff'].includes(state.user.role);
    const tabs = [
      ['overview', IC.overview, 'Overview'],
      ['console', IC.terminal, 'Console'],
      ['files', IC.layers, 'Files'],
      ['access', IC.key, 'Access'],
      ['firewall', IC.shield, `Firewall ${data.firewall.length}`],
      ['snapshots', IC.camera, `Snapshots ${data.snapshots.length}`],
      ['backups', IC.backup, `Backups ${data.backups.length}`],
      ['manage', IC.settings, 'Manage'],
    ];

    const pgMatch = String(i.pinggy_url || '').match(/^(?:tcp:\/\/)?([^:/\s]+):(\d+)$/);
    const pgHost = pgMatch ? pgMatch[1] : '';
    const pgPort = pgMatch ? pgMatch[2] : (i.pinggy_port || '');
    const pgSshCmd = pgHost && pgPort ? `ssh ${i.root_user || 'root'}@${pgHost} -p ${pgPort}` : '';

    let tabHtml = '';
    if (state.instTab === 'overview') {
      tabHtml = `
        <div class="grid-main-side">
          <div style="display:flex;flex-direction:column;gap:16px;">
            <div class="grid-4" style="gap:12px;">
              <div class="card" style="padding:16px;"><div class="kpi-label">CPU LOAD</div><div class="kpi-value" style="font-size:24px;">${i.cpu_pct}%</div><div class="kpi-foot">${i.vcpu} vCPU</div></div>
              <div class="card" style="padding:16px;"><div class="kpi-label">MEMORY</div><div class="kpi-value" style="font-size:24px;">${i.ram_pct}%</div><div class="kpi-foot">${Math.round(i.ram_mb/1024)} GiB</div></div>
              <div class="card" style="padding:16px;"><div class="kpi-label">NETWORK</div><div class="kpi-value" style="font-size:24px;">${i.net_out_mbps} Mbps</div><div class="kpi-foot">in ${i.net_in_mbps} Mbps</div></div>
              <div class="card" style="padding:16px;"><div class="kpi-label">STORAGE</div><div class="kpi-value" style="font-size:24px;">${i.disk_gb} GB</div><div class="kpi-foot">${i.bandwidth_tb} TB transfer</div></div>
            </div>
            <div class="card"><div class="card-head"><div><h3 class="card-title">Resource utilisation</h3><p class="card-sub">Live CPU telemetry · last hour.</p></div><span class="pill pill-green">1H LIVE</span></div>${Charts.lineArea([0.5,0.6,0.9,0.7,0.8,0.6,1.1,0.8,0.9,0.7,0.8,1.0,0.8], '#10B981', 3)}</div>
            <div class="card"><div class="card-head"><div><h3 class="card-title">Network throughput</h3><p class="card-sub">Inbound &amp; outbound traffic in Mbps.</p></div></div>${Charts.lineArea([12,18,22,19,28,31,15,19,24,22,16,20,18], '#FF5A1F', 40)}</div>
          </div>
          <div style="display:flex;flex-direction:column;gap:16px;">
            <div class="card">
              <div class="card-head"><div><h3 class="card-title">Access credentials</h3><p class="card-sub">Root login for this instance.</p></div><span class="pill pill-green">SSH</span></div>
              <div class="field"><label>USERNAME</label><div style="display:flex;gap:6px;"><input class="input mono" readonly value="${esc(i.root_user)}" /><button class="btn btn-sm" data-copy="${esc(i.root_user)}">${IC.copy} Copy</button></div></div>
              <div class="field"><label>ROOT PASSWORD</label><div style="display:flex;gap:6px;"><input class="input mono" type="password" id="rootPwField" readonly value="${esc(i.root_password)}" /><button class="btn btn-sm" id="revealPwBtn">Reveal</button></div></div>
              <div style="background:#141311;color:#fff;border-radius:10px;padding:10px 12px;display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
                <code style="font-size:11.5px;color:#34D399;">$ ssh ${esc(i.root_user)}@${esc(i.primary_ipv4)}</code>
                <button class="btn btn-sm btn-ghost-dark" data-copy="ssh ${esc(i.root_user)}@${esc(i.primary_ipv4)}">Copy</button>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                <button type="button" class="btn btn-primary btn-sm" id="ovSshxBtn">${IC.terminal} SSHX Link</button>
                <button type="button" class="btn btn-sm" id="ovPinggyBtn">${IC.refresh} ${i.pinggy_status==='connected'?'Reconnect Pinggy':'Start Pinggy'}</button>
              </div>
              ${i.sshx_url ? `<div class="code-mock" style="margin-top:8px;font-size:10.5px;color:#34D399;word-break:break-all;">SSHX: ${esc(i.sshx_url)}</div>` : ''}
              ${i.pinggy_url ? `
                <div class="code-mock" style="margin-top:8px;font-size:10.5px;color:#FF8A5B;word-break:break-all;">
                  <div>Pinggy: ${esc(i.pinggy_url)}</div>
                  <div style="color:#34D399;margin-top:4px;display:flex;justify-content:space-between;align-items:center;gap:6px;">
                    <span>Password: <b>${esc(i.pinggy_password || 'generated on connect')}</b></span>
                    ${i.pinggy_password ? `<button type="button" class="btn btn-sm btn-ghost-dark" style="padding:2px 6px;font-size:10px;" data-copy="${esc(i.pinggy_password)}">Copy</button>` : ''}
                  </div>
                </div>
              ` : ''}
            </div>
            <div class="card">
              <div class="card-head"><h3 class="card-title">Instance details</h3><span class="pill pill-orange pill-plain">${esc(i.engine)}</span></div>
              <div style="font-size:12.5px;display:flex;flex-direction:column;gap:8px;">
                <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">OS</span><b>${esc(i.os_name)}</b></div>
                <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Primary IPv4</span><b class="mono">${esc(i.primary_ipv4)}</b></div>
                <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Gateway</span><b class="mono">${esc(i.gateway)}</b></div>
                <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">MAC</span><b class="mono">${esc(i.mac_address)}</b></div>
                <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Storage</span><b class="mono">${esc(i.storage_pool)}</b></div>
              </div>
            </div>
          </div>
        </div>
      `;
    } else if (state.instTab === 'console') {
      if (!state.termHistory.length) {
        state.termHistory = [
          `VPanel Cloud · Live container shell (${i.hostname})`,
          `Connected via Incus/LXC exec as ${i.root_user || 'root'}@${i.hostname}`,
        ];
      }
      tabHtml = `
        <div class="terminal-shell">
          <div class="terminal-head">
            <div style="display:flex;align-items:center;gap:10px;"><b style="color:#fff;">&gt;_ ${esc(i.hostname)}</b><span class="pill pill-green">CONNECTED</span></div>
            <div style="display:flex;gap:6px;"><button class="btn btn-sm btn-ghost-dark" id="termClearBtn">Clear</button><button class="btn btn-sm btn-ghost-dark" data-copy="ssh root@${esc(i.primary_ipv4)}">Copy SSH</button></div>
          </div>
          <div class="terminal-body" id="termOutput">${state.termHistory.map((l) => `<div>${esc(l)}</div>`).join('')}</div>
          <form class="terminal-input-row" id="termForm"><span style="color:#34D399;">root@${esc(i.hostname)}:~#</span><input id="termInput" placeholder="Enter command..." autocomplete="off" /></form>
        </div>
      `;
    } else if (state.instTab === 'files') {
      const fPath = state.filePath || '/root';
      const fRes = await api(`/api/v1/instances/${id}/files?path=${encodeURIComponent(fPath)}`).catch((err) => ({ ok: false, error: err.message, entries: [] }));
      tabHtml = `
        <div class="card">
          <div class="card-head">
            <div><h3 class="card-title">File Manager</h3><p class="card-sub mono">${esc(fPath)}</p></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button class="btn btn-sm" id="fmUpBtn">↑ Parent</button>
              <button class="btn btn-sm" id="fmRefreshBtn">${IC.refresh} Refresh</button>
              <button class="btn btn-primary btn-sm" id="fmNewFileBtn">${IC.plus} New file</button>
            </div>
          </div>
          ${!fRes.ok ? `<p class="card-sub" style="color:#EF4444;">${esc(fRes.error || fRes.output || 'Unable to list files inside container.')}</p>` : `
            <div class="table-wrap"><table class="table">
              <thead><tr><th>NAME</th><th>PERMS</th><th>SIZE</th><th>MODIFIED</th><th style="text-align:right;">ACTION</th></tr></thead>
              <tbody>${(fRes.entries || []).length ? fRes.entries.map((en) => `
                <tr>
                  <td>${en.isDir ? `<button class="btn btn-sm" data-fm-dir="${esc(en.path)}">📁 ${esc(en.name)}</button>` : `<button class="btn btn-sm" data-fm-open="${esc(en.path)}">📄 ${esc(en.name)}</button>`}</td>
                  <td class="mono card-sub">${esc(en.perms)}</td>
                  <td class="card-sub">${en.isDir ? '—' : `${en.size} B`}</td>
                  <td class="card-sub">${esc(en.modified)}</td>
                  <td style="text-align:right;"><button class="btn btn-sm btn-danger" data-fm-del="${esc(en.path)}">${IC.trash}</button></td>
                </tr>
              `).join('') : '<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-muted);">Directory is empty.</td></tr>'}</tbody>
            </table></div>
          `}
        </div>
      `;
    } else if (state.instTab === 'access') {
      tabHtml = `
        <div class="grid-2" style="margin-bottom:16px;">
          <div class="card">
            <div class="card-head"><div><h3 class="card-title">SSHX Web Session</h3><p class="card-sub">Instant browser-shared terminal link.</p></div><span class="pill ${i.sshx_url?'pill-green':'pill-gray'}">${i.sshx_url?'READY':'IDLE'}</span></div>
            ${i.sshx_url ? `<div class="code-mock" style="margin-bottom:10px;color:#34D399;word-break:break-all;">${esc(i.sshx_url)}</div>` : `<p class="card-sub" style="margin-bottom:12px;">Click generate to create a shareable SSHX link for ${esc(i.hostname)}.</p>`}
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button class="btn btn-primary btn-sm" id="genSshxBtn">${IC.terminal} ${i.sshx_url?'Regenerate SSHX link':'Generate SSHX link'}</button>
              ${i.sshx_url ? `<button class="btn btn-sm" data-copy="${esc(i.sshx_url)}">${IC.copy} Copy link</button>` : ''}
            </div>
          </div>

          <div class="card">
            <div class="card-head"><div><h3 class="card-title">Pinggy Tunnel</h3><p class="card-sub">Public TCP tunnel with 1-click reconnect.</p></div>${statusPill(i.pinggy_status === 'connected' ? 'running' : 'idle')}</div>
            ${pgHost ? `
              <div class="code-mock" style="margin-bottom:10px;font-size:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
                  <span><span style="color:#9CA3AF;">Host:</span> <b style="color:#FF8A5B;">${esc(pgHost)}</b></span>
                  <button type="button" class="btn btn-sm btn-ghost-dark" style="padding:2px 7px;font-size:10.5px;" data-copy="${esc(pgHost)}">Copy Host</button>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
                  <span><span style="color:#9CA3AF;">Port:</span> <b style="color:#fff;">${esc(pgPort)}</b> · <span style="color:#9CA3AF;">User:</span> <b style="color:#fff;">${esc(i.root_user || 'root')}</b></span>
                  <button type="button" class="btn btn-sm btn-ghost-dark" style="padding:2px 7px;font-size:10.5px;" data-copy="${esc(pgPort)}">Copy Port</button>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
                  <span><span style="color:#9CA3AF;">VPS Password:</span> <b style="color:#34D399;">${esc(i.root_password)}</b></span>
                  <button type="button" class="btn btn-sm btn-ghost-dark" style="padding:2px 7px;font-size:10.5px;" data-copy="${esc(i.root_password)}">Copy Pass</button>
                </div>
                <div style="color:#34D399;border-top:1px solid rgba(255,255,255,0.1);padding-top:6px;">$ ${esc(pgSshCmd)}</div>
              </div>
            ` : `<p class="card-sub" style="margin-bottom:12px;">Start a Pinggy tunnel to expose SSH port 22. Paste <b>Host</b> (without <code>tcp://</code>) and <b>Port</b> separately into Termius.</p>`}
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button class="btn btn-primary btn-sm" id="startPinggyBtn">${IC.play} ${pgHost?'New tunnel':'Start Pinggy'}</button>
              <button class="btn btn-sm" id="reconnectPinggyBtn">${IC.refresh} Reconnect tunnel</button>
              ${pgSshCmd ? `<button class="btn btn-sm" data-copy="${esc(pgSshCmd)}">${IC.copy} Copy SSH</button>` : ''}
            </div>
          </div>
        </div>
        <div class="grid-2">
          <div class="card">
            <h3 class="card-title" style="margin-bottom:8px;">Direct SSH &amp; Bridge</h3>
            <div class="code-mock" style="margin-bottom:12px;">
              <div>ssh ${esc(i.root_user)}@${esc(i.primary_ipv4)}</div>
              <div style="color:#FF8A5B;">sshx → incus exec ${esc(i.hostname)} -- bash -l</div>
            </div>
            <button class="btn btn-sm" data-copy="ssh ${esc(i.root_user)}@${esc(i.primary_ipv4)}">${IC.copy} Copy command</button>
          </div>
          <div class="card">
            <h3 class="card-title" style="margin-bottom:8px;">Bound IPv4 Addresses</h3>
            ${data.ips.length ? data.ips.map((ip) => `<div style="display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid var(--border-light);"><b class="mono">${esc(ip.ip)}</b>${statusPill(ip.status)}</div>`).join('') : `<p class="card-sub">${esc(i.primary_ipv4)}</p>`}
          </div>
        </div>
      `;
    } else if (state.instTab === 'firewall') {
      tabHtml = `
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">Firewall rules</h3><p class="card-sub">Dedicated nftables table (<code>inet atyro_isolation</code>).</p></div><button class="btn btn-primary btn-sm" id="addFwBtn">${IC.plus} Add rule</button></div>
          <div class="table-wrap"><table class="table">
            <thead><tr><th>DIR</th><th>ACTION</th><th>PROTO</th><th>PORT</th><th>SOURCE</th><th>COMMENT</th><th></th></tr></thead>
            <tbody>${data.firewall.map((r) => `<tr><td><span class="pill pill-gray pill-plain">${esc(r.direction)}</span></td><td><span class="pill ${r.action==='ACCEPT'?'pill-green':'pill-red'} pill-plain">${esc(r.action)}</span></td><td class="mono">${esc(r.protocol)}</td><td class="mono"><b>${esc(r.port)}</b></td><td class="mono">${esc(r.source)}</td><td>${esc(r.comment)}</td><td style="text-align:right;"><button class="btn btn-sm btn-danger" data-del-fw="${r.id}">${IC.trash}</button></td></tr>`).join('')}</tbody>
          </table></div>
        </div>
      `;
    } else if (state.instTab === 'snapshots') {
      tabHtml = `
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">Snapshots</h3><p class="card-sub">Point-in-time restore points.</p></div><button class="btn btn-primary btn-sm" id="takeSnapBtn">${IC.camera} Take snapshot</button></div>
          ${data.snapshots.length ? data.snapshots.map((sn) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:12px 0;border-bottom:1px solid var(--border-light);"><div><b>${esc(sn.name)}</b><div class="card-sub">${esc(sn.description)} · ${sn.size_mb} MB · ${timeAgo(sn.created_at)}</div></div><div style="display:flex;gap:8px;"><button class="btn btn-sm" data-rb-snap="${esc(sn.name)}">Rollback</button><button class="btn btn-sm btn-danger" data-del-snap="${sn.id}">${IC.trash}</button></div></div>`).join('') : '<p class="card-sub">No snapshots yet.</p>'}
        </div>
      `;
    } else if (state.instTab === 'backups') {
      tabHtml = `
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">Instance backups</h3><p class="card-sub">Off-guest vzdump archives.</p></div><button class="btn btn-primary btn-sm" id="runBkBtn">${IC.plus} Create backup</button></div>
          ${data.backups.length ? data.backups.map((b) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:12px 0;border-bottom:1px solid var(--border-light);"><div><b class="mono">${esc(b.name)}</b><div class="card-sub">${b.size_mb} MB · ${fmtDate(b.created_at)}</div></div>${statusPill(b.status)}</div>`).join('') : '<p class="card-sub">No backups yet.</p>'}
        </div>
      `;
    } else {
      tabHtml = `
        <div class="grid-main-side">
          <div style="display:flex;flex-direction:column;gap:16px;">
            <form class="card" id="resizeForm">
              <h3 class="card-title" style="margin-bottom:12px;">Resize resources</h3>
              <div class="grid-2" style="gap:10px;">
                <div class="field"><label>vCPU</label><input class="input" type="number" name="vcpu" value="${i.vcpu}" min="1" /></div>
                <div class="field"><label>Memory (MB)</label><input class="input" type="number" name="ram_mb" value="${i.ram_mb}" min="512" step="512" /></div>
                <div class="field"><label>Disk (GB)</label><input class="input" type="number" name="disk_gb" value="${i.disk_gb}" min="10" /></div>
                <div class="field"><label>Bandwidth (TB)</label><input class="input" type="number" name="bandwidth_tb" value="${i.bandwidth_tb}" min="1" /></div>
              </div>
              <button type="submit" class="btn btn-primary">Apply resize</button>
            </form>
            <form class="card" id="notesForm">
              <h3 class="card-title" style="margin-bottom:12px;">Billing &amp; operator notes</h3>
              <div class="grid-2" style="gap:10px;">
                <div class="field"><label>Monthly rate (${esc(state.settings.currency_symbol)})</label><input class="input" type="number" step="0.01" name="price_monthly" value="${i.price_monthly}" /></div>
                <div class="field"><label>Cycle</label><select class="select" name="billing_cycle"><option value="monthly" ${i.billing_cycle==='monthly'?'selected':''}>Monthly</option><option value="annual" ${i.billing_cycle==='annual'?'selected':''}>Annual</option></select></div>
              </div>
              <div class="field"><label>Notes</label><textarea class="textarea" rows="3" name="operator_notes">${esc(i.operator_notes)}</textarea></div>
              <button type="submit" class="btn btn-dark">Save settings</button>
            </form>
          </div>
          <div class="card" style="border-color:#FECACA;">
            <h3 class="card-title" style="color:#B91C1C;margin-bottom:6px;">Danger zone</h3>
            <p class="card-sub" style="margin-bottom:14px;">Deleting <b>${esc(i.hostname)}</b> permanently removes it and releases its IPv4 address.</p>
            <button type="button" class="btn btn-danger btn-full" id="deleteInstBtn">${IC.trash} Delete instance permanently</button>
          </div>
        </div>
      `;
    }

    const html = `
      <div style="margin-bottom:12px;"><a href="/instances" data-nav style="font-size:12.5px;color:var(--text-muted);font-weight:600;">← Back to instances</a></div>
      <div class="inst-hero">
        <div class="inst-hero-top">
          <div style="display:flex;align-items:center;gap:14px;">
            <div class="inst-badge">${esc((i.hostname||'S')[0].toUpperCase())}</div>
            <div>
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;"><h1 style="margin:0;font-size:26px;font-weight:800;">${esc(i.hostname)}</h1>${statusPill(i.status)}</div>
              <div style="font-size:12.5px;color:rgba(255,255,255,0.62);margin-top:3px;">${esc(i.engine.toUpperCase())} · ${esc(i.os_name)} · ${esc(i.node_name)}</div>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${i.status === 'running'
              ? `<button class="btn btn-ghost-dark btn-sm" data-op="restart">${IC.refresh} Restart</button><button class="btn btn-ghost-dark btn-sm" data-op="stop">${IC.stop} Stop</button>`
              : `<button class="btn btn-primary btn-sm" data-op="start">${IC.play} Start</button>`}
            <button class="btn btn-ghost-dark btn-sm" data-op="reinstall">Reinstall OS</button>
            ${isStaff ? `<button class="btn btn-sm" style="background:#3B1D1D;color:#FCA5A5;border-color:#7F1D1D;" data-op="${i.status==='suspended'?'unsuspend':'suspend'}">${i.status==='suspended'?'Unsuspend':'Suspend'}</button>` : ''}
          </div>
        </div>
        <div class="inst-hero-meta">
          <div><small>PRIMARY IPV4</small><b class="mono">${esc(i.primary_ipv4)}</b><span>${esc(i.mac_address)}</span></div>
          <div><small>HYPERVISOR NODE</small><b>${esc(i.node_name)} #${i.vmid}</b><span>online</span></div>
          <div><small>BILLING</small><b>${money(i.price_monthly)} /mo</b><span>Renews ${fmtDate(i.renews_at)}</span></div>
          <div><small>LAST ACTION</small><b>${esc(i.last_action)}</b><span>Created ${fmtDate(i.created_at)}</span></div>
        </div>
      </div>
      <div class="subtabs">${tabs.map(([k,ic,l]) => `<button class="subtab ${state.instTab===k?'active':''}" data-it="${k}">${ic}<span>${l}</span></button>`).join('')}</div>
      ${tabHtml}
    `;

    renderShell('INSTANCES', i.hostname, html);
    appEl.querySelectorAll('[data-it]').forEach((b) => b.onclick = () => { state.instTab = b.dataset.it; renderInstanceDetail(id); });
    appEl.querySelectorAll('[data-op]').forEach((b) => b.onclick = async () => {
      const op = b.dataset.op;
      if (op === 'reinstall') {
        const { templates } = await api('/api/v1/templates');
        openModal(`Reinstall OS — ${i.hostname}`, `
          <form id="reinstForm">
            <p class="card-sub" style="margin-bottom:12px;">Select a new operating system template. A fresh root password will be generated automatically.</p>
            <div class="field"><label>Operating System</label>
              <select class="select" name="template_id">
                ${templates.filter(t => t.enabled).map(t => `<option value="${t.id}">${esc(t.name)} (${esc(t.engine.toUpperCase())})</option>`).join('')}
              </select>
            </div>
          </form>
        `, `<button class="btn" id="riCan">Cancel</button><button class="btn btn-danger" id="riGo">Reinstall OS</button>`);
        document.getElementById('riCan').onclick = closeModal;
        document.getElementById('riGo').onclick = async () => {
          const payload = Object.fromEntries(new FormData(document.getElementById('reinstForm')).entries());
          closeModal();
          showDeployOverlay(`Reinstalling ${i.hostname}...`, 'Applying selected OS template and regenerating root credentials...');
          try {
            await api(`/api/v1/instances/${id}/action`, { method: 'POST', body: { op: 'reinstall', template_id: Number(payload.template_id) } });
            hideDeployOverlay();
            toast('OS reinstalled successfully with a new root password.');
            renderInstanceDetail(id);
          } catch (err) { hideDeployOverlay(); toast(err.message, 'err'); }
        };
        return;
      }
      try { await api(`/api/v1/instances/${id}/action`, { method: 'POST', body: { op } }); toast(`Action "${op}" completed.`); renderInstanceDetail(id); } catch (err) { toast(err.message, 'err'); }
    });
    const ovSshx = document.getElementById('ovSshxBtn');
    if (ovSshx) ovSshx.onclick = async () => {
      showDeployOverlay('Starting isolated SSHX...', `Launching SSHX inside ${i.hostname} container...`);
      try {
        const res = await api(`/api/v1/instances/${id}/sshx`, { method: 'POST' });
        hideDeployOverlay();
        copyText(res.sshx_url);
        toast('Live SSHX session started inside VPS & copied!');
        renderInstanceDetail(id);
      } catch (err) { hideDeployOverlay(); toast(err.message, 'err'); }
    };
    const ovPinggy = document.getElementById('ovPinggyBtn');
    if (ovPinggy) ovPinggy.onclick = async () => {
      showDeployOverlay('Connecting Pinggy Tunnel...', `Forwarding SSH port 22 from ${i.hostname}...`);
      try {
        const endpoint = i.pinggy_status === 'connected' ? 'pinggy/reconnect' : 'pinggy';
        const res = await api(`/api/v1/instances/${id}/${endpoint}`, { method: 'POST' });
        hideDeployOverlay();
        copyText(res.ssh_command || res.pinggy_url);
        toast(`Live Pinggy SSH ready: ${res.ssh_command || res.pinggy_url}`);
        renderInstanceDetail(id);
      } catch (err) { hideDeployOverlay(); toast(err.message, 'err'); }
    };
    appEl.querySelectorAll('[data-copy]').forEach((b) => b.onclick = () => { copyText(b.dataset.copy); });
    const fmUp = document.getElementById('fmUpBtn');
    if (fmUp) fmUp.onclick = () => {
      const cur = (state.filePath || '/root').replace(/\/+$/, '');
      const parent = cur.includes('/') ? (cur.slice(0, cur.lastIndexOf('/')) || '/') : '/';
      state.filePath = parent;
      renderInstanceDetail(id);
    };
    const fmRef = document.getElementById('fmRefreshBtn');
    if (fmRef) fmRef.onclick = () => renderInstanceDetail(id);
    appEl.querySelectorAll('[data-fm-dir]').forEach((b) => b.onclick = () => { state.filePath = b.dataset.fmDir; renderInstanceDetail(id); });
    appEl.querySelectorAll('[data-fm-open]').forEach((b) => b.onclick = async () => {
      try {
        const res = await api(`/api/v1/instances/${id}/files/read?path=${encodeURIComponent(b.dataset.fmOpen)}`);
        openModal(`Edit ${b.dataset.fmOpen}`, `<textarea class="textarea mono" id="fmEditor" rows="14">${esc(res.content || '')}</textarea>`, `<button class="btn" id="fmCan">Close</button><button class="btn btn-primary" id="fmSave">Save file</button>`, '680px');
        document.getElementById('fmCan').onclick = closeModal;
        document.getElementById('fmSave').onclick = async () => {
          await api(`/api/v1/instances/${id}/files/write`, { method: 'POST', body: { path: b.dataset.fmOpen, content: document.getElementById('fmEditor').value } });
          closeModal(); toast('File saved inside container');
        };
      } catch (err) { toast(err.message, 'err'); }
    });
    appEl.querySelectorAll('[data-fm-del]').forEach((b) => b.onclick = () => confirmModal('Delete file', `Delete ${b.dataset.fmDel} inside ${i.hostname}?`, 'Delete', async () => {
      await api(`/api/v1/instances/${id}/files/delete`, { method: 'POST', body: { path: b.dataset.fmDel } });
      toast('Deleted'); renderInstanceDetail(id);
    }));
    const fmNew = document.getElementById('fmNewFileBtn');
    if (fmNew) fmNew.onclick = () => {
      openModal('New file', `<div class="field"><label>File name</label><input class="input mono" id="fmNewName" placeholder="app.py" /></div><div class="field"><label>Content</label><textarea class="textarea mono" id="fmNewContent" rows="8"></textarea></div>`, `<button class="btn" id="fmNCan">Cancel</button><button class="btn btn-primary" id="fmNSave">Create</button>`);
      document.getElementById('fmNCan').onclick = closeModal;
      document.getElementById('fmNSave').onclick = async () => {
        const fn = document.getElementById('fmNewName').value.trim();
        if (!fn) return;
        const full = `${(state.filePath || '/root').replace(/\/$/, '')}/${fn}`;
        await api(`/api/v1/instances/${id}/files/write`, { method: 'POST', body: { path: full, content: document.getElementById('fmNewContent').value } });
        closeModal(); toast('File created'); renderInstanceDetail(id);
      };
    };
    const rev = document.getElementById('revealPwBtn');
    if (rev) rev.onclick = () => { const f = document.getElementById('rootPwField'); f.type = f.type === 'password' ? 'text' : 'password'; rev.textContent = f.type === 'password' ? 'Reveal' : 'Hide'; };
    const termForm = document.getElementById('termForm');
    if (termForm) {
      document.getElementById('termClearBtn').onclick = () => { state.termHistory = []; renderInstanceDetail(id); };
      termForm.onsubmit = async (e) => {
        e.preventDefault();
        const inputEl = document.getElementById('termInput');
        const cmd = inputEl.value.trim();
        if (!cmd) return;
        inputEl.value = '';
        if (cmd === 'clear') { state.termHistory = []; renderInstanceDetail(id); return; }
        state.termHistory.push(`root@${i.hostname}:~# ${cmd}`);
        renderInstanceDetail(id);
        try {
          const res = await api(`/api/v1/instances/${id}/exec`, { method: 'POST', body: { command: cmd } });
          const outLines = String(res.output || '').split('\n');
          for (const ln of outLines) {
            if (ln.length) state.termHistory.push(ln);
          }
          if (!outLines.some(l => l.length)) state.termHistory.push('(done)');
        } catch (err) {
          state.termHistory.push(`[Error] ${err.message}`);
        }
        renderInstanceDetail(id);
        setTimeout(() => {
          const outBox = document.getElementById('termOutput');
          if (outBox) outBox.scrollTop = outBox.scrollHeight;
          document.getElementById('termInput')?.focus();
        }, 15);
      };
    }
    const addFw = document.getElementById('addFwBtn');
    if (addFw) addFw.onclick = () => {
      openModal('Add firewall rule', `<form id="fwModalForm"><div class="grid-2" style="gap:10px;"><div class="field"><label>Direction</label><select class="select" name="direction"><option>IN</option><option>OUT</option></select></div><div class="field"><label>Action</label><select class="select" name="action"><option>ACCEPT</option><option>DROP</option></select></div><div class="field"><label>Protocol</label><select class="select" name="protocol"><option>tcp</option><option>udp</option><option>icmp</option></select></div><div class="field"><label>Port(s)</label><input class="input" name="port" placeholder="443" required /></div></div><div class="field"><label>Source CIDR</label><input class="input" name="source" value="0.0.0.0/0" /></div><div class="field"><label>Comment</label><input class="input" name="comment" placeholder="HTTPS" /></div></form>`, `<button class="btn" id="fwCan">Cancel</button><button class="btn btn-primary" id="saveFwBtn">Add rule</button>`);
      document.getElementById('fwCan').onclick = closeModal;
      document.getElementById('saveFwBtn').onclick = async () => {
        await api(`/api/v1/instances/${id}/firewall`, { method: 'POST', body: Object.fromEntries(new FormData(document.getElementById('fwModalForm')).entries()) });
        closeModal(); toast('Firewall rule added'); renderInstanceDetail(id);
      };
    };
    appEl.querySelectorAll('[data-del-fw]').forEach((b) => b.onclick = async () => { await api(`/api/v1/firewall/${b.dataset.delFw}`, { method: 'DELETE' }); toast('Rule removed'); renderInstanceDetail(id); });
    appEl.querySelectorAll('[data-rb-snap]').forEach((b) => b.onclick = () => confirmModal('Rollback snapshot', `Restore ${i.hostname} to snapshot "${b.dataset.rbSnap}"? Current state will be replaced.`, 'Rollback', () => toast(`Rollback to ${b.dataset.rbSnap} queued.`)));
    const takeSnap = document.getElementById('takeSnapBtn');
    if (takeSnap) takeSnap.onclick = async () => { await api(`/api/v1/instances/${id}/snapshots`, { method: 'POST', body: { name: 'snap-' + Date.now().toString().slice(-4) } }); toast('Snapshot created'); renderInstanceDetail(id); };
    appEl.querySelectorAll('[data-del-snap]').forEach((b) => b.onclick = async () => { await api(`/api/v1/snapshots/${b.dataset.delSnap}`, { method: 'DELETE' }); toast('Snapshot deleted'); renderInstanceDetail(id); });
    const runBk = document.getElementById('runBkBtn');
    if (runBk) runBk.onclick = async () => { await api('/api/v1/backups', { method: 'POST', body: { scope: 'instance', instance_id: id } }); toast('Backup created'); renderInstanceDetail(id); };
    const rf = document.getElementById('resizeForm');
    if (rf) rf.onsubmit = async (e) => { e.preventDefault(); await api(`/api/v1/instances/${id}`, { method: 'PATCH', body: Object.fromEntries(new FormData(rf).entries()) }); toast('Resources updated'); renderInstanceDetail(id); };
    const nf = document.getElementById('notesForm');
    if (nf) nf.onsubmit = async (e) => { e.preventDefault(); await api(`/api/v1/instances/${id}`, { method: 'PATCH', body: Object.fromEntries(new FormData(nf).entries()) }); toast('Settings saved'); renderInstanceDetail(id); };
    const delBtn = document.getElementById('deleteInstBtn');
    if (delBtn) delBtn.onclick = () => confirmModal('Delete instance permanently', `Destroy ${i.hostname} and release IPv4 ${i.primary_ipv4}? This cannot be undone.`, 'Delete permanently', async () => {
      await api(`/api/v1/instances/${id}`, { method: 'DELETE' }); toast('Instance deleted'); navigate('/instances');
    });
    const genSshx = document.getElementById('genSshxBtn');
    if (genSshx) genSshx.onclick = async () => {
      showDeployOverlay('Starting isolated SSHX...', `Launching SSHX inside ${i.hostname} container...`);
      try {
        const res = await api(`/api/v1/instances/${id}/sshx`, { method: 'POST' });
        hideDeployOverlay();
        copyText(res.sshx_url);
        toast('Live SSHX session started inside VPS & copied!');
        renderInstanceDetail(id);
      } catch (err) { hideDeployOverlay(); toast(err.message, 'err'); }
    };
    const startPinggy = document.getElementById('startPinggyBtn');
    if (startPinggy) startPinggy.onclick = async () => {
      showDeployOverlay('Starting Pinggy Tunnel...', `Forwarding SSH port 22 from ${i.hostname}...`);
      try {
        const res = await api(`/api/v1/instances/${id}/pinggy`, { method: 'POST' });
        hideDeployOverlay();
        copyText(res.ssh_command || res.pinggy_url);
        toast(`Live Pinggy SSH ready on port ${res.pinggy_port}!`);
        renderInstanceDetail(id);
      } catch (err) { hideDeployOverlay(); toast(err.message, 'err'); }
    };
    const recPinggy = document.getElementById('reconnectPinggyBtn');
    if (recPinggy) recPinggy.onclick = async () => {
      showDeployOverlay('Reconnecting Pinggy Tunnel...', `Rotating live SSH tunnel for ${i.hostname}...`);
      try {
        const res = await api(`/api/v1/instances/${id}/pinggy/reconnect`, { method: 'POST' });
        hideDeployOverlay();
        copyText(res.ssh_command || res.pinggy_url);
        toast(`Live Pinggy SSH reconnected: ${res.ssh_command || res.pinggy_url}`);
        renderInstanceDetail(id);
      } catch (err) { hideDeployOverlay(); toast(err.message, 'err'); }
    };
  }

  // =========================================================================
  // NODES
  // =========================================================================
  async function renderNodes() {
    const { nodes } = await api('/api/v1/nodes');
    const html = `
      <div class="page-header">
        <div><div class="page-kicker">ADMIN / INFRASTRUCTURE</div><h1 class="page-title">Hypervisor nodes.</h1><p class="page-sub">Manage your local host and connect Proxmox VE or normal Linux VPS nodes.</p></div>
        <div class="page-actions">
          <button class="btn btn-primary" id="addNodeBtn">${IC.plus} Add node</button>
        </div>
      </div>
      <div class="grid-2">
        ${nodes.map((n) => `
          <div class="card">
            <div class="card-head">
              <div><div style="display:flex;align-items:center;gap:8px;"><b style="font-size:17px;">${esc(n.name)}</b> ${statusPill(n.maintenance?'suspended':n.status)}</div><div class="card-sub">${esc(n.region)} · ${esc(n.pve_version)} · ${esc(n.host)}</div></div>
              <button class="btn btn-sm" data-maint="${n.id}">${n.maintenance?'Resume':'Maintenance'}</button>
            </div>
            <div style="display:flex;gap:6px;margin-bottom:12px;">${n.engine_kvm?'<span class="pill pill-orange pill-plain">KVM</span>':''}${n.engine_lxc?'<span class="pill pill-gray pill-plain">LXC</span>':''}${n.engine_incus?'<span class="pill pill-blue pill-plain">INCUS</span>':''}<span class="pill pill-green">API READY</span></div>
            <div class="grid-3" style="gap:10px;">
              <div style="background:var(--bg-subtle);padding:10px;border-radius:10px;"><div class="kpi-label" style="margin-bottom:3px;">VCPU</div><b>${n.vcpu_allocated}/${n.vcpu_total}</b></div>
              <div style="background:var(--bg-subtle);padding:10px;border-radius:10px;"><div class="kpi-label" style="margin-bottom:3px;">RAM</div><b>${n.ram_pct}%</b></div>
              <div style="background:var(--bg-subtle);padding:10px;border-radius:10px;"><div class="kpi-label" style="margin-bottom:3px;">DISK</div><b>${n.disk_pct}%</b></div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
    renderShell('NODES', 'Nodes', html);
    appEl.querySelectorAll('[data-maint]').forEach((b) => b.onclick = async () => { await api(`/api/v1/nodes/${b.dataset.maint}/toggle-maintenance`, { method: 'POST' }); toast('Node updated'); renderNodes(); });
    document.getElementById('addNodeBtn').onclick = () => {
      openModal('Add node', `
        <form id="nodeForm">
          <label style="display:flex;gap:10px;align-items:flex-start;padding:12px;border:1px solid var(--orange-border);background:var(--orange-soft);border-radius:11px;margin-bottom:14px;cursor:pointer;">
            <input type="checkbox" name="is_proxmox" id="nmIsProxmox" style="margin-top:3px;accent-color:var(--orange);" />
            <span>
              <b style="display:block;font-size:13px;">Proxmox OS is already installed on this node</b>
              <span class="card-sub" style="display:block;">Ticked: managed via Proxmox VE API (KVM &amp; native LXC). Unticked: plain Linux VPS managed over SSH (LXC-first, Incus auto-fallback).</span>
            </span>
          </label>

          <div class="grid-2" style="gap:10px;margin-bottom:14px;">
            <label style="border:1.5px solid var(--orange);background:var(--orange-soft);border-radius:11px;padding:12px;cursor:pointer;display:block;" id="nmCardLocal">
              <input type="radio" name="target_mode" value="local" checked style="margin-right:6px;accent-color:var(--orange);" />
              <b>This machine</b>
              <div class="card-sub" style="margin-top:3px;">Uses loopback address and auto-detects hostname &amp; hardware.</div>
            </label>
            <label style="border:1.5px solid var(--border-light);border-radius:11px;padding:12px;cursor:pointer;display:block;" id="nmCardRemote">
              <input type="radio" name="target_mode" value="remote" style="margin-right:6px;accent-color:var(--orange);" />
              <b>Another machine</b>
              <div class="card-sub" style="margin-top:3px;">Remote Proxmox VE or normal Linux VPS over HTTPS/SSH.</div>
            </label>
          </div>

          <div class="grid-2" style="gap:10px;">
            <div class="field"><label>Display name</label><input class="input" name="display_name" placeholder="Helsinki-PVE-01" required /></div>
            <div class="field"><label>Node name (optional)</label><input class="input mono" name="name" placeholder="auto-detect" /></div>
            <div class="field"><label>Location label</label><input class="input" name="region" placeholder="Helsinki, FI" /></div>
            <div class="field"><label>Country code</label><input class="input" name="country_code" placeholder="FI" maxlength="5" /></div>
          </div>

          <div id="nmProxmoxBox" style="display:none;border:1px solid var(--border-light);border-radius:11px;padding:12px;margin-bottom:12px;">
            <div class="kpi-label" style="margin-bottom:8px;">PROXMOX API CONNECTION</div>
            <div class="grid-2" style="gap:10px;">
              <div class="field"><label>API URL</label><input class="input mono" name="api_endpoint" placeholder="https://127.0.0.1:8006" /></div>
              <div class="field"><label>API token ID</label><input class="input mono" name="api_token" placeholder="root@pam!nexus" /></div>
              <div class="field"><label>API token secret</label><input class="input mono" type="password" name="api_token_secret" placeholder="xxxxxxxx-xxxx-xxxx-xxxx" /></div>
              <div class="field"><label style="margin-top:20px;display:flex;align-items:center;gap:6px;"><input type="checkbox" name="verify_tls" /> Verify TLS certificate</label></div>
            </div>
          </div>

          <div class="grid-2" style="gap:10px;">
            <div class="field"><label>Storage pool (optional)</label><input class="input mono" name="storage_pool" placeholder="auto (e.g. local-lvm)" /></div>
            <div class="field"><label>Network bridge (optional)</label><input class="input mono" name="network_bridge" placeholder="auto (e.g. vmbr0)" /></div>
          </div>

          <details style="border:1px solid var(--border-light);border-radius:11px;padding:10px 12px;margin-bottom:12px;" open>
            <summary style="cursor:pointer;font-size:11px;font-weight:700;letter-spacing:0.06em;color:var(--orange);">SSH ACCESS — FOR TEXT CONSOLE &amp; SSHX / PINGGY</summary>
            <div class="grid-3" style="gap:8px;margin-top:10px;">
              <div class="field"><label>SSH host</label><input class="input mono" name="ssh_host" placeholder="203.0.113.20" /></div>
              <div class="field"><label>SSH port</label><input class="input" type="number" name="ssh_port" value="22" /></div>
              <div class="field"><label>SSH user</label><input class="input" name="ssh_user" value="root" /></div>
            </div>
            <div class="grid-2" style="gap:8px;">
              <div class="field"><label>SSH password</label><input class="input" type="password" name="ssh_password" placeholder="••••••••••••" /></div>
              <div class="field"><label>...or private key</label><textarea class="textarea mono" name="ssh_private_key" rows="2" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"></textarea></div>
            </div>
          </details>

          <div class="field"><label>Notes</label><textarea class="textarea" name="notes" rows="2" placeholder="Maintenance window, hardware notes..."></textarea></div>
        </form>
      `, `<button class="btn" id="nCan">Cancel</button><button class="btn btn-primary" id="saveNodeBtn">${IC.shield} Test &amp; add node</button>`, '620px');

      const pveChk = document.getElementById('nmIsProxmox');
      const pveBox = document.getElementById('nmProxmoxBox');
      pveChk.onchange = () => { pveBox.style.display = pveChk.checked ? 'block' : 'none'; };
      document.getElementById('nCan').onclick = closeModal;
      document.getElementById('saveNodeBtn').onclick = async () => {
        const fd = Object.fromEntries(new FormData(document.getElementById('nodeForm')).entries());
        fd.is_proxmox = pveChk.checked;
        fd.is_local = fd.target_mode === 'local';
        fd.verify_tls = Boolean(fd.verify_tls);
        fd.host = fd.ssh_host || (fd.is_local ? '127.0.0.1' : '');
        try {
          await api('/api/v1/nodes', { method: 'POST', body: fd });
          closeModal();
          toast('Node tested and added successfully.');
          renderNodes();
        } catch (err) { toast(err.message, 'err'); }
      };
    };
  }

  // =========================================================================
  // IPV4 MANAGER (Separate Tabs: Addresses | Pools | Providers | L3 Deployments)
  // =========================================================================
  async function renderIpv4() {
    const f = state.ipv4Filter;
    const data = await api(`/api/v1/ipv4?${new URLSearchParams(f).toString()}`);

    let tabBody = '';
    if (state.ipv4Tab === 'addresses') {
      tabBody = `
        <div class="card" style="padding:0;overflow:hidden;">
          <div style="padding:14px 18px;border-bottom:1px solid var(--border-light);display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div class="tab-pills">
              ${[['all',data.counts.all],['assigned',data.counts.assigned],['available',data.counts.available],['reserved',data.counts.reserved]].map(([st,c]) => `<button class="tab-pill ${f.status===st?'active':''}" data-ipst="${st}">${st[0].toUpperCase()+st.slice(1)} <span class="cnt">${c}</span></button>`).join('')}
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <input class="input" id="ipSearch" placeholder="Search IP, host, note..." value="${esc(f.q)}" style="width:220px;padding:6px 10px;" />
              <select class="select" id="ipPool" style="width:160px;padding:6px 10px;">
                <option value="all">All pools</option>
                ${data.pools.map((p) => `<option value="${p.id}" ${String(f.pool_id)===String(p.id)?'selected':''}>${esc(p.name)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="table-wrap"><table class="table">
            <thead><tr><th>ADDRESS</th><th>POOL</th><th>INSTANCE</th><th>NOTES</th><th>STATUS</th><th style="text-align:right;">ACTIONS</th></tr></thead>
            <tbody>${data.addresses.slice(0,50).map((a) => `<tr><td class="mono"><b>${esc(a.ip)}</b></td><td>${esc(a.pool_name)}</td><td>${a.instance_hostname?`<a href="/instances/${a.instance_id}" data-nav style="color:var(--orange);font-weight:600;">${esc(a.instance_hostname)}</a>`:'—'}</td><td class="card-sub">${esc(a.notes||'—')}</td><td>${statusPill(a.status)}</td><td style="text-align:right;">${a.status==='available'?`<button class="btn btn-primary btn-sm" data-ipop="assign" data-ipid="${a.id}">Assign</button> <button class="btn btn-sm" data-ipop="reserve" data-ipid="${a.id}">Reserve</button>`:`<button class="btn btn-sm" data-ipop="release" data-ipid="${a.id}">Release</button>`}</td></tr>`).join('')}</tbody>
          </table></div>
        </div>
      `;
    } else if (state.ipv4Tab === 'pools') {
      tabBody = `<div class="grid-2">${data.pools.map((p) => `<div class="card"><div class="card-head"><div><b>${esc(p.name)}</b> <span class="pill pill-orange pill-plain">${esc(p.pool_type)}</span><div class="card-sub mono">${esc(p.cidr)} · gw ${esc(p.gateway)}</div></div><span class="pill pill-green">${p.available_ips} FREE</span></div><div class="progress green"><i style="width:${p.total_ips?Math.round(p.assigned_ips/p.total_ips*100):0}%"></i></div><div class="card-sub" style="margin-top:8px;">${p.assigned_ips} assigned · ${p.available_ips} free · ${p.total_ips} total</div></div>`).join('')}</div>`;
    } else if (state.ipv4Tab === 'providers') {
      tabBody = `<div class="grid-2">${data.providers.map((rp) => `<div class="card"><div class="card-head"><b>${esc(rp.name)}</b><span class="pill pill-dark pill-plain">${esc(rp.mode)}</span></div><p class="card-sub" style="margin-bottom:10px;">${esc(rp.notes)}</p><div style="font-size:12px;display:flex;gap:16px;flex-wrap:wrap;"><span>MTU <b>${rp.default_mtu}</b></span><span>Proxy ARP: <b>${rp.supports_proxy_arp?'Yes':'No'}</b></span><span class="mono">${esc(rp.wg_endpoint||'—')}</span></div></div>`).join('')}</div>`;
    } else {
      tabBody = `<div class="card" style="padding:0;overflow:hidden;"><table class="table"><thead><tr><th>IPV4</th><th>ADAPTER</th><th>TRANSPORT</th><th>TOKEN PREFIX</th><th>STATUS</th><th>EXPIRES</th></tr></thead><tbody>${data.deployments.length ? data.deployments.map((d) => `<tr><td class="mono"><b>${esc(d.ip_address)}</b></td><td>${esc(d.adapter)}</td><td>${esc(d.transport)}</td><td class="mono">${esc(d.token_prefix)}...</td><td>${statusPill(d.status)}</td><td style="font-size:12px;">${fmtDate(d.expires_at)}</td></tr>`).join('') : `<tr><td colspan="6" style="padding:26px;text-align:center;color:var(--text-muted);">No tokens issued yet. Click "Issue enrollment token" above.</td></tr>`}</tbody></table></div>`;
    }

    const html = `
      <div class="page-header">
        <div><div class="page-kicker">ATYRO CLOUD / NETWORKING</div><h1 class="page-title">IPv4 Manager.</h1><p class="page-sub">Manage addresses, CIDR pools, routing providers and Layer-3 tunnel tokens in dedicated tabs.</p></div>
        <div class="page-actions"><button class="btn" id="issueEnrBtn">${IC.key} Issue enrollment token</button><button class="btn btn-primary" id="addPoolBtn">${IC.plus} Add pool</button></div>
      </div>
      <div class="subtabs">
        ${[['addresses',`Addresses (${data.counts.all})`],['pools',`IP Pools (${data.pools.length})`],['providers','Routing Providers'],['deployments','L3 Deployments']].map(([k,l]) => `<button class="subtab ${state.ipv4Tab===k?'active':''}" data-ipv4t="${k}">${l}</button>`).join('')}
      </div>
      ${tabBody}
    `;
    renderShell('IPV4 MANAGER', 'IPv4 Manager', html);
    appEl.querySelectorAll('[data-ipv4t]').forEach((b) => b.onclick = () => { state.ipv4Tab = b.dataset.ipv4t; renderIpv4(); });
    appEl.querySelectorAll('[data-ipst]').forEach((b) => b.onclick = () => { state.ipv4Filter.status = b.dataset.ipst; renderIpv4(); });
    const ipPool = document.getElementById('ipPool');
    if (ipPool) ipPool.onchange = (e) => { state.ipv4Filter.pool_id = e.target.value; renderIpv4(); };
    const ipSearch = document.getElementById('ipSearch');
    if (ipSearch) ipSearch.onkeydown = (e) => { if (e.key === 'Enter') { state.ipv4Filter.q = e.target.value; renderIpv4(); } };
    appEl.querySelectorAll('[data-ipop]').forEach((b) => b.onclick = async () => { await api(`/api/v1/ipv4/${b.dataset.ipid}/action`, { method: 'POST', body: { op: b.dataset.ipop } }); toast('IPv4 updated'); renderIpv4(); });
    document.getElementById('issueEnrBtn').onclick = () => {
      openModal('Issue enrollment token', `<form id="enrForm"><div class="field"><label>Target IPv4 (/32)</label><input class="input mono" name="ip_address" value="10.200.0.27" required /></div><div class="grid-2" style="gap:10px;"><div class="field"><label>Adapter</label><select class="select" name="adapter"><option value="proxmox">proxmox</option><option value="kvm">kvm</option><option value="vps_linux">vps_linux</option><option value="docker">docker</option></select></div><div class="field"><label>Transport</label><select class="select" name="transport"><option value="wireguard_tls">WireGuard + TLS 443</option><option value="wireguard">WireGuard UDP</option><option value="tcp_tls">TCP/TLS 1.3</option></select></div></div></form><div id="enrResult"></div>`, `<button class="btn" id="eCan">Close</button><button class="btn btn-primary" id="genEnrBtn">Generate token</button>`);
      document.getElementById('eCan').onclick = closeModal;
      document.getElementById('genEnrBtn').onclick = async () => {
        const res = await api('/api/v1/ipv4/deploy-token', { method: 'POST', body: Object.fromEntries(new FormData(document.getElementById('enrForm')).entries()) });
        document.getElementById('enrResult').innerHTML = `<div class="code-mock" style="margin-top:12px;"><div style="color:#34D399;">Single-use token:</div><div>${esc(res.token)}</div><div style="color:#9CA3AF;margin-top:6px;">Install command:</div><div>${esc(res.command)}</div></div>`;
        toast('Token issued');
      };
    };
    document.getElementById('addPoolBtn').onclick = async () => {
      const { nodes } = await api('/api/v1/nodes');
      openModal('Add IPv4 pool', `
        <p class="card-sub" style="margin:0 0 14px;">Addresses are generated automatically from the CIDR. The gateway defaults to the first usable host (.1).</p>
        <form id="poolForm">
          <div class="field"><label>Pool name</label><input class="input" name="name" placeholder="Helsinki Public /27" required /></div>
          <div class="grid-2" style="gap:10px;">
            <div class="field"><label>CIDR block</label><input class="input mono" name="cidr" placeholder="203.0.113.0/29" required /></div>
            <div class="field"><label>Gateway (optional)</label><input class="input mono" name="gateway" placeholder="Auto · first usable host" /></div>
            <div class="field"><label>VLAN tag (optional)</label><input class="input" name="vlan_tag" placeholder="100" /></div>
            <div class="field"><label>Datacenter label</label><input class="input" name="datacenter_label" placeholder="HEL1" /></div>
            <div class="field"><label>Bind to node (optional)</label>
              <select class="select" name="node_id">
                <option value="">Any node (fallback pool)</option>
                ${nodes.map(n => `<option value="${n.id}">${esc(n.display_name || n.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field"><label>Network bridge</label><input class="input mono" name="network_bridge" value="vmbr0" /></div>
          </div>
          <div class="field"><label>Description (optional)</label><textarea class="textarea" name="description" rows="2" placeholder="Uplink, upstream provider, reverse DNS zone..."></textarea></div>
        </form>
      `, `<button class="btn" id="pCan">Cancel</button><button class="btn btn-primary" id="savePoolBtn">${IC.plus} Create pool &amp; generate addresses</button>`, '560px');
      document.getElementById('pCan').onclick = closeModal;
      document.getElementById('savePoolBtn').onclick = async () => {
        try {
          const res = await api('/api/v1/ipv4/pools', { method: 'POST', body: Object.fromEntries(new FormData(document.getElementById('poolForm')).entries()) });
          closeModal();
          toast(`Pool created · ${res.generated_ips || 0} usable IPv4 addresses generated!`);
          renderIpv4();
        } catch (err) { toast(err.message, 'err'); }
      };
    };
  }

  // =========================================================================
  // TEMPLATES & PLANS (with Edit Plan!)
  // =========================================================================
  async function renderTemplates() {
    const { templates } = await api('/api/v1/templates');
    const filtered = templates.filter((t) => state.tplFilter === 'all' || t.engine === state.tplFilter);
    const html = `
      <div class="page-header">
        <div><div class="page-kicker">CATALOGUE</div><h1 class="page-title">Templates &amp; ISO.</h1><p class="page-sub">Control available operating system images.</p></div>
        <div class="page-actions"><div class="seg-group">${['all','kvm','lxc'].map((e)=>`<button class="seg-btn ${state.tplFilter===e?'active':''}" data-tf="${e}">${e.toUpperCase()}</button>`).join('')}</div><button class="btn btn-primary" id="addTplBtn">${IC.plus} Add template</button></div>
      </div>
      <div class="grid-2">
        ${filtered.map((t) => `<div class="card"><div class="card-head"><div style="display:flex;align-items:center;gap:12px;"><div style="width:40px;height:40px;border-radius:10px;background:${esc(t.accent_color)};color:#fff;display:grid;place-items:center;font-weight:800;">${esc(t.icon_code)}</div><div><b>${esc(t.name)}</b><div class="card-sub">${esc(t.engine.toUpperCase())} · ${esc(t.version)}</div></div></div><label class="switch"><input type="checkbox" ${t.enabled?'checked':''} data-toggle-tpl="${t.id}" /><span class="slider"></span></label></div><p class="card-sub" style="margin-bottom:10px;">${esc(t.description)}</p><div class="code-mock" style="background:var(--bg-subtle);color:var(--text-muted);margin-bottom:10px;">${esc(t.proxmox_ref)}</div><div style="display:flex;justify-content:space-between;"><span class="pill ${t.enabled?'pill-green':'pill-gray'}">${t.enabled?'ENABLED':'DISABLED'}</span><button class="btn btn-sm btn-danger" data-del-tpl="${t.id}">${IC.trash} Delete</button></div></div>`).join('')}
      </div>
    `;
    renderShell('TEMPLATES & ISO', 'Templates & ISO', html);
    appEl.querySelectorAll('[data-tf]').forEach((b) => b.onclick = () => { state.tplFilter = b.dataset.tf; renderTemplates(); });
    appEl.querySelectorAll('[data-toggle-tpl]').forEach((el) => el.onchange = async () => { await api(`/api/v1/templates/${el.dataset.toggleTpl}/toggle`, { method: 'POST' }); toast('Updated'); renderTemplates(); });
    appEl.querySelectorAll('[data-del-tpl]').forEach((b) => b.onclick = async () => { await api(`/api/v1/templates/${b.dataset.delTpl}`, { method: 'DELETE' }); toast('Deleted'); renderTemplates(); });
    document.getElementById('addTplBtn').onclick = () => {
      openModal('Add template', `<form id="tplForm"><div class="grid-2" style="gap:10px;"><div class="field"><label>Name</label><input class="input" name="name" required /></div><div class="field"><label>Version</label><input class="input" name="version" value="24.04" /></div><div class="field"><label>Engine</label><select class="select" name="engine"><option value="kvm">KVM</option><option value="lxc">LXC</option></select></div><div class="field"><label>Kind</label><select class="select" name="kind"><option value="template">Template</option><option value="iso">ISO</option></select></div></div><div class="field"><label>Reference</label><input class="input mono" name="proxmox_ref" required /></div><div class="field"><label>Description</label><textarea class="textarea" name="description" rows="2"></textarea></div></form>`, `<button class="btn" id="tCan">Cancel</button><button class="btn btn-primary" id="saveTplBtn">Save</button>`);
      document.getElementById('tCan').onclick = closeModal;
      document.getElementById('saveTplBtn').onclick = async () => { await api('/api/v1/templates', { method: 'POST', body: Object.fromEntries(new FormData(document.getElementById('tplForm')).entries()) }); closeModal(); toast('Template added'); renderTemplates(); };
    };
  }

  async function renderPlans() {
    const { plans } = await api('/api/v1/plans');
    const filtered = plans.filter((p) => state.planFilter === 'all' || p.engine === state.planFilter);
    const html = `
      <div class="page-header">
        <div><div class="page-kicker">CATALOGUE</div><h1 class="page-title">Manage plans.</h1><p class="page-sub">Create, edit and toggle KVM / LXC hosting plans shown in the Pricing tabs.</p></div>
        <div class="page-actions"><div class="seg-group">${['all','kvm','lxc'].map((e)=>`<button class="seg-btn ${state.planFilter===e?'active':''}" data-pf="${e}">${e.toUpperCase()}</button>`).join('')}</div><button class="btn btn-primary" id="addPlanBtn">${IC.plus} New plan</button></div>
      </div>
      <div class="grid-2">
        ${filtered.map((p) => `<div class="card"><div class="card-head"><div><b>${esc(p.name)}</b> <span class="pill ${p.engine==='kvm'?'pill-orange':'pill-blue'} pill-plain">${esc(p.engine)}</span><div class="card-sub mono">${esc(p.slug)}</div></div><label class="switch"><input type="checkbox" ${p.enabled?'checked':''} data-toggle-plan="${p.id}" /><span class="slider"></span></label></div><div style="font-size:26px;font-weight:800;margin-bottom:8px;">${money(p.price_monthly,0)} <span style="font-size:12px;color:var(--text-muted);font-weight:500;">/mo</span></div><div class="card-sub" style="margin-bottom:12px;">${p.vcpu} vCPU · ${Math.round(p.ram_mb/1024*10)/10} GB RAM · ${p.disk_gb} GB NVMe · ${p.bandwidth_tb} TB</div><div style="display:flex;justify-content:space-between;"><button class="btn btn-sm" data-edit-plan="${p.id}">${IC.edit} Edit</button><button class="btn btn-sm btn-danger" data-del-plan="${p.id}">${IC.trash} Delete</button></div></div>`).join('')}
      </div>
    `;
    renderShell('PLANS', 'Plans', html);
    appEl.querySelectorAll('[data-pf]').forEach((b) => b.onclick = () => { state.planFilter = b.dataset.pf; renderPlans(); });
    appEl.querySelectorAll('[data-toggle-plan]').forEach((el) => el.onchange = async () => { await api(`/api/v1/plans/${el.dataset.togglePlan}/toggle`, { method: 'POST' }); toast('Updated'); renderPlans(); });
    appEl.querySelectorAll('[data-del-plan]').forEach((b) => b.onclick = () => confirmModal('Delete plan', 'Remove this hosting plan from the catalogue?', 'Delete', async () => { await api(`/api/v1/plans/${b.dataset.delPlan}`, { method: 'DELETE' }); toast('Plan deleted'); renderPlans(); }));
    appEl.querySelectorAll('[data-edit-plan]').forEach((b) => b.onclick = () => {
      const p = plans.find((x) => x.id === Number(b.dataset.editPlan));
      openModal(`Edit ${p.name}`, `<form id="epForm"><div class="grid-2" style="gap:10px;"><div class="field"><label>Name</label><input class="input" name="name" value="${esc(p.name)}" required /></div><div class="field"><label>Price / mo</label><input class="input" type="number" name="price_monthly" value="${p.price_monthly}" /></div><div class="field"><label>vCPU</label><input class="input" type="number" name="vcpu" value="${p.vcpu}" /></div><div class="field"><label>RAM (MB)</label><input class="input" type="number" name="ram_mb" value="${p.ram_mb}" /></div><div class="field"><label>Disk (GB)</label><input class="input" type="number" name="disk_gb" value="${p.disk_gb}" /></div><div class="field"><label>Bandwidth (TB)</label><input class="input" type="number" name="bandwidth_tb" value="${p.bandwidth_tb}" /></div></div><div class="field"><label>Description</label><input class="input" name="description" value="${esc(p.description)}" /></div></form>`, `<button class="btn" id="epCan">Cancel</button><button class="btn btn-primary" id="epSave">Save changes</button>`);
      document.getElementById('epCan').onclick = closeModal;
      document.getElementById('epSave').onclick = async () => { await api(`/api/v1/plans/${p.id}`, { method: 'PATCH', body: Object.fromEntries(new FormData(document.getElementById('epForm')).entries()) }); closeModal(); toast('Plan updated'); renderPlans(); };
    });
    document.getElementById('addPlanBtn').onclick = () => {
      openModal('Create hosting plan', `<form id="planForm"><div class="grid-2" style="gap:10px;"><div class="field"><label>Plan name</label><input class="input" name="name" required /></div><div class="field"><label>Engine</label><select class="select" name="engine"><option value="kvm">KVM</option><option value="lxc">LXC</option></select></div><div class="field"><label>vCPU</label><input class="input" type="number" name="vcpu" value="2" /></div><div class="field"><label>RAM (MB)</label><input class="input" type="number" name="ram_mb" value="2048" /></div><div class="field"><label>Disk (GB)</label><input class="input" type="number" name="disk_gb" value="40" /></div><div class="field"><label>Price / mo</label><input class="input" type="number" name="price_monthly" value="89" /></div></div><div class="field"><label>Description</label><input class="input" name="description" /></div></form>`, `<button class="btn" id="plCan">Cancel</button><button class="btn btn-primary" id="savePlanBtn">Create plan</button>`);
      document.getElementById('plCan').onclick = closeModal;
      document.getElementById('savePlanBtn').onclick = async () => { await api('/api/v1/plans', { method: 'POST', body: Object.fromEntries(new FormData(document.getElementById('planForm')).entries()) }); closeModal(); toast('Plan created'); renderPlans(); };
    };
  }

  // =========================================================================
  // SUPPORT TICKETS (/tickets)
  // =========================================================================
  async function renderTickets() {
    const { tickets } = await api(`/api/v1/tickets?mode=${state.mode}`);
    if (!state.activeTicketId && tickets.length) state.activeTicketId = tickets[0].id;
    const detail = state.activeTicketId ? await api(`/api/v1/tickets/${state.activeTicketId}`).catch(() => null) : null;

    const html = `
      <div class="page-header">
        <div><div class="page-kicker">HELPDESK</div><h1 class="page-title">Support tickets.</h1><p class="page-sub">Direct support thread between clients and platform operators.</p></div>
        <button class="btn btn-primary" id="newTktBtn">${IC.plus} New ticket</button>
      </div>
      <div class="grid-main-side" style="grid-template-columns:320px 1fr;">
        <div class="card" style="padding:10px;">
          ${tickets.map((t) => `
            <button type="button" class="cmd-item" style="flex-direction:column;align-items:flex-start;gap:4px;${detail?.ticket?.id===t.id?'background:var(--orange-soft);':''}" data-tkt="${t.id}">
              <div style="display:flex;justify-content:space-between;width:100%;align-items:center;"><b style="font-size:12.5px;">${esc(t.ticket_code)}</b>${statusPill(t.status)}</div>
              <div style="font-size:13px;font-weight:600;color:var(--text-main);">${esc(t.subject)}</div>
              <div class="card-sub">${esc(t.client_name||'')} · ${timeAgo(t.updated_at)}</div>
            </button>
          `).join('') || '<div class="card-sub" style="padding:16px;">No tickets yet.</div>'}
        </div>
        <div class="card">
          ${detail ? `
            <div class="card-head">
              <div><div class="kpi-label" style="margin-bottom:3px;">${esc(detail.ticket.ticket_code)} · ${esc(detail.ticket.category.toUpperCase())}</div><h3 class="card-title">${esc(detail.ticket.subject)}</h3></div>
              <button class="btn btn-sm" id="toggleTktStatus">${detail.ticket.status==='closed'?'Reopen':'Close ticket'}</button>
            </div>
            ${detail.ticket.plan_summary ? `
              <div style="background:var(--orange-soft);border:1px solid var(--orange-border);border-radius:12px;padding:12px 14px;margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
                <div><div class="kpi-label" style="margin:0;color:var(--orange);">SELECTED PLAN</div><b style="font-size:13.5px;">${esc(detail.ticket.plan_summary)}</b></div>
                <b style="font-size:16px;">${money(detail.ticket.plan_total || 0)}/mo</b>
              </div>
            ` : ''}
            <div style="display:flex;flex-direction:column;gap:12px;margin:14px 0 18px;max-height:360px;overflow-y:auto;">
              ${detail.messages.map((m) => `
                <div style="background:${m.author_role==='admin'||m.author_role==='staff'?'var(--orange-soft)':'var(--bg-subtle)'};border:1px solid var(--border-light);border-radius:12px;padding:12px 14px;">
                  <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:5px;"><b>${esc(m.author_name)} <span class="pill pill-gray pill-plain">${esc(m.author_role)}</span></b><span class="card-sub">${timeAgo(m.created_at)}</span></div>
                  <div style="font-size:13px;line-height:1.5;">${esc(m.message)}</div>
                </div>
              `).join('')}
            </div>
            <form id="replyForm">
              <textarea class="textarea" name="message" rows="3" placeholder="Write a reply..." required style="margin-bottom:10px;"></textarea>
              <button type="submit" class="btn btn-primary">Send reply</button>
            </form>
          ` : `<p class="card-sub">Select a ticket to view messages.</p>`}
        </div>
      </div>
    `;
    renderShell('TICKETS', 'Support Tickets', html);
    appEl.querySelectorAll('[data-tkt]').forEach((b) => b.onclick = () => { state.activeTicketId = Number(b.dataset.tkt); renderTickets(); });
    const rf = document.getElementById('replyForm');
    if (rf) rf.onsubmit = async (e) => { e.preventDefault(); await api(`/api/v1/tickets/${detail.ticket.id}/reply`, { method: 'POST', body: Object.fromEntries(new FormData(rf).entries()) }); toast('Reply sent'); renderTickets(); };
    const ts = document.getElementById('toggleTktStatus');
    if (ts) ts.onclick = async () => { await api(`/api/v1/tickets/${detail.ticket.id}/status`, { method: 'POST', body: { status: detail.ticket.status==='closed'?'open':'closed' } }); toast('Status updated'); renderTickets(); };
    document.getElementById('newTktBtn').onclick = () => {
      openModal('Open support ticket', `<form id="ntForm"><div class="field"><label>Subject</label><input class="input" name="subject" required /></div><div class="grid-2" style="gap:10px;"><div class="field"><label>Category</label><select class="select" name="category"><option value="general">General</option><option value="networking">Networking / IPv4</option><option value="billing">Billing</option></select></div><div class="field"><label>Priority</label><select class="select" name="priority"><option value="normal">Normal</option><option value="high">High</option></select></div></div><div class="field"><label>Message</label><textarea class="textarea" name="message" rows="4" required></textarea></div></form>`, `<button class="btn" id="ntCan">Cancel</button><button class="btn btn-primary" id="ntSave">Submit ticket</button>`);
      document.getElementById('ntCan').onclick = closeModal;
      document.getElementById('ntSave').onclick = async () => { const res = await api('/api/v1/tickets', { method: 'POST', body: Object.fromEntries(new FormData(document.getElementById('ntForm')).entries()) }); state.activeTicketId = res.ticket.id; closeModal(); toast('Ticket created'); renderTickets(); };
    };
  }

  // =========================================================================
  // BILLING (Separate Tabs: Orders | Invoices | Wallet & Credits)
  // =========================================================================
  async function renderBilling() {
    const data = await api(`/api/v1/billing?mode=${state.mode}`);
    let tabBody = '';
    if (state.billingTab === 'orders') {
      tabBody = `<div class="card" style="padding:0;overflow:hidden;"><table class="table"><thead><tr><th>ORDER</th><th>PLAN</th><th>AMOUNT</th><th>STATUS</th><th style="text-align:right;">ACTION</th></tr></thead><tbody>${data.orders.map((o) => `<tr><td class="mono"><b>${esc(o.order_code)}</b><div class="card-sub">${esc(o.client_name||'')}</div></td><td>${esc(o.plan_name)} (${esc(o.engine)})</td><td>${money(o.amount)}</td><td>${statusPill(o.status)}</td><td style="text-align:right;">${o.status==='failed'&&state.mode==='admin'?`<button class="btn btn-sm" data-retry="${o.id}">Retry</button>`:'—'}</td></tr>`).join('')}</tbody></table></div>`;
    } else if (state.billingTab === 'invoices') {
      tabBody = `<div class="card" style="padding:0;overflow:hidden;"><table class="table"><thead><tr><th>INVOICE</th><th>DESCRIPTION</th><th>AMOUNT</th><th>STATUS</th><th>DUE</th><th style="text-align:right;">ACTION</th></tr></thead><tbody>${data.invoices.map((inv) => `<tr><td class="mono"><b>${esc(inv.invoice_code)}</b></td><td>${esc(inv.description)}</td><td>${money(inv.amount)}</td><td>${statusPill(inv.status)}</td><td>${fmtDate(inv.due_date)}</td><td style="text-align:right;">${inv.status!=='paid'&&state.mode==='admin'?`<button class="btn btn-primary btn-sm" data-pay="${inv.id}">Mark paid</button>`:'—'}</td></tr>`).join('')}</tbody></table></div>`;
    } else {
      tabBody = `<div class="card dark" style="max-width:440px;"><div class="kpi-label">CURRENT WALLET BALANCE</div><div class="kpi-value" style="font-size:38px;">${money((state.user.balance_cents||0)/100)}</div><div class="kpi-foot">Credits automatically apply to new deployments and renewals.</div></div>`;
    }
    const html = `
      <div class="page-header"><div><div class="page-kicker">COMMERCE</div><h1 class="page-title">Billing.</h1><p class="page-sub">Orders, invoices and wallet credits in separate tabs.</p></div></div>
      <div class="subtabs">${[['orders',`Orders (${data.orders.length})`],['invoices',`Invoices (${data.invoices.length})`],['wallet','Wallet & Credits']].map(([k,l]) => `<button class="subtab ${state.billingTab===k?'active':''}" data-bt="${k}">${l}</button>`).join('')}</div>
      ${tabBody}
    `;
    renderShell('BILLING', 'Billing', html);
    appEl.querySelectorAll('[data-bt]').forEach((b) => b.onclick = () => { state.billingTab = b.dataset.bt; renderBilling(); });
    appEl.querySelectorAll('[data-retry]').forEach((b) => b.onclick = async () => { await api(`/api/v1/orders/${b.dataset.retry}/retry`, { method: 'POST' }); toast('Order fulfilled'); renderBilling(); });
    appEl.querySelectorAll('[data-pay]').forEach((b) => b.onclick = async () => { await api(`/api/v1/invoices/${b.dataset.pay}/pay`, { method: 'POST' }); toast('Invoice marked paid'); renderBilling(); });
  }

  // =========================================================================
  // CLIENTS, BACKUPS, API KEYS, ACTIVITY
  // =========================================================================
  async function renderClients() {
    const { users } = await api('/api/v1/users');
    const filtered = users.filter((u) => state.userFilter === 'all' || u.role === state.userFilter);
    const html = `
      <div class="page-header"><div><div class="page-kicker">ADMIN</div><h1 class="page-title">Clients &amp; Team.</h1></div><button class="btn btn-primary" id="addUserBtn">${IC.plus} New account</button></div>
      <div class="tab-pills" style="margin-bottom:14px;">${[['all',users.length],['client',users.filter(u=>u.role==='client').length],['staff',users.filter(u=>u.role==='staff').length],['admin',users.filter(u=>u.role==='admin').length]].map(([r,c]) => `<button class="tab-pill ${state.userFilter===r?'active':''}" data-uf="${r}">${r[0].toUpperCase()+r.slice(1)} <span class="cnt">${c}</span></button>`).join('')}</div>
      <div class="card" style="padding:0;overflow:hidden;"><table class="table"><thead><tr><th>ACCOUNT</th><th>ROLE</th><th>STATUS</th><th>INSTANCES</th><th>WALLET</th><th style="text-align:right;">ACTIONS</th></tr></thead><tbody>${filtered.map((u) => `<tr><td><b>${esc(u.name)}</b><div class="card-sub">${esc(u.email)}</div></td><td><span class="pill ${u.role==='admin'?'pill-dark':u.role==='staff'?'pill-orange':'pill-gray'} pill-plain">${esc(u.role)}</span></td><td>${statusPill(u.status)}</td><td>${u.instances_count}</td><td>${money((u.balance_cents||0)/100)}</td><td style="text-align:right;"><button class="btn btn-sm" data-credit="${u.id}">+ Credit</button> <button class="btn btn-sm" data-ust="${u.id}">${u.status==='active'?'Suspend':'Activate'}</button></td></tr>`).join('')}</tbody></table></div>
    `;
    renderShell('CLIENTS & TEAM', 'Clients & Team', html);
    appEl.querySelectorAll('[data-uf]').forEach((b) => b.onclick = () => { state.userFilter = b.dataset.uf; renderClients(); });
    appEl.querySelectorAll('[data-ust]').forEach((b) => b.onclick = async () => { await api(`/api/v1/users/${b.dataset.ust}/toggle-status`, { method: 'POST' }); toast('Updated'); renderClients(); });
    appEl.querySelectorAll('[data-credit]').forEach((b) => b.onclick = async () => { await api(`/api/v1/users/${b.dataset.credit}/balance`, { method: 'POST', body: { amount: 100 } }); toast('Added 100 credit'); renderClients(); });
    document.getElementById('addUserBtn').onclick = () => {
      openModal('New account', `<form id="userForm"><div class="grid-2" style="gap:10px;"><div class="field"><label>Name</label><input class="input" name="name" required /></div><div class="field"><label>Role</label><select class="select" name="role"><option value="client">Client</option><option value="staff">Staff</option><option value="admin">Admin</option></select></div></div><div class="field"><label>Email</label><input class="input" type="email" name="email" required /></div><div class="field"><label>Password</label><input class="input" type="password" name="password" minlength="8" required /></div></form>`, `<button class="btn" id="uCan">Cancel</button><button class="btn btn-primary" id="saveUserBtn">Create</button>`);
      document.getElementById('uCan').onclick = closeModal;
      document.getElementById('saveUserBtn').onclick = async () => { await api('/api/v1/users', { method: 'POST', body: Object.fromEntries(new FormData(document.getElementById('userForm')).entries()) }); closeModal(); toast('Account created'); renderClients(); };
    };
  }

  async function renderBackups() {
    const { backups } = await api('/api/v1/backups');
    const html = `
      <div class="page-header"><div><div class="page-kicker">DATA PROTECTION</div><h1 class="page-title">Backups.</h1></div>${state.mode==='admin'?`<button class="btn btn-primary" id="newBkBtn">${IC.plus} Create backup</button>`:''}</div>
      <div class="card" style="padding:0;overflow:hidden;"><table class="table"><thead><tr><th>ARCHIVE</th><th>SCOPE</th><th>SIZE</th><th>SECURITY</th><th>STATUS</th><th>CREATED</th><th></th></tr></thead><tbody>${backups.map((b) => `<tr><td class="mono"><b>${esc(b.name)}</b></td><td>${esc(b.scope)}</td><td>${b.size_mb} MB</td><td>${b.encrypted?'<span class="pill pill-green">AES-256-GCM</span>':'—'}</td><td>${statusPill(b.status)}</td><td>${fmtDate(b.created_at)}</td><td style="text-align:right;">${state.mode==='admin'?`<button class="btn btn-sm btn-danger" data-del-bk="${b.id}">${IC.trash}</button>`:''}</td></tr>`).join('')}</tbody></table></div>
    `;
    renderShell('BACKUPS', 'Backups', html);
    const nb = document.getElementById('newBkBtn');
    if (nb) nb.onclick = async () => { await api('/api/v1/backups', { method: 'POST', body: { scope: 'control_plane' } }); toast('Backup created'); renderBackups(); };
    appEl.querySelectorAll('[data-del-bk]').forEach((b) => b.onclick = async () => { await api(`/api/v1/backups/${b.dataset.delBk}`, { method: 'DELETE' }); toast('Backup deleted'); renderBackups(); });
  }

  async function renderApiKeys() {
    const { keys } = await api('/api/v1/api-keys');
    const html = `
      <div class="page-header"><div><div class="page-kicker">AUTOMATION</div><h1 class="page-title">API Keys.</h1></div><button class="btn btn-primary" id="newKeyBtn">${IC.plus} Create API key</button></div>
      <div class="card" style="padding:0;overflow:hidden;"><table class="table"><thead><tr><th>NAME</th><th>PREFIX</th><th>SCOPES</th><th>LAST USED</th><th style="text-align:right;">ACTION</th></tr></thead><tbody>${keys.map((k) => `<tr><td><b>${esc(k.name)}</b></td><td class="mono">${esc(k.key_prefix)}...</td><td class="card-sub">${esc(k.scopes)}</td><td>${timeAgo(k.last_used_at)}</td><td style="text-align:right;"><button class="btn btn-sm btn-danger" data-del-key="${k.id}">Revoke</button></td></tr>`).join('')}</tbody></table></div>
    `;
    renderShell('API KEYS', 'API Keys', html);
    appEl.querySelectorAll('[data-del-key]').forEach((b) => b.onclick = async () => { await api(`/api/v1/api-keys/${b.dataset.delKey}`, { method: 'DELETE' }); toast('Revoked'); renderApiKeys(); });
    document.getElementById('newKeyBtn').onclick = () => {
      openModal('Create API key', `<form id="keyForm"><div class="field"><label>Name</label><input class="input" name="name" required /></div><div class="field"><label>Scopes</label><input class="input mono" name="scopes" value="instances:read,instances:write,ipv4:read" /></div></form><div id="keyOut"></div>`, `<button class="btn" id="kCan">Close</button><button class="btn btn-primary" id="genKeyBtn">Generate</button>`);
      document.getElementById('kCan').onclick = closeModal;
      document.getElementById('genKeyBtn').onclick = async () => { const res = await api('/api/v1/api-keys', { method: 'POST', body: Object.fromEntries(new FormData(document.getElementById('keyForm')).entries()) }); document.getElementById('keyOut').innerHTML = `<div class="code-mock" style="margin-top:12px;"><div style="color:#34D399;">Save now:</div><div>${esc(res.key)}</div></div>`; toast('Key generated'); };
    };
  }

  async function renderActivity() {
    const { logs } = await api('/api/v1/activity');
    const html = `<div class="page-header"><div><div class="page-kicker">AUDIT LOG</div><h1 class="page-title">Activity.</h1></div></div><div class="card" style="padding:0;overflow:hidden;"><table class="table"><thead><tr><th>ACTOR</th><th>ACTION</th><th>TARGET</th><th>DETAILS</th><th>TIME</th></tr></thead><tbody>${logs.map((l) => `<tr><td><b>${esc(l.actor_name)}</b></td><td class="mono">${esc(l.action)}</td><td>${esc(l.target)}</td><td class="card-sub">${esc(l.details)}</td><td>${timeAgo(l.created_at)}</td></tr>`).join('')}</tbody></table></div>`;
    renderShell('ACTIVITY', 'Activity', html);
  }

  // =========================================================================
  // ACCOUNT & PASSWORD SECURITY (/account)
  // =========================================================================
  function renderAccount() {
    const u = state.user;
    let tabBody = '';
    if (state.accountTab === 'profile') {
      tabBody = `
        <form class="card" id="profForm" style="max-width:520px;">
          <h3 class="card-title" style="margin-bottom:14px;">Profile information</h3>
          <div class="field"><label>Full name</label><input class="input" name="name" value="${esc(u.name)}" required /></div>
          <div class="field"><label>Company</label><input class="input" name="company" value="${esc(u.company||'')}" /></div>
          <div class="field"><label>Email address</label><input class="input" value="${esc(u.email)}" disabled /></div>
          <button type="submit" class="btn btn-primary">Save profile</button>
        </form>
      `;
    } else {
      tabBody = `
        <form class="card" id="pwForm" style="max-width:520px;">
          <h3 class="card-title" style="margin-bottom:4px;">Change password</h3>
          <p class="card-sub" style="margin-bottom:14px;">Uses salted scrypt hashing. Choose a strong unique password.</p>
          <div class="field"><label>Current password</label><input class="input" type="password" name="current_password" required /></div>
          <div class="field"><label>New password</label><input class="input" type="password" name="new_password" id="newPwInput" minlength="8" required /><div class="pw-meter"><i id="accPwBar" style="width:0%;"></i></div><div id="accPwLbl" class="card-sub" style="margin-top:4px;">Minimum 8 characters</div></div>
          <button type="submit" class="btn btn-primary">${IC.lock} Update password</button>
        </form>
      `;
    }
    const html = `
      <div class="page-header"><div><div class="page-kicker">SECURITY</div><h1 class="page-title">Account &amp; Password.</h1></div></div>
      <div class="subtabs">${[['profile','Profile'],['security','Password & Security']].map(([k,l]) => `<button class="subtab ${state.accountTab===k?'active':''}" data-acct="${k}">${l}</button>`).join('')}</div>
      ${tabBody}
    `;
    renderShell('ACCOUNT', 'Account & Password', html);
    appEl.querySelectorAll('[data-acct]').forEach((b) => b.onclick = () => { state.accountTab = b.dataset.acct; renderAccount(); });
    const pf = document.getElementById('profForm');
    if (pf) pf.onsubmit = async (e) => { e.preventDefault(); const res = await api('/api/v1/auth/profile', { method: 'POST', body: Object.fromEntries(new FormData(pf).entries()) }); state.user = res.user; toast('Profile saved'); renderAccount(); };
    const np = document.getElementById('newPwInput');
    if (np) np.oninput = () => { const st = passwordStrength(np.value); document.getElementById('accPwBar').style.width = st.score+'%'; document.getElementById('accPwBar').style.background = st.color; document.getElementById('accPwLbl').textContent = `Strength: ${st.label}`; };
    const pwf = document.getElementById('pwForm');
    if (pwf) pwf.onsubmit = async (e) => { e.preventDefault(); try { await api('/api/v1/auth/change-password', { method: 'POST', body: Object.fromEntries(new FormData(pwf).entries()) }); pwf.reset(); toast('Password updated securely.'); } catch (err) { toast(err.message, 'err'); } };
  }

  // =========================================================================
  // SETTINGS (Separate Tabs!)
  // =========================================================================
  async function renderSettings() {
    const { settings } = await api('/api/v1/settings');
    state.settings = settings;
    const sym = settings.currency_symbol || '₹';
    const exTotal = (4*Number(settings.rate_vcpu)+8*Number(settings.rate_ram_gb)+40*Number(settings.rate_disk_gb)+4*Number(settings.rate_tb)+Number(settings.rate_ipv4)).toFixed(2);

    let tabBody = '';
    if (state.settingsTab === 'general') {
      tabBody = `
        <div class="grid-2" style="gap:14px;margin-bottom:16px;">
          <div style="border:1px solid var(--border-light);border-radius:12px;padding:14px;background:var(--bg-subtle);">
            <div style="display:flex;align-items:center;gap:12px;margin-bottom:10px;">
              ${brandLogoHtml()}
              <div><b style="font-size:13.5px;">Panel Logo</b><div class="card-sub">Upload a PNG/JPG/SVG/WEBP file or paste an image URL.</div></div>
            </div>
            <div class="field"><label>Logo Image URL</label><input class="input" name="brand_logo" placeholder="https://example.com/logo.png" value="${esc(settings.brand_logo||'')}" /></div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <label class="btn btn-sm" style="cursor:pointer;">Upload Logo File <input type="file" id="logoFileInput" accept="image/*" style="display:none;" /></label>
              ${settings.brand_logo ? `<button type="button" class="btn btn-sm btn-danger" id="clearLogoBtn">Remove Logo</button>` : ''}
            </div>
          </div>

          <div style="border:1px solid var(--border-light);border-radius:12px;padding:14px;background:var(--bg-subtle);">
            <div style="margin-bottom:10px;">
              <b style="font-size:13.5px;">Background Wallpaper</b>
              <div class="card-sub">Upload a photo or paste a direct image URL.</div>
            </div>
            ${settings.bg_wallpaper ? `<div style="height:56px;border-radius:8px;margin-bottom:8px;background:url('${esc(settings.bg_wallpaper)}') center/cover;border:1px solid var(--border-light);"></div>` : ''}
            <div class="field"><label>Background Image URL</label><input class="input" name="bg_wallpaper" placeholder="https://example.com/bg.jpg" value="${esc(settings.bg_wallpaper||'')}" /></div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <label class="btn btn-sm" style="cursor:pointer;">Upload Photo <input type="file" id="bgFileInput" accept="image/*" style="display:none;" /></label>
              ${settings.bg_wallpaper ? `<button type="button" class="btn btn-sm btn-danger" id="clearBgBtn">Remove Background</button>` : ''}
            </div>
          </div>
        </div>
        <div class="grid-2" style="gap:12px;">
          <div class="field"><label>Brand name</label><input class="input" name="brand_name" value="${esc(settings.brand_name)}" /></div>
          <div class="field"><label>Legal entity</label><input class="input" name="legal_entity" value="${esc(settings.legal_entity)}" /></div>
          <div class="field"><label>Support email</label><input class="input" name="support_email" value="${esc(settings.support_email)}" /></div>
          <div class="field"><label>Currency code</label><input class="input" name="currency_code" value="${esc(settings.currency_code)}" /></div>
          <div class="field"><label>Currency symbol</label><input class="input" name="currency_symbol" value="${esc(settings.currency_symbol)}" /></div>
        </div>
      `;
    } else if (state.settingsTab === 'pricing') {
      tabBody = `<div class="grid-main-side"><div><div class="grid-3" style="gap:10px;"><div class="field"><label>Per vCPU (${esc(sym)})</label><input class="input" type="number" step="0.5" name="rate_vcpu" value="${esc(settings.rate_vcpu)}" /></div><div class="field"><label>Per GB RAM</label><input class="input" type="number" step="0.5" name="rate_ram_gb" value="${esc(settings.rate_ram_gb)}" /></div><div class="field"><label>Per GB NVMe</label><input class="input" type="number" step="0.1" name="rate_disk_gb" value="${esc(settings.rate_disk_gb)}" /></div><div class="field"><label>Per TB BW</label><input class="input" type="number" step="0.5" name="rate_tb" value="${esc(settings.rate_tb)}" /></div><div class="field"><label>Per IPv4</label><input class="input" type="number" step="0.5" name="rate_ipv4" value="${esc(settings.rate_ipv4)}" /></div><div class="field"><label>Tax rate (%)</label><input class="input" type="number" step="0.5" name="tax_rate" value="${esc(settings.tax_rate)}" /></div></div></div><div class="card dark" style="padding:18px;"><div class="kpi-label">LIVE EXAMPLE · CUSTOM BUILD</div><div class="card-sub" style="margin-bottom:8px;">4 vCPU · 8 GB · 40 GB · 4 TB · 1 IPv4</div><div style="font-size:28px;font-weight:800;">${esc(sym)}${exTotal} <span style="font-size:12px;opacity:0.6;">/mo</span></div></div></div>`;
    } else if (state.settingsTab === 'provisioning') {
      tabBody = `<div class="grid-3" style="gap:12px;"><div class="field"><label>Default vCPU</label><input class="input" type="number" name="default_vcpu" value="${esc(settings.default_vcpu||2)}" /></div><div class="field"><label>Default RAM (MB)</label><input class="input" type="number" name="default_ram_mb" value="${esc(settings.default_ram_mb||4096)}" /></div><div class="field"><label>Default Disk (GB)</label><input class="input" type="number" name="default_disk_gb" value="${esc(settings.default_disk_gb||25)}" /></div><div class="field"><label>Primary DNS</label><input class="input mono" name="default_nameserver_1" value="${esc(settings.default_nameserver_1)}" /></div><div class="field"><label>Secondary DNS</label><input class="input mono" name="default_nameserver_2" value="${esc(settings.default_nameserver_2)}" /></div><div class="field"><label>Grace period (days)</label><input class="input" type="number" name="auto_suspend_grace_days" value="${esc(settings.auto_suspend_grace_days)}" /></div></div>`;
    } else if (state.settingsTab === 'security') {
      tabBody = `
        <div class="grid-2" style="gap:12px;">
          <div class="field"><label>Allow public registration</label><select class="select" name="allow_registration"><option value="true" ${settings.allow_registration!=='false'?'selected':''}>Enabled</option><option value="false" ${settings.allow_registration==='false'?'selected':''}>Disabled</option></select></div>
          <div class="field"><label>Minimum password length</label><input class="input" type="number" min="6" max="32" name="min_password_length" value="${esc(settings.min_password_length||8)}" /></div>
        </div>
        <div class="grid-3" style="gap:12px;margin-top:6px;">
          <div class="field"><label>Google Login</label><select class="select" name="oauth_google_enabled"><option value="true" ${settings.oauth_google_enabled!=='false'?'selected':''}>Enabled</option><option value="false" ${settings.oauth_google_enabled==='false'?'selected':''}>Disabled</option></select></div>
          <div class="field"><label>Discord Login</label><select class="select" name="oauth_discord_enabled"><option value="true" ${settings.oauth_discord_enabled!=='false'?'selected':''}>Enabled</option><option value="false" ${settings.oauth_discord_enabled==='false'?'selected':''}>Disabled</option></select></div>
          <div class="field"><label>GitHub Login</label><select class="select" name="oauth_github_enabled"><option value="true" ${settings.oauth_github_enabled!=='false'?'selected':''}>Enabled</option><option value="false" ${settings.oauth_github_enabled==='false'?'selected':''}>Disabled</option></select></div>
        </div>
        <div class="field"><label>Maintenance banner</label><textarea class="textarea" name="maintenance_banner" rows="2" placeholder="Leave empty to hide">${esc(settings.maintenance_banner)}</textarea></div>
      `;
    } else {
      tabBody = `<div class="grid-2" style="gap:12px;"><div class="field"><label>Stripe checkout</label><select class="select" name="stripe_enabled"><option value="false" ${settings.stripe_enabled!=='true'?'selected':''}>Disabled</option><option value="true" ${settings.stripe_enabled==='true'?'selected':''}>Enabled</option></select></div><div class="field"><label>Coins / wallet billing</label><select class="select" name="coins_wallet_enabled"><option value="true" ${settings.coins_wallet_enabled!=='false'?'selected':''}>Enabled</option><option value="false" ${settings.coins_wallet_enabled==='false'?'selected':''}>Disabled</option></select></div></div>`;
    }

    const html = `
      <div class="page-header"><div><div class="page-kicker">CONTROL PLANE</div><h1 class="page-title">Panel settings.</h1><p class="page-sub">Organized into dedicated tabs for branding, pricing, provisioning, security and payments.</p></div></div>
      <div class="subtabs">${[['general','General & Brand'],['pricing','Pricing & Taxes'],['provisioning','Provisioning'],['security','Security & Access'],['payments','Payments']].map(([k,l]) => `<button class="subtab ${state.settingsTab===k?'active':''}" data-stab="${k}">${l}</button>`).join('')}</div>
      <form class="card" id="settingsForm">${tabBody}<div style="margin-top:16px;"><button type="submit" class="btn btn-primary">Save settings</button></div></form>
    `;
    renderShell('SETTINGS', 'Settings', html);
    appEl.querySelectorAll('[data-stab]').forEach((b) => b.onclick = () => { state.settingsTab = b.dataset.stab; renderSettings(); });
    document.getElementById('settingsForm').onsubmit = async (e) => { e.preventDefault(); const res = await api('/api/v1/settings', { method: 'POST', body: Object.fromEntries(new FormData(e.target).entries()) }); state.settings = res.settings; applyBranding(); toast('Settings saved'); renderSettings(); };
    const bindUpload = (inputId, kind) => {
      const el = document.getElementById(inputId);
      if (!el) return;
      el.onchange = () => {
        const file = el.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async () => {
          try {
            const res = await api('/api/v1/settings/upload', { method: 'POST', body: { kind, dataUrl: reader.result } });
            state.settings = res.settings;
            applyBranding();
            toast(`${kind === 'logo' ? 'Logo' : 'Background'} uploaded and applied!`);
            renderSettings();
          } catch (err) { toast(err.message, 'err'); }
        };
        reader.readAsDataURL(file);
      };
    };
    bindUpload('logoFileInput', 'logo');
    bindUpload('bgFileInput', 'background');
    const clearLogo = document.getElementById('clearLogoBtn');
    if (clearLogo) clearLogo.onclick = async () => { const res = await api('/api/v1/settings', { method: 'POST', body: { brand_logo: '' } }); state.settings = res.settings; applyBranding(); toast('Logo removed'); renderSettings(); };
    const clearBg = document.getElementById('clearBgBtn');
    if (clearBg) clearBg.onclick = async () => { const res = await api('/api/v1/settings', { method: 'POST', body: { bg_wallpaper: '' } }); state.settings = res.settings; applyBranding(); toast('Background removed'); renderSettings(); };
  }

  // =========================================================================
  // PROVISION MODAL
  // =========================================================================
  function showDeployOverlay(title, subtitle) {
    const el = document.createElement('div');
    el.className = 'deploy-overlay';
    el.id = 'deployOverlay';
    el.innerHTML = `
      <div>
        <div class="orbit-wrap">
          <div class="orbit-ring"></div>
          <div class="orbit-ring inner"></div>
          <div class="orbit-core">VP</div>
        </div>
        <h2 style="margin:0 0 6px;font-size:22px;letter-spacing:-0.02em;">${esc(title)}</h2>
        <p style="margin:0;color:rgba(255,255,255,0.68);font-size:13px;" id="deployOverlaySub">${esc(subtitle)}</p>
      </div>
    `;
    document.body.appendChild(el);
    return el;
  }

  function hideDeployOverlay() {
    document.getElementById('deployOverlay')?.remove();
  }

  async function openProvisionModal() {
    const [{ plans }, { templates }, usersRes] = await Promise.all([
      api('/api/v1/plans'),
      api('/api/v1/templates'),
      ['admin', 'staff'].includes(state.user.role) ? api('/api/v1/users') : Promise.resolve({ users: [state.user] }),
    ]);
    openModal('Provision instance', `
      <form id="provModalForm">
        ${['admin', 'staff'].includes(state.user.role) ? `<div class="field"><label>Client</label><select class="select" name="user_id">${usersRes.users.map((u) => `<option value="${u.id}">${esc(u.name)} — ${esc(u.email)}</option>`).join('')}</select></div>` : ''}
        <div class="field"><label>Hostname</label><input class="input" name="hostname" placeholder="app-node-01" required /></div>
        <div class="grid-2" style="gap:10px;">
          <div class="field"><label>Custom Root / SSH Username</label><input class="input mono" name="root_user" value="root" placeholder="root or custom username" required /></div>
          <div class="field"><label>Root Password (optional)</label><input class="input mono" name="root_password" placeholder="Auto-generate strong password" /></div>
        </div>
        <div class="grid-2" style="gap:10px;">
          <div class="field"><label>Engine</label><select class="select" name="engine"><option value="kvm">KVM VM</option><option value="lxc">LXC / Incus Container</option></select></div>
          <div class="field"><label>OS Template</label><select class="select" name="template_id">${templates.filter(t=>t.enabled).map((t) => `<option value="${t.id}">${esc(t.name)} (${esc(t.engine.toUpperCase())})</option>`).join('')}</select></div>
        </div>
        <div class="field">
          <label>Resource Mode</label>
          <div class="seg-group" style="width:100%;">
            <button type="button" class="seg-btn active" id="pmModePlan" style="flex:1;">From plan</button>
            <button type="button" class="seg-btn" id="pmModeCustom" style="flex:1;">Custom RAM / CPU / Disk</button>
          </div>
        </div>
        <div id="pmPlanWrap" class="field">
          <label>Plan preset</label>
          <select class="select" name="plan_id">${plans.filter(p=>p.enabled).map((p) => `<option value="${p.id}">${esc(p.name)} — ${p.vcpu} vCPU / ${Math.round(p.ram_mb/1024)} GB / ${p.disk_gb} GB · ${money(p.price_monthly,0)}/mo</option>`).join('')}</select>
        </div>
        <div id="pmCustomWrap" style="display:none;border:1px solid var(--border-light);border-radius:12px;padding:12px;background:var(--bg-subtle);">
          <div class="grid-2" style="gap:10px;">
            <div class="field"><label>vCPU cores</label><input class="input" type="number" name="vcpu" value="2" min="1" max="64" /></div>
            <div class="field"><label>Custom RAM (MB)</label><input class="input" type="number" name="ram_mb" value="4096" min="256" step="256" /></div>
            <div class="field"><label>Disk (GB)</label><input class="input" type="number" name="disk_gb" value="40" min="5" /></div>
            <div class="field"><label>Bandwidth (TB)</label><input class="input" type="number" name="bandwidth_tb" value="4" min="1" /></div>
          </div>
        </div>
      </form>
    `, `<button class="btn" id="pvCan">Cancel</button><button class="btn btn-primary" id="submitProvBtn">${IC.plus} Provision</button>`);

    let customMode = false;
    const btnPlan = document.getElementById('pmModePlan');
    const btnCustom = document.getElementById('pmModeCustom');
    const wrapPlan = document.getElementById('pmPlanWrap');
    const wrapCustom = document.getElementById('pmCustomWrap');
    btnPlan.onclick = () => { customMode = false; btnPlan.classList.add('active'); btnCustom.classList.remove('active'); wrapPlan.style.display = 'block'; wrapCustom.style.display = 'none'; };
    btnCustom.onclick = () => { customMode = true; btnCustom.classList.add('active'); btnPlan.classList.remove('active'); wrapCustom.style.display = 'block'; wrapPlan.style.display = 'none'; };

    document.getElementById('pvCan').onclick = closeModal;
    document.getElementById('submitProvBtn').onclick = async () => {
      const payload = Object.fromEntries(new FormData(document.getElementById('provModalForm')).entries());
      payload.custom_mode = customMode;
      closeModal();
      showDeployOverlay(`Provisioning ${payload.hostname || 'instance'}...`, 'Allocating IPv4, checking LXC/Incus engine & launching container...');
      try {
        const res = await api('/api/v1/instances', { method: 'POST', body: payload });
        hideDeployOverlay();
        toast(`${res.instance.hostname} deployed (${res.provision_mode || 'ok'})`);
        navigate(`/instances/${res.instance.id}`);
      } catch (err) {
        hideDeployOverlay();
        toast(err.message, 'err');
      }
    };
  }

  function burstConfetti(cx, cy) {
    const colors = ['#FF5A1F', '#10B981', '#F59E0B', '#EC4899', '#3B82F6', '#A855F7'];
    for (let i = 0; i < 28; i++) {
      const p = document.createElement('div');
      p.className = 'confetti-piece';
      const angle = (Math.PI * 2 * i) / 28 + Math.random() * 0.2;
      const dist = 60 + Math.random() * 140;
      p.style.left = `${cx}px`;
      p.style.top = `${cy}px`;
      p.style.background = colors[i % colors.length];
      p.style.setProperty('--dx', `${Math.round(Math.cos(angle) * dist)}px`);
      p.style.setProperty('--dy', `${Math.round(Math.sin(angle) * dist - 40)}px`);
      p.style.setProperty('--rot', `${Math.round(Math.random() * 540 - 270)}deg`);
      document.body.appendChild(p);
      setTimeout(() => p.remove(), 950);
    }
  }

  async function renderRedeem() {
    const data = await api('/api/v1/redeem');
    const isStaff = ['admin', 'staff'].includes(state.user?.role);
    const html = `
      <div class="page-header">
        <div><div class="page-kicker">REWARDS &amp; CREDITS</div><h1 class="page-title">Redeem code.</h1><p class="page-sub">Claim promo vouchers to add instant wallet credits to your account.</p></div>
        <div class="card" style="padding:10px 18px;"><span class="kpi-label" style="margin:0;">WALLET BALANCE</span><b style="font-size:20px;">${money(data.balance)}</b></div>
      </div>

      <div class="grid-main-side" style="margin-bottom:18px;">
        <div class="redeem-hero">
          <div class="kpi-label" style="color:#FF8A5B;">INSTANT CREDIT VOUCHER</div>
          <h2 style="margin:6px 0 8px;font-size:26px;letter-spacing:-0.02em;">Enter your redeem code</h2>
          <p style="margin:0 0 18px;color:rgba(255,255,255,0.68);font-size:13px;">Credits are added instantly to your account balance with zero fees.</p>
          <form id="claimRedeemForm" style="display:flex;gap:10px;flex-wrap:wrap;">
            <input class="input redeem-input" name="code" placeholder="VP-XXXXXX" style="flex:1;min-width:200px;background:rgba(255,255,255,0.08);color:#fff;border-color:rgba(255,255,255,0.18);" required />
            <button type="submit" class="btn btn-primary btn-lg" id="claimBtn">${IC.ticket} Redeem now</button>
          </form>
        </div>

        ${isStaff ? `
          <form class="card" id="createRedeemForm">
            <h3 class="card-title" style="margin-bottom:12px;">Create redeem code</h3>
            <div class="grid-2" style="gap:10px;">
              <div class="field"><label>Code (auto if blank)</label><input class="input mono" name="code" placeholder="VP-LAUNCH" /></div>
              <div class="field"><label>Credit (${esc(state.settings.currency_symbol)})</label><input class="input" type="number" name="credit_amount" value="100" min="1" required /></div>
              <div class="field"><label>Max uses</label><input class="input" type="number" name="max_uses" value="5" min="1" required /></div>
              <div class="field"><label>Expires (days)</label><input class="input" type="number" name="expires_days" placeholder="30" /></div>
            </div>
            <div class="field"><label>Description</label><input class="input" name="description" placeholder="Welcome promo" /></div>
            <button type="submit" class="btn btn-dark btn-full">${IC.plus} Create code</button>
          </form>
        ` : `
          <div class="card">
            <h3 class="card-title" style="margin-bottom:10px;">Your redeemed history</h3>
            ${data.history.length ? data.history.map((h) => `<div style="display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid var(--border-light);"><b class="mono">${esc(h.code)}</b><span style="color:#10B981;font-weight:700;">+${money(h.credit_amount)}</span></div>`).join('') : '<p class="card-sub">No codes redeemed yet.</p>'}
          </div>
        `}
      </div>

      ${isStaff ? `
        <div class="card" style="padding:0;overflow:hidden;">
          <div style="padding:14px 18px;border-bottom:1px solid var(--border-light);"><h3 class="card-title">Active redeem codes</h3></div>
          <div class="table-wrap"><table class="table">
            <thead><tr><th>CODE</th><th>CREDIT</th><th>USES</th><th>DESCRIPTION</th><th>EXPIRES</th><th style="text-align:right;">ACTION</th></tr></thead>
            <tbody>${data.codes.length ? data.codes.map((c) => `<tr><td class="mono"><b>${esc(c.code)}</b></td><td style="color:#10B981;font-weight:700;">+${money(c.credit_amount)}</td><td>${c.used_count} / ${c.max_uses}</td><td class="card-sub">${esc(c.description)}</td><td>${c.expires_at ? fmtDate(c.expires_at) : 'Never'}</td><td style="text-align:right;"><button class="btn btn-sm btn-danger" data-del-rdm="${c.id}">${IC.trash}</button></td></tr>`).join('') : '<tr><td colspan="6" style="padding:24px;text-align:center;color:var(--text-muted);">No redeem codes created yet.</td></tr>'}</tbody>
          </table></div>
        </div>
      ` : ''}
    `;
    renderShell('REDEEM', 'Redeem Code', html);

    document.getElementById('claimRedeemForm').onsubmit = async (e) => {
      e.preventDefault();
      const btn = document.getElementById('claimBtn');
      const rect = btn.getBoundingClientRect();
      try {
        const res = await api('/api/v1/redeem', { method: 'POST', body: Object.fromEntries(new FormData(e.target).entries()) });
        state.user.balance_cents = Math.round(res.balance * 100);
        burstConfetti(rect.left + rect.width / 2, rect.top + rect.height / 2);
        toast(`Redeemed ${res.code} · +${money(res.credit_amount)} added!`);
        setTimeout(() => renderRedeem(), 550);
      } catch (err) { toast(err.message, 'err'); }
    };

    const cf = document.getElementById('createRedeemForm');
    if (cf) cf.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/v1/redeem/create', { method: 'POST', body: Object.fromEntries(new FormData(cf).entries()) });
        toast(`Created redeem code ${res.code.code}`);
        renderRedeem();
      } catch (err) { toast(err.message, 'err'); }
    };

    appEl.querySelectorAll('[data-del-rdm]').forEach((b) => b.onclick = async () => {
      await api(`/api/v1/redeem/${b.dataset.delRdm}`, { method: 'DELETE' });
      toast('Code deleted');
      renderRedeem();
    });
  }

  async function renderCart() {
    const data = await api('/api/v1/cart');
    const html = `
      <div class="page-header">
        <div><div class="page-kicker">ORDER CART</div><h1 class="page-title">Your cart.</h1><p class="page-sub">Review your selected plans and submit an order ticket to the admin console.</p></div>
        <a href="/pricing" data-nav class="btn">${IC.plus} Browse plans</a>
      </div>
      ${data.items.length ? `
        <div class="grid-main-side">
          <div class="card" style="padding:0;overflow:hidden;">
            <table class="table">
              <thead><tr><th>PLAN</th><th>ENGINE</th><th>SPECS</th><th>PRICE</th><th></th></tr></thead>
              <tbody>${data.items.map((it) => `<tr><td><b>${esc(it.plan_name)}</b><div class="card-sub">${esc(it.billing_cycle)}</div></td><td><span class="pill pill-orange pill-plain">${esc(it.engine)}</span></td><td>${it.vcpu} vCPU · ${Math.round(it.ram_mb/1024*10)/10} GB · ${it.disk_gb} GB</td><td><b>${money(it.price_monthly)}</b>/mo</td><td style="text-align:right;"><button class="btn btn-sm btn-danger" data-del-cart="${it.id}">${IC.trash}</button></td></tr>`).join('')}</tbody>
            </table>
          </div>
          <form class="card" id="checkoutForm">
            <div class="kpi-label">ORDER SUMMARY</div>
            <div style="font-size:32px;font-weight:800;margin-bottom:14px;">${money(data.total)}<span style="font-size:13px;font-weight:500;color:var(--text-muted);"> /mo</span></div>
            <div class="field"><label>Order notes (optional)</label><textarea class="textarea" name="notes" rows="3" placeholder="Preferred OS, region, or extra instructions..."></textarea></div>
            <button type="submit" class="btn btn-primary btn-lg btn-full">${IC.ticket} Create Order Ticket</button>
          </form>
        </div>
      ` : `<div class="card"><p class="card-sub" style="margin:0 0 14px;">Your cart is empty. Pick a plan from Pricing &amp; Builder.</p><a href="/pricing" data-nav class="btn btn-primary">Explore plans</a></div>`}
    `;
    renderShell('CART', 'Cart', html);
    appEl.querySelectorAll('[data-del-cart]').forEach((b) => b.onclick = async () => { await api(`/api/v1/cart/${b.dataset.delCart}`, { method: 'DELETE' }); toast('Removed from cart'); renderCart(); });
    const cf = document.getElementById('checkoutForm');
    if (cf) cf.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/v1/cart/checkout', { method: 'POST', body: Object.fromEntries(new FormData(cf).entries()) });
        state.activeTicketId = res.ticket.id;
        toast(`Order ticket ${res.ticket.ticket_code} created & admin notified!`);
        navigate('/tickets');
      } catch (err) { toast(err.message, 'err'); }
    };
  }

  // =========================================================================
  // ROUTER
  // =========================================================================
  async function render() {
    const r = state.route;
    try {
      if (r === '/') return await renderLanding();
      if (r === '/pricing') return await renderPricingPage();
      if (r === '/status') return await renderStatusPage();
      if (r === '/login') return renderAuth(false);
      if (r === '/register') return renderAuth(true);
      if (!state.user) return navigate('/login');
      if (r === '/overview' || r === '/dashboard' || r === '/admin') return await renderOverview();
      if (r === '/instances') return await renderInstances();
      const instM = r.match(/^\/instances\/(\d+)$/);
      if (instM) return await renderInstanceDetail(Number(instM[1]));
      if (r === '/nodes') return await renderNodes();
      if (r === '/ipv4') return await renderIpv4();
      if (r === '/templates') return await renderTemplates();
      if (r === '/plans') return await renderPlans();
      if (r === '/clients') return await renderClients();
      if (r === '/billing') return await renderBilling();
      if (r === '/cart') return await renderCart();
      if (r === '/redeem') return await renderRedeem();
      if (r === '/tickets') return await renderTickets();
      if (r === '/backups') return await renderBackups();
      if (r === '/api-keys') return await renderApiKeys();
      if (r === '/activity') return await renderActivity();
      if (r === '/settings') return await renderSettings();
      if (r === '/account') return renderAccount();
      return await renderOverview();
    } catch (err) {
      toast(err.message, 'err');
      if (!state.user) renderLanding();
    }
  }

  async function boot() {
    try {
      const me = await api('/api/v1/auth/me');
      if (me.settings) {
        state.settings = { ...state.settings, ...me.settings };
        applyBranding();
      }
      if (me.authenticated) {
        state.user = me.user;
        state.mode = ['admin', 'staff'].includes(me.user.role) ? 'admin' : 'client';
      }
    } catch {}
    render();
  }

  boot();
})();
