#!/usr/bin/env bash
set -euo pipefail

# VPanel Cloud — Smart VPS Engine Installer
# Rule:
#   - If native LXC is supported -> install/use LXC ONLY (Incus NOT installed)
#   - If native LXC is NOT supported -> install & initialize Incus

C_RESET="\033[0m"
C_BOLD="\033[1m"
C_ORANGE="\033[38;5;208m"
C_GREEN="\033[38;5;48m"
C_RED="\033[38;5;203m"
C_CYAN="\033[38;5;45m"
C_DIM="\033[2m"

if [[ $EUID -ne 0 ]]; then
  echo -e "${C_RED}[ERROR] Please run as root (sudo bash scripts/install-vpanel.sh)${C_RESET}"
  exit 1
fi

echo ""
echo -e "${C_CYAN}${C_BOLD}  [1/5] Preparing system packages...${C_RESET}"
apt-get update -y >/dev/null 2>&1 || true

# 1. Detect LXC support
LXC_SUPPORTED=0
if [[ -d /sys/fs/cgroup ]] && [[ -e /proc/self/ns/pid ]]; then
  apt-get install -y lxc lxc-utils lxc-templates bridge-utils curl ca-certificates >/dev/null 2>&1 || true
  if command -v lxc-checkconfig >/dev/null 2>&1; then
    if lxc-checkconfig 2>/dev/null | grep -qiE "Namespaces: enabled|Cgroup.*enabled"; then
      if ! lxc-checkconfig 2>/dev/null | grep -qi "missing"; then
        LXC_SUPPORTED=1
      fi
    fi
  fi
fi

if [[ "$LXC_SUPPORTED" -eq 1 ]]; then
  echo -e "${C_GREEN}  [2/5] Native LXC supported — skipping Incus.${C_RESET}"
  echo "VPANEL_CONTAINER_ENGINE=lxc" > /etc/vpanel-engine.env
else
  echo -e "${C_ORANGE}  [2/5] LXC not supported — installing Incus...${C_RESET}"
  apt-get install -y curl gpg >/dev/null 2>&1 || true
  if ! command -v incus >/dev/null 2>&1; then
    apt-get install -y incus >/dev/null 2>&1 || {
      mkdir -p /etc/apt/keyrings
      curl -fsSL https://pkgs.zabbly.com/key.asc -o /etc/apt/keyrings/zabbly.asc
      echo "deb [signed-by=/etc/apt/keyrings/zabbly.asc] https://pkgs.zabbly.com/incus/stable $(. /etc/os-release && echo ${VERSION_CODENAME}) main" > /etc/apt/sources.list.d/zabbly-incus-stable.list
      apt-get update -y >/dev/null 2>&1
      apt-get install -y incus >/dev/null 2>&1
    }
  fi
  incus admin init --auto >/dev/null 2>&1 || true
  echo "VPANEL_CONTAINER_ENGINE=incus" > /etc/vpanel-engine.env
fi

# 2. Check KVM hardware acceleration
if [[ -e /dev/kvm ]]; then
  echo -e "${C_GREEN}  [3/5] /dev/kvm detected — KVM ready.${C_RESET}"
  apt-get install -y qemu-system-x86 libvirt-daemon-system >/dev/null 2>&1 || true
else
  echo -e "${C_DIM}  [3/5] /dev/kvm not found — using container engine.${C_RESET}"
fi

# 3. Require Node.js 22+ (needed for built-in node:sqlite!)
NODE_MAJOR=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p "parseInt(process.versions.node.split('.')[0], 10)" 2>/dev/null || echo 0)"
fi
if [[ "$NODE_MAJOR" -lt 22 ]]; then
  echo -e "${C_CYAN}  [4/5] Upgrading Node.js to v22 LTS (required for SQLite)...${C_RESET}"
  rm -f /etc/apt/sources.list.d/nodesource.list
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null 2>&1
  apt-get install -y nodejs >/dev/null 2>&1
  echo -e "${C_GREEN}        Node.js $(node -v) installed.${C_RESET}"
else
  echo -e "${C_GREEN}  [4/5] Node.js $(node -v) detected.${C_RESET}"
fi

# 4. Interactive Admin Credentials & Port setup (always ask if none OR offer reset)
CREDS_FILE="/etc/vpanel-admin.env"
DO_PROMPT=1
if [[ -f "$CREDS_FILE" ]]; then
  echo ""
  read -r -p "  Existing admin credentials found. Set new username/password/port? [Y/n]: " RESET_CREDS < /dev/tty || RESET_CREDS="Y"
  [[ "${RESET_CREDS:-Y}" =~ ^[Nn]$ ]] && DO_PROMPT=0
fi

if [[ "$DO_PROMPT" -eq 1 ]]; then
  echo ""
  echo -e "${C_ORANGE}${C_BOLD}  Admin Account Setup${C_RESET} ${C_DIM}(press Enter for defaults)${C_RESET}"
  read -r -p "    Username [admin]: " IN_USER < /dev/tty || IN_USER=""
  read -r -p "    Email    [admin@vpanel.local]: " IN_EMAIL < /dev/tty || IN_EMAIL=""
  read -r -p "    Password [auto-generate]: " IN_PASS < /dev/tty || IN_PASS=""
  read -r -p "    Port     [3000]: " IN_PORT < /dev/tty || IN_PORT=""

  VPANEL_ADMIN_USER="${IN_USER:-admin}"
  VPANEL_ADMIN_EMAIL="${IN_EMAIL:-admin@vpanel.local}"
  VPANEL_PORT="${IN_PORT:-3000}"
  if [[ -n "$IN_PASS" ]]; then
    VPANEL_ADMIN_PASSWORD="$IN_PASS"
  else
    VPANEL_ADMIN_PASSWORD="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 12)"
  fi

  cat >"$CREDS_FILE" <<EOF
VPANEL_ADMIN_USER=${VPANEL_ADMIN_USER}
VPANEL_ADMIN_EMAIL=${VPANEL_ADMIN_EMAIL}
VPANEL_ADMIN_PASSWORD=${VPANEL_ADMIN_PASSWORD}
PORT=${VPANEL_PORT}
EOF
  chmod 600 "$CREDS_FILE"

  # Force fresh admin row when credentials are reset
  APP_DIR_TMP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  rm -f "${APP_DIR_TMP}/data/vpanel.db" "${APP_DIR_TMP}/data/vpanel.db-wal" "${APP_DIR_TMP}/data/vpanel.db-shm"
fi
source "$CREDS_FILE"
VPANEL_PORT="${PORT:-3000}"

# 5. Open firewall port if ufw exists
if command -v ufw >/dev/null 2>&1; then
  ufw allow "${VPANEL_PORT}/tcp" >/dev/null 2>&1 || true
fi

# 6. Create & verify systemd service
echo -e "${C_CYAN}  [5/5] Starting VPanel Cloud on port ${VPANEL_PORT}...${C_RESET}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="$(command -v node)"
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
Environment=PORT=${VPANEL_PORT}
Environment=HOME=/root
Environment=VPANEL_REAL_PROVISION=true
ExecStart=${NODE_BIN} ${APP_DIR}/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now vpanel.service >/dev/null 2>&1
systemctl restart vpanel.service >/dev/null 2>&1
sleep 2

if ! systemctl is-active --quiet vpanel.service; then
  echo ""
  echo -e "${C_RED}${C_BOLD}  ✗ VPanel service failed to start! Recent logs:${C_RESET}"
  journalctl -u vpanel.service -n 20 --no-pager || true
  exit 1
fi

PUBLIC_IP="$(curl -fsSL --max-time 4 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}' || echo "127.0.0.1")"
ENGINE_NAME="$(grep -oE '(lxc|incus)' /etc/vpanel-engine.env 2>/dev/null | head -n1 || echo "auto")"

echo ""
echo -e "${C_GREEN}${C_BOLD}  ✓ VPanel Cloud is LIVE!${C_RESET}"
echo -e "${C_DIM}  ────────────────────────────────────────────────${C_RESET}"
printf "  ${C_BOLD}%-12s${C_RESET} ${C_CYAN}http://%s:%s${C_RESET}\n" "Panel URL:" "$PUBLIC_IP" "$VPANEL_PORT"
printf "  ${C_BOLD}%-12s${C_RESET} %s\n" "Username:" "$VPANEL_ADMIN_USER"
printf "  ${C_BOLD}%-12s${C_RESET} %s\n" "Email:" "$VPANEL_ADMIN_EMAIL"
printf "  ${C_BOLD}%-12s${C_RESET} ${C_ORANGE}%s${C_RESET}\n" "Password:" "$VPANEL_ADMIN_PASSWORD"
printf "  ${C_BOLD}%-12s${C_RESET} %s\n" "Engine:" "${ENGINE_NAME^^}"
echo -e "${C_DIM}  ────────────────────────────────────────────────${C_RESET}"
echo ""
