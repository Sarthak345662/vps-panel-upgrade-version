#!/usr/bin/env bash
set -euo pipefail

# VPanel Cloud VPS Installer
# Rule:
#   - If native LXC is supported on this VPS -> install/use LXC ONLY (do NOT install Incus)
#   - If native LXC is NOT supported on this VPS -> install & initialize Incus to create VPS

echo "========================================================"
echo "  VPanel Cloud — Smart VPS Engine Installer"
echo "========================================================"

if [[ $EUID -ne 0 ]]; then
  echo "[ERROR] Please run as root (sudo bash scripts/install-vpanel.sh)"
  exit 1
fi

apt-get update -y

# 1. Detect LXC support
LXC_SUPPORTED=0
if [[ -d /sys/fs/cgroup ]] && [[ -e /proc/self/ns/pid ]]; then
  apt-get install -y lxc lxc-utils lxc-templates bridge-utils curl ca-certificates || true
  if command -v lxc-checkconfig >/dev/null 2>&1; then
    if lxc-checkconfig 2>/dev/null | grep -qiE "Namespaces: enabled|Cgroup.*enabled"; then
      if ! lxc-checkconfig 2>/dev/null | grep -qi "missing"; then
        LXC_SUPPORTED=1
      fi
    fi
  fi
fi

if [[ "$LXC_SUPPORTED" -eq 1 ]]; then
  echo "[OK] Native LXC IS SUPPORTED on this VPS."
  echo "[SKIP] Incus will NOT be installed."
  echo "VPANEL_CONTAINER_ENGINE=lxc" > /etc/vpanel-engine.env
else
  echo "[WARN] Native LXC is NOT supported on this VPS."
  echo "[INSTALL] Installing Incus to create and manage VPS instances..."
  apt-get install -y curl gpg || true
  if ! command -v incus >/dev/null 2>&1; then
    apt-get install -y incus || {
      curl -fsSL https://pkgs.zabbly.com/key.asc -o /etc/apt/keyrings/zabbly.asc
      echo "deb [signed-by=/etc/apt/keyrings/zabbly.asc] https://pkgs.zabbly.com/incus/stable $(. /etc/os-release && echo ${VERSION_CODENAME}) main" > /etc/apt/sources.list.d/zabbly-incus-stable.list
      apt-get update -y
      apt-get install -y incus
    }
  fi
  incus admin init --auto || true
  echo "[OK] Incus installed and initialized."
  echo "VPANEL_CONTAINER_ENGINE=incus" > /etc/vpanel-engine.env
fi

# 2. Check KVM hardware acceleration
if [[ -e /dev/kvm ]]; then
  echo "[OK] /dev/kvm detected — KVM acceleration available."
  apt-get install -y qemu-system-x86 libvirt-daemon-system || true
else
  echo "[INFO] /dev/kvm not found — container backend will handle VPS creation."
fi

# 3. Install Node.js 22+ if needed
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

# 4. Generate admin password once if not already saved
CREDS_FILE="/etc/vpanel-admin.env"
if [[ ! -f "$CREDS_FILE" ]]; then
  ADMIN_PASS="$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 14 || echo "VPanel$(date +%s)")"
  cat >"$CREDS_FILE" <<EOF
VPANEL_ADMIN_USER=admin
VPANEL_ADMIN_EMAIL=admin@vpanel.local
VPANEL_ADMIN_PASSWORD=${ADMIN_PASS}
EOF
  chmod 600 "$CREDS_FILE"
fi
source "$CREDS_FILE"

# 5. Create systemd service
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cat >/etc/systemd/system/vpanel.service <<EOF
[Unit]
Description=VPanel Cloud Control Panel
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
EnvironmentFile=-/etc/vpanel-engine.env
EnvironmentFile=-/etc/vpanel-admin.env
Environment=HOST=0.0.0.0
Environment=PORT=3080
Environment=VPANEL_REAL_PROVISION=true
ExecStart=/usr/bin/node ${APP_DIR}/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now vpanel.service
sleep 2

PUBLIC_IP="$(curl -fsSL --max-time 4 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}' || echo "127.0.0.1")"
ENGINE_NAME="$(grep -oE '(lxc|incus)' /etc/vpanel-engine.env 2>/dev/null | head -n1 || echo "auto")"

echo ""
echo "  ╔══════════════════════════════════════════════════════╗"
echo "  ║       VPanel Cloud is LIVE and Running!              ║"
echo "  ╠══════════════════════════════════════════════════════╣"
echo "  ║  URL:      http://${PUBLIC_IP}:3080"
echo "  ║  Username: ${VPANEL_ADMIN_USER}"
echo "  ║  Email:    ${VPANEL_ADMIN_EMAIL}"
echo "  ║  Password: ${VPANEL_ADMIN_PASSWORD}"
echo "  ║  Engine:   ${ENGINE_NAME^^}"
echo "  ╚══════════════════════════════════════════════════════╝"
echo ""
