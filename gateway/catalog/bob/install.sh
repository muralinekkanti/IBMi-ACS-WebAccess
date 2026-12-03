#!/usr/bin/env bash
# Curated Blueprint: IBM Bob Web IDE (per-user code-server on ports 8500+)
set -e

UPGRADE_SW="${UPGRADE_SW:-false}"

echo "==> [1/3] Checking code-server runtime (UPGRADE_SW=${UPGRADE_SW})..."
if [ ! -x /usr/local/bin/code-server ]; then
  echo "ERROR: Install VS Code (code-server) blueprint first."
  exit 1
fi

echo "==> [2/3] Ensuring IBM Bob extensions in /opt/ibm-bob-ide/extensions..."
mkdir -p /opt/ibm-bob-ide/extensions
if [ "$UPGRADE_SW" = "true" ] || [ ! -d /opt/ibm-bob-ide/extensions/bob-code ]; then
  npm install -g @ibm/bob@latest || true
  python3 -c "
import urllib.request, urllib.parse, os
data = urllib.parse.urlencode({'platform':'linux','version':'1.126.0+bob2.3.0','architecture':'x64','packageType':'rpm'}).encode()
req = urllib.request.Request('https://bob.ibm.com/api/download/bobide', data=data, method='POST')
with urllib.request.urlopen(req, timeout=30) as resp:
    with open('/tmp/ibm-bob.rpm', 'wb') as f:
        f.write(resp.read())
os.system('cd /tmp && rpm2cpio /tmp/ibm-bob.rpm | cpio -idmv \"./usr/share/bobide/resources/app/extensions/bob-code*\"')
os.system('cp -r /tmp/usr/share/bobide/resources/app/extensions/bob-code /opt/ibm-bob-ide/extensions/ && rm -rf /tmp/ibm-bob.rpm /tmp/usr')
"
fi
chmod -R 755 /opt/ibm-bob-ide/extensions

echo "==> [3/3] Creating user-bob.sh & user-bob@.service..."
cat << 'EOF' > /usr/local/bin/user-bob.sh
#!/bin/bash
set -e
USER_NAME="${1:-$USER}"
UID_NUM=$(id -u "$USER_NAME")
OFFSET=$((UID_NUM - 1000))
PORT=$((8500 + OFFSET))

HOME_DIR="/home/$USER_NAME"
EXT_DIR="$HOME_DIR/.local/share/code-server-bob/extensions"
mkdir -p "$HOME_DIR/workspace" "$HOME_DIR/.local/share/code-server-bob/User" "$EXT_DIR"
cp -rn /opt/ibm-bob-ide/extensions/* "$EXT_DIR/" 2>/dev/null || true

if [ ! -f "$HOME_DIR/.local/share/code-server-bob/User/settings.json" ]; then
  cat << SETTINGS_EOF > "$HOME_DIR/.local/share/code-server-bob/User/settings.json"
{
  "workbench.colorTheme": "Bob Theme",
  "security.workspace.trust.enabled": false
}
SETTINGS_EOF
fi

chown -R "$USER_NAME:$USER_NAME" "$HOME_DIR/workspace" "$HOME_DIR/.local" 2>/dev/null || true

export HOME="$HOME_DIR"
cd "$HOME_DIR/workspace"
exec /usr/local/bin/code-server \
  --bind-addr 127.0.0.1:"$PORT" \
  --auth none \
  --extensions-dir "$EXT_DIR" \
  --user-data-dir "$HOME_DIR/.local/share/code-server-bob" \
  "$HOME_DIR/workspace"
EOF
chmod +x /usr/local/bin/user-bob.sh

cat << 'EOF' > /etc/systemd/system/user-bob@.service
[Unit]
Description=IBM Bob Web IDE Sandbox for %i
After=network.target

[Service]
Type=simple
User=%i
Group=%i
WorkingDirectory=/home/%i
ExecStart=/usr/local/bin/user-bob.sh %i
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
if [ "$UPGRADE_SW" = "true" ]; then
  systemctl restart 'user-bob@*' 2>/dev/null || true
fi
echo "==> IBM Bob Web IDE blueprint ready!"
