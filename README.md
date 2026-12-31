# VPanel (KlyroCloud Edition)

A unified, zero-dependency Node.js (`node:http` + `node:sqlite`) VPS & IPv4 Control Panel styled after the **KlyroCloud** recording (`Screen_Recording_20261231_104707_Chrome-2.mp4`), combining features from:
- **`meowwww.txt` (Vizion Panel V4)**: KVM / LXC / Incus node orchestration, `UNL` CPU policy, SSH/SSHX bridge commands, provisioning workflow.
- **`ipv4-dashboard` (Atyro Cloud)**: Upstream routing providers (`routed_32`, `proxy_arp`, `bgp_anycast`, `nat_1to1`), dual Layer-3 WireGuard UDP + TCP/TLS 1.3 (port 443) transport, single-use SHA-256 enrollment token issuance, `inet atyro_isolation` firewall view.
- **`unified-vps-ip-panel`**: Admin / Client view switcher, backups (AES-256-GCM control-plane archives), API keys, audit logs, and live panel settings.

## Quick Start

Requires **Node.js 22.5+ / 24+** (uses built-in `node:sqlite`, zero `npm install` needed).

```bash
cd /Users/pratishtha/.gemini/antigravity/scratch/vpanel
node server.js
```

Open **http://127.0.0.1:3080**

## Demo Accounts

- **Admin**: `admin@vpanel.local` / `admin123`
- **Staff**: `jazz@vpanel.local` / `staff123`
- **Client**: `notyetgaming1982@gmail.com` / `client123`

## Included Pages
- `/` — Dark hero landing page with floating Fleet Overview preview, KVM/LXC feature bento cards, and interactive pricing table (Monthly / Quarterly / Semi-annual / Annual).
- `/login` & `/register` — Split-screen auth with live `PROVISION.LOG` panel.
- `/overview` — MRR hero card, KPI grid, Cash Collected bar chart, Fleet Composition donut chart, Hypervisor Nodes card, Latest Orders, failed order retry banner.
- `/instances` & `/instances/:id` — Full fleet table & 7-tab detail view (Overview, interactive Console, Access, Firewall, Snapshots, Backups, Manage/Resize/Danger Zone).
- `/nodes` — Hypervisor nodes, capacity totals, KVM/LXC/Incus badges, maintenance toggle, Connect Node modal.
- `/ipv4` — IPv4 pools, Atyro Cloud routing providers, single-use enrollment token generator, Assign/Reserve/Release table.
- `/templates` — OS templates & ISO library with live enable/disable toggles.
- `/plans` — KVM & LXC hosting plans with Create Plan modal.
- `/clients` — Clients & Team RBAC table, status toggles, New Account modal.
- `/billing` — Orders (with retry fulfillment) and Invoices.
- `/backups` — Control-plane AES-256-GCM & instance vzdump backups.
- `/api-keys` — Create/revoke `vp_live_*` bearer keys.
- `/activity` — Full audit log.
- `/settings` — Brand, currency, tax, maintenance banner, and live dark custom-build pricing calculator.
