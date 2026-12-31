'use strict';

const { execFileSync, execSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');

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

  // CORE RULE:
  // - If LXC IS supported -> use LXC (do NOT install Incus)
  // - If LXC is NOT supported -> use Incus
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
    kvm: {
      supported: kvmOk,
      qemu: qemuInstalled,
    },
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
    return { executed: false, mode: 'simulated', output: `Dry-run command queued: ${cmdObj.cmd}` };
  }
  try {
    const out = execSync(cmdObj.cmd, { encoding: 'utf8', timeout: 120000 });
    return { executed: true, mode: 'live', output: out.slice(0, 1200) };
  } catch (err) {
    return { executed: false, mode: 'error', output: err.message };
  }
}

module.exports = { detectHostCapabilities, buildCreateCommand, maybeExecuteRealCommand };
