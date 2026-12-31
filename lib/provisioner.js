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

function buildCreateCommand({ hostname, engine, osSlug, vcpu, ramMb, diskGb }, caps) {
  const resolvedEngine = engine === 'kvm' ? 'kvm' : caps.selected_container_engine;
  if (resolvedEngine === 'kvm') {
    if (caps.incus.installed || !caps.lxc.supported) {
      return {
        engine: 'incus-vm',
        cmd: `incus launch images:${osSlug || 'ubuntu/24.04'} ${hostname} --vm -c limits.cpu=${vcpu} -c limits.memory=${ramMb}MB -d root,size=${diskGb}GB`,
      };
    }
    return {
      engine: 'qemu-kvm',
      cmd: `qemu-system-x86_64 -name ${hostname} -enable-kvm -smp ${vcpu} -m ${ramMb} -hda /var/lib/vpanel/disks/${hostname}.qcow2`,
    };
  }
  if (resolvedEngine === 'lxc') {
    return {
      engine: 'lxc',
      cmd: `lxc-create -n ${hostname} -t download -- -d ubuntu -r noble -a amd64 && lxc-start -n ${hostname}`,
    };
  }
  return {
    engine: 'incus',
    cmd: `incus launch images:${osSlug || 'ubuntu/24.04'} ${hostname} -c limits.cpu=${vcpu} -c limits.memory=${ramMb}MB -d root,size=${diskGb}GB`,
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

function startRealSshx(inst) {
  return new Promise((resolve) => {
    if (os.platform() !== 'linux') {
      return resolve({ ok: false, error: 'Real SSHX requires a Linux VPS. Run VPanel on your VPS via install.sh.' });
    }
    const ensureBin = () => {
      if (hasCmd('sshx')) return true;
      try {
        execSync('curl -sSf https://sshx.io/get | sh', { encoding: 'utf8', timeout: 60000 });
        return hasCmd('sshx');
      } catch {
        return false;
      }
    };
    if (!ensureBin()) {
      return resolve({ ok: false, error: 'Failed to install sshx binary on host. Install manually with: curl -sSf https://sshx.io/get | sh' });
    }

    const child = spawn('sshx', ['--quiet'], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    let settled = false;
    const finish = (res) => { if (!settled) { settled = true; clearTimeout(timer); resolve(res); } };

    const checkUrl = (chunk) => {
      buf += chunk.toString('utf8');
      const m = buf.match(/https:\/\/sshx\.io\/s\/[A-Za-z0-9_-]+#[A-Za-z0-9_-]+/);
      if (m) {
        child.unref();
        finish({ ok: true, sshx_url: m[0], pid: child.pid, command: `sshx session active (PID ${child.pid})` });
      }
    };
    child.stdout.on('data', checkUrl);
    child.stderr.on('data', checkUrl);
    child.on('error', (err) => finish({ ok: false, error: `sshx error: ${err.message}` }));
    child.on('exit', (code) => {
      if (!settled) finish({ ok: false, error: `sshx exited early (code ${code}): ${buf.slice(0, 240)}` });
    });
    const timer = setTimeout(() => {
      finish({ ok: false, error: `Timed out waiting for live sshx.io session URL. Output: ${buf.slice(0, 240)}` });
    }, 15000);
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
    const targetIp = inst.primary_ipv4 && /^10\.|^192\.168\.|^172\./.test(inst.primary_ipv4) ? inst.primary_ipv4 : '127.0.0.1';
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
      if (!settled) finish({ ok: false, error: `Pinggy exited (code ${code}): ${buf.slice(0, 240)}` });
    });
    const timer = setTimeout(() => {
      finish({ ok: false, error: `Timed out waiting for Pinggy tunnel URL. Output: ${buf.slice(0, 240)}` });
    }, 15000);
  });
}

function setupGuestCredentials(inst) {
  if (os.platform() !== 'linux' || process.env.VPANEL_REAL_PROVISION !== 'true') {
    return { ok: false, output: 'Non-Linux dev host' };
  }
  const user = safeName(inst.root_user || 'root') || 'root';
  const pass = String(inst.root_password || '').replace(/'/g, "'\\''");
  const script = [
    'mkdir -p /run/sshd',
    user !== 'root' ? `(id -u ${user} >/dev/null 2>&1 || useradd -m -s /bin/bash ${user}) && (usermod -aG sudo ${user} 2>/dev/null || usermod -aG wheel ${user} 2>/dev/null || true)` : 'true',
    `echo '${user}:${pass}' | chpasswd`,
    'if [ -f /etc/ssh/sshd_config ]; then sed -i "s/^#*PasswordAuthentication.*/PasswordAuthentication yes/" /etc/ssh/sshd_config; sed -i "s/^#*PermitRootLogin.*/PermitRootLogin yes/" /etc/ssh/sshd_config; fi',
    'systemctl restart ssh 2>/dev/null || systemctl restart sshd 2>/dev/null || service ssh restart 2>/dev/null || true',
  ].join(' && ');
  return execInInstance(inst, script);
}

module.exports = {
  detectHostCapabilities,
  buildCreateCommand,
  maybeExecuteRealCommand,
  execInInstance,
  controlInstance,
  setupGuestCredentials,
  startRealSshx,
  startRealPinggy,
};
