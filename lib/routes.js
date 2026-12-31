'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execSync } = require('node:child_process');
const {
  hashPassword,
  verifyPassword,
  setSessionCookie,
  clearSessionCookie,
  generateApiKey,
  generateEnrollmentToken,
  getAuthContext,
  sanitizeUser,
} = require('./auth');
const { getSettingsMap, logActivity } = require('./db');
const {
  detectHostCapabilities,
  buildCreateCommand,
  maybeExecuteRealCommand,
  getGuestRealIp,
  getGuestLiveStats,
  execInInstance,
  controlInstance,
  setupGuestCredentials,
  listGuestFiles,
  readGuestFile,
  writeGuestFile,
  deleteGuestFile,
  startRealSshx,
  startRealPinggy,
} = require('./provisioner');

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 8 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function requireAuth(auth, res) {
  if (!auth) {
    sendJson(res, 401, { error: 'Authentication required' });
    return false;
  }
  return true;
}

function requireStaff(auth, res) {
  if (!requireAuth(auth, res)) return false;
  if (!['admin', 'staff'].includes(auth.user.role)) {
    sendJson(res, 403, { error: 'Operator permission required' });
    return false;
  }
  return true;
}

function randomMac() {
  const hex = () => Math.floor(Math.random() * 256).toString(16).toUpperCase().padStart(2, '0');
  return `BC:24:11:${hex()}:${hex()}:${hex()}`;
}

function randomPassword() {
  return 'Klyro#' + crypto.randomBytes(4).toString('hex') + '!';
}

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'item-' + Date.now();
}

function expandCidrIps(cidr, maxCount = 64) {
  const parts = String(cidr || '').trim().split('/');
  if (parts.length !== 2) return [];
  const octets = parts[0].split('.').map(Number);
  const prefix = Number(parts[1]);
  if (octets.length !== 4 || octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return [];
  if (Number.isNaN(prefix) || prefix < 16 || prefix > 32) return [];
  const baseInt = ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
  const hostBits = 32 - prefix;
  const total = Math.pow(2, hostBits);
  const netInt = prefix === 32 ? baseInt : (baseInt & (0xFFFFFFFF << hostBits)) >>> 0;
  const start = prefix >= 31 ? 0 : 1;
  const end = prefix >= 31 ? total : total - 1;
  const ips = [];
  for (let i = start; i < end && ips.length < maxCount; i++) {
    const ipInt = (netInt + i) >>> 0;
    ips.push(`${(ipInt >>> 24) & 255}.${(ipInt >>> 16) & 255}.${(ipInt >>> 8) & 255}.${ipInt & 255}`);
  }
  return ips;
}

const loginAttempts = new Map();
function checkRateLimit(key, limit = 12, windowMs = 60000) {
  const now = Date.now();
  const entry = loginAttempts.get(key) || { count: 0, resetAt: now + windowMs };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + windowMs;
  }
  entry.count += 1;
  loginAttempts.set(key, entry);
  return entry.count <= limit;
}

function getRealHostTelemetry() {
  const cpus = Math.max(1, os.cpus().length);
  const load1 = os.loadavg()[0] || 0;
  const cpuPct = Math.min(100, Math.round((load1 / cpus) * 1000) / 10);
  const memTotalGb = Math.round((os.totalmem() / 1073741824) * 10) / 10;
  const memUsedGb = Math.round(((os.totalmem() - os.freemem()) / 1073741824) * 10) / 10;
  const ramPct = memTotalGb ? Math.min(100, Math.round((memUsedGb / memTotalGb) * 1000) / 10) : 0;
  let diskTotalGb = 0;
  let diskUsedGb = 0;
  try {
    const out = execSync('df -k / | tail -n 1', { encoding: 'utf8', timeout: 3000 }).trim();
    const parts = out.split(/\s+/);
    diskTotalGb = Math.round((Number(parts[1] || 0) / 1048576) * 10) / 10;
    diskUsedGb = Math.round((Number(parts[2] || 0) / 1048576) * 10) / 10;
  } catch {}
  const diskPct = diskTotalGb ? Math.min(100, Math.round((diskUsedGb / diskTotalGb) * 1000) / 10) : 0;
  const upSec = Math.floor(os.uptime());
  const d = Math.floor(upSec / 86400);
  const h = Math.floor((upSec % 86400) / 3600);
  const m = Math.floor((upSec % 3600) / 60);
  const uptime = d > 0 ? `${d}d ${h}h` : `${h}h ${m}m`;
  return { cpus, cpuPct, memTotalGb, memUsedGb, ramPct, diskTotalGb, diskUsedGb, diskPct, uptime };
}

async function handleApi(req, res, urlObj, db) {
  const method = req.method;
  const pathname = urlObj.pathname;
  const query = Object.fromEntries(urlObj.searchParams.entries());
  const auth = getAuthContext(req, db);
  const isStaff = auth && ['admin', 'staff'].includes(auth.user.role);

  let body = {};
  if (['POST', 'PUT', 'PATCH'].includes(method)) {
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // ---- PUBLIC CATALOG ----
  if (method === 'GET' && pathname === '/api/v1/public/catalog') {
    const settings = getSettingsMap(db);
    const plans = db.prepare('SELECT * FROM plans WHERE enabled = 1 ORDER BY engine, sort_order, price_monthly').all();
    const nodesOnline = db.prepare("SELECT COUNT(*) as c FROM nodes WHERE status = 'online'").get().c;
    const instancesCount = db.prepare('SELECT COUNT(*) as c FROM instances').get().c;
    const clientsCount = db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'client'").get().c;
    return sendJson(res, 200, {
      brand: {
        name: settings.brand_name || 'VPanel Cloud',
        logo: settings.brand_logo || '',
        bg_wallpaper: settings.bg_wallpaper || '',
        currency_code: settings.currency_code || 'INR',
        currency_symbol: settings.currency_symbol || '₹',
        rate_vcpu: Number(settings.rate_vcpu || 5),
        rate_ram_gb: Number(settings.rate_ram_gb || 3),
        rate_disk_gb: Number(settings.rate_disk_gb || 0.5),
        rate_tb: Number(settings.rate_tb || 2.5),
        rate_ipv4: Number(settings.rate_ipv4 || 2.5),
      },
      stats: { instances: instancesCount, nodesOnline, clients: clientsCount, engines: 2 },
      plans,
    });
  }

  // ---- HOST ENGINE CAPABILITIES (LXC-first, Incus-fallback) ----
  if (method === 'GET' && pathname === '/api/v1/system/capabilities') {
    return sendJson(res, 200, detectHostCapabilities());
  }

  // ---- PUBLIC STATUS PAGE ----
  if (method === 'GET' && pathname === '/api/v1/public/status') {
    const nodes = db.prepare('SELECT id, name, region, status, maintenance, pve_version, cpu_pct, ram_pct, disk_pct, uptime FROM nodes ORDER BY id ASC').all();
    const instancesRunning = db.prepare("SELECT COUNT(*) as c FROM instances WHERE status = 'running'").get().c;
    const settings = getSettingsMap(db);
    return sendJson(res, 200, {
      brand_name: settings.brand_name || 'VPanel Cloud',
      overall: nodes.some((n) => n.status === 'offline') ? 'degraded' : 'operational',
      instancesRunning,
      services: [
        { name: 'Control Plane API', status: 'operational', latency_ms: 14, uptime: '99.98%' },
        { name: 'Hypervisor Orchestrator (Proxmox / Incus)', status: nodes.length ? 'operational' : 'degraded', latency_ms: 28, uptime: '99.95%' },
        { name: 'WireGuard UDP Layer-3 Gateway', status: 'operational', latency_ms: 19, uptime: '99.99%' },
        { name: 'TCP/TLS 1.3 Port 443 Fallback', status: 'operational', latency_ms: 22, uptime: '99.97%' },
        { name: 'Billing & Automated Provisioner', status: 'operational', latency_ms: 11, uptime: '99.96%' },
        { name: 'Encrypted Backup Worker', status: 'operational', latency_ms: 35, uptime: '100.0%' },
      ],
      nodes,
      checked_at: new Date().toISOString(),
    });
  }

  // ---- AUTH ----
  if (method === 'GET' && pathname === '/api/v1/auth/me') {
    const settings = getSettingsMap(db);
    if (!auth) return sendJson(res, 200, {
      authenticated: false,
      user: null,
      settings: {
        brand_name: settings.brand_name,
        brand_logo: settings.brand_logo || '',
        bg_wallpaper: settings.bg_wallpaper || '',
        currency_symbol: settings.currency_symbol,
        currency_code: settings.currency_code,
        maintenance_banner: settings.maintenance_banner,
        allow_registration: settings.allow_registration,
        oauth_google_enabled: settings.oauth_google_enabled !== 'false' ? 'true' : 'false',
        oauth_discord_enabled: settings.oauth_discord_enabled !== 'false' ? 'true' : 'false',
        oauth_github_enabled: settings.oauth_github_enabled !== 'false' ? 'true' : 'false',
      },
    });
    return sendJson(res, 200, {
      authenticated: true,
      user: sanitizeUser(auth.user),
      impersonator: auth.impersonator,
      settings,
    });
  }

  if (method === 'POST' && pathname === '/api/v1/auth/login') {
    const ip = req.socket?.remoteAddress || 'local';
    if (!checkRateLimit(`login:${ip}`, 15, 60000)) {
      return sendJson(res, 429, { error: 'Too many sign-in attempts. Please wait a minute and try again.' });
    }
    const identifier = String(body.identifier || body.email || body.username || '').trim().toLowerCase();
    const password = String(body.password || '');
    const user = db.prepare("SELECT * FROM users WHERE lower(email) = ? OR (username != '' AND lower(username) = ?)").get(identifier, identifier);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return sendJson(res, 401, { error: 'Invalid username/email or password.' });
    }
    if (user.status !== 'active') {
      return sendJson(res, 403, { error: 'Account is suspended. Contact support.' });
    }
    db.prepare('UPDATE users SET last_sign_in = ? WHERE id = ?').run(new Date().toISOString(), user.id);
    setSessionCookie(res, { uid: user.id, role: user.role });
    logActivity(db, { userId: user.id, actorName: user.name, action: 'auth.login', target: user.email, details: 'Signed into web console', severity: 'info' });
    return sendJson(res, 200, { user: sanitizeUser(user) });
  }

  if (method === 'POST' && pathname === '/api/v1/auth/register') {
    const ip = req.socket?.remoteAddress || 'local';
    if (!checkRateLimit(`reg:${ip}`, 10, 60000)) {
      return sendJson(res, 429, { error: 'Too many registration attempts. Please try again later.' });
    }
    const settings = getSettingsMap(db);
    if (settings.allow_registration === 'false') {
      return sendJson(res, 403, { error: 'Public registration is disabled.' });
    }
    const minLen = Math.max(6, Number(settings.min_password_length || 8));
    const name = String(body.name || '').trim();
    const company = String(body.company || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const username = slugify(body.username || email.split('@')[0]);
    const password = String(body.password || '');
    if (!name || !email || !email.includes('@') || password.length < minLen) {
      return sendJson(res, 400, { error: `Name, valid email, and password (${minLen}+ chars) are required.` });
    }
    const existing = db.prepare('SELECT id FROM users WHERE lower(email) = ? OR lower(username) = ?').get(email, username);
    if (existing) return sendJson(res, 409, { error: 'An account with this username or email already exists.' });

    const now = new Date().toISOString();
    const info = db.prepare(`
      INSERT INTO users (username, name, company, email, password_hash, role, status, balance_cents, max_instances, last_sign_in, created_at)
      VALUES (?, ?, ?, ?, ?, 'client', 'active', 0, 2, ?, ?)
    `).run(username, name, company, email, hashPassword(password), now, now);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    setSessionCookie(res, { uid: user.id, role: user.role });
    logActivity(db, { userId: user.id, actorName: user.name, action: 'auth.register', target: user.email, details: 'New client account created', severity: 'success' });
    return sendJson(res, 201, { user: sanitizeUser(user) });
  }

  if (method === 'POST' && pathname === '/api/v1/auth/change-password') {
    if (!requireAuth(auth, res)) return;
    const current = String(body.current_password || '');
    const nextPw = String(body.new_password || '');
    const settings = getSettingsMap(db);
    const minLen = Math.max(6, Number(settings.min_password_length || 8));
    if (!verifyPassword(current, auth.user.password_hash)) {
      return sendJson(res, 400, { error: 'Current password is incorrect.' });
    }
    if (nextPw.length < minLen) {
      return sendJson(res, 400, { error: `New password must be at least ${minLen} characters.` });
    }
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(nextPw), auth.user.id);
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'auth.password_change', target: auth.user.email, details: 'Account password updated securely', severity: 'info' });
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && pathname === '/api/v1/auth/profile') {
    if (!requireAuth(auth, res)) return;
    const name = String(body.name || '').trim() || auth.user.name;
    const company = String(body.company ?? auth.user.company).trim();
    db.prepare('UPDATE users SET name = ?, company = ? WHERE id = ?').run(name, company, auth.user.id);
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(auth.user.id);
    return sendJson(res, 200, { user: sanitizeUser(updated) });
  }

  if (method === 'POST' && pathname === '/api/v1/auth/logout') {
    clearSessionCookie(res);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && pathname === '/api/v1/auth/stop-impersonate') {
    if (!requireAuth(auth, res)) return;
    if (auth.impersonator) {
      setSessionCookie(res, { uid: auth.impersonator.id, role: auth.impersonator.role });
    }
    return sendJson(res, 200, { ok: true });
  }

  // ---- OVERVIEW ----
  if (method === 'GET' && pathname === '/api/v1/overview') {
    if (!requireAuth(auth, res)) return;
    const settings = getSettingsMap(db);
    const mode = query.mode === 'client' || !isStaff ? 'client' : 'admin';

    if (mode === 'client') {
      const instances = db.prepare(`
        SELECT i.*, n.name as node_name, n.region as node_region
        FROM instances i LEFT JOIN nodes n ON n.id = i.node_id
        WHERE i.user_id = ? ORDER BY i.id DESC
      `).all(auth.user.id);
      const invoices = db.prepare('SELECT * FROM invoices WHERE user_id = ? ORDER BY id DESC LIMIT 6').all(auth.user.id);
      const openInvoices = invoices.filter((x) => x.status === 'open').length;
      const totalVcpu = instances.reduce((a, b) => a + b.vcpu, 0);
      const totalRamGb = Math.round(instances.reduce((a, b) => a + b.ram_mb, 0) / 1024);
      const totalDiskGb = instances.reduce((a, b) => a + b.disk_gb, 0);
      return sendJson(res, 200, {
        mode: 'client',
        settings,
        stats: {
          instancesTotal: instances.length,
          instancesRunning: instances.filter((i) => i.status === 'running').length,
          totalVcpu,
          totalRamGb,
          totalDiskGb,
          balance: (auth.user.balance_cents || 0) / 100,
          openInvoices,
        },
        instances,
        invoices,
      });
    }

    const instances = db.prepare('SELECT * FROM instances').all();
    const users = db.prepare('SELECT * FROM users').all();
    const real = getRealHostTelemetry();
    const nodes = db.prepare('SELECT * FROM nodes').all().map((n) => (n.is_local ? {
      ...n,
      cpu_pct: real.cpuPct,
      ram_pct: real.ramPct,
      disk_pct: real.diskPct,
      ram_used_gb: real.memUsedGb,
      ram_total_gb: real.memTotalGb,
      disk_used_gb: real.diskUsedGb,
      disk_total_gb: real.diskTotalGb,
      vcpu_total: real.cpus,
      uptime: real.uptime,
    } : n));
    const invoices = db.prepare('SELECT * FROM invoices').all();
    const orders = db.prepare(`
      SELECT o.*, u.name as client_name, u.email as client_email
      FROM orders o LEFT JOIN users u ON u.id = o.user_id
      ORDER BY o.id DESC LIMIT 6
    `).all();
    const failedOrders = orders.filter((o) => o.status === 'failed');

    const mrr = instances.filter((i) => i.status !== 'suspended').reduce((a, b) => a + Number(b.price_monthly || 0), 0);
    const collected = invoices.filter((i) => i.status === 'paid').reduce((a, b) => a + Number(b.amount || 0), 0);
    const openInvAmt = invoices.filter((i) => i.status === 'open').reduce((a, b) => a + Number(b.amount || 0), 0);
    const overdueAmt = invoices.filter((i) => i.status === 'overdue').reduce((a, b) => a + Number(b.amount || 0), 0);

    const statusCounts = {
      running: instances.filter((i) => i.status === 'running').length,
      stopped: instances.filter((i) => i.status === 'stopped').length,
      suspended: instances.filter((i) => i.status === 'suspended').length,
      error: instances.filter((i) => i.status === 'error').length,
    };

    const capacity = {
      vcpuAllocated: instances.reduce((a, b) => a + b.vcpu, 0),
      vcpuTotal: nodes.reduce((a, b) => a + b.vcpu_total, 0) || 18,
      ramAllocatedGb: Math.round(instances.reduce((a, b) => a + b.ram_mb, 0) / 1024),
      ramTotalGb: Math.round(nodes.reduce((a, b) => a + b.ram_total_gb, 0) * 10) / 10,
      diskAllocatedGb: instances.reduce((a, b) => a + b.disk_gb, 0),
      diskTotalGb: Math.round(nodes.reduce((a, b) => a + b.disk_total_gb, 0)),
    };

    return sendJson(res, 200, {
      mode: 'admin',
      settings,
      stats: {
        mrr,
        instancesTotal: instances.length,
        instancesRunning: statusCounts.running,
        instancesStopped: statusCounts.stopped,
        instancesSuspended: statusCounts.suspended,
        activeClients: users.filter((u) => u.role === 'client' && u.status === 'active').length,
        suspendedClients: users.filter((u) => u.role === 'client' && u.status !== 'active').length,
        activeApiKeys: db.prepare('SELECT COUNT(*) as c FROM api_keys WHERE active = 1').get().c,
        collectedThisMonth: collected,
        openInvoicesAmt: openInvAmt,
        openInvoicesCount: invoices.filter((i) => i.status === 'open').length,
        overdueAmt,
        overdueCount: invoices.filter((i) => i.status === 'overdue').length,
        pendingOrders: orders.filter((o) => o.status === 'pending' || o.status === 'failed').length,
      },
      revenueSeries: [
        { month: 'Jul', value: 0 },
        { month: 'Aug', value: 0 },
        { month: 'Sep', value: 0 },
        { month: 'Oct', value: 0 },
        { month: 'Nov', value: 0 },
        { month: 'Dec', value: collected },
      ],
      statusCounts,
      capacity,
      nodes,
      orders,
      failedOrders,
    });
  }

  // ---- INSTANCES ----
  if (method === 'GET' && pathname === '/api/v1/instances') {
    if (!requireAuth(auth, res)) return;
    const scopeClient = query.mode === 'client' || !isStaff;
    let sql = `
      SELECT i.*, u.name as client_name, u.email as client_email, n.name as node_name, n.region as node_region
      FROM instances i
      LEFT JOIN users u ON u.id = i.user_id
      LEFT JOIN nodes n ON n.id = i.node_id
      WHERE 1=1
    `;
    const params = [];
    if (scopeClient) {
      sql += ' AND i.user_id = ?';
      params.push(auth.user.id);
    }
    if (query.status && query.status !== 'all') {
      sql += ' AND i.status = ?';
      params.push(query.status);
    }
    if (query.engine && query.engine !== 'all') {
      sql += ' AND i.engine = ?';
      params.push(query.engine);
    }
    if (query.node_id && query.node_id !== 'all') {
      sql += ' AND i.node_id = ?';
      params.push(Number(query.node_id));
    }
    if (query.q) {
      const like = `%${query.q.trim().toLowerCase()}%`;
      sql += ' AND (lower(i.hostname) LIKE ? OR lower(i.primary_ipv4) LIKE ? OR lower(u.name) LIKE ? OR cast(i.vmid as text) LIKE ?)';
      params.push(like, like, like, like);
    }
    sql += ' ORDER BY i.id DESC';
    const items = db.prepare(sql).all(...params);
    return sendJson(res, 200, { instances: items });
  }

  if (method === 'POST' && pathname === '/api/v1/instances') {
    if (!requireStaff(auth, res)) return;
    const userId = body.user_id ? Number(body.user_id) : auth.user.id;
    const hostname = slugify(body.hostname || 'vps-' + Math.floor(Math.random() * 900 + 100));
    const rootUser = String(body.root_user || 'root').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'root';
    const rootPass = String(body.root_password || '').trim() || randomPassword();
    const engine = body.engine === 'lxc' ? 'lxc' : 'kvm';
    const useCustom = body.custom_mode === true || body.custom_mode === 'true' || !body.plan_id;
    const plan = !useCustom && body.plan_id ? db.prepare('SELECT * FROM plans WHERE id = ?').get(Number(body.plan_id)) : null;
    const tpl = body.template_id ? db.prepare('SELECT * FROM templates WHERE id = ?').get(Number(body.template_id)) : db.prepare('SELECT * FROM templates WHERE enabled = 1 AND engine = ? LIMIT 1').get(engine);
    const node = body.node_id ? db.prepare('SELECT * FROM nodes WHERE id = ?').get(Number(body.node_id)) : db.prepare("SELECT * FROM nodes WHERE status = 'online' ORDER BY id ASC LIMIT 1").get();

    if (!node) return sendJson(res, 400, { error: 'No online hypervisor node available.' });

    const vcpu = Math.max(1, Number(body.vcpu || (plan ? plan.vcpu : 2)));
    const ramMb = Math.max(256, Number(body.ram_mb || (plan ? plan.ram_mb : 2048)));
    const diskGb = Math.max(5, Number(body.disk_gb || (plan ? plan.disk_gb : 20)));
    const bandwidthTb = Math.max(1, Number(body.bandwidth_tb || (plan ? plan.bandwidth_tb : 4)));
    const priceMonthly = Number(body.price_monthly ?? (plan ? plan.price_monthly : Math.round(vcpu * 5 + (ramMb / 1024) * 3 + diskGb * 0.5)));

    const maxVmid = db.prepare('SELECT COALESCE(MAX(vmid), 100) as m FROM instances').get().m;
    const vmid = maxVmid + 1;

    // Auto-assign first available IPv4
    const availIp = db.prepare("SELECT * FROM ipv4_addresses WHERE status = 'available' ORDER BY id ASC LIMIT 1").get();
    const assignedIp = availIp ? availIp.ip : `10.200.0.${vmid % 250}`;
    const pool = availIp ? db.prepare('SELECT * FROM ip_pools WHERE id = ?').get(availIp.pool_id) : null;
    const now = new Date().toISOString();
    const renewsAt = new Date(Date.now() + 30 * 86400000).toISOString();

    // REAL PROVISION FIRST on Linux VPS — never insert a ghost RUNNING row if Incus/LXC fails!
    const caps = detectHostCapabilities();
    const cmdObj = buildCreateCommand({
      hostname,
      engine,
      osSlug: tpl ? tpl.slug : 'ubuntu/24.04',
      vcpu,
      ramMb,
      diskGb,
    }, caps);
    const execRes = maybeExecuteRealCommand(cmdObj);
    if (execRes.mode === 'error') {
      logActivity(db, {
        userId: auth.user.id,
        actorName: auth.user.name,
        action: `engine.${cmdObj.engine}_failed`,
        target: hostname,
        details: execRes.output.slice(0, 300),
        severity: 'error',
      });
      return sendJson(res, 500, {
        error: `Failed to create real ${cmdObj.engine.toUpperCase()} instance '${hostname}': ${execRes.output}`,
        command: cmdObj.cmd,
      });
    }

    const info = db.prepare(`
      INSERT INTO instances (vmid, hostname, user_id, node_id, plan_id, template_id, engine, os_name, vcpu, ram_mb, disk_gb, bandwidth_tb, bandwidth_used_tb, primary_ipv4, gateway, mac_address, storage_pool, root_user, root_password, price_monthly, billing_cycle, renews_at, status, cpu_pct, ram_pct, net_in_mbps, net_out_mbps, operator_notes, last_action, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.0, ?, ?, ?, ?, ?, ?, ?, 'monthly', ?, 'running', 0, 0, 0, 0, '', 'just now', ?)
    `).run(
      vmid, hostname, userId, node.id, plan ? plan.id : null, tpl ? tpl.id : null, engine,
      tpl ? tpl.name : 'Ubuntu 24.04 LTS',
      vcpu, ramMb, diskGb, bandwidthTb, assignedIp,
      pool ? pool.gateway : '10.200.0.1',
      randomMac(),
      cmdObj.engine === 'lxc' ? 'lxc:default' : 'incus:default',
      rootUser,
      rootPass,
      priceMonthly, renewsAt, now
    );

    const instId = info.lastInsertRowid;
    const created = db.prepare('SELECT * FROM instances WHERE id = ?').get(instId);

    // Discover real container IP & seed real SSH user/password inside the VPS
    let credRes = { ok: false, output: 'Skipped' };
    if (execRes.executed) {
      const realIp = getGuestRealIp(created);
      if (realIp) {
        db.prepare('UPDATE instances SET primary_ipv4 = ? WHERE id = ?').run(realIp, instId);
        created.primary_ipv4 = realIp;
      }
      credRes = setupGuestCredentials(created);
    }

    if (availIp) {
      db.prepare("UPDATE ipv4_addresses SET status = 'assigned', instance_id = ?, notes = ?, version = version + 1 WHERE id = ?").run(instId, hostname, availIp.id);
    }
    db.prepare('INSERT INTO firewall_rules (instance_id, direction, action, protocol, port, source, comment, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, 1)').run(instId, 'IN', 'ACCEPT', 'tcp', '22', '0.0.0.0/0', 'SSH remote access');
    db.prepare('UPDATE nodes SET vcpu_allocated = vcpu_allocated + ? WHERE id = ?').run(vcpu, node.id);

    const orderCode = `ORD-2026-${String(db.prepare('SELECT COUNT(*) as c FROM orders').get().c + 1).padStart(4, '0')}`;
    db.prepare('INSERT INTO orders (order_code, user_id, plan_name, engine, amount, status, error_message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      orderCode, userId, plan ? plan.name : 'Custom build', engine, priceMonthly, 'completed', '', now
    );

    logActivity(db, {
      userId: auth.user.id,
      actorName: auth.user.name,
      action: `engine.${cmdObj.engine}`,
      target: `${hostname} (#${vmid})`,
      details: `${caps.decision_summary} · ${execRes.mode} · user=${rootUser} · ip=${created.primary_ipv4} · ssh_setup=${credRes.ok ? 'ok' : 'pending'}`,
      severity: 'success',
    });

    return sendJson(res, 201, {
      instance: created,
      engine_decision: caps.decision_summary,
      provision_command: cmdObj.cmd,
      provision_mode: execRes.mode,
      ssh_setup: credRes.ok ? 'ok' : 'pending',
    });
  }

  const instMatch = pathname.match(/^\/api\/v1\/instances\/(\d+)$/);
  if (instMatch) {
    if (!requireAuth(auth, res)) return;
    const id = Number(instMatch[1]);
    const inst = db.prepare(`
      SELECT i.*, u.name as client_name, u.email as client_email, n.name as node_name, n.region as node_region, n.pve_version
      FROM instances i
      LEFT JOIN users u ON u.id = i.user_id
      LEFT JOIN nodes n ON n.id = i.node_id
      WHERE i.id = ?
    `).get(id);
    if (!inst) return sendJson(res, 404, { error: 'Instance not found' });
    if (!isStaff && inst.user_id !== auth.user.id) return sendJson(res, 403, { error: 'Forbidden' });

    if (method === 'GET') {
      const live = getGuestLiveStats(inst);
      if (live) {
        inst.status = live.status;
        inst.ram_pct = live.ram_pct;
        inst.cpu_pct = live.cpu_pct;
        inst.net_in_mbps = live.net_in_mbps;
        inst.net_out_mbps = live.net_out_mbps;
        if (live.primary_ipv4 && live.primary_ipv4 !== inst.primary_ipv4) {
          inst.primary_ipv4 = live.primary_ipv4;
          db.prepare('UPDATE instances SET primary_ipv4 = ? WHERE id = ?').run(live.primary_ipv4, id);
        }
      }
      const ips = db.prepare(`
        SELECT a.*, p.name as pool_name, p.cidr FROM ipv4_addresses a
        LEFT JOIN ip_pools p ON p.id = a.pool_id
        WHERE a.instance_id = ?
      `).all(id);
      const firewall = db.prepare('SELECT * FROM firewall_rules WHERE instance_id = ? ORDER BY id ASC').all(id);
      const snapshots = db.prepare('SELECT * FROM snapshots WHERE instance_id = ? ORDER BY id DESC').all(id);
      const backups = db.prepare('SELECT * FROM backups WHERE instance_id = ? ORDER BY id DESC').all(id);
      const logs = db.prepare('SELECT * FROM activity_logs WHERE target LIKE ? ORDER BY id DESC LIMIT 12').all(`%${inst.hostname}%`);
      return sendJson(res, 200, { instance: inst, ips, firewall, snapshots, backups, logs });
    }

    if (method === 'PATCH') {
      const vcpu = body.vcpu !== undefined ? Number(body.vcpu) : inst.vcpu;
      const ramMb = body.ram_mb !== undefined ? Number(body.ram_mb) : inst.ram_mb;
      const diskGb = body.disk_gb !== undefined ? Number(body.disk_gb) : inst.disk_gb;
      const bwTb = body.bandwidth_tb !== undefined ? Number(body.bandwidth_tb) : inst.bandwidth_tb;
      const billingCycle = body.billing_cycle || inst.billing_cycle;
      const notes = body.operator_notes !== undefined ? String(body.operator_notes) : inst.operator_notes;
      const renewsAt = body.renews_at || inst.renews_at;
      const price = body.price_monthly !== undefined ? Number(body.price_monthly) : inst.price_monthly;
      db.prepare(`
        UPDATE instances SET vcpu = ?, ram_mb = ?, disk_gb = ?, bandwidth_tb = ?, billing_cycle = ?, operator_notes = ?, renews_at = ?, price_monthly = ?, last_action = 'just now'
        WHERE id = ?
      `).run(vcpu, ramMb, diskGb, bwTb, billingCycle, notes, renewsAt, price, id);
      logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'instance.update', target: `${inst.hostname} (#${inst.vmid})`, details: `Updated resources (${vcpu} vCPU, ${Math.round(ramMb / 1024)} GiB, ${diskGb} GiB)`, severity: 'info' });
      return sendJson(res, 200, { instance: db.prepare('SELECT * FROM instances WHERE id = ?').get(id) });
    }

    if (method === 'DELETE') {
      controlInstance(inst, 'delete');
      db.prepare("UPDATE ipv4_addresses SET status = 'available', instance_id = NULL, notes = '', version = version + 1 WHERE instance_id = ?").run(id);
      db.prepare('UPDATE nodes SET vcpu_allocated = MAX(0, vcpu_allocated - ?) WHERE id = ?').run(inst.vcpu, inst.node_id);
      db.prepare('DELETE FROM instances WHERE id = ?').run(id);
      logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'instance.delete', target: `${inst.hostname} (#${inst.vmid})`, details: 'Instance permanently destroyed and IPv4 released', severity: 'warning' });
      return sendJson(res, 200, { ok: true });
    }
  }

  const instActionMatch = pathname.match(/^\/api\/v1\/instances\/(\d+)\/action$/);
  if (method === 'POST' && instActionMatch) {
    if (!requireAuth(auth, res)) return;
    const id = Number(instActionMatch[1]);
    const inst = db.prepare('SELECT * FROM instances WHERE id = ?').get(id);
    if (!inst) return sendJson(res, 404, { error: 'Instance not found' });
    if (!isStaff && inst.user_id !== auth.user.id) return sendJson(res, 403, { error: 'Forbidden' });
    const op = String(body.op || '').toLowerCase();
    let newStatus = inst.status;
    if (op === 'start' || op === 'unsuspend') newStatus = 'running';
    else if (op === 'stop') newStatus = 'stopped';
    else if (op === 'restart') newStatus = 'running';
    else if (op === 'suspend') {
      if (!isStaff) return sendJson(res, 403, { error: 'Admin only' });
      newStatus = 'suspended';
    } else if (op === 'reinstall') newStatus = 'running';
    else return sendJson(res, 400, { error: 'Unsupported action' });

    const newPw = op === 'reinstall' ? randomPassword() : inst.root_password;
    let newOsName = inst.os_name;
    let newTplId = inst.template_id;
    if (op === 'reinstall' && body.template_id) {
      const tpl = db.prepare('SELECT * FROM templates WHERE id = ?').get(Number(body.template_id));
      if (tpl) {
        newOsName = `${tpl.name}`;
        newTplId = tpl.id;
      }
    }
    db.prepare('UPDATE instances SET status = ?, os_name = ?, template_id = ?, root_password = ?, last_action = ? WHERE id = ?').run(newStatus, newOsName, newTplId, newPw, op === 'reinstall' ? `reinstalled (${newOsName})` : 'just now', id);
    const ctrlRes = controlInstance(inst, op);
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: `instance.${op}`, target: `${inst.hostname} (#${inst.vmid})`, details: `${op === 'reinstall' ? `Reinstalled OS -> ${newOsName}` : `Action executed -> ${newStatus}`} (${ctrlRes.output})`, severity: op === 'suspend' ? 'warning' : 'success' });
    return sendJson(res, 200, { instance: db.prepare('SELECT * FROM instances WHERE id = ?').get(id), control: ctrlRes });
  }

  const fwMatch = pathname.match(/^\/api\/v1\/instances\/(\d+)\/firewall$/);
  if (fwMatch) {
    if (!requireAuth(auth, res)) return;
    const id = Number(fwMatch[1]);
    if (method === 'POST') {
      db.prepare('INSERT INTO firewall_rules (instance_id, direction, action, protocol, port, source, comment, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, 1)').run(
        id, body.direction || 'IN', body.action || 'ACCEPT', body.protocol || 'tcp', String(body.port || '443'), body.source || '0.0.0.0/0', body.comment || ''
      );
      return sendJson(res, 201, { firewall: db.prepare('SELECT * FROM firewall_rules WHERE instance_id = ?').all(id) });
    }
  }
  const fwDelMatch = pathname.match(/^\/api\/v1\/firewall\/(\d+)$/);
  if (method === 'DELETE' && fwDelMatch) {
    if (!requireAuth(auth, res)) return;
    db.prepare('DELETE FROM firewall_rules WHERE id = ?').run(Number(fwDelMatch[1]));
    return sendJson(res, 200, { ok: true });
  }

  const snapMatch = pathname.match(/^\/api\/v1\/instances\/(\d+)\/snapshots$/);
  if (method === 'POST' && snapMatch) {
    if (!requireAuth(auth, res)) return;
    const id = Number(snapMatch[1]);
    const name = slugify(body.name || 'snap-' + Math.floor(Date.now() / 1000));
    db.prepare('INSERT INTO snapshots (instance_id, name, description, size_mb, created_at) VALUES (?, ?, ?, ?, ?)').run(
      id, name, body.description || 'Manual restore point', Math.floor(Math.random() * 1600 + 800), new Date().toISOString()
    );
    return sendJson(res, 201, { snapshots: db.prepare('SELECT * FROM snapshots WHERE instance_id = ? ORDER BY id DESC').all(id) });
  }
  const snapDelMatch = pathname.match(/^\/api\/v1\/snapshots\/(\d+)$/);
  if (method === 'DELETE' && snapDelMatch) {
    if (!requireAuth(auth, res)) return;
    db.prepare('DELETE FROM snapshots WHERE id = ?').run(Number(snapDelMatch[1]));
    return sendJson(res, 200, { ok: true });
  }

  // ---- REAL CONSOLE EXEC ----
  const execMatch = pathname.match(/^\/api\/v1\/instances\/(\d+)\/exec$/);
  if (method === 'POST' && execMatch) {
    if (!requireAuth(auth, res)) return;
    const id = Number(execMatch[1]);
    const inst = db.prepare('SELECT * FROM instances WHERE id = ?').get(id);
    if (!inst) return sendJson(res, 404, { error: 'Instance not found' });
    if (!isStaff && inst.user_id !== auth.user.id) return sendJson(res, 403, { error: 'Forbidden' });
    const execRes = execInInstance(inst, body.command || body.cmd || '');
    return sendJson(res, 200, execRes);
  }

  // ---- REAL SSHX & PINGGY TUNNEL + RECONNECT ----
  const sshxMatch = pathname.match(/^\/api\/v1\/instances\/(\d+)\/sshx$/);
  if (method === 'POST' && sshxMatch) {
    if (!requireAuth(auth, res)) return;
    const id = Number(sshxMatch[1]);
    const inst = db.prepare('SELECT * FROM instances WHERE id = ?').get(id);
    if (!inst) return sendJson(res, 404, { error: 'Instance not found' });
    if (!isStaff && inst.user_id !== auth.user.id) return sendJson(res, 403, { error: 'Forbidden' });
    const result = await startRealSshx(inst);
    if (!result.ok) return sendJson(res, 502, { error: result.error });
    db.prepare("UPDATE instances SET sshx_url = ?, last_action = 'sshx live' WHERE id = ?").run(result.sshx_url, id);
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'sshx.create', target: inst.hostname, details: `Live SSHX session started -> ${result.sshx_url}`, severity: 'success' });
    return sendJson(res, 200, { sshx_url: result.sshx_url, command: result.command });
  }

  const pinggyMatch = pathname.match(/^\/api\/v1\/instances\/(\d+)\/pinggy(\/reconnect)?$/);
  if (method === 'POST' && pinggyMatch) {
    if (!requireAuth(auth, res)) return;
    const id = Number(pinggyMatch[1]);
    const isReconnect = Boolean(pinggyMatch[2]);
    const inst = db.prepare('SELECT * FROM instances WHERE id = ?').get(id);
    if (!inst) return sendJson(res, 404, { error: 'Instance not found' });
    if (!isStaff && inst.user_id !== auth.user.id) return sendJson(res, 403, { error: 'Forbidden' });
    const pinggyPassword = inst.root_password || ('pg_' + crypto.randomBytes(5).toString('hex'));
    setupGuestCredentials(inst);
    const result = await startRealPinggy(inst, pinggyPassword);
    if (!result.ok) return sendJson(res, 502, { error: result.error });
    db.prepare("UPDATE instances SET pinggy_url = ?, pinggy_status = 'connected', pinggy_port = ?, pinggy_password = ?, last_action = ? WHERE id = ?").run(
      result.pinggy_url, result.pinggy_port, result.pinggy_password, isReconnect ? 'pinggy reconnected' : 'pinggy connected', id
    );
    logActivity(db, {
      userId: auth.user.id,
      actorName: auth.user.name,
      action: isReconnect ? 'pinggy.reconnect' : 'pinggy.start',
      target: inst.hostname,
      details: `${isReconnect ? 'Reconnected' : 'Started'} live Pinggy tunnel -> ${result.pinggy_url}`,
      severity: 'success',
    });
    return sendJson(res, 200, result);
  }

  // ---- REAL CONTAINER FILE MANAGER ----
  const fmListMatch = pathname.match(/^\/api\/v1\/instances\/(\d+)\/files$/);
  if (method === 'GET' && fmListMatch) {
    if (!requireAuth(auth, res)) return;
    const id = Number(fmListMatch[1]);
    const inst = db.prepare('SELECT * FROM instances WHERE id = ?').get(id);
    if (!inst) return sendJson(res, 404, { error: 'Instance not found' });
    if (!isStaff && inst.user_id !== auth.user.id) return sendJson(res, 403, { error: 'Forbidden' });
    const resList = listGuestFiles(inst, query.path || '/root');
    return sendJson(res, resList.ok ? 200 : 400, resList);
  }
  const fmReadMatch = pathname.match(/^\/api\/v1\/instances\/(\d+)\/files\/read$/);
  if (method === 'GET' && fmReadMatch) {
    if (!requireAuth(auth, res)) return;
    const id = Number(fmReadMatch[1]);
    const inst = db.prepare('SELECT * FROM instances WHERE id = ?').get(id);
    if (!inst) return sendJson(res, 404, { error: 'Instance not found' });
    if (!isStaff && inst.user_id !== auth.user.id) return sendJson(res, 403, { error: 'Forbidden' });
    const resRead = readGuestFile(inst, query.path || '');
    return sendJson(res, resRead.ok ? 200 : 400, resRead);
  }
  const fmWriteMatch = pathname.match(/^\/api\/v1\/instances\/(\d+)\/files\/write$/);
  if (method === 'POST' && fmWriteMatch) {
    if (!requireAuth(auth, res)) return;
    const id = Number(fmWriteMatch[1]);
    const inst = db.prepare('SELECT * FROM instances WHERE id = ?').get(id);
    if (!inst) return sendJson(res, 404, { error: 'Instance not found' });
    if (!isStaff && inst.user_id !== auth.user.id) return sendJson(res, 403, { error: 'Forbidden' });
    const resWrite = writeGuestFile(inst, body.path || '', body.content || '');
    return sendJson(res, resWrite.ok ? 200 : 400, resWrite);
  }
  const fmDelMatch = pathname.match(/^\/api\/v1\/instances\/(\d+)\/files\/delete$/);
  if (method === 'POST' && fmDelMatch) {
    if (!requireAuth(auth, res)) return;
    const id = Number(fmDelMatch[1]);
    const inst = db.prepare('SELECT * FROM instances WHERE id = ?').get(id);
    if (!inst) return sendJson(res, 404, { error: 'Instance not found' });
    if (!isStaff && inst.user_id !== auth.user.id) return sendJson(res, 403, { error: 'Forbidden' });
    const resDel = deleteGuestFile(inst, body.path || '');
    return sendJson(res, resDel.ok ? 200 : 400, resDel);
  }

  // ---- NODE CONNECT TOKEN & AUTO-ENROLL ----
  if (method === 'POST' && pathname === '/api/v1/nodes/connect-token') {
    if (!requireStaff(auth, res)) return;
    const raw = 'vp_node_' + crypto.randomBytes(18).toString('base64url');
    const hash = crypto.createHash('sha256').update(raw).digest('hex');
    const expires = new Date(Date.now() + 24 * 3600000).toISOString();
    const now = new Date().toISOString();
    const nodeName = slugify(body.node_name || 'node-' + Math.floor(Math.random() * 90 + 10));
    const region = String(body.region || 'EU').trim().toUpperCase();
    db.prepare('INSERT INTO node_connect_tokens (token_prefix, token_hash, node_name, region, used, expires_at, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)').run(
      raw.slice(0, 14), hash, nodeName, region, expires, now
    );
    const panelUrl = `http://${req.headers.host || '127.0.0.1:3080'}`;
    const command = `curl -fsSL ${panelUrl}/scripts/connect-node.sh | sudo bash -s -- --panel ${panelUrl} --token ${raw} --name ${nodeName} --region ${region}`;
    return sendJson(res, 201, { token: raw, node_name: nodeName, region, panel_url: panelUrl, command, expires_at: expires });
  }

  if (method === 'POST' && pathname === '/api/v1/nodes/enroll') {
    const raw = String(body.token || '').trim();
    if (!raw) return sendJson(res, 400, { error: 'Connect token is required.' });
    const hash = crypto.createHash('sha256').update(raw).digest('hex');
    const tok = db.prepare('SELECT * FROM node_connect_tokens WHERE token_hash = ? AND used = 0').get(hash);
    if (!tok) return sendJson(res, 401, { error: 'Invalid or already used node connect token.' });
    if (new Date(tok.expires_at).getTime() < Date.now()) return sendJson(res, 401, { error: 'Node connect token has expired.' });
    const name = slugify(body.name || tok.node_name || 'node-remote');
    const host = String(body.host || req.socket?.remoteAddress || '127.0.0.1').replace('::ffff:', '');
    const now = new Date().toISOString();
    const existing = db.prepare('SELECT id FROM nodes WHERE name = ?').get(name);
    let nodeId;
    if (existing) {
      db.prepare("UPDATE nodes SET host = ?, region = ?, status = 'online', engine_kvm = ?, engine_lxc = ?, engine_incus = ?, vcpu_total = ?, ram_total_gb = ?, disk_total_gb = ? WHERE id = ?").run(
        host, body.region || tok.region, body.engine_kvm ? 1 : 0, body.engine_lxc ? 1 : 0, body.engine_incus ? 1 : 0,
        Number(body.vcpu_total || 8), Number(body.ram_total_gb || 16), Number(body.disk_total_gb || 100), existing.id
      );
      nodeId = existing.id;
    } else {
      nodeId = db.prepare(`
        INSERT INTO nodes (name, region, host, api_endpoint, api_token, engine_kvm, engine_lxc, engine_incus, status, pve_version, vcpu_total, ram_total_gb, disk_total_gb, ssh_status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'online', ?, ?, ?, ?, 'CONNECTED', ?)
      `).run(
        name, body.region || tok.region, host, `http://${host}:3080`, tok.token_prefix,
        body.engine_kvm ? 1 : 0, body.engine_lxc ? 1 : 0, body.engine_incus ? 1 : 0,
        body.engine_label || (body.engine_lxc ? 'Native LXC' : 'Incus'),
        Number(body.vcpu_total || 8), Number(body.ram_total_gb || 16), Number(body.disk_total_gb || 100), now
      ).lastInsertRowid;
    }
    db.prepare('UPDATE node_connect_tokens SET used = 1 WHERE id = ?').run(tok.id);
    logActivity(db, { userId: null, actorName: 'NodeAgent', action: 'node.enroll', target: name, details: `Connected remote node ${host} (${body.engine_lxc ? 'LXC' : 'Incus'})`, severity: 'success' });
    return sendJson(res, 201, { ok: true, node: db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) });
  }

  // ---- NODES ----
  if (method === 'GET' && pathname === '/api/v1/nodes') {
    if (!requireStaff(auth, res)) return;
    const nodes = db.prepare('SELECT * FROM nodes ORDER BY id ASC').all().map((n) => ({
      ...n,
      instances_count: db.prepare('SELECT COUNT(*) as c FROM instances WHERE node_id = ?').get(n.id).c,
      pools_count: db.prepare('SELECT COUNT(*) as c FROM ip_pools WHERE node_id = ?').get(n.id).c,
    }));
    return sendJson(res, 200, { nodes });
  }
  if (method === 'POST' && pathname === '/api/v1/nodes') {
    if (!requireStaff(auth, res)) return;
    const isProxmox = body.is_proxmox === true || body.is_proxmox === 'true' || body.is_proxmox === 'on';
    const isLocal = body.is_local === true || body.is_local === 'true';
    const name = slugify(body.name || body.display_name || (isLocal ? 'local' : 'node-' + Math.floor(Math.random() * 90 + 10)));
    const displayName = String(body.display_name || name).trim();
    const host = isLocal ? '127.0.0.1' : String(body.host || body.ssh_host || (body.api_endpoint || '').replace(/^https?:\/\//, '').split(':')[0] || '127.0.0.1').trim();
    const apiEndpoint = isProxmox ? String(body.api_endpoint || (isLocal ? 'https://127.0.0.1:8006' : `https://${host}:8006`)).trim() : '';
    const now = new Date().toISOString();
    const info = db.prepare(`
      INSERT INTO nodes (name, display_name, region, country_code, host, node_mode, is_local, is_proxmox, api_endpoint, api_token, api_token_secret, verify_tls, storage_pool, network_bridge, ssh_host, ssh_port, ssh_user, ssh_password, ssh_private_key, notes, engine_kvm, engine_lxc, engine_incus, status, pve_version, vcpu_total, ram_total_gb, disk_total_gb, ssh_status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'online', ?, ?, ?, ?, ?, ?)
    `).run(
      name,
      displayName,
      String(body.region || (isLocal ? 'This machine' : 'Remote')).trim(),
      String(body.country_code || (isLocal ? 'LOCAL' : '')).trim().toUpperCase(),
      host,
      isProxmox ? 'proxmox' : 'linux',
      isLocal ? 1 : 0,
      isProxmox ? 1 : 0,
      apiEndpoint,
      String(body.api_token || '').trim(),
      String(body.api_token_secret || '').trim(),
      body.verify_tls ? 1 : 0,
      String(body.storage_pool || 'auto').trim(),
      String(body.network_bridge || 'vmbr0').trim(),
      String(body.ssh_host || host).trim(),
      Number(body.ssh_port || 22),
      String(body.ssh_user || 'root').trim(),
      String(body.ssh_password || ''),
      String(body.ssh_private_key || ''),
      String(body.notes || ''),
      isProxmox ? 1 : 0,
      1,
      isProxmox ? 0 : 1,
      isProxmox ? 'Proxmox VE' : 'Linux VPS (LXC / Incus)',
      Number(body.vcpu_total || 4),
      Number(body.ram_total_gb || 8),
      Number(body.disk_total_gb || 100),
      body.ssh_password || body.ssh_private_key ? 'CONFIGURED' : 'NOT CHECKED',
      now
    );
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'node.add', target: displayName, details: `Connected ${isProxmox ? 'Proxmox VE' : 'Linux VPS'} node (${host})`, severity: 'success' });
    return sendJson(res, 201, { node: db.prepare('SELECT * FROM nodes WHERE id = ?').get(info.lastInsertRowid) });
  }
  const nodeMaintMatch = pathname.match(/^\/api\/v1\/nodes\/(\d+)\/toggle-maintenance$/);
  if (method === 'POST' && nodeMaintMatch) {
    if (!requireStaff(auth, res)) return;
    const id = Number(nodeMaintMatch[1]);
    const n = db.prepare('SELECT * FROM nodes WHERE id = ?').get(id);
    if (!n) return sendJson(res, 404, { error: 'Node not found' });
    db.prepare('UPDATE nodes SET maintenance = ? WHERE id = ?').run(n.maintenance ? 0 : 1, id);
    return sendJson(res, 200, { node: db.prepare('SELECT * FROM nodes WHERE id = ?').get(id) });
  }
  const nodeDelMatch = pathname.match(/^\/api\/v1\/nodes\/(\d+)$/);
  if (method === 'DELETE' && nodeDelMatch) {
    if (!requireStaff(auth, res)) return;
    db.prepare('DELETE FROM nodes WHERE id = ?').run(Number(nodeDelMatch[1]));
    return sendJson(res, 200, { ok: true });
  }

  // ---- IPV4 MANAGER (Atyro Cloud + KlyroCloud unified) ----
  if (method === 'GET' && pathname === '/api/v1/ipv4') {
    if (!requireStaff(auth, res)) return;
    const pools = db.prepare(`
      SELECT p.*, n.name as node_name, rp.name as provider_name, rp.mode as provider_mode,
        (SELECT COUNT(*) FROM ipv4_addresses a WHERE a.pool_id = p.id) as total_ips,
        (SELECT COUNT(*) FROM ipv4_addresses a WHERE a.pool_id = p.id AND a.status = 'available') as available_ips,
        (SELECT COUNT(*) FROM ipv4_addresses a WHERE a.pool_id = p.id AND a.status = 'assigned') as assigned_ips
      FROM ip_pools p
      LEFT JOIN nodes n ON n.id = p.node_id
      LEFT JOIN routing_providers rp ON rp.id = p.provider_id
      ORDER BY p.id ASC
    `).all();
    const providers = db.prepare('SELECT * FROM routing_providers ORDER BY id ASC').all();
    const deployments = db.prepare('SELECT * FROM ip_deployments ORDER BY id DESC LIMIT 12').all();

    let sql = `
      SELECT a.*, p.name as pool_name, p.cidr as pool_cidr, i.hostname as instance_hostname
      FROM ipv4_addresses a
      LEFT JOIN ip_pools p ON p.id = a.pool_id
      LEFT JOIN instances i ON i.id = a.instance_id
      WHERE 1=1
    `;
    const params = [];
    if (query.status && query.status !== 'all') {
      sql += ' AND a.status = ?';
      params.push(query.status);
    }
    if (query.pool_id && query.pool_id !== 'all') {
      sql += ' AND a.pool_id = ?';
      params.push(Number(query.pool_id));
    }
    if (query.q) {
      const like = `%${query.q.trim().toLowerCase()}%`;
      sql += ' AND (lower(a.ip) LIKE ? OR lower(a.notes) LIKE ? OR lower(i.hostname) LIKE ?)';
      params.push(like, like, like);
    }
    sql += ' ORDER BY a.id ASC';
    const addresses = db.prepare(sql).all(...params);
    const counts = {
      all: db.prepare('SELECT COUNT(*) as c FROM ipv4_addresses').get().c,
      assigned: db.prepare("SELECT COUNT(*) as c FROM ipv4_addresses WHERE status = 'assigned'").get().c,
      available: db.prepare("SELECT COUNT(*) as c FROM ipv4_addresses WHERE status = 'available'").get().c,
      reserved: db.prepare("SELECT COUNT(*) as c FROM ipv4_addresses WHERE status = 'reserved'").get().c,
    };
    return sendJson(res, 200, { pools, providers, deployments, addresses, counts });
  }

  if (method === 'POST' && pathname === '/api/v1/ipv4/pools') {
    if (!requireStaff(auth, res)) return;
    const name = String(body.name || 'New Pool').trim();
    const cidr = String(body.cidr || '').trim();
    if (!cidr) return sendJson(res, 400, { error: 'CIDR block is required.' });
    const expanded = expandCidrIps(cidr, 254);
    if (!expanded.length) return sendJson(res, 400, { error: 'Invalid CIDR block. Use format like 203.0.113.0/29 or 10.10.10.0/24.' });
    const gateway = String(body.gateway || expanded[0]).trim();
    const info = db.prepare(`
      INSERT INTO ip_pools (name, cidr, gateway, vlan_tag, datacenter_label, network_bridge, description, node_id, provider_id, pool_type)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      name,
      cidr,
      gateway,
      String(body.vlan_tag || '').trim(),
      String(body.datacenter_label || '').trim(),
      String(body.network_bridge || 'vmbr0').trim(),
      String(body.description || '').trim(),
      body.node_id ? Number(body.node_id) : null,
      body.provider_id ? Number(body.provider_id) : null,
      body.pool_type || 'routed_32'
    );
    const poolId = info.lastInsertRowid;
    const now = new Date().toISOString();
    const insIp = db.prepare("INSERT OR IGNORE INTO ipv4_addresses (ip, pool_id, instance_id, notes, status, tunnel_mode, version, created_at) VALUES (?, ?, NULL, '', 'available', 'wireguard_tls', 1, ?)");
    let added = 0;
    for (const ip of expanded) {
      if (ip === gateway) continue;
      const r = insIp.run(ip, poolId, now);
      if (r.changes) added += 1;
    }
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'ipv4.pool_create', target: name, details: `Created ${cidr} (${added} usable IPs generated, gw ${gateway})`, severity: 'success' });
    return sendJson(res, 201, { pool: db.prepare('SELECT * FROM ip_pools WHERE id = ?').get(poolId), generated_ips: added });
  }

  if (method === 'POST' && pathname === '/api/v1/ipv4/deploy-token') {
    if (!requireStaff(auth, res)) return;
    const ip = String(body.ip_address || '').trim();
    if (!ip) return sendJson(res, 400, { error: 'Target IPv4 is required.' });
    const tok = generateEnrollmentToken();
    const expires = new Date(Date.now() + 24 * 3600000).toISOString();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO ip_deployments (ip_address, node_id, provider_id, adapter, transport, enrollment_hash, token_prefix, status, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_enroll', ?, ?)
    `).run(ip, body.node_id ? Number(body.node_id) : 1, body.provider_id ? Number(body.provider_id) : 1, body.adapter || 'proxmox', body.transport || 'wireguard_tls', tok.hash, tok.raw.slice(0, 16), expires, now);
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'atyro.token_issued', target: ip, details: `Single-use enrollment token issued (${body.transport || 'wireguard_tls'})`, severity: 'info' });
    return sendJson(res, 201, { token: tok.raw, expires_at: expires, command: `curl -fsSL https://get.atyro.cloud/agent.sh | sudo bash -s -- --enroll ${tok.raw} --ip ${ip}` });
  }

  const ipActionMatch = pathname.match(/^\/api\/v1\/ipv4\/(\d+)\/action$/);
  if (method === 'POST' && ipActionMatch) {
    if (!requireStaff(auth, res)) return;
    const id = Number(ipActionMatch[1]);
    const row = db.prepare('SELECT * FROM ipv4_addresses WHERE id = ?').get(id);
    if (!row) return sendJson(res, 404, { error: 'IP not found' });
    const op = body.op;
    if (op === 'reserve') {
      db.prepare("UPDATE ipv4_addresses SET status = 'reserved', notes = ?, version = version + 1 WHERE id = ?").run(body.notes || 'Reserved by operator', id);
    } else if (op === 'release') {
      db.prepare("UPDATE ipv4_addresses SET status = 'available', instance_id = NULL, notes = '', version = version + 1 WHERE id = ?").run(id);
    } else if (op === 'assign') {
      const instId = Number(body.instance_id || 0);
      const inst = instId ? db.prepare('SELECT * FROM instances WHERE id = ?').get(instId) : null;
      db.prepare("UPDATE ipv4_addresses SET status = 'assigned', instance_id = ?, notes = ?, version = version + 1 WHERE id = ?").run(inst ? inst.id : null, inst ? inst.hostname : (body.notes || 'Assigned'), id);
    }
    return sendJson(res, 200, { address: db.prepare('SELECT * FROM ipv4_addresses WHERE id = ?').get(id) });
  }

  // ---- TEMPLATES ----
  if (method === 'GET' && pathname === '/api/v1/templates') {
    if (!requireAuth(auth, res)) return;
    return sendJson(res, 200, { templates: db.prepare('SELECT * FROM templates ORDER BY id ASC').all() });
  }
  if (method === 'POST' && pathname === '/api/v1/templates') {
    if (!requireStaff(auth, res)) return;
    const name = String(body.name || '').trim();
    const proxmoxRef = String(body.proxmox_ref || '').trim();
    if (!name || !proxmoxRef) return sendJson(res, 400, { error: 'Name and image reference are required.' });
    const info = db.prepare(`
      INSERT INTO templates (name, slug, version, engine, kind, description, proxmox_ref, min_vcpu, min_ram_mb, min_disk_gb, icon_code, accent_color, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `).run(
      name, slugify(name + '-' + Date.now().toString().slice(-3)), body.version || 'latest',
      body.engine || 'kvm', body.kind || 'template', body.description || '', proxmoxRef,
      Number(body.min_vcpu || 1), Number(body.min_ram_mb || 1024), Number(body.min_disk_gb || 10),
      name[0].toUpperCase(), body.accent_color || '#FF5A1F'
    );
    return sendJson(res, 201, { template: db.prepare('SELECT * FROM templates WHERE id = ?').get(info.lastInsertRowid) });
  }
  const tplToggleMatch = pathname.match(/^\/api\/v1\/templates\/(\d+)\/toggle$/);
  if (method === 'POST' && tplToggleMatch) {
    if (!requireStaff(auth, res)) return;
    const id = Number(tplToggleMatch[1]);
    const t = db.prepare('SELECT * FROM templates WHERE id = ?').get(id);
    if (!t) return sendJson(res, 404, { error: 'Template not found' });
    db.prepare('UPDATE templates SET enabled = ? WHERE id = ?').run(t.enabled ? 0 : 1, id);
    return sendJson(res, 200, { template: db.prepare('SELECT * FROM templates WHERE id = ?').get(id) });
  }
  const tplDelMatch = pathname.match(/^\/api\/v1\/templates\/(\d+)$/);
  if (method === 'DELETE' && tplDelMatch) {
    if (!requireStaff(auth, res)) return;
    db.prepare('DELETE FROM templates WHERE id = ?').run(Number(tplDelMatch[1]));
    return sendJson(res, 200, { ok: true });
  }

  // ---- PLANS ----
  if (method === 'GET' && pathname === '/api/v1/plans') {
    if (!requireAuth(auth, res)) return;
    return sendJson(res, 200, { plans: db.prepare('SELECT * FROM plans ORDER BY engine, sort_order, id').all() });
  }
  if (method === 'POST' && pathname === '/api/v1/plans') {
    if (!requireStaff(auth, res)) return;
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Plan name is required.' });
    const slug = slugify(body.slug || `${body.engine || 'kvm'}-${name}-${Date.now().toString().slice(-3)}`);
    const info = db.prepare(`
      INSERT INTO plans (name, slug, tagline, description, engine, price_monthly, vcpu, ram_mb, disk_gb, bandwidth_tb, ipv4_count, backup_slots, snapshot_slots, enabled, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 99)
    `).run(
      name, slug, body.tagline || '', body.description || 'No description provided.',
      body.engine || 'kvm', Number(body.price_monthly || 49), Number(body.vcpu || 2), Number(body.ram_mb || 2048),
      Number(body.disk_gb || 40), Number(body.bandwidth_tb || 4), Number(body.ipv4_count || 1),
      Number(body.backup_slots || 2), Number(body.snapshot_slots || 3)
    );
    return sendJson(res, 201, { plan: db.prepare('SELECT * FROM plans WHERE id = ?').get(info.lastInsertRowid) });
  }
  const planToggleMatch = pathname.match(/^\/api\/v1\/plans\/(\d+)\/toggle$/);
  if (method === 'POST' && planToggleMatch) {
    if (!requireStaff(auth, res)) return;
    const id = Number(planToggleMatch[1]);
    const p = db.prepare('SELECT * FROM plans WHERE id = ?').get(id);
    if (!p) return sendJson(res, 404, { error: 'Plan not found' });
    db.prepare('UPDATE plans SET enabled = ? WHERE id = ?').run(p.enabled ? 0 : 1, id);
    return sendJson(res, 200, { plan: db.prepare('SELECT * FROM plans WHERE id = ?').get(id) });
  }
  const planDelMatch = pathname.match(/^\/api\/v1\/plans\/(\d+)$/);
  if (planDelMatch) {
    if (!requireStaff(auth, res)) return;
    const id = Number(planDelMatch[1]);
    if (method === 'PATCH') {
      const p = db.prepare('SELECT * FROM plans WHERE id = ?').get(id);
      if (!p) return sendJson(res, 404, { error: 'Plan not found' });
      db.prepare(`
        UPDATE plans SET name = ?, description = ?, engine = ?, price_monthly = ?, vcpu = ?, ram_mb = ?, disk_gb = ?, bandwidth_tb = ?, ipv4_count = ?, backup_slots = ?, snapshot_slots = ?
        WHERE id = ?
      `).run(
        body.name || p.name, body.description ?? p.description, body.engine || p.engine,
        Number(body.price_monthly ?? p.price_monthly), Number(body.vcpu ?? p.vcpu),
        Number(body.ram_mb ?? p.ram_mb), Number(body.disk_gb ?? p.disk_gb),
        Number(body.bandwidth_tb ?? p.bandwidth_tb), Number(body.ipv4_count ?? p.ipv4_count),
        Number(body.backup_slots ?? p.backup_slots), Number(body.snapshot_slots ?? p.snapshot_slots), id
      );
      return sendJson(res, 200, { plan: db.prepare('SELECT * FROM plans WHERE id = ?').get(id) });
    }
    if (method === 'DELETE') {
      db.prepare('DELETE FROM plans WHERE id = ?').run(id);
      return sendJson(res, 200, { ok: true });
    }
  }

  // ---- TICKETS ----
  if (method === 'GET' && pathname === '/api/v1/tickets') {
    if (!requireAuth(auth, res)) return;
    const rows = isStaff && query.mode !== 'client'
      ? db.prepare('SELECT t.*, u.name as client_name, u.email as client_email FROM tickets t LEFT JOIN users u ON u.id = t.user_id ORDER BY t.id DESC').all()
      : db.prepare('SELECT t.*, u.name as client_name, u.email as client_email FROM tickets t LEFT JOIN users u ON u.id = t.user_id WHERE t.user_id = ? ORDER BY t.id DESC').all(auth.user.id);
    return sendJson(res, 200, { tickets: rows });
  }
  if (method === 'POST' && pathname === '/api/v1/tickets') {
    if (!requireAuth(auth, res)) return;
    const subject = String(body.subject || '').trim();
    const message = String(body.message || '').trim();
    if (!subject || !message) return sendJson(res, 400, { error: 'Subject and message are required.' });
    const now = new Date().toISOString();
    const code = `TKT-2026-${String(db.prepare('SELECT COUNT(*) as c FROM tickets').get().c + 1).padStart(3, '0')}`;
    const info = db.prepare(`
      INSERT INTO tickets (ticket_code, user_id, subject, category, priority, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'open', ?, ?)
    `).run(code, auth.user.id, subject, body.category || 'general', body.priority || 'normal', now, now);
    db.prepare(`
      INSERT INTO ticket_messages (ticket_id, user_id, author_name, author_role, message, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(info.lastInsertRowid, auth.user.id, auth.user.name, auth.user.role, message, now);
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'ticket.create', target: code, details: subject, severity: 'info' });
    return sendJson(res, 201, { ticket: db.prepare('SELECT * FROM tickets WHERE id = ?').get(info.lastInsertRowid) });
  }
  const tktMatch = pathname.match(/^\/api\/v1\/tickets\/(\d+)$/);
  if (method === 'GET' && tktMatch) {
    if (!requireAuth(auth, res)) return;
    const id = Number(tktMatch[1]);
    const ticket = db.prepare('SELECT t.*, u.name as client_name, u.email as client_email FROM tickets t LEFT JOIN users u ON u.id = t.user_id WHERE t.id = ?').get(id);
    if (!ticket) return sendJson(res, 404, { error: 'Ticket not found' });
    if (!isStaff && ticket.user_id !== auth.user.id) return sendJson(res, 403, { error: 'Forbidden' });
    const messages = db.prepare('SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY id ASC').all(id);
    return sendJson(res, 200, { ticket, messages });
  }
  const tktReplyMatch = pathname.match(/^\/api\/v1\/tickets\/(\d+)\/reply$/);
  if (method === 'POST' && tktReplyMatch) {
    if (!requireAuth(auth, res)) return;
    const id = Number(tktReplyMatch[1]);
    const msg = String(body.message || '').trim();
    if (!msg) return sendJson(res, 400, { error: 'Message cannot be empty.' });
    const now = new Date().toISOString();
    db.prepare('INSERT INTO ticket_messages (ticket_id, user_id, author_name, author_role, message, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      id, auth.user.id, auth.user.name, auth.user.role, msg, now
    );
    db.prepare('UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?').run(isStaff ? 'answered' : 'open', now, id);
    return sendJson(res, 201, { messages: db.prepare('SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY id ASC').all(id) });
  }
  const tktStatusMatch = pathname.match(/^\/api\/v1\/tickets\/(\d+)\/status$/);
  if (method === 'POST' && tktStatusMatch) {
    if (!requireAuth(auth, res)) return;
    db.prepare('UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?').run(body.status || 'closed', new Date().toISOString(), Number(tktStatusMatch[1]));
    return sendJson(res, 200, { ok: true });
  }

  // ---- INVOICE PAY & USER BALANCE & BACKUP DELETE ----
  const invPayMatch = pathname.match(/^\/api\/v1\/invoices\/(\d+)\/pay$/);
  if (method === 'POST' && invPayMatch) {
    if (!requireStaff(auth, res)) return;
    const id = Number(invPayMatch[1]);
    db.prepare("UPDATE invoices SET status = 'paid', paid_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    return sendJson(res, 200, { ok: true });
  }
  const userBalMatch = pathname.match(/^\/api\/v1\/users\/(\d+)\/balance$/);
  if (method === 'POST' && userBalMatch) {
    if (!requireStaff(auth, res)) return;
    const id = Number(userBalMatch[1]);
    const amount = Number(body.amount || 0);
    db.prepare('UPDATE users SET balance_cents = balance_cents + ? WHERE id = ?').run(Math.round(amount * 100), id);
    return sendJson(res, 200, { user: sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) });
  }
  const bkDelMatch = pathname.match(/^\/api\/v1\/backups\/(\d+)$/);
  if (method === 'DELETE' && bkDelMatch) {
    if (!requireStaff(auth, res)) return;
    db.prepare('DELETE FROM backups WHERE id = ?').run(Number(bkDelMatch[1]));
    return sendJson(res, 200, { ok: true });
  }
  const poolDelMatch = pathname.match(/^\/api\/v1\/ipv4\/pools\/(\d+)$/);
  if (method === 'DELETE' && poolDelMatch) {
    if (!requireStaff(auth, res)) return;
    db.prepare('DELETE FROM ip_pools WHERE id = ?').run(Number(poolDelMatch[1]));
    return sendJson(res, 200, { ok: true });
  }

  // ---- USERS / CLIENTS & TEAM ----
  if (method === 'GET' && pathname === '/api/v1/users') {
    if (!requireStaff(auth, res)) return;
    const users = db.prepare('SELECT * FROM users ORDER BY id DESC').all().map((u) => ({
      ...sanitizeUser(u),
      instances_count: db.prepare('SELECT COUNT(*) as c FROM instances WHERE user_id = ?').get(u.id).c,
      open_balance: db.prepare("SELECT COALESCE(SUM(amount), 0) as s FROM invoices WHERE user_id = ? AND status IN ('open','overdue')").get(u.id).s,
    }));
    return sendJson(res, 200, { users });
  }
  if (method === 'POST' && pathname === '/api/v1/users') {
    if (!requireStaff(auth, res)) return;
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || 'Welcome#123');
    if (!name || !email) return sendJson(res, 400, { error: 'Name and email are required.' });
    const now = new Date().toISOString();
    const info = db.prepare(`
      INSERT INTO users (name, company, email, password_hash, role, status, balance_cents, max_instances, last_sign_in, created_at)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
    `).run(name, body.company || '', email, hashPassword(password), body.role || 'client', Math.round(Number(body.balance || 0) * 100), Number(body.max_instances || 2), null, now);
    return sendJson(res, 201, { user: sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid)) });
  }
  const userStatusMatch = pathname.match(/^\/api\/v1\/users\/(\d+)\/toggle-status$/);
  if (method === 'POST' && userStatusMatch) {
    if (!requireStaff(auth, res)) return;
    const id = Number(userStatusMatch[1]);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!u) return sendJson(res, 404, { error: 'User not found' });
    const next = u.status === 'active' ? 'suspended' : 'active';
    db.prepare('UPDATE users SET status = ? WHERE id = ?').run(next, id);
    return sendJson(res, 200, { user: sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) });
  }

  // ---- BILLING ----
  if (method === 'GET' && pathname === '/api/v1/billing') {
    if (!requireAuth(auth, res)) return;
    const scopeClient = query.mode === 'client' || !isStaff;
    const orders = scopeClient
      ? db.prepare('SELECT o.*, u.name as client_name FROM orders o LEFT JOIN users u ON u.id = o.user_id WHERE o.user_id = ? ORDER BY o.id DESC').all(auth.user.id)
      : db.prepare('SELECT o.*, u.name as client_name, u.email as client_email FROM orders o LEFT JOIN users u ON u.id = o.user_id ORDER BY o.id DESC').all();
    const invoices = scopeClient
      ? db.prepare('SELECT * FROM invoices WHERE user_id = ? ORDER BY id DESC').all(auth.user.id)
      : db.prepare('SELECT i.*, u.name as client_name, u.email as client_email FROM invoices i LEFT JOIN users u ON u.id = i.user_id ORDER BY i.id DESC').all();
    return sendJson(res, 200, { orders, invoices });
  }
  const retryMatch = pathname.match(/^\/api\/v1\/orders\/(\d+)\/retry$/);
  if (method === 'POST' && retryMatch) {
    if (!requireStaff(auth, res)) return;
    const id = Number(retryMatch[1]);
    const ord = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!ord) return sendJson(res, 404, { error: 'Order not found' });
    db.prepare("UPDATE orders SET status = 'completed', error_message = '' WHERE id = ?").run(id);
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'order.retry', target: ord.order_code, details: 'Manual fulfillment retry succeeded', severity: 'success' });
    return sendJson(res, 200, { ok: true });
  }

  // ---- BACKUPS ----
  if (method === 'GET' && pathname === '/api/v1/backups') {
    if (!requireAuth(auth, res)) return;
    const backups = db.prepare(`
      SELECT b.*, i.hostname as instance_hostname FROM backups b
      LEFT JOIN instances i ON i.id = b.instance_id
      ORDER BY b.id DESC
    `).all();
    return sendJson(res, 200, { backups });
  }
  if (method === 'POST' && pathname === '/api/v1/backups') {
    if (!requireStaff(auth, res)) return;
    const scope = body.scope || 'control_plane';
    const name = scope === 'control_plane'
      ? `vpanel-backup-${new Date().toISOString().slice(0, 10)}.aes256.bak`
      : `vzdump-${body.instance_id || '101'}-${Date.now().toString().slice(-4)}.vma.zst`;
    db.prepare('INSERT INTO backups (instance_id, name, scope, size_mb, encrypted, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      body.instance_id ? Number(body.instance_id) : null, name, scope, scope === 'control_plane' ? 18 : 4200, scope === 'control_plane' ? 1 : 0, 'completed', new Date().toISOString()
    );
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'backup.create', target: name, details: `Created ${scope} backup`, severity: 'success' });
    return sendJson(res, 201, { backups: db.prepare('SELECT * FROM backups ORDER BY id DESC').all() });
  }

  // ---- API KEYS ----
  if (method === 'GET' && pathname === '/api/v1/api-keys') {
    if (!requireAuth(auth, res)) return;
    const keys = db.prepare('SELECT id, user_id, name, key_prefix, scopes, active, last_used_at, created_at FROM api_keys WHERE user_id = ? OR ? = 1 ORDER BY id DESC').all(auth.user.id, isStaff ? 1 : 0);
    return sendJson(res, 200, { keys });
  }
  if (method === 'POST' && pathname === '/api/v1/api-keys') {
    if (!requireAuth(auth, res)) return;
    const name = String(body.name || 'API Key').trim();
    const generated = generateApiKey();
    db.prepare('INSERT INTO api_keys (user_id, name, key_prefix, key_hash, scopes, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(
      auth.user.id, name, generated.prefix, generated.hash, body.scopes || 'instances:read,instances:write,ipv4:read', new Date().toISOString()
    );
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'apikey.create', target: name, details: `Issued ${generated.prefix}...`, severity: 'info' });
    return sendJson(res, 201, { key: generated.raw, prefix: generated.prefix });
  }
  const keyDelMatch = pathname.match(/^\/api\/v1\/api-keys\/(\d+)$/);
  if (method === 'DELETE' && keyDelMatch) {
    if (!requireAuth(auth, res)) return;
    db.prepare('DELETE FROM api_keys WHERE id = ?').run(Number(keyDelMatch[1]));
    return sendJson(res, 200, { ok: true });
  }

  // ---- ACTIVITY ----
  if (method === 'GET' && pathname === '/api/v1/activity') {
    if (!requireAuth(auth, res)) return;
    const logs = isStaff
      ? db.prepare('SELECT * FROM activity_logs ORDER BY id DESC LIMIT 100').all()
      : db.prepare('SELECT * FROM activity_logs WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(auth.user.id);
    return sendJson(res, 200, { logs });
  }

  // ---- CART -> ORDER TICKET -> ADMIN NOTIFICATION ----
  if (method === 'GET' && pathname === '/api/v1/cart') {
    if (!requireAuth(auth, res)) return;
    const items = db.prepare('SELECT * FROM cart_items WHERE user_id = ? ORDER BY id DESC').all(auth.user.id);
    const total = items.reduce((a, b) => a + Number(b.price_monthly || 0), 0);
    return sendJson(res, 200, { items, total });
  }
  if (method === 'POST' && pathname === '/api/v1/cart') {
    if (!requireAuth(auth, res)) return;
    const plan = body.plan_id ? db.prepare('SELECT * FROM plans WHERE id = ?').get(Number(body.plan_id)) : null;
    const planName = plan ? plan.name : String(body.plan_name || 'Custom VPS').trim();
    const engine = plan ? plan.engine : (body.engine === 'lxc' ? 'lxc' : 'kvm');
    const vcpu = Number(body.vcpu || (plan ? plan.vcpu : 2));
    const ramMb = Number(body.ram_mb || (plan ? plan.ram_mb : 4096));
    const diskGb = Number(body.disk_gb || (plan ? plan.disk_gb : 25));
    const bandwidthTb = Number(body.bandwidth_tb || (plan ? plan.bandwidth_tb : 4));
    const price = Number(body.price_monthly ?? (plan ? plan.price_monthly : 49));
    const cycle = String(body.billing_cycle || 'monthly');
    const hostname = slugify(body.hostname || `${engine}-${planName}`);
    const info = db.prepare(`
      INSERT INTO cart_items (user_id, plan_id, plan_name, engine, vcpu, ram_mb, disk_gb, bandwidth_tb, price_monthly, billing_cycle, hostname, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(auth.user.id, plan ? plan.id : null, planName, engine, vcpu, ramMb, diskGb, bandwidthTb, price, cycle, hostname, new Date().toISOString());
    return sendJson(res, 201, { item: db.prepare('SELECT * FROM cart_items WHERE id = ?').get(info.lastInsertRowid) });
  }
  const cartDelMatch = pathname.match(/^\/api\/v1\/cart\/(\d+)$/);
  if (method === 'DELETE' && cartDelMatch) {
    if (!requireAuth(auth, res)) return;
    db.prepare('DELETE FROM cart_items WHERE id = ? AND user_id = ?').run(Number(cartDelMatch[1]), auth.user.id);
    return sendJson(res, 200, { ok: true });
  }
  if (method === 'POST' && pathname === '/api/v1/cart/checkout') {
    if (!requireAuth(auth, res)) return;
    const items = db.prepare('SELECT * FROM cart_items WHERE user_id = ? ORDER BY id ASC').all(auth.user.id);
    if (!items.length) return sendJson(res, 400, { error: 'Your cart is empty.' });
    const summary = items.map((it) => `${it.plan_name} (${it.engine.toUpperCase()} · ${it.vcpu} vCPU / ${Math.round(it.ram_mb / 1024 * 10) / 10} GB RAM / ${it.disk_gb} GB)`).join(' + ');
    const total = items.reduce((a, b) => a + Number(b.price_monthly || 0), 0);
    const now = new Date().toISOString();
    const code = `TKT-${new Date().getFullYear()}-${String(db.prepare('SELECT COUNT(*) as c FROM tickets').get().c + 1).padStart(3, '0')}`;
    const subject = `Order Request: ${items.map((it) => it.plan_name).join(', ')}`;
    const notes = String(body.notes || '').trim();
    const msg = `Selected Plan(s):\n${items.map((it) => `- ${it.plan_name} [${it.engine.toUpperCase()}] | ${it.vcpu} vCPU, ${Math.round(it.ram_mb / 1024 * 10) / 10} GB RAM, ${it.disk_gb} GB Disk, ${it.bandwidth_tb} TB BW | ${it.billing_cycle} | Host: ${it.hostname}`).join('\n')}${notes ? `\n\nNotes: ${notes}` : ''}`;

    const tInfo = db.prepare(`
      INSERT INTO tickets (ticket_code, user_id, subject, category, priority, status, plan_summary, plan_total, created_at, updated_at)
      VALUES (?, ?, ?, 'order', 'high', 'open', ?, ?, ?, ?)
    `).run(code, auth.user.id, subject, summary, total, now, now);

    db.prepare(`
      INSERT INTO ticket_messages (ticket_id, user_id, author_name, author_role, message, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(tInfo.lastInsertRowid, auth.user.id, auth.user.name, auth.user.role, msg, now);

    // Notify Admin Console
    db.prepare(`
      INSERT INTO notifications (target_role, user_id, title, message, link, is_read, created_at)
      VALUES ('admin', ?, ?, ?, '/tickets', 0, ?)
    `).run(auth.user.id, `New Order Ticket ${code}`, `${auth.user.name} requested: ${summary} (Total: ${total})`, now);

    db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(auth.user.id);
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'order.ticket_created', target: code, details: summary, severity: 'info' });
    return sendJson(res, 201, { ticket: db.prepare('SELECT * FROM tickets WHERE id = ?').get(tInfo.lastInsertRowid) });
  }

  // ---- NOTIFICATIONS ----
  if (method === 'GET' && pathname === '/api/v1/notifications') {
    if (!requireAuth(auth, res)) return;
    const rows = isStaff
      ? db.prepare("SELECT * FROM notifications WHERE target_role = 'admin' OR user_id = ? ORDER BY id DESC LIMIT 25").all(auth.user.id)
      : db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 25').all(auth.user.id);
    const unread = rows.filter((n) => !n.is_read).length;
    return sendJson(res, 200, { notifications: rows, unread });
  }
  if (method === 'POST' && pathname === '/api/v1/notifications/read-all') {
    if (!requireAuth(auth, res)) return;
    if (isStaff) db.prepare("UPDATE notifications SET is_read = 1 WHERE target_role = 'admin' OR user_id = ?").run(auth.user.id);
    else db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(auth.user.id);
    return sendJson(res, 200, { ok: true });
  }

  // ---- OAUTH LOGIN (Google / Discord / GitHub toggles) ----
  const oauthMatch = pathname.match(/^\/api\/v1\/auth\/oauth\/(google|discord|github)$/);
  if (method === 'GET' && oauthMatch) {
    const provider = oauthMatch[1];
    const settings = getSettingsMap(db);
    if (settings[`oauth_${provider}_enabled`] === 'false') {
      return sendJson(res, 403, { error: `${provider[0].toUpperCase() + provider.slice(1)} login is disabled by the administrator.` });
    }
    const envMap = {
      google: process.env.GOOGLE_CLIENT_ID,
      discord: process.env.DISCORD_CLIENT_ID,
      github: process.env.GITHUB_CLIENT_ID,
    };
    if (!envMap[provider]) {
      return sendJson(res, 501, { error: `${provider[0].toUpperCase() + provider.slice(1)} OAuth is enabled, set ${provider.toUpperCase()}_CLIENT_ID in the server environment to activate live redirects.` });
    }
    return sendJson(res, 200, { provider, enabled: true, configured: true });
  }

  // ---- REDEEM CODES ----
  if (method === 'GET' && pathname === '/api/v1/redeem') {
    if (!requireAuth(auth, res)) return;
    const history = db.prepare('SELECT * FROM redeem_history WHERE user_id = ? ORDER BY id DESC LIMIT 20').all(auth.user.id);
    const codes = isStaff ? db.prepare('SELECT * FROM redeem_codes ORDER BY id DESC').all() : [];
    return sendJson(res, 200, { balance: (auth.user.balance_cents || 0) / 100, history, codes });
  }
  if (method === 'POST' && pathname === '/api/v1/redeem/create') {
    if (!requireStaff(auth, res)) return;
    const code = String(body.code || ('VP-' + crypto.randomBytes(3).toString('hex').toUpperCase())).trim().toUpperCase();
    const amount = Math.max(1, Number(body.credit_amount || 100));
    const maxUses = Math.max(1, Number(body.max_uses || 1));
    const existing = db.prepare('SELECT id FROM redeem_codes WHERE upper(code) = ?').get(code);
    if (existing) return sendJson(res, 409, { error: 'Redeem code already exists.' });
    const now = new Date().toISOString();
    const expiresAt = body.expires_days ? new Date(Date.now() + Number(body.expires_days) * 86400000).toISOString() : null;
    const info = db.prepare('INSERT INTO redeem_codes (code, credit_amount, max_uses, used_count, description, active, expires_at, created_at) VALUES (?, ?, ?, 0, ?, 1, ?, ?)').run(
      code, amount, maxUses, String(body.description || 'Bonus credit').trim(), expiresAt, now
    );
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'redeem.create', target: code, details: `Created code worth ${amount} (${maxUses} uses)`, severity: 'info' });
    return sendJson(res, 201, { code: db.prepare('SELECT * FROM redeem_codes WHERE id = ?').get(info.lastInsertRowid) });
  }
  if (method === 'POST' && pathname === '/api/v1/redeem') {
    if (!requireAuth(auth, res)) return;
    const codeStr = String(body.code || '').trim().toUpperCase();
    if (!codeStr) return sendJson(res, 400, { error: 'Please enter a redeem code.' });
    const rc = db.prepare('SELECT * FROM redeem_codes WHERE upper(code) = ? AND active = 1').get(codeStr);
    if (!rc) return sendJson(res, 404, { error: 'Invalid or inactive redeem code.' });
    if (rc.expires_at && new Date(rc.expires_at).getTime() < Date.now()) {
      return sendJson(res, 400, { error: 'This redeem code has expired.' });
    }
    if (rc.used_count >= rc.max_uses) {
      return sendJson(res, 400, { error: 'This redeem code has reached its usage limit.' });
    }
    const already = db.prepare('SELECT id FROM redeem_history WHERE code_id = ? AND user_id = ?').get(rc.id, auth.user.id);
    if (already) return sendJson(res, 409, { error: 'You have already redeemed this code.' });

    const now = new Date().toISOString();
    db.prepare('INSERT INTO redeem_history (code_id, user_id, code, credit_amount, redeemed_at) VALUES (?, ?, ?, ?, ?)').run(rc.id, auth.user.id, rc.code, rc.credit_amount, now);
    db.prepare('UPDATE redeem_codes SET used_count = used_count + 1 WHERE id = ?').run(rc.id);
    db.prepare('UPDATE users SET balance_cents = balance_cents + ? WHERE id = ?').run(Math.round(rc.credit_amount * 100), auth.user.id);
    const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(auth.user.id);
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'redeem.claim', target: rc.code, details: `Claimed ${rc.credit_amount} credit`, severity: 'success' });
    return sendJson(res, 200, { ok: true, code: rc.code, credit_amount: rc.credit_amount, balance: (updatedUser.balance_cents || 0) / 100 });
  }
  const rdmDelMatch = pathname.match(/^\/api\/v1\/redeem\/(\d+)$/);
  if (method === 'DELETE' && rdmDelMatch) {
    if (!requireStaff(auth, res)) return;
    db.prepare('DELETE FROM redeem_codes WHERE id = ?').run(Number(rdmDelMatch[1]));
    return sendJson(res, 200, { ok: true });
  }

  // ---- SETTINGS ----
  if (method === 'GET' && pathname === '/api/v1/settings') {
    if (!requireStaff(auth, res)) return;
    return sendJson(res, 200, { settings: getSettingsMap(db) });
  }
  if (method === 'POST' && pathname === '/api/v1/settings/upload') {
    if (!requireStaff(auth, res)) return;
    const kind = body.kind === 'background' ? 'background' : 'logo';
    const dataUrl = String(body.dataUrl || '');
    const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,(.+)$/i);
    if (!m) return sendJson(res, 400, { error: 'Please upload a valid PNG, JPG, WEBP, GIF, or SVG image.' });
    const extMap = { png: 'png', jpeg: 'jpg', jpg: 'jpg', webp: 'webp', gif: 'gif', 'svg+xml': 'svg' };
    const ext = extMap[m[1].toLowerCase()] || 'png';
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 5 * 1024 * 1024) return sendJson(res, 400, { error: 'Image must be under 5 MB.' });
    const uploadsDir = path.join(__dirname, '..', 'public', 'uploads');
    fs.mkdirSync(uploadsDir, { recursive: true });
    const fileName = `${kind}.${ext}`;
    fs.writeFileSync(path.join(uploadsDir, fileName), buf);
    const url = `/uploads/${fileName}?t=${Date.now()}`;
    const key = kind === 'background' ? 'bg_wallpaper' : 'brand_logo';
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, url);
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: `brand.${kind}_upload`, target: fileName, details: `Uploaded custom ${kind}`, severity: 'success' });
    return sendJson(res, 200, { url, key, settings: getSettingsMap(db) });
  }

  if (method === 'POST' && pathname === '/api/v1/settings') {
    if (!requireStaff(auth, res)) return;
    const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    for (const [k, v] of Object.entries(body || {})) {
      stmt.run(k, String(v ?? ''));
    }
    logActivity(db, { userId: auth.user.id, actorName: auth.user.name, action: 'settings.update', target: 'Control Plane', details: `Updated ${Object.keys(body).length} setting(s)`, severity: 'info' });
    return sendJson(res, 200, { settings: getSettingsMap(db) });
  }

  return sendJson(res, 404, { error: `API endpoint not found: ${method} ${pathname}` });
}

module.exports = { handleApi };
