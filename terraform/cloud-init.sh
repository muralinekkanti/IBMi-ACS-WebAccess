#!/usr/bin/env bash
# ==============================================================================
# Cloud-Init for PowerVS Linux Web Gateway (IBM i Enterprise Multi-Tenant Portal)
# Target Architecture: Linux on Power (ppc64le) - CentOS Stream 9 / RHEL 9
# ==============================================================================
set -e

IBMI_IP="${ibmi_ip}"
INSTALL_ACS="${install_acs}"
INSTALL_VSCODE="${install_vscode}"
INSTALL_BROWSER="${install_browser}"
GATEWAY_ADMIN_USER="${gateway_admin_user}"
GATEWAY_ADMIN_PASSWORD="${gateway_admin_password}"

echo "==> [1/6] Configuring Swap (4 GB) & Checking Networking..."
ip route show
if [ ! -f /swapfile ]; then
  fallocate -l 4G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=4096 status=none
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile swap swap defaults 0 0' >> /etc/fstab
fi

echo "==> [2/6] Enabling EPEL/CRB & Installing Required Packages..."
# EPEL & CRB are required for openbox, xdotool, and libxkbfile-devel on CentOS Stream 9 / RHEL 9 (ppc64le)
dnf install -y epel-release dnf-plugins-core || true
dnf config-manager --set-enabled crb 2>/dev/null || true

# Node.js 24 runtime (required for modular gateway, native VNC bridge, and code-server)
dnf module reset nodejs -y || true
dnf module enable nodejs:24 -y || true

# Core runtime packages (python3 is kept for linuxAuth.js /etc/shadow crypt & rbacService.js user listing)
dnf install -y nodejs npm git firewalld openssl curl tar python3 || true

# Disabled / Not Required:
# dnf install -y container-tools     # Unused legacy Guacamole container dependency
# dnf install -y python3-websockify  # Replaced by native Node.js WebSocket-to-TCP VNC bridge (vncBridge.js)
# dnf install -y novnc               # EPEL novnc RPM transitively pulls in python3-websockify; static noVNC v1.5.0 is fetched below

# VNC desktop stack (required when IBM ACS or isolated Linux Browser is enabled)
if [ "$INSTALL_ACS" = "true" ] || [ "$INSTALL_BROWSER" = "true" ]; then
  dnf install -y tigervnc-server openbox || true
  if [ ! -f /usr/share/novnc/vnc.html ]; then
    mkdir -p /usr/share/novnc
    curl -fsSL https://github.com/novnc/noVNC/archive/refs/tags/v1.5.0.tar.gz \
      | tar -xz --strip-components=1 -C /usr/share/novnc
  fi
fi

# Java 17 runtime (required for IBM ACS desktop acsbundle.jar)
if [ "$INSTALL_ACS" = "true" ]; then
  dnf install -y java-17-openjdk || true
  mkdir -p /opt/ibm-acs
fi

# Isolated Firefox browser + window auto-maximizer (required only when INSTALL_BROWSER=true)
if [ "$INSTALL_BROWSER" = "true" ]; then
  dnf install -y firefox xdotool || true
fi

# Create Linux-native Gateway RBAC groups (gw-*)
# Workspace users are NOT pre-created — Microsoft Entra ID SSO JIT auto-provisions passwordless Linux sandboxes.
for grp in gw-admin gw-developer gw-business gw-support; do
  groupadd -f "$grp"
done

# Create the dedicated non-root Linux gateway admin & service account (from Terraform variables)
if ! id "$GATEWAY_ADMIN_USER" &>/dev/null; then
  useradd -m -s /bin/bash "$GATEWAY_ADMIN_USER"
fi
printf '%s:%s\n' "$GATEWAY_ADMIN_USER" "$GATEWAY_ADMIN_PASSWORD" | chpasswd
usermod -aG gw-admin "$GATEWAY_ADMIN_USER"

# Locked-down root-owned OS helper scripts for non-root gateway service account
mkdir -p /usr/local/libexec
cat << 'EOF' > /usr/local/libexec/ibmi-gw-auth
#!/usr/bin/env python3
import sys, pwd, spwd, crypt
if len(sys.argv) != 2:
    sys.exit(1)
user = sys.argv[1]
pwd_input = sys.stdin.read().rstrip('\r\n')
try:
    p = pwd.getpwnam(user)
    if p.pw_uid < 1000 or p.pw_uid >= 65534:
        sys.exit(1)
    if p.pw_shell in ['/sbin/nologin', '/bin/false', '/dev/null', '/usr/sbin/nologin']:
        sys.exit(1)
    sp = spwd.getspnam(user)
    if not sp.sp_pwd or sp.sp_pwd in ['*', '!'] or sp.sp_pwd.startswith('!'):
        sys.exit(1)
    if crypt.crypt(pwd_input, sp.sp_pwd) == sp.sp_pwd:
        sys.exit(0)
    sys.exit(1)
except Exception:
    sys.exit(1)
EOF
chmod 700 /usr/local/libexec/ibmi-gw-auth
chown root:root /usr/local/libexec/ibmi-gw-auth

cat << 'EOF' > /usr/local/libexec/ibmi-gw-list-users
#!/usr/bin/env python3
import pwd, spwd, json
users = []
for p in pwd.getpwall():
    if 1000 <= p.pw_uid < 65534 and p.pw_shell not in ['/sbin/nologin', '/bin/false', '/dev/null', '/usr/sbin/nologin']:
        locked = False
        try:
            sp = spwd.getspnam(p.pw_name)
            if not sp.sp_pwd or sp.sp_pwd in ['*', '!'] or sp.sp_pwd.startswith('!'):
                locked = True
        except Exception:
            pass
        users.append({
            'username': p.pw_name,
            'uid': p.pw_uid,
            'home': p.pw_dir,
            'shell': p.pw_shell,
            'locked': locked
        })
print(json.dumps(users))
EOF
chmod 700 /usr/local/libexec/ibmi-gw-list-users
chown root:root /usr/local/libexec/ibmi-gw-list-users

# Least-privilege sudoers policy for the non-root gateway service account (no blanket root access)
cat << SUDO_EOF > /etc/sudoers.d/ibmi-web-gateway
Defaults:$GATEWAY_ADMIN_USER !requiretty
$GATEWAY_ADMIN_USER ALL=(root) NOPASSWD: \
  /usr/local/libexec/ibmi-gw-auth *, \
  /usr/local/libexec/ibmi-gw-list-users, \
  /usr/sbin/groupadd -f gw-*, \
  /usr/sbin/groupdel gw-*, \
  /usr/sbin/useradd -m -s /bin/bash *, \
  /usr/sbin/usermod -aG gw-* *, \
  /usr/sbin/usermod -L *, \
  /usr/sbin/usermod -U *, \
  /usr/bin/gpasswd -d * gw-*, \
  /usr/sbin/chpasswd, \
  /usr/bin/systemctl start user-*, \
  /usr/bin/systemctl stop user-*, \
  /usr/bin/systemctl restart user-*, \
  /usr/bin/systemctl is-active --quiet user-*
$GATEWAY_ADMIN_USER ALL=(root) SETENV: NOPASSWD: \
  /bin/bash /opt/ibmi-web-console/catalog/acs/install.sh, \
  /bin/bash /opt/ibmi-web-console/catalog/vscode/install.sh, \
  /bin/bash /opt/ibmi-web-console/catalog/browser/install.sh, \
  /bin/bash /opt/ibmi-web-console/catalog/bob/install.sh
SUDO_EOF
chmod 440 /etc/sudoers.d/ibmi-web-gateway
visudo -cf /etc/sudoers.d/ibmi-web-gateway || true

echo "==> [3/6] Configuring Firewall for Web Gateway (Port 80/443/8080)..."
systemctl enable --now firewalld || true
firewall-cmd --permanent --add-port=8080/tcp || true
firewall-cmd --permanent --add-port=80/tcp || true
firewall-cmd --permanent --add-port=443/tcp || true
firewall-cmd --reload || true

echo "==> [4/6] Installing VS Code in Browser (code-server + Code for IBM i)..."
if [ "$INSTALL_VSCODE" = "true" ]; then
  # Native C/C++ build toolchain is ONLY required to compile code-server native modules (argon2/spdlog) on ppc64le
  dnf install -y gcc gcc-c++ make cmake pkgconfig libsecret-devel krb5-devel libX11-devel || true
  dnf --enablerepo=crb install -y libxkbfile-devel || true

  npm install --global code-server --ignore-scripts || true
  if [ -d /usr/local/lib/node_modules/code-server ]; then
    cd /usr/local/lib/node_modules/code-server
    sed -i 's/"koffi": "[^"]*"/"koffi": "npm:minimist@1.2.8"/' lib/vscode/package.json || true
    npm rebuild argon2 || true
    npm_config_user_agent="npm/11.0.0 node/v24.0.0 linux ppc64" sh ./postinstall.sh || true
  fi
  mkdir -p /opt/vscode-common-extensions
  /usr/local/bin/code-server --extensions-dir /opt/vscode-common-extensions --install-extension halcyontechltd.code-for-ibmi || true
  /usr/local/bin/code-server --extensions-dir /opt/vscode-common-extensions --install-extension ibm.vscode-ibmi-bob || true
  /usr/local/bin/code-server --extensions-dir /opt/vscode-common-extensions --install-extension ibm.vscode-ibmi-testing || true
  /usr/local/bin/code-server --extensions-dir /opt/vscode-common-extensions --install-extension halcyontechltd.vscode-db2i || true
  /usr/local/bin/code-server --extensions-dir /opt/vscode-common-extensions --install-extension halcyontechltd.vscode-rpgle || true
  chmod -R 755 /opt/vscode-common-extensions
fi

echo "==> [5/6] Writing Multi-Tenant Sandbox Launchers & Systemd Templates..."

# 1. Multi-Tenant VS Code Launcher
cat << 'EOF' > /usr/local/bin/user-vscode.sh
#!/bin/bash
set -e
USER_NAME="$${1:-$USER}"
UID_NUM=$(id -u "$USER_NAME")
OFFSET=$((UID_NUM - 1000))
PORT=$((8400 + OFFSET))

HOME_DIR="/home/$USER_NAME"
EXT_DIR="$HOME_DIR/.local/share/code-server/extensions"
mkdir -p "$HOME_DIR/workspace" "$HOME_DIR/.local/share/code-server/User" "$EXT_DIR"

# Seed pre-installed IBM i extensions into user directory
if [ -d /opt/vscode-common-extensions ]; then
  cp -rn /opt/vscode-common-extensions/* "$EXT_DIR/" 2>/dev/null || true
fi

# Merge all entitled IBM i LPARs from /opt/ibmi-web-console/lpars.json into VS Code settings.json
USER_GROUPS=$(id -Gn "$USER_NAME" 2>/dev/null || echo "")
node -e '
const fs = require("fs");
const settingsPath = process.argv[1];
const groups = new Set((process.argv[2] || "").split(/\s+/).filter(Boolean));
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
' "$HOME_DIR/.local/share/code-server/User/settings.json" "$USER_GROUPS" "${ibmi_ip}" 2>/dev/null || true

chown -R "$USER_NAME:$USER_NAME" "$HOME_DIR/workspace" "$HOME_DIR/.local" 2>/dev/null || true

export HOME="$HOME_DIR"
cd "$HOME_DIR/workspace"
exec /usr/local/bin/code-server \
  --bind-addr 127.0.0.1:"$PORT" \
  --auth none \
  --extensions-dir "$EXT_DIR" \
  --user-data-dir "$HOME_DIR/.local/share/code-server" \
  "$HOME_DIR/workspace"
EOF
chmod +x /usr/local/bin/user-vscode.sh

# 2. Multi-Tenant IBM ACS Launcher (Direct Xvnc TCP; bridged natively by Node.js gateway)
cat << 'EOF' > /usr/local/bin/user-acs.sh
#!/bin/bash
USER_NAME="$${1:-$USER}"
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

rm -f "/tmp/.X$${DISPLAY_NUM}-lock" "/tmp/.X11-unix/X$${DISPLAY_NUM}" 2>/dev/null || true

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
  java -Xmx512m "-Dcom.ibm.iaccess.IncludeComps=$${ACS_INCLUDE_COMPS}" -jar /opt/ibm-acs/acsbundle.jar &
else
  java -Xmx512m -jar /opt/ibm-acs/acsbundle.jar &
fi
# Legacy python3-websockify disabled — Node.js gateway bridges WebSockets directly to 127.0.0.1:$VNC_PORT
# exec /usr/bin/websockify --web=/usr/share/novnc "$WS_PORT" 127.0.0.1:"$VNC_PORT"
trap 'kill "$XVNC_PID" 2>/dev/null || true' TERM INT
wait "$XVNC_PID"
EOF
chmod +x /usr/local/bin/user-acs.sh

# 3. Multi-Tenant Linux Web Browser (Firefox) Launcher (Direct Xvnc TCP; bridged natively by Node.js gateway)
cat << 'EOF' > /usr/local/bin/user-browser.sh
#!/bin/bash
USER_NAME="$${1:-$USER}"
UID_NUM=$(id -u "$USER_NAME")
OFFSET=$((UID_NUM - 1000))
DISPLAY_NUM=$((20 + OFFSET))
VNC_PORT=$((5900 + DISPLAY_NUM))
# WS_PORT=$((6200 + OFFSET))  # Legacy python3-websockify port (no longer used)

HOME_DIR="/home/$USER_NAME"
mkdir -p "$HOME_DIR/.mozilla" "$HOME_DIR/.config/openbox"
chown -R "$USER_NAME:$USER_NAME" "$HOME_DIR/.mozilla" "$HOME_DIR/.config" 2>/dev/null || true

export DISPLAY=":$DISPLAY_NUM"
export HOME="$HOME_DIR"
cd "$HOME_DIR"

rm -f "/tmp/.X$${DISPLAY_NUM}-lock" "/tmp/.X11-unix/X$${DISPLAY_NUM}" 2>/dev/null || true

Xvnc ":$DISPLAY_NUM" -geometry 1440x900 -depth 24 -SecurityTypes None -localhost &
XVNC_PID=$!
sleep 2

openbox &
sleep 1

(
  while true; do
    firefox --no-remote https://www.google.com &
    PID=$!
    for i in {1..20}; do
      sleep 0.5
      WID=$(xdotool search --class firefox 2>/dev/null | head -n 1)
      if [ -n "$WID" ]; then
        xdotool windowactivate "$WID" windowmap "$WID" windowsize "$WID" 1440 900 windowmove "$WID" 0 0 2>/dev/null || true
        break
      fi
    done
    wait "$PID"
    sleep 1
  done
) &

# Legacy python3-websockify disabled — Node.js gateway bridges WebSockets directly to 127.0.0.1:$VNC_PORT
# exec /usr/bin/websockify --web=/usr/share/novnc "$WS_PORT" 127.0.0.1:"$VNC_PORT"
trap 'kill "$XVNC_PID" 2>/dev/null || true' TERM INT
wait "$XVNC_PID"
EOF
chmod +x /usr/local/bin/user-browser.sh

# 4. Multi-Tenant Parameterized Systemd Templates + MemoryMax Cgroup Drop-Ins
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

cat << 'EOF' > /etc/systemd/system/user-browser@.service
[Unit]
Description=Linux Web Browser Sandbox for %i
After=network.target

[Service]
Type=simple
User=%i
Group=%i
WorkingDirectory=/home/%i
ExecStart=/usr/local/bin/user-browser.sh %i
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

mkdir -p /etc/systemd/system/user-browser@.service.d
cat << 'EOF' > /etc/systemd/system/user-browser@.service.d/memory.conf
[Service]
MemoryHigh=1000M
MemoryMax=1300M
EOF

echo "==> [6/6] Preparing /opt/ibmi-web-console for Modular Node.js Gateway ($${IBMI_IP})..."
mkdir -p /opt/ibmi-web-console /opt/ibmi-web-console/logs

# Generate self-signed certificate for HTTPS on port 443
if [ ! -f /opt/ibmi-web-console/cert.pem ] || [ ! -f /opt/ibmi-web-console/key.pem ]; then
  openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
    -keyout /opt/ibmi-web-console/key.pem \
    -out /opt/ibmi-web-console/cert.pem \
    -subj "/CN=ibmi-web-console" || true
fi

cat <<EOF > /opt/ibmi-web-console/config.json
{
  "ibmi_ip": "${ibmi_ip}",
  "port": 8080,
  "admin_user": "${gateway_admin_user}"
}
EOF
chown -R "$GATEWAY_ADMIN_USER:gw-admin" /opt/ibmi-web-console
chmod 755 /opt/ibmi-web-console
chmod 750 /opt/ibmi-web-console/logs 2>/dev/null || true
chmod 600 /opt/ibmi-web-console/key.pem 2>/dev/null || true

# Register systemd service running as the non-root gateway admin user (CAP_NET_BIND_SERVICE for port 443)
cat <<UNIT_EOF > /etc/systemd/system/ibmi-web-console.service
[Unit]
Description=IBM i Web Console Gateway (Enterprise Multi-Tenant)
After=network.target

[Service]
Type=simple
User=$GATEWAY_ADMIN_USER
Group=gw-admin
Environment=GATEWAY_ADMIN_USER=$GATEWAY_ADMIN_USER
WorkingDirectory=/opt/ibmi-web-console
ExecStart=/usr/bin/node /opt/ibmi-web-console/src/index.js
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT_EOF

systemctl daemon-reload
systemctl enable ibmi-web-console.service || true
echo "==> Cloud-init bootstrap complete! Next step: run ./deploy_gateway.sh (and upload /opt/ibm-acs/acsbundle.jar)."
