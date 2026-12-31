'use strict';

const { execFileSync, execSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');

// Track live Pinggy child processes per instance id so reconnect/stop works cleanly
const activePinggyProcs = new Map();

function hasCmd(bin) {
  try {
    execFileSync('which', [bin], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function detectLxcSupport() {
  if (os.platform() !== 'linux') {
    return { supported: false, installed: false, reason: 'Non-Linux host (local dev mode)' };
  }
  const installed = hasCmd('lxc-create') && hasCmd('lxc-start');
  const hasCgroup = fs.existsSync('/sys/fs/cgroup');
  let configOk = false;
  if (hasCmd('lxc-checkconfig')) {
    try {
      const out = execSync('lxc-checkconfig 2>/dev/null || true', { encoding: 'utf8', timeout: 4000 });
      configOk = !out.includes('missing') && (out.includes('enabled') || out.includes('Cgroup'));
    } catch {
      configOk = false;
    }
  } else {
    configOk = hasCgroup && fs.existsSync('/proc/self/ns/pid');
  }
  return {
    supported: Boolean(hasCgroup && configOk),
    installed,
    reason: !hasCgroup
      ? 'cgroup filesystem missing'
      : !configOk
        ? 'Kernel/LXC namespaces restricted on this VPS'
        : installed
          ? 'Native LXC ready (Incus will NOT be installed)'
          : 'Host supports native LXC (Incus will NOT be installed)',
  };
}

function detectHostCapabilities() {
  const platform = os.platform();
  const isLinux = platform === 'linux';
  const lxc = detectLxcSupport();
  const incusInstalled = isLinux && hasCmd('incus');
  const kvmOk = isLinux && fs.existsSync('/dev/kvm');
  const qemuInstalled = isLinux && hasCmd('qemu-system-x86_64');
  const containerEngine = lxc.supported ? 'lxc' : 'incus';
  const shouldInstallIncus = !lxc.supported;

  return {
    platform,
    hostname: os.hostname(),
    arch: os.arch(),
    cpu_count: os.cpus().length,
    mem_total_gb: Math.round((os.totalmem() / 1073741824) * 10) / 10,
    mem_free_gb: Math.round((os.freemem() / 1073741824) * 10) / 10,
    real_provision_enabled: process.env.VPANEL_REAL_PROVISION === 'true',
    lxc,
    incus: {
      installed: incusInstalled,
      will_install: shouldInstallIncus,
      note: shouldInstallIncus
        ? 'LXC not supported on this VPS — Incus will be installed & used to create VPS.'
        : 'LXC is supported on this VPS — Incus will NOT be installed.',
    },
    kvm: { supported: kvmOk, qemu: qemuInstalled },
    sshx_installed: isLinux && hasCmd('sshx'),
    selected_container_engine: containerEngine,
    decision_summary: lxc.supported
      ? 'LXC supported → Using native LXC (Incus skipped)'
      : 'LXC not supported → Using Incus fallback engine',
    checked_at: new Date().toISOString(),
  };
}

function normalizeImageSlug(rawSlug) {
  const s = String(rawSlug || '').toLowerCase();
  if (s.includes('debian') && s.includes('13')) return 'debian/13';
  if (s.includes('debian')) return 'debian/12';
  if (s.includes('alpine')) return 'alpine/3.21';
  if (s.includes('rocky')) return 'rockylinux/9';
  return 'ubuntu/24.04';
}

function buildCreateCommand({ hostname, engine, osSlug, vcpu, ramMb, diskGb }, caps) {
  const img = normalizeImageSlug(osSlug);
  const name = safeName(hostname);
  const wantVm = engine === 'kvm' && caps.kvm.supported;
  if (caps.selected_container_engine === 'lxc' && !wantVm) {
    const dist = img.split('/')[0] === 'rockylinux' ? 'rockylinux' : img.split('/')[0];
    const rel = dist === 'ubuntu' ? 'noble' : dist === 'debian' ? 'bookworm' : dist === 'alpine' ? '3.21' : '9';
    return {
      engine: 'lxc',
      cmd: `lxc-create -n ${name} -t download -- -d ${dist} -r ${rel} -a amd64 && lxc-start -n ${name}`,
    };
  }
  const vmFlag = wantVm ? ' --vm' : '';
  return {
    engine: wantVm ? 'incus-vm' : 'incus',
    cmd: `incus launch images:${img} ${name}${vmFlag} -c limits.cpu=${vcpu} -c limits.memory=${ramMb}MB -d root,size=${diskGb}GB`,
  };
}

function maybeExecuteRealCommand(cmdObj) {
  if (process.env.VPANEL_REAL_PROVISION !== 'true' || os.platform() !== 'linux') {
    return { executed: false, mode: 'dev_dryrun', output: `Non-Linux dev host. Command on Linux VPS: ${cmdObj.cmd}` };
  }
  try {
    const out = execSync(cmdObj.cmd, { encoding: 'utf8', timeout: 180000 });
    return { executed: true, mode: 'live', output: out.slice(0, 2000) };
  } catch (err) {
    return { executed: false, mode: 'error', output: String(err.stderr || err.stdout || err.message).slice(0, 2000) };
  }
}

function safeName(n) {
  return String(n || '').replace(/[^a-zA-Z0-9._-]/g, '');
}

function getRuntimeBackend(inst) {
  if (os.platform() !== 'linux') return 'none';
  if (hasCmd('incus')) {
    try {
      execFileSync('incus', ['info', safeName(inst.hostname)], { stdio: 'ignore', timeout: 4000 });
      return 'incus';
    } catch {}
  }
  if (hasCmd('lxc-info')) {
    try {
      execFileSync('lxc-info', ['-n', safeName(inst.hostname)], { stdio: 'ignore', timeout: 4000 });
      return 'lxc';
    } catch {}
  }
  return 'host';
}

function execInInstance(inst, command) {
  const cmd = String(command || '').trim();
  if (!cmd) return { ok: true, backend: 'none', output: '' };
  if (os.platform() !== 'linux') {
    return { ok: false, backend: 'dev', output: '[Error] Real shell execution requires running VPanel on a Linux VPS.' };
  }
  const backend = getRuntimeBackend(inst);
  const name = safeName(inst.hostname);
  try {
    let out = '';
    if (backend === 'incus') {
      out = execFileSync('incus', ['exec', name, '--', 'sh', '-c', cmd], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
    } else if (backend === 'lxc') {
      out = execFileSync('lxc-attach', ['-n', name, '--', 'sh', '-c', cmd], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
    } else {
      return { ok: false, backend, output: `[Error] Container/VM '${name}' was not found in Incus or LXC on this host. Check that provisioning succeeded.` };
    }
    return { ok: true, backend, output: out || '' };
  } catch (err) {
    const out = `${err.stdout || ''}${err.stderr || ''}` || err.message;
    return { ok: false, backend, output: out.slice(0, 4000) };
  }
}

function controlInstance(inst, op) {
  if (os.platform() !== 'linux' || process.env.VPANEL_REAL_PROVISION !== 'true') {
    return { executed: false, output: 'Non-Linux dev host' };
  }
  const backend = getRuntimeBackend(inst);
  const name = safeName(inst.hostname);
  if (backend === 'incus') {
    const map = { start: ['start', name], stop: ['stop', name, '--force'], restart: ['restart', name, '--force'], delete: ['delete', name, '--force'] };
    if (map[op]) {
      try { execFileSync('incus', map[op], { timeout: 30000 }); return { executed: true, backend, output: `incus ${map[op].join(' ')} ok` }; }
      catch (err) { return { executed: false, backend, output: String(err.stderr || err.message).slice(0, 500) }; }
    }
  }
  if (backend === 'lxc') {
    try {
      if (op === 'start') execFileSync('lxc-start', ['-n', name], { timeout: 20000 });
      else if (op === 'stop') execFileSync('lxc-stop', ['-n', name, '-k'], { timeout: 20000 });
      else if (op === 'restart') { execFileSync('lxc-stop', ['-n', name, '-k'], { timeout: 20000 }); execFileSync('lxc-start', ['-n', name], { timeout: 20000 }); }
      else if (op === 'delete') execFileSync('lxc-destroy', ['-n', name, '-f'], { timeout: 20000 });
      return { executed: true, backend, output: `lxc ${op} ${name} ok` };
    } catch (err) { return { executed: false, backend, output: String(err.stderr || err.message).slice(0, 500) }; }
  }
  return { executed: false, backend, output: `Instance '${name}' not present in Incus/LXC` };
}

function getGuestRealIp(inst) {
  const name = safeName(inst.hostname);
  if (os.platform() !== 'linux') return inst.primary_ipv4 || '127.0.0.1';
  const backend = getRuntimeBackend(inst);
  if (backend === 'incus') {
    try {
      const raw = execFileSync('incus', ['list', name, '--format=json'], { encoding: 'utf8', timeout: 4000 });
      const arr = JSON.parse(raw);
      const addrs = arr?.[0]?.state?.network?.eth0?.addresses || [];
      const v4 = addrs.find((a) => a.family === 'inet' && a.scope === 'global');
      if (v4?.address) return v4.address;
    } catch {}
  }
  if (backend === 'lxc') {
    try {
      const ip = execFileSync('lxc-info', ['-n', name, '-iH'], { encoding: 'utf8', timeout: 4000 }).trim().split(/\s+/)[0];
      if (ip) return ip;
    } catch {}
  }
  return inst.primary_ipv4 || '127.0.0.1';
}

function startRealSshx(inst) {
  return new Promise((resolve) => {
    if (os.platform() !== 'linux') {
      return resolve({ ok: false, error: 'Real SSHX requires a Linux VPS. Run VPanel on your VPS via install.sh.' });
    }
    const name = safeName(inst.hostname);
    const backend = getRuntimeBackend(inst);
    const user = safeName(inst.root_user || 'root') || 'root';
    const homeDir = user === 'root' ? '/root' : `/home/${user}`;

    const innerScript = [
      `export HOME=${homeDir}`,
      'export TERM=xterm-256color',
      'export PATH=/usr/local/bin:/usr/bin:/bin:/root/.local/bin:$PATH',
      'cd "$HOME" 2>/dev/null || cd /',
      'if ! command -v sshx >/dev/null 2>&1; then',
      '  (command -v curl >/dev/null 2>&1 || (apt-get update -y && apt-get install -y curl ca-certificates)) || true',
      '  curl -sSf https://sshx.io/get | sh',
      'fi',
      'exec sshx',
    ].join('\n');

    let child;
    if (backend === 'incus') {
      child = spawn('incus', ['exec', name, '--env', `HOME=${homeDir}`, '--env', 'TERM=xterm-256color', '--', 'sh', '-c', innerScript], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } else if (backend === 'lxc') {
      child = spawn('lxc-attach', ['-n', name, '--', 'env', `HOME=${homeDir}`, 'TERM=xterm-256color', 'sh', '-c', innerScript], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } else {
      return resolve({ ok: false, error: `Container/VM '${name}' was not found in Incus or LXC. Provision it on this Linux VPS first.` });
    }

    let buf = '';
    let settled = false;
    const finish = (res) => { if (!settled) { settled = true; clearTimeout(timer); resolve(res); } };
    const stripAnsi = (s) => s.replace(/\x1B\[[0-9;]*[A-Za-z]/g, '');

    const checkUrl = (chunk) => {
      buf += chunk.toString('utf8');
      const clean = stripAnsi(buf);
      const m = clean.match(/https:\/\/sshx\.io\/s\/[A-Za-z0-9_-]+#[A-Za-z0-9_-]+/);
      if (m) {
        child.unref();
        finish({ ok: true, sshx_url: m[0], pid: child.pid, backend, command: `sshx inside ${backend}:${name} (PID ${child.pid})` });
      }
    };
    child.stdout.on('data', checkUrl);
    child.stderr.on('data', checkUrl);
    child.on('error', (err) => finish({ ok: false, error: `sshx error: ${err.message}` }));
    child.on('exit', (code) => {
      if (!settled) {
        const clean = stripAnsi(buf).trim();
        finish({ ok: false, error: `sshx exited (code ${code}): ${clean.slice(-300) || 'VM agent or sshx binary unavailable — wait 10s if VM just started and retry.'}` });
      }
    });
    const timer = setTimeout(() => {
      const clean = stripAnsi(buf).trim();
      finish({ ok: false, error: `Timed out waiting for sshx.io URL inside '${name}'. Output: ${clean.slice(-300) || 'no output (guest network or curl may be slow)'}` });
    }, 45000);
  });
}

function startRealPinggy(inst, password) {
  return new Promise((resolve) => {
    if (os.platform() !== 'linux') {
      return resolve({ ok: false, error: 'Real Pinggy tunnel requires a Linux VPS.' });
    }
    const prev = activePinggyProcs.get(inst.id);
    if (prev) {
      try { prev.kill('SIGTERM'); } catch {}
      activePinggyProcs.delete(inst.id);
    }
    const targetIp = getGuestRealIp(inst);
    const args = [
      '-o', 'StrictHostKeyChecking=no',
      '-o', 'ServerAliveInterval=30',
      '-o', 'ExitOnForwardFailure=yes',
      '-p', '443',
      `-R0:${targetIp}:22`,
      'tcp@free.pinggy.io',
    ];
    const child = spawn('ssh', args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    let settled = false;
    const finish = (res) => { if (!settled) { settled = true; clearTimeout(timer); resolve(res); } };

    const checkUrl = (chunk) => {
      buf += chunk.toString('utf8');
      const m = buf.match(/tcp:\/\/([a-zA-Z0-9.-]+):(\d+)/);
      if (m) {
        activePinggyProcs.set(inst.id, child);
        child.unref();
        finish({
          ok: true,
          pinggy_url: m[0],
          pinggy_port: Number(m[2]),
          pinggy_password: password,
          ssh_command: `ssh ${inst.root_user || 'root'}@${m[1]} -p ${m[2]}`,
        });
      }
    };
    child.stdout.on('data', checkUrl);
    child.stderr.on('data', checkUrl);
    child.on('error', (err) => finish({ ok: false, error: `Pinggy SSH error: ${err.message}` }));
    child.on('exit', (code) => {
      if (!settled) finish({ ok: false, error: `Pinggy exited (code ${code}): ${buf.slice(0, 260)}` });
    });
    const timer = setTimeout(() => {
      finish({ ok: false, error: `Timed out waiting for Pinggy tunnel URL. Output: ${buf.slice(0, 260)}` });
    }, 20000);
  });
}

function setupGuestCredentials(inst) {
  if (os.platform() !== 'linux' || process.env.VPANEL_REAL_PROVISION !== 'true') {
    return { ok: false, output: 'Non-Linux dev host' };
  }
  const user = safeName(inst.root_user || 'root') || 'root';
  const pass = String(inst.root_password || '').replace(/'/g, "'\\''");
  const script = [
    'export DEBIAN_FRONTEND=noninteractive',
    '(command -v sshd >/dev/null 2>&1 || (apt-get update -y >/dev/null 2>&1 && apt-get install -y openssh-server curl >/dev/null 2>&1) || true)',
    'mkdir -p /run/sshd',
    user !== 'root' ? `(id -u ${user} >/dev/null 2>&1 || useradd -m -s /bin/bash ${user}) && (usermod -aG sudo ${user} 2>/dev/null || usermod -aG wheel ${user} 2>/dev/null || true)` : 'true',
    `echo '${user}:${pass}' | chpasswd`,
    'if [ -f /etc/ssh/sshd_config ]; then sed -i "s/^#*PasswordAuthentication.*/PasswordAuthentication yes/" /etc/ssh/sshd_config; sed -i "s/^#*PermitRootLogin.*/PermitRootLogin yes/" /etc/ssh/sshd_config; fi',
    'systemctl enable --now ssh 2>/dev/null || systemctl restart sshd 2>/dev/null || service ssh restart 2>/dev/null || true',
  ].join(' && ');
  return execInInstance(inst, script);
}

function getGuestLiveStats(inst) {
  if (os.platform() !== 'linux') return null;
  const name = safeName(inst.hostname);
  const backend = getRuntimeBackend(inst);
  if (backend === 'incus') {
    try {
      const raw = execFileSync('incus', ['list', name, '--format=json'], { encoding: 'utf8', timeout: 4000 });
      const arr = JSON.parse(raw);
      const st = arr?.[0]?.state;
      if (!st) return null;
      const memUsed = Number(st.memory?.usage || 0);
      const memTotal = Math.max(1, Number(inst.ram_mb || 1024) * 1048576);
      const ramPct = Math.min(100, Math.round((memUsed / memTotal) * 1000) / 10);
      const net = st.network?.eth0 || {};
      const addrs = net.addresses || [];
      const v4 = addrs.find((a) => a.family === 'inet' && a.scope === 'global');
      const counters = net.counters || {};
      return {
        status: String(st.status || '').toLowerCase() === 'running' ? 'running' : 'stopped',
        ram_pct: ramPct,
        net_in_mbps: Math.round(((counters.bytes_received || 0) / 1048576) * 10) / 10,
        net_out_mbps: Math.round(((counters.bytes_sent || 0) / 1048576) * 10) / 10,
        cpu_pct: st.cpu?.usage ? Math.min(100, Math.round((st.cpu.usage / 1e11) * 10) / 10) : 0,
        primary_ipv4: v4?.address || inst.primary_ipv4,
      };
    } catch { return null; }
  }
  return null;
}

function listGuestFiles(inst, targetPath = '/root') {
  const safePath = String(targetPath || '/root').replace(/'/g, "'\\''");
  const res = execInInstance(inst, `ls -la --time-style=long-iso '${safePath}' 2>&1`);
  if (!res.ok) return res;
  const entries = [];
  for (const line of String(res.output || '').split('\n')) {
    if (!line || line.startsWith('total ')) continue;
    const m = line.match(/^([dlrwxst-]+)\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(.+)$/);
    if (!m) continue;
    const name = m[4].trim();
    if (name === '.' || name === '..') continue;
    entries.push({
      perms: m[1],
      isDir: m[1].startsWith('d'),
      size: Number(m[2]),
      modified: m[3],
      name,
      path: `${safePath.replace(/\/$/, '')}/${name}`.replace(/^\/\//, '/'),
    });
  }
  return { ok: true, path: targetPath, entries };
}

function readGuestFile(inst, filePath) {
  const safePath = String(filePath || '').replace(/'/g, "'\\''");
  if (!safePath) return { ok: false, error: 'File path is required.' };
  const res = execInInstance(inst, `cat '${safePath}' 2>&1`);
  if (!res.ok) return { ok: false, error: res.output };
  return { ok: true, path: filePath, content: res.output };
}

function writeGuestFile(inst, filePath, content) {
  const safePath = String(filePath || '').replace(/'/g, "'\\''");
  if (!safePath) return { ok: false, error: 'File path is required.' };
  const b64 = Buffer.from(String(content ?? ''), 'utf8').toString('base64');
  const res = execInInstance(inst, `printf '%s' '${b64}' | base64 -d > '${safePath}'`);
  if (!res.ok) return { ok: false, error: res.output };
  return { ok: true, path: filePath };
}

function deleteGuestFile(inst, filePath) {
  const safePath = String(filePath || '').replace(/'/g, "'\\''");
  if (!safePath || safePath === '/' || safePath === '/root') return { ok: false, error: 'Protected path cannot be deleted.' };
  const res = execInInstance(inst, `rm -rf '${safePath}'`);
  if (!res.ok) return { ok: false, error: res.output };
  return { ok: true };
}

module.exports = {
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
};
