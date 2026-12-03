#!/usr/bin/env bash
# Curated Blueprint: IBM Access Client Solutions (ACS) Desktop & 5250 Sandbox (Per-Role Aware)
set -e

UPGRADE_SW="${UPGRADE_SW:-false}"

echo "==> [1/3] Checking IBM ACS binary & VNC dependencies (UPGRADE_SW=${UPGRADE_SW})..."
# python3-websockify and EPEL novnc RPM (which transitively requires python3-websockify) are NOT needed.
# Static noVNC HTML/JS is fetched directly to /usr/share/novnc and bridged natively by Node.js (vncBridge.js).
if [ "$UPGRADE_SW" = "true" ]; then
  echo "    Upgrading TigerVNC, Openbox, and Java 17 packages..."
  dnf upgrade -y tigervnc-server openbox java-17-openjdk || true
elif ! command -v Xvnc >/dev/null 2>&1 || ! command -v openbox >/dev/null 2>&1 || ! command -v java >/dev/null 2>&1; then
  # dnf install -y novnc python3-websockify  # Disabled: replaced by native Node.js VNC bridge + static noVNC
  dnf install -y tigervnc-server openbox java-17-openjdk || true
fi
if [ "$UPGRADE_SW" = "true" ] || [ ! -f /usr/share/novnc/vnc.html ]; then
  NOVNC_TAG=$(curl -fsSL --max-time 8 https://api.github.com/repos/novnc/noVNC/releases/latest 2>/dev/null | node -e 'try{const d=JSON.parse(require("fs").readFileSync(0,"utf8")); if(d.tag_name) process.stdout.write(d.tag_name);}catch(_){}' || true)
  NOVNC_TAG="${NOVNC_TAG:-v1.5.0}"
  echo "    Installing static noVNC (${NOVNC_TAG}) into /usr/share/novnc..."
  TMP_NOVNC=$(mktemp -d)
  if curl -fsSL "https://github.com/novnc/noVNC/archive/refs/tags/${NOVNC_TAG}.tar.gz" | tar -xz --strip-components=1 -C "$TMP_NOVNC"; then
    mkdir -p /usr/share/novnc
    rm -rf /usr/share/novnc/*
    cp -a "$TMP_NOVNC"/. /usr/share/novnc/
  fi
  rm -rf "$TMP_NOVNC"
fi

if [ ! -f /opt/ibm-acs/acsbundle.jar ]; then
  echo "ERROR: /opt/ibm-acs/acsbundle.jar not found on disk. Place licensed IBM ACS bundle at /opt/ibm-acs/acsbundle.jar first."
  exit 1
fi

echo "==> [2/3] Clearing global IncludeComps override in AcsConfig.properties (enforced per-role instead)..."
if [ -f /opt/ibm-acs/AcsConfig.properties ]; then
  sed -i '/^com\.ibm\.iaccess\.IncludeComps=/d' /opt/ibm-acs/AcsConfig.properties
fi

echo "==> [3/3] Writing role-aware /usr/local/bin/user-acs.sh & user-acs@.service..."
cat << 'EOF' > /usr/local/bin/user-acs.sh
#!/bin/bash
USER_NAME="${1:-$USER}"
UID_NUM=$(id -u "$USER_NAME")
OFFSET=$((UID_NUM - 1000))
DISPLAY_NUM=$((10 + OFFSET))
VNC_PORT=$((5900 + DISPLAY_NUM))
# WS_PORT=$((6100 + OFFSET))  # Legacy python3-websockify port (no longer used)

HOME_DIR="/home/$USER_NAME"
mkdir -p "$HOME_DIR/.acscfg" "$HOME_DIR/IBM/AccessClientSolutions"
chown -R "$USER_NAME:$USER_NAME" "$HOME_DIR/.acscfg" "$HOME_DIR/IBM" 2>/dev/null || true

export DISPLAY=":$DISPLAY_NUM"
export HOME="$HOME_DIR"
cd "$HOME_DIR"

rm -f "/tmp/.X${DISPLAY_NUM}-lock" "/tmp/.X11-unix/X${DISPLAY_NUM}" 2>/dev/null || true

# Resolve per-role ACS IncludeComps from /opt/ibmi-web-console/roles.json + Linux gw-* groups (pure Node.js)
USER_GROUPS=$(id -Gn "$USER_NAME" 2>/dev/null || echo "")
ACS_INCLUDE_COMPS=$(node -e '
const fs = require("fs");
const MODE_MAP = {
  full: null,
  emulator_only: ["CFG", "EMULATOR"],
  emulator_splf: ["CFG", "EMULATOR", "SPLF"],
  emulator_xfer: ["CFG", "EMULATOR", "DATAXFER"],
  emulator_splf_xfer: ["CFG", "EMULATOR", "SPLF", "DATAXFER"]
};
const groups = new Set((process.argv[1] || "").split(/\s+/).filter(Boolean));
const rolesPath = "/opt/ibmi-web-console/roles.json";
if (!fs.existsSync(rolesPath)) process.exit(0);
let roles;
try { roles = JSON.parse(fs.readFileSync(rolesPath, "utf8")); } catch (_) { process.exit(0); }
const matched = [...groups].map((g) => roles[g]).filter((r) => r && r.portal === "workspace");
if (matched.length === 0) process.exit(0);
const allowed = new Set();
for (const r of matched) {
  const comps = MODE_MAP[r.acsMode || "full"];
  if (!comps) process.exit(0);
  comps.forEach((c) => allowed.add(c));
}
if (allowed.size > 0) process.stdout.write([...allowed].sort().join(","));
' "$USER_GROUPS")

Xvnc ":$DISPLAY_NUM" -geometry 1440x900 -depth 24 -SecurityTypes None -localhost &
XVNC_PID=$!
sleep 2
openbox &
sleep 1

# Pre-register entitled IBM i LPARs from /opt/ibmi-web-console/lpars.json into ACS System Configurations
SEEDED_FILE="$HOME_DIR/.acscfg/.seeded_lpars"
touch "$SEEDED_FILE"
LPAR_HOSTS=$(node -e '
const fs = require("fs");
const groups = new Set((process.argv[1] || "").split(/\s+/).filter(Boolean));
const p = "/opt/ibmi-web-console/lpars.json";
if (!fs.existsSync(p)) process.exit(0);
try {
  const arr = JSON.parse(fs.readFileSync(p, "utf8"));
  if (!Array.isArray(arr)) process.exit(0);
  const hosts = arr
    .filter((l) => l && l.enabled !== false && (!l.allowedRoles || l.allowedRoles.length === 0 || l.allowedRoles.some((r) => groups.has(r))))
    .map((l) => l.host)
    .filter((h) => /^[a-zA-Z0-9._-]+$/.test(h || ""));
  process.stdout.write(hosts.join("\n"));
} catch (_) {}
' "$USER_GROUPS")
if [ -n "$LPAR_HOSTS" ]; then
  while IFS= read -r H; do
    [ -z "$H" ] && continue
    if ! grep -qxF "$H" "$SEEDED_FILE" 2>/dev/null; then
      java -Xmx256m -jar /opt/ibm-acs/acsbundle.jar /plugin=cfg /system="$H" >/dev/null 2>&1 || true
      echo "$H" >> "$SEEDED_FILE"
    fi
  done <<< "$LPAR_HOSTS"
fi

if [ -n "$ACS_INCLUDE_COMPS" ]; then
  echo "[user-acs] Launching restricted ACS for $USER_NAME on 127.0.0.1:$VNC_PORT: IncludeComps=$ACS_INCLUDE_COMPS"
  java -Xmx512m "-Dcom.ibm.iaccess.IncludeComps=${ACS_INCLUDE_COMPS}" -jar /opt/ibm-acs/acsbundle.jar &
else
  echo "[user-acs] Launching Full ACS for $USER_NAME on 127.0.0.1:$VNC_PORT"
  java -Xmx512m -jar /opt/ibm-acs/acsbundle.jar &
fi

# Legacy python3-websockify disabled — Node.js gateway bridges WebSockets directly to 127.0.0.1:$VNC_PORT
# exec /usr/bin/websockify --web=/usr/share/novnc "$WS_PORT" 127.0.0.1:"$VNC_PORT"
trap 'kill "$XVNC_PID" 2>/dev/null || true' TERM INT
wait "$XVNC_PID"
EOF
chmod +x /usr/local/bin/user-acs.sh

cat << 'EOF' > /etc/systemd/system/user-acs@.service
[Unit]
Description=IBM ACS Virtual Desktop Sandbox for %i
After=network.target

[Service]
Type=simple
User=%i
Group=%i
WorkingDirectory=/home/%i
ExecStart=/usr/local/bin/user-acs.sh %i
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

mkdir -p /etc/systemd/system/user-acs@.service.d
cat << 'EOF' > /etc/systemd/system/user-acs@.service.d/memory.conf
[Service]
MemoryHigh=800M
MemoryMax=1000M
EOF

systemctl daemon-reload
systemctl restart 'user-acs@*' 2>/dev/null || true
echo "==> IBM ACS role-aware blueprint configured!"
