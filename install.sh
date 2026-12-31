#!/usr/bin/env bash
set -euo pipefail

# VPanel Cloud — Public Interactive Installer
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/Sarthak345662/vps-panel-upgrade-version/main/install.sh | sudo bash
#   curl -fsSL https://raw.githubusercontent.com/Sarthak345662/vps-panel-upgrade-version/main/install.sh | sudo bash -s -- --install

REPO_URL="${VPANEL_REPO_URL:-https://github.com/Sarthak345662/vps-panel-upgrade-version.git}"
TARBALL_URL="https://codeload.github.com/Sarthak345662/vps-panel-upgrade-version/tar.gz/refs/heads/main"
INSTALL_DIR="${VPANEL_INSTALL_DIR:-/opt/vpanel}"

# Colors
C_RESET="\033[0m"
C_BOLD="\033[1m"
C_ORANGE="\033[38;5;208m"
C_GREEN="\033[38;5;48m"
C_RED="\033[38;5;203m"
C_CYAN="\033[38;5;45m"
C_DIM="\033[2m"

banner() {
  clear 2>/dev/null || true
  echo -e "${C_ORANGE}${C_BOLD}"
  echo "  ╔══════════════════════════════════════════════════════╗"
  echo "  ║                                                      ║"
  echo "  ║     ██╗   ██╗██████╗  █████╗ ███╗   ██╗███████╗██╗   ║"
  echo "  ║     ██║   ██║██╔══██╗██╔══██╗████╗  ██║██╔════╝██║   ║"
  echo "  ║     ██║   ██║██████╔╝███████║██╔██╗ ██║█████╗  ██║   ║"
  echo "  ║     ╚██╗ ██╔╝██╔═══╝ ██╔══██║██║╚██╗██║██╔══╝  ██║   ║"
  echo "  ║      ╚████╔╝ ██║     ██║  ██║██║ ╚████║███████╗███████╗"
  echo "  ║       ╚═══╝  ╚═╝     ╚═╝  ╚═╝╚═╝  ╚═══╝╚══════╝╚══════╝"
  echo "  ║              CLOUD CONTROL PANEL v6.0                ║"
  echo "  ╚══════════════════════════════════════════════════════╝"
  echo -e "${C_RESET}"
}

need_root() {
  if [[ $EUID -ne 0 ]]; then
    echo -e "${C_RED}[ERROR] Please run as root: sudo bash install.sh${C_RESET}"
    exit 1
  fi
}

ensure_deps() {
  echo -e "${C_CYAN}[INFO] Ensuring dependencies (git, curl, tar, ca-certificates)...${C_RESET}"
  apt-get update -y >/dev/null 2>&1 || true
  apt-get install -y git curl tar ca-certificates >/dev/null 2>&1 || true
}

fetch_source() {
  local mode="${1:-install}"
  if [[ "$mode" == "reinstall" && -d "$INSTALL_DIR" ]]; then
    echo -e "${C_ORANGE}[REINSTALL] Stopping service and backing up database...${C_RESET}"
    systemctl stop vpanel.service 2>/dev/null || true
    rm -rf /tmp/vpanel_data_bak
    [[ -d "$INSTALL_DIR/data" ]] && cp -r "$INSTALL_DIR/data" /tmp/vpanel_data_bak
    rm -rf "$INSTALL_DIR"
  fi

  if [[ -d "$INSTALL_DIR/.git" && "$mode" == "update" ]]; then
    echo -e "${C_CYAN}[UPDATE] Updating remote URL & pulling latest code...${C_RESET}"
    git -C "$INSTALL_DIR" remote set-url origin "$REPO_URL"
    GIT_TERMINAL_PROMPT=0 git -C "$INSTALL_DIR" fetch --depth 1 origin main && \
      git -C "$INSTALL_DIR" reset --hard origin/main || {
      echo -e "${C_ORANGE}[WARN] Git pull failed, downloading tarball snapshot...${C_RESET}"
      local tmp="$(mktemp -d)"
      curl -fsSL "$TARBALL_URL" | tar -xz -C "$tmp" --strip-components=1
      cp -rf "$tmp"/. "$INSTALL_DIR"/
      rm -rf "$tmp"
    }
  else
    echo -e "${C_CYAN}[DOWNLOAD] Fetching VPanel Cloud from GitHub...${C_RESET}"
    rm -rf "$INSTALL_DIR"
    mkdir -p "$INSTALL_DIR"
    if ! GIT_TERMINAL_PROMPT=0 git clone --depth 1 "$REPO_URL" "$INSTALL_DIR" 2>/dev/null; then
      echo -e "${C_ORANGE}[INFO] Falling back to direct archive download...${C_RESET}"
      curl -fsSL "$TARBALL_URL" | tar -xz -C "$INSTALL_DIR" --strip-components=1
    fi
  fi

  if [[ -d /tmp/vpanel_data_bak ]]; then
    mkdir -p "$INSTALL_DIR/data"
    cp -rn /tmp/vpanel_data_bak/. "$INSTALL_DIR/data/" || true
    rm -rf /tmp/vpanel_data_bak
  fi

  chmod +x "$INSTALL_DIR/scripts/install-vpanel.sh" "$INSTALL_DIR/scripts/connect-node.sh" 2>/dev/null || true
}

do_install() {
  need_root
  ensure_deps
  fetch_source "install"
  bash "$INSTALL_DIR/scripts/install-vpanel.sh"
}

do_update() {
  need_root
  ensure_deps
  fetch_source "update"
  systemctl restart vpanel.service 2>/dev/null || bash "$INSTALL_DIR/scripts/install-vpanel.sh"
  PUBLIC_IP="$(curl -fsSL --max-time 4 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}' || echo "127.0.0.1")"
  P_PORT="3000"
  [[ -f /etc/vpanel-admin.env ]] && source /etc/vpanel-admin.env && P_PORT="${PORT:-3000}"
  echo ""
  echo -e "${C_GREEN}${C_BOLD}  ✓ VPanel Cloud updated and LIVE!${C_RESET}"
  echo -e "${C_DIM}  ────────────────────────────────────────────────${C_RESET}"
  printf "  ${C_BOLD}%-12s${C_RESET} ${C_CYAN}http://%s:%s${C_RESET}\n" "Panel URL:" "$PUBLIC_IP" "$P_PORT"
  [[ -n "${VPANEL_ADMIN_USER:-}" ]] && printf "  ${C_BOLD}%-12s${C_RESET} %s\n" "Username:" "$VPANEL_ADMIN_USER"
  [[ -n "${VPANEL_ADMIN_EMAIL:-}" ]] && printf "  ${C_BOLD}%-12s${C_RESET} %s\n" "Email:" "$VPANEL_ADMIN_EMAIL"
  echo -e "${C_DIM}  ────────────────────────────────────────────────${C_RESET}"
  echo ""
}

do_reinstall() {
  need_root
  ensure_deps
  fetch_source "reinstall"
  bash "$INSTALL_DIR/scripts/install-vpanel.sh"
  echo -e "${C_GREEN}[OK] VPanel Cloud reinstalled cleanly!${C_RESET}"
}

do_status() {
  systemctl status vpanel.service --no-pager || true
  echo ""
  echo -e "${C_DIM}Last 15 log lines:${C_RESET}"
  journalctl -u vpanel.service -n 15 --no-pager 2>/dev/null || true
}

do_uninstall() {
  need_root
  systemctl disable --now vpanel.service 2>/dev/null || true
  rm -f /etc/systemd/system/vpanel.service
  systemctl daemon-reload
  rm -rf "$INSTALL_DIR"
  echo -e "${C_GREEN}[OK] VPanel Cloud uninstalled.${C_RESET}"
}

case "${1:-}" in
  --install) do_install; exit 0 ;;
  --update) do_update; exit 0 ;;
  --reinstall) do_reinstall; exit 0 ;;
  --status) do_status; exit 0 ;;
  --uninstall) do_uninstall; exit 0 ;;
esac

banner
echo -e "  ${C_BOLD}Select an action:${C_RESET}"
echo -e "    ${C_ORANGE}1)${C_RESET} Install VPanel Cloud      ${C_DIM}(fresh setup + LXC/Incus auto)${C_RESET}"
echo -e "    ${C_CYAN}2)${C_RESET} Update VPanel Cloud       ${C_DIM}(pull latest from GitHub)${C_RESET}"
echo -e "    ${C_ORANGE}3)${C_RESET} Reinstall VPanel Cloud    ${C_DIM}(clean rebuild, keeps DB)${C_RESET}"
echo -e "    ${C_GREEN}4)${C_RESET} Service Status & Logs"
echo -e "    ${C_RED}5)${C_RESET} Uninstall VPanel Cloud"
echo -e "    ${C_DIM}0)${C_RESET} Exit"
echo ""
read -r -p "  Enter choice [1-5, 0]: " choice < /dev/tty || choice="1"

case "$choice" in
  1) do_install ;;
  2) do_update ;;
  3) do_reinstall ;;
  4) do_status ;;
  5) do_uninstall ;;
  0) echo "Bye!" ;;
  *) echo -e "${C_RED}Invalid option.${C_RESET}"; exit 1 ;;
esac
