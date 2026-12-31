#!/usr/bin/env bash
set -euo pipefail

# VPanel Cloud Remote Node Auto-Connector
# Usage:
#   curl -fsSL http://<PANEL>/scripts/connect-node.sh | sudo bash -s -- --panel http://<PANEL> --token vp_node_xxx --name node-eu1 --region EU

PANEL_URL=""
TOKEN=""
NODE_NAME="$(hostname -s)"
REGION="EU"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --panel) PANEL_URL="$2"; shift 2 ;;
    --token) TOKEN="$2"; shift 2 ;;
    --name) NODE_NAME="$2"; shift 2 ;;
    --region) REGION="$2"; shift 2 ;;
    *) shift ;;
  esac
done

if [[ -z "$PANEL_URL" || -z "$TOKEN" ]]; then
  echo "[ERROR] --panel and --token are required."
  exit 1
fi

# Detect LXC first; if NOT supported, install Incus
ENGINE_LXC=0
ENGINE_INCUS=0
ENGINE_LABEL="Incus"

if [[ -d /sys/fs/cgroup ]] && [[ -e /proc/self/ns/pid ]]; then
  if command -v lxc-create >/dev/null 2>&1 || apt-get install -y lxc lxc-utils lxc-templates >/dev/null 2>&1; then
    if command -v lxc-checkconfig >/dev/null 2>&1 && ! lxc-checkconfig 2>/dev/null | grep -qi "missing"; then
      ENGINE_LXC=1
      ENGINE_LABEL="Native LXC"
      echo "[OK] LXC supported — Incus will NOT be installed."
    fi
  fi
fi

if [[ "$ENGINE_LXC" -eq 0 ]]; then
  echo "[WARN] LXC not supported — installing Incus..."
  apt-get update -y >/dev/null 2>&1 || true
  if ! command -v incus >/dev/null 2>&1; then
    apt-get install -y incus || true
  fi
  incus admin init --auto || true
  ENGINE_INCUS=1
  ENGINE_LABEL="Incus"
fi

ENGINE_KVM=0
[[ -e /dev/kvm ]] && ENGINE_KVM=1

VCPU=$(nproc || echo 2)
RAM_GB=$(awk '/MemTotal/ {printf "%.0f", $2/1024/1024}' /proc/meminfo || echo 4)
DISK_GB=$(df -BG / | awk 'NR==2 {gsub(/G/,"",$2); print $2}' || echo 40)
HOST_IP=$(hostname -I | awk '{print $1}' || echo "127.0.0.1")

curl -fsSL -X POST "${PANEL_URL}/api/v1/nodes/enroll" \
  -H "Content-Type: application/json" \
  -d "{\"token\":\"${TOKEN}\",\"name\":\"${NODE_NAME}\",\"region\":\"${REGION}\",\"host\":\"${HOST_IP}\",\"engine_kvm\":${ENGINE_KVM},\"engine_lxc\":${ENGINE_LXC},\"engine_incus\":${ENGINE_INCUS},\"engine_label\":\"${ENGINE_LABEL}\",\"vcpu_total\":${VCPU},\"ram_total_gb\":${RAM_GB},\"disk_total_gb\":${DISK_GB}}"

echo ""
echo "[OK] Node '${NODE_NAME}' connected to ${PANEL_URL} (${ENGINE_LABEL})."
