#!/usr/bin/env bash
set -euo pipefail

# One-line GitHub installer for VPanel Cloud
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/<YOUR_USER>/<YOUR_REPO>/main/install.sh | sudo bash

REPO_URL="${VPANEL_REPO_URL:-https://github.com/YOUR_USER/vpanel.git}"
INSTALL_DIR="${VPANEL_INSTALL_DIR:-/opt/vpanel}"

echo "========================================================"
echo "  VPanel Cloud — Public One-Line Installer"
echo "========================================================"

if [[ $EUID -ne 0 ]]; then
  echo "[ERROR] Run as root: sudo bash install.sh"
  exit 1
fi

apt-get update -y
apt-get install -y git curl ca-certificates || true

if [[ -d "$INSTALL_DIR/.git" ]]; then
  echo "[UPDATE] Updating existing installation in $INSTALL_DIR..."
  git -C "$INSTALL_DIR" pull --ff-only
else
  echo "[CLONE] Cloning $REPO_URL -> $INSTALL_DIR..."
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
fi

chmod +x "$INSTALL_DIR/scripts/install-vpanel.sh" "$INSTALL_DIR/scripts/connect-node.sh"
exec bash "$INSTALL_DIR/scripts/install-vpanel.sh"
