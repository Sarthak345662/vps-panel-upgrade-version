'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'vpanel.db');

function openDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  seedIfEmpty(db);
  return db;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE DEFAULT '',
      name TEXT NOT NULL,
      company TEXT DEFAULT '',
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'client',
      status TEXT NOT NULL DEFAULT 'active',
      balance_cents INTEGER NOT NULL DEFAULT 0,
      max_instances INTEGER NOT NULL DEFAULT 2,
      last_sign_in TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS nodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      display_name TEXT DEFAULT '',
      region TEXT DEFAULT 'Local',
      country_code TEXT DEFAULT 'LOCAL',
      host TEXT NOT NULL,
      node_mode TEXT NOT NULL DEFAULT 'linux',
      is_local INTEGER NOT NULL DEFAULT 0,
      is_proxmox INTEGER NOT NULL DEFAULT 0,
      api_endpoint TEXT DEFAULT '',
      api_token TEXT DEFAULT '',
      api_token_secret TEXT DEFAULT '',
      verify_tls INTEGER NOT NULL DEFAULT 0,
      storage_pool TEXT DEFAULT 'auto',
      network_bridge TEXT DEFAULT 'vmbr0',
      ssh_host TEXT DEFAULT '',
      ssh_user TEXT DEFAULT 'root',
      ssh_port INTEGER NOT NULL DEFAULT 22,
      ssh_password TEXT DEFAULT '',
      ssh_private_key TEXT DEFAULT '',
      tailscale_status TEXT DEFAULT 'NOT CHECKED',
      pinggy_status TEXT DEFAULT 'NOT STARTED',
      notes TEXT DEFAULT '',
      engine_kvm INTEGER NOT NULL DEFAULT 1,
      engine_lxc INTEGER NOT NULL DEFAULT 1,
      engine_incus INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'online',
      maintenance INTEGER NOT NULL DEFAULT 0,
      pve_version TEXT DEFAULT 'Local Host',
      tls_verified INTEGER NOT NULL DEFAULT 0,
      cpu_pct REAL NOT NULL DEFAULT 0.0,
      ram_pct REAL NOT NULL DEFAULT 0.0,
      disk_pct REAL NOT NULL DEFAULT 0.0,
      ram_used_gb REAL NOT NULL DEFAULT 0.0,
      ram_total_gb REAL NOT NULL DEFAULT 8.0,
      disk_used_gb REAL NOT NULL DEFAULT 0.0,
      disk_total_gb REAL NOT NULL DEFAULT 100.0,
      vcpu_total INTEGER NOT NULL DEFAULT 4,
      vcpu_allocated INTEGER NOT NULL DEFAULT 0,
      uptime TEXT DEFAULT 'online',
      ssh_status TEXT DEFAULT 'LOCAL',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS routing_providers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      mode TEXT NOT NULL,
      supports_proxy_arp INTEGER NOT NULL DEFAULT 0,
      requires_gateway_on_subnet INTEGER NOT NULL DEFAULT 1,
      default_mtu INTEGER NOT NULL DEFAULT 1400,
      wg_endpoint TEXT DEFAULT '',
      tls_endpoint TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      notes TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS ip_pools (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      cidr TEXT NOT NULL,
      gateway TEXT NOT NULL,
      netmask TEXT DEFAULT '255.255.255.0',
      vlan_tag TEXT DEFAULT '',
      datacenter_label TEXT DEFAULT '',
      network_bridge TEXT DEFAULT 'vmbr0',
      description TEXT DEFAULT '',
      node_id INTEGER,
      provider_id INTEGER,
      pool_type TEXT NOT NULL DEFAULT 'routed_32',
      status TEXT NOT NULL DEFAULT 'active',
      FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE SET NULL,
      FOREIGN KEY (provider_id) REFERENCES routing_providers(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS ipv4_addresses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ip TEXT UNIQUE NOT NULL,
      pool_id INTEGER NOT NULL,
      instance_id INTEGER,
      notes TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'available',
      tunnel_mode TEXT DEFAULT 'wireguard',
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      FOREIGN KEY (pool_id) REFERENCES ip_pools(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ip_deployments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ip_address TEXT NOT NULL,
      node_id INTEGER,
      provider_id INTEGER,
      adapter TEXT NOT NULL DEFAULT 'proxmox',
      transport TEXT NOT NULL DEFAULT 'wireguard_tls',
      enrollment_hash TEXT NOT NULL,
      token_prefix TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'enrolled',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      version TEXT NOT NULL,
      engine TEXT NOT NULL DEFAULT 'kvm',
      kind TEXT NOT NULL DEFAULT 'template',
      description TEXT DEFAULT '',
      proxmox_ref TEXT NOT NULL,
      min_vcpu INTEGER NOT NULL DEFAULT 1,
      min_ram_mb INTEGER NOT NULL DEFAULT 1024,
      min_disk_gb INTEGER NOT NULL DEFAULT 10,
      icon_code TEXT DEFAULT 'L',
      accent_color TEXT DEFAULT '#FF5A1F',
      is_default INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      visible_to_clients INTEGER NOT NULL DEFAULT 1,
      instances_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      tagline TEXT DEFAULT '',
      description TEXT DEFAULT '',
      engine TEXT NOT NULL DEFAULT 'kvm',
      price_monthly REAL NOT NULL DEFAULT 49,
      vcpu INTEGER NOT NULL DEFAULT 1,
      ram_mb INTEGER NOT NULL DEFAULT 2048,
      disk_gb INTEGER NOT NULL DEFAULT 15,
      bandwidth_tb REAL NOT NULL DEFAULT 4,
      ipv4_count INTEGER NOT NULL DEFAULT 1,
      backup_slots INTEGER NOT NULL DEFAULT 2,
      snapshot_slots INTEGER NOT NULL DEFAULT 3,
      enabled INTEGER NOT NULL DEFAULT 1,
      featured INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS instances (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vmid INTEGER UNIQUE NOT NULL,
      hostname TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      node_id INTEGER NOT NULL,
      plan_id INTEGER,
      template_id INTEGER,
      engine TEXT NOT NULL DEFAULT 'kvm',
      os_name TEXT NOT NULL,
      vcpu INTEGER NOT NULL DEFAULT 2,
      ram_mb INTEGER NOT NULL DEFAULT 4096,
      disk_gb INTEGER NOT NULL DEFAULT 40,
      bandwidth_tb REAL NOT NULL DEFAULT 4,
      bandwidth_used_tb REAL NOT NULL DEFAULT 0.0,
      primary_ipv4 TEXT DEFAULT '',
      gateway TEXT DEFAULT '10.200.0.1',
      mac_address TEXT DEFAULT '',
      storage_pool TEXT DEFAULT 'local-lvm:vmbr1',
      root_user TEXT DEFAULT 'root',
      root_password TEXT DEFAULT '',
      price_monthly REAL NOT NULL DEFAULT 0,
      billing_cycle TEXT NOT NULL DEFAULT 'monthly',
      renews_at TEXT,
      status TEXT NOT NULL DEFAULT 'running',
      cpu_pct REAL NOT NULL DEFAULT 0.8,
      ram_pct REAL NOT NULL DEFAULT 9.7,
      net_in_mbps REAL NOT NULL DEFAULT 680.9,
      net_out_mbps REAL NOT NULL DEFAULT 10.9,
      operator_notes TEXT DEFAULT '',
      last_action TEXT DEFAULT '22h ago',
      sshx_url TEXT DEFAULT '',
      pinggy_url TEXT DEFAULT '',
      pinggy_status TEXT DEFAULT 'disconnected',
      pinggy_port INTEGER DEFAULT 0,
      pinggy_password TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (node_id) REFERENCES nodes(id)
    );

    CREATE TABLE IF NOT EXISTS node_connect_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_prefix TEXT NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      node_name TEXT DEFAULT '',
      region TEXT DEFAULT 'EU',
      used INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS redeem_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      credit_amount REAL NOT NULL DEFAULT 100,
      max_uses INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0,
      description TEXT DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS redeem_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      code TEXT NOT NULL,
      credit_amount REAL NOT NULL,
      redeemed_at TEXT NOT NULL,
      UNIQUE(code_id, user_id),
      FOREIGN KEY (code_id) REFERENCES redeem_codes(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cart_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      plan_id INTEGER,
      plan_name TEXT NOT NULL,
      engine TEXT NOT NULL DEFAULT 'kvm',
      vcpu INTEGER NOT NULL DEFAULT 1,
      ram_mb INTEGER NOT NULL DEFAULT 2048,
      disk_gb INTEGER NOT NULL DEFAULT 15,
      bandwidth_tb REAL NOT NULL DEFAULT 4,
      price_monthly REAL NOT NULL DEFAULT 0,
      billing_cycle TEXT NOT NULL DEFAULT 'monthly',
      hostname TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_role TEXT NOT NULL DEFAULT 'admin',
      user_id INTEGER,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      link TEXT DEFAULT '/tickets',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS firewall_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      instance_id INTEGER NOT NULL,
      direction TEXT NOT NULL DEFAULT 'IN',
      action TEXT NOT NULL DEFAULT 'ACCEPT',
      protocol TEXT NOT NULL DEFAULT 'tcp',
      port TEXT NOT NULL DEFAULT '22',
      source TEXT NOT NULL DEFAULT '0.0.0.0/0',
      comment TEXT DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      instance_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      size_mb INTEGER NOT NULL DEFAULT 1420,
      created_at TEXT NOT NULL,
      FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      instance_id INTEGER,
      name TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'instance',
      size_mb INTEGER NOT NULL DEFAULT 4120,
      encrypted INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'completed',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_code TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL,
      plan_name TEXT NOT NULL,
      engine TEXT NOT NULL DEFAULT 'kvm',
      amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'completed',
      error_message TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_code TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'paid',
      due_date TEXT NOT NULL,
      paid_at TEXT,
      description TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT UNIQUE NOT NULL,
      scopes TEXT NOT NULL DEFAULT 'instances:read,instances:write,ipv4:read',
      active INTEGER NOT NULL DEFAULT 1,
      last_used_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      actor_name TEXT DEFAULT 'System',
      action TEXT NOT NULL,
      target TEXT DEFAULT '',
      details TEXT DEFAULT '',
      severity TEXT NOT NULL DEFAULT 'info',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_code TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL,
      subject TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general',
      priority TEXT NOT NULL DEFAULT 'normal',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ticket_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL,
      user_id INTEGER,
      author_name TEXT NOT NULL,
      author_role TEXT NOT NULL DEFAULT 'client',
      message TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE
    );
  `);
  // Safe column migrations for existing DBs
  const cols = db.prepare('PRAGMA table_info(instances)').all().map((c) => c.name);
  if (!cols.includes('sshx_url')) db.exec("ALTER TABLE instances ADD COLUMN sshx_url TEXT DEFAULT ''");
  if (!cols.includes('pinggy_url')) db.exec("ALTER TABLE instances ADD COLUMN pinggy_url TEXT DEFAULT ''");
  if (!cols.includes('pinggy_status')) db.exec("ALTER TABLE instances ADD COLUMN pinggy_status TEXT DEFAULT 'disconnected'");
  if (!cols.includes('pinggy_port')) db.exec('ALTER TABLE instances ADD COLUMN pinggy_port INTEGER DEFAULT 0');
  if (!cols.includes('pinggy_password')) db.exec("ALTER TABLE instances ADD COLUMN pinggy_password TEXT DEFAULT ''");
  const uCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!uCols.includes('username')) db.exec("ALTER TABLE users ADD COLUMN username TEXT DEFAULT ''");
  const tCols = db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name);
  if (!tCols.includes('plan_summary')) db.exec("ALTER TABLE tickets ADD COLUMN plan_summary TEXT DEFAULT ''");
  if (!tCols.includes('plan_total')) db.exec('ALTER TABLE tickets ADD COLUMN plan_total REAL DEFAULT 0');
}

function seedIfEmpty(db) {
  const userCount = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
  if (userCount > 0) return;

  const os = require('node:os');
  const now = new Date();
  const iso = (d = now) => d.toISOString();

  // Default Settings
  const settingsData = {
    brand_name: 'VPanel Cloud',
    brand_logo: '',
    bg_wallpaper: '',
    legal_entity: '',
    support_email: 'admin@vpanel.local',
    currency_code: 'INR',
    currency_symbol: '₹',
    rate_vcpu: '5',
    rate_ram_gb: '3',
    rate_disk_gb: '0.5',
    rate_tb: '2.5',
    rate_ipv4: '2.5',
    tax_rate: '0',
    auto_suspend_grace_days: '3',
    default_nameserver_1: '1.1.1.1',
    default_nameserver_2: '9.9.9.9',
    maintenance_banner: '',
    stripe_enabled: 'false',
    coins_wallet_enabled: 'true',
    allow_registration: 'true',
    node_cpu_policy: 'UNL',
    min_password_length: '8',
    default_vcpu: '2',
    default_ram_mb: '4096',
    default_disk_gb: '25',
    oauth_google_enabled: 'true',
    oauth_discord_enabled: 'true',
    oauth_github_enabled: 'true',
  };
  const insSet = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(settingsData)) insSet.run(k, v);

  // Single bootstrap Admin account (login via username 'admin' or email 'admin@vpanel.local')
  const adminUser = process.env.VPANEL_ADMIN_USER || 'admin';
  const adminEmail = process.env.VPANEL_ADMIN_EMAIL || 'admin@vpanel.local';
  const adminPass = process.env.VPANEL_ADMIN_PASSWORD || 'admin123';
  db.prepare(`
    INSERT INTO users (username, name, company, email, password_hash, role, status, balance_cents, max_instances, last_sign_in, created_at)
    VALUES (?, 'Administrator', '', ?, ?, 'admin', 'active', 0, 100, ?, ?)
  `).run(adminUser, adminEmail, hashPassword(adminPass), iso(), iso());

  // Only the LOCAL node is connected on a fresh install
  const localHost = os.hostname();
  const localCpus = os.cpus().length || 2;
  const localRamGb = Math.max(1, Math.round((os.totalmem() / 1073741824) * 10) / 10);
  db.prepare(`
    INSERT INTO nodes (name, display_name, region, country_code, host, node_mode, is_local, is_proxmox, api_endpoint, api_token, storage_pool, network_bridge, engine_kvm, engine_lxc, engine_incus, status, maintenance, pve_version, cpu_pct, ram_pct, disk_pct, ram_used_gb, ram_total_gb, disk_used_gb, disk_total_gb, vcpu_total, vcpu_allocated, uptime, ssh_status, ssh_port, created_at)
    VALUES ('local', 'Local Node', 'This machine', 'LOCAL', '127.0.0.1', 'linux', 1, 0, 'http://127.0.0.1:3000', '', 'auto', 'vmbr0', 0, 1, 1, 'online', 0, ?, 0.0, 0.0, 0.0, 0.0, ?, 0.0, 100.0, ?, 0, 'online', 'READY', 22, ?)
  `).run(`Host (${localHost})`, localRamGb, localCpus, iso());

  // Routing Providers (ready for IPv4 pools)
  const insProv = db.prepare(`
    INSERT INTO routing_providers (name, mode, supports_proxy_arp, requires_gateway_on_subnet, default_mtu, wg_endpoint, tls_endpoint, status, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)
  `);
  insProv.run('Routed /32', 'routed_32', 0, 0, 1400, '', '', 'Policy-routed /32 via WireGuard + TCP/TLS 443 fallback');
  insProv.run('Proxy ARP Bridge', 'proxy_arp', 1, 1, 1450, '', '', 'Layer-2 proxy-ARP bridge with nftables isolation');
  insProv.run('NAT 1:1 Gateway', 'nat_1to1', 0, 1, 1500, '', '', 'Private NAT pool mapped 1:1 to host uplink');
  insProv.run('BGP Anycast /32', 'bgp_anycast', 0, 0, 1400, '', '', 'Anycast announcement over FRR');

  // Templates & ISO (kept ready to deploy)
  const insTpl = db.prepare(`
    INSERT INTO templates (name, slug, version, engine, kind, description, proxmox_ref, min_vcpu, min_ram_mb, min_disk_gb, icon_code, accent_color, is_default, enabled, visible_to_clients, instances_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
  `);
  insTpl.run('Ubuntu 24.04 LTS', 'ubuntu-2404-kvm', '24.04', 'kvm', 'template', 'Ubuntu 24.04 Noble Numbat cloud image with root password & SSH key support.', 'local:vztmpl/ubuntu-24.04-standard_24.04-2_amd64.tar.zst', 1, 1024, 10, 'U', '#FF5A1F', 1, 1, 1);
  insTpl.run('Debian 13 Trixie', 'debian-13-kvm', '13', 'kvm', 'template', 'Slim Debian 13 Trixie cloud image.', 'local:vztmpl/debian-13-standard_13.1-2_amd64.tar.zst', 1, 1024, 10, 'D', '#D70A53', 0, 1, 1);
  insTpl.run('Rocky Linux 9', 'rocky-9-kvm', '9.5', 'kvm', 'template', 'RHEL-compatible enterprise Linux image.', 'local:iso/Rocky-9.5-x86_64-minimal.iso', 1, 2048, 20, 'R', '#10B981', 0, 1, 1);
  insTpl.run('Windows Server 2022', 'win-2022-kvm', '2022', 'kvm', 'iso', 'Windows Server 2022 Standard (Evaluation).', 'local:iso/SERVER_EVAL_x64FRE_en-us.iso', 2, 4096, 40, 'W', '#2563EB', 0, 1, 1);
  insTpl.run('Ubuntu 24.04 LTS', 'ubuntu-2404-lxc', '24.04', 'lxc', 'template', 'Official Ubuntu Noble container template (LXC / Incus).', 'images:ubuntu/24.04', 1, 512, 8, 'U', '#FF5A1F', 1, 1, 1);
  insTpl.run('Debian 12 Bookworm', 'debian-12-lxc', '12', 'lxc', 'template', 'Lightweight Debian 12 container template (LXC / Incus).', 'images:debian/12', 1, 512, 8, 'D', '#D70A53', 0, 1, 1);
  insTpl.run('Alpine Linux 3.21', 'alpine-321-lxc', '3.21', 'lxc', 'template', 'Ultra-light musl-based container for edge services.', 'images:alpine/3.21', 1, 256, 4, 'A', '#0EA5E9', 0, 1, 1);

  // Plans (kept as requested!)
  const insPlan = db.prepare(`
    INSERT INTO plans (name, slug, tagline, description, engine, price_monthly, vcpu, ram_mb, disk_gb, bandwidth_tb, ipv4_count, backup_slots, snapshot_slots, enabled, featured, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  // KVM plans
  insPlan.run('Basic', 'kvm-basic', 'Everyday tasks', 'Your own virtual machine for everyday tasks.', 'kvm', 49, 1, 2048, 15, 4, 1, 2, 3, 1, 0, 1);
  insPlan.run('Standard', 'kvm-standard', 'More freedom', 'More freedom and power for your projects.', 'kvm', 79, 2, 4096, 25, 4, 1, 2, 3, 1, 0, 2);
  insPlan.run('Advanced', 'kvm-advanced', 'Growing apps', 'Flexible virtualization for growing applications.', 'kvm', 109, 2, 6144, 40, 4, 1, 2, 3, 1, 1, 3);
  insPlan.run('Professional', 'kvm-professional', 'Demanding workloads', 'Dedicated virtual machine power for demanding workloads.', 'kvm', 139, 4, 8192, 50, 4, 1, 2, 3, 1, 0, 4);
  insPlan.run('Premium', 'kvm-premium', 'High performance', 'High-memory KVM instance for demanding services.', 'kvm', 119, 4, 12288, 60, 5, 1, 2, 3, 1, 0, 5);
  insPlan.run('Enterprise', 'kvm-enterprise', 'Larger services', 'Powerful hosting for larger projects and services.', 'kvm', 149, 4, 16384, 80, 6, 1, 2, 3, 1, 0, 6);
  // LXC / Incus plans
  insPlan.run('Basic', 'lxc-basic', 'Lightweight VPS', 'Affordable VPS for lightweight projects.', 'lxc', 29, 1, 2048, 15, 4, 1, 2, 3, 1, 0, 1);
  insPlan.run('Standard', 'lxc-standard', 'Everyday workloads', 'More resources for everyday workloads.', 'lxc', 49, 2, 4096, 25, 4, 1, 2, 3, 1, 0, 2);
  insPlan.run('Ultimate', 'lxc-ultimate', 'Resource-intensive', 'Maximum performance for resource-intensive workloads.', 'lxc', 199, 6, 24576, 100, 8, 1, 2, 3, 1, 0, 3);
  insPlan.run('Extreme', 'lxc-extreme', 'Ambitious projects', 'Built for busy workloads and ambitious projects.', 'lxc', 269, 8, 32768, 120, 10, 1, 2, 3, 1, 0, 4);
}

function getSettingsMap(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  return map;
}

function logActivity(db, { userId = null, actorName = 'System', action, target = '', details = '', severity = 'info' }) {
  db.prepare(`
    INSERT INTO activity_logs (user_id, actor_name, action, target, details, severity, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(userId, actorName, action, target, details, severity, new Date().toISOString());
}

module.exports = { openDb, getSettingsMap, logActivity, DB_PATH };
