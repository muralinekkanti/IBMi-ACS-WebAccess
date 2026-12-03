#!/usr/bin/env bash
# Curated Blueprint: VS Code in Browser (code-server) for PowerVS Linux (ppc64le)
set -e

IBMI_HOST="${IBMI_HOST:-192.168.1.100}"
INSTALL_IBMI_EXTS="${INSTALL_IBMI_EXTS:-true}"
UPGRADE_SW="${UPGRADE_SW:-false}"

echo "==> [1/4] Ensuring ppc64le build dependencies (UPGRADE_SW=${UPGRADE_SW})..."
if [ "$UPGRADE_SW" = "true" ] || [ ! -x /usr/local/bin/code-server ]; then
  dnf install -y gcc gcc-c++ make cmake pkgconfig libsecret-devel python3 krb5-devel libX11-devel || true
  dnf --enablerepo=crb install -y libxkbfile-devel || true
fi

echo "==> [2/4] Ensuring code-server binary..."
if [ "$UPGRADE_SW" = "true" ] || [ ! -x /usr/local/bin/code-server ]; then
  npm install --global code-server@latest --ignore-scripts
  cd /usr/local/lib/node_modules/code-server
  sed -i 's/"koffi": "[^"]*"/"koffi": "npm:minimist@1.2.8"/' lib/vscode/package.json || true
  npm rebuild argon2 || true
  npm_config_user_agent="npm/11.0.0 node/v24.0.0 linux ppc64" sh ./postinstall.sh || true
  echo "    code-server installed/upgraded: $(/usr/local/bin/code-server --version | head -n 1)"
else
  echo "    code-server already installed: $(/usr/local/bin/code-server --version | head -n 1)"
fi

echo "==> [3/4] Seeding common IBM i extensions..."
mkdir -p /opt/vscode-common-extensions
EXT_FLAG=""
[ "$UPGRADE_SW" = "true" ] && EXT_FLAG="--force"
if [ "$INSTALL_IBMI_EXTS" = "true" ] || [ "$UPGRADE_SW" = "true" ]; then
  /usr/local/bin/code-server --extensions-dir /opt/vscode-common-extensions --install-extension halcyontechltd.code-for-ibmi $EXT_FLAG || true
  /usr/local/bin/code-server --extensions-dir /opt/vscode-common-extensions --install-extension ibm.vscode-ibmi-bob $EXT_FLAG || true
  /usr/local/bin/code-server --extensions-dir /opt/vscode-common-extensions --install-extension ibm.vscode-ibmi-testing $EXT_FLAG || true
  /usr/local/bin/code-server --extensions-dir /opt/vscode-common-extensions --install-extension halcyontechltd.vscode-db2i $EXT_FLAG || true
  /usr/local/bin/code-server --extensions-dir /opt/vscode-common-extensions --install-extension halcyontechltd.vscode-rpgle $EXT_FLAG || true
fi
chmod -R 755 /opt/vscode-common-extensions

echo "==> [4/4] Writing multi-tenant launcher & systemd template (user-vscode@.service)..."
cat << EOF > /usr/local/bin/user-vscode.sh
#!/bin/bash
set -e
USER_NAME="\${1:-\$USER}"
UID_NUM=\$(id -u "\$USER_NAME")
OFFSET=\$((UID_NUM - 1000))
PORT=\$((8400 + OFFSET))

HOME_DIR="/home/\$USER_NAME"
EXT_DIR="\$HOME_DIR/.local/share/code-server/extensions"
mkdir -p "\$HOME_DIR/workspace" "\$HOME_DIR/.local/share/code-server/User" "\$EXT_DIR"

if [ -d /opt/vscode-common-extensions ]; then
  cp -rn /opt/vscode-common-extensions/* "\$EXT_DIR/" 2>/dev/null || true
fi

# Merge all entitled IBM i LPARs from /opt/ibmi-web-console/lpars.json into VS Code settings.json
USER_GROUPS=\$(id -Gn "\$USER_NAME" 2>/dev/null || echo "")
node -e '
const fs = require("fs");
const settingsPath = process.argv[1];
const groups = new Set((process.argv[2] || "").split(/\\s+/).filter(Boolean));
const fallbackHost = process.argv[3];
const lparsPath = "/opt/ibmi-web-console/lpars.json";

let settings = {
  "workbench.colorTheme": "Default Dark Modern",
  "security.workspace.trust.enabled": false,
  "code-for-ibmi.connections": []
};
if (fs.existsSync(settingsPath)) {
  try { settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")); } catch (_) {}
}
if (!Array.isArray(settings["code-for-ibmi.connections"])) {
  settings["code-for-ibmi.connections"] = [];
}

let lpars = [];
if (fs.existsSync(lparsPath)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(lparsPath, "utf8"));
    if (Array.isArray(parsed)) {
      lpars = parsed.filter((l) => l && l.enabled !== false && (!l.allowedRoles || l.allowedRoles.length === 0 || l.allowedRoles.some((r) => groups.has(r))));
    }
  } catch (_) {}
}
if (lpars.length === 0 && fallbackHost) {
  lpars = [{ name: "ibm-test-1", host: fallbackHost, sshPort: 22 }];
}

const existingHosts = new Set(settings["code-for-ibmi.connections"].map((c) => c && c.host));
for (const l of lpars) {
  if (!existingHosts.has(l.host)) {
    settings["code-for-ibmi.connections"].push({
      name: l.name + " (" + l.host + ")",
      host: l.host,
      port: Number(l.sshPort) || 22,
      username: "IBMIUSER"
    });
    existingHosts.add(l.host);
  }
}
fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
' "\$HOME_DIR/.local/share/code-server/User/settings.json" "\$USER_GROUPS" "${IBMI_HOST}" 2>/dev/null || true

chown -R "\$USER_NAME:\$USER_NAME" "\$HOME_DIR/workspace" "\$HOME_DIR/.local" 2>/dev/null || true

export HOME="\$HOME_DIR"
cd "\$HOME_DIR/workspace"
exec /usr/local/bin/code-server \\
  --bind-addr 127.0.0.1:"\$PORT" \\
  --auth none \\
  --extensions-dir "\$EXT_DIR" \\
  --user-data-dir "\$HOME_DIR/.local/share/code-server" \\
  "\$HOME_DIR/workspace"
EOF
chmod +x /usr/local/bin/user-vscode.sh

cat << 'EOF' > /etc/systemd/system/user-vscode@.service
[Unit]
Description=VS Code Sandbox for %i
After=network.target

[Service]
Type=simple
User=%i
Group=%i
WorkingDirectory=/home/%i
ExecStart=/usr/local/bin/user-vscode.sh %i
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

mkdir -p /etc/systemd/system/user-vscode@.service.d
cat << 'EOF' > /etc/systemd/system/user-vscode@.service.d/memory.conf
[Service]
MemoryHigh=800M
MemoryMax=1000M
EOF

systemctl daemon-reload
if [ "$UPGRADE_SW" = "true" ]; then
  systemctl restart 'user-vscode@*' 2>/dev/null || true
fi
echo "==> VS Code blueprint ready!"
