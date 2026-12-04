#!/usr/bin/env bash
# ==============================================================================
# Deploy Modular Enterprise Node.js Gateway (gateway/) to PowerVS Linux VM
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TFVARS_FILE="${SCRIPT_DIR}/terraform/terraform.tfvars"

if [ -n "${1:-}" ]; then
  GATEWAY_HOST="$1"
elif [ -z "${GATEWAY_HOST:-}" ]; then
  GATEWAY_HOST=$(cd "${SCRIPT_DIR}/terraform" && (terraform output -raw gateway_ip 2>/dev/null || terraform output -raw public_ip 2>/dev/null || terraform output -raw private_ip 2>/dev/null) || true)
fi
if [ -z "${GATEWAY_HOST:-}" ]; then
  echo "Usage: $0 <GATEWAY_IP_OR_HOST>"
  echo "   or: GATEWAY_HOST=<IP> $0"
  exit 1
fi

if [ -z "${SSH_KEY:-}" ] && [ -f "$TFVARS_FILE" ]; then
  TF_PRIV_KEY=$(node -e 'const m = require("fs").readFileSync(process.argv[1],"utf8").match(/^\s*ssh_private_key_path\s*=\s*"([^"]*)"/m); if(m && m[1]) process.stdout.write(m[1].replace(/^~(?=\/|$)/, process.env.HOME || ""));' "$TFVARS_FILE")
  if [ -n "$TF_PRIV_KEY" ] && [ -f "$TF_PRIV_KEY" ]; then
    SSH_KEY="$TF_PRIV_KEY"
  else
    TF_KEY_NAME=$(node -e 'const m = require("fs").readFileSync(process.argv[1],"utf8").match(/^\s*ssh_key_name\s*=\s*"([^"]*)"/m); if(m) process.stdout.write(m[1]);' "$TFVARS_FILE")
    if [ -n "$TF_KEY_NAME" ] && [ -f "$HOME/.ssh/$TF_KEY_NAME" ]; then
      SSH_KEY="$HOME/.ssh/$TF_KEY_NAME"
    fi
  fi
fi
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_ed25519}"
if [ ! -f "$SSH_KEY" ]; then
  echo "ERROR: SSH private key not found at: $SSH_KEY"
  echo "Set ssh_private_key_path in terraform/terraform.tfvars or pass SSH_KEY=/path/to/key $0 $GATEWAY_HOST"
  exit 1
fi
SSH_OPTS="-i ${SSH_KEY} -o StrictHostKeyChecking=no -o ConnectTimeout=8 -o BatchMode=yes"
TARBALL="/tmp/ibmi-web-gateway-deploy.tar.gz"
BOOTSTRAP_DIR="${SCRIPT_DIR}/bootstrap_assets"
FORCE_SEED_ASSETS="${FORCE_SEED_ASSETS:-0}"

# Read Terraform gateway_admin_user / gateway_admin_password defaults if not overridden via env
if [ -f "$TFVARS_FILE" ]; then
  if [ -z "${GATEWAY_ADMIN_USER:-}" ]; then
    GATEWAY_ADMIN_USER=$(node -e 'const m = require("fs").readFileSync(process.argv[1],"utf8").match(/^\s*gateway_admin_user\s*=\s*"([^"]*)"/m); if(m) process.stdout.write(m[1]);' "$TFVARS_FILE")
  fi
  if [ -z "${GATEWAY_ADMIN_PASSWORD:-}" ]; then
    GATEWAY_ADMIN_PASSWORD=$(node -e 'const m = require("fs").readFileSync(process.argv[1],"utf8").match(/^\s*gateway_admin_password\s*=\s*"([^"]*)"/m); if(m) process.stdout.write(m[1]);' "$TFVARS_FILE")
  fi
fi
GATEWAY_ADMIN_USER="${GATEWAY_ADMIN_USER:-gwadmin}"
GATEWAY_ADMIN_PASSWORD="${GATEWAY_ADMIN_PASSWORD:-}"

echo "==> [1/6] Running local unit tests & syntax checks..."
(cd "${SCRIPT_DIR}/gateway" && node --test tests/*.test.js && find src -name "*.js" -exec node --check {} +)

echo "==> [2/6] Packaging gateway/ project..."
rm -f "${TARBALL}"
COPYFILE_DISABLE=1 tar -czf "${TARBALL}" \
  --exclude="node_modules" \
  --exclude=".env" \
  --exclude="*.log" \
  -C "${SCRIPT_DIR}/gateway" .

echo "==> [3/6] Checking VM readiness & seeding bootstrap_assets/ on ${GATEWAY_HOST}..."
# On freshly reprovisioned VMs, wait if cloud-init is still running
ssh ${SSH_OPTS} "root@${GATEWAY_HOST}" '
  if command -v cloud-init >/dev/null 2>&1; then
    CI_STATE=$(cloud-init status 2>/dev/null || true)
    if echo "$CI_STATE" | grep -q "running"; then
      echo "    Waiting for cloud-init to finish on new VM..."
      cloud-init status --wait || true
    fi
  fi
  mkdir -p /opt/ibmi-web-console /opt/ibm-acs
' < /dev/null

# Auto-upload local bootstrap_assets (acsbundle.jar, auth.json, roles.json) when absent on target VM
# Set FORCE_SEED_ASSETS=1 to overwrite existing files on the VM.
seed_asset() {
  local local_file="$1"
  local remote_path="$2"
  local mode="$3"
  if [ ! -f "$local_file" ]; then
    return 0
  fi
  local exists
  exists=$(ssh ${SSH_OPTS} "root@${GATEWAY_HOST}" "[ -f '${remote_path}' ] && echo yes || echo no" < /dev/null)
  if [ "$exists" = "no" ] || [ "$FORCE_SEED_ASSETS" = "1" ]; then
    echo "    Uploading $(basename "$local_file") -> ${remote_path}..."
    scp ${SSH_OPTS} "$local_file" "root@${GATEWAY_HOST}:${remote_path}" < /dev/null
    ssh ${SSH_OPTS} "root@${GATEWAY_HOST}" "chmod ${mode} '${remote_path}'" < /dev/null
  else
    echo "    Preserving existing ${remote_path} on VM (set FORCE_SEED_ASSETS=1 to overwrite)."
  fi
}

seed_asset "${BOOTSTRAP_DIR}/acsbundle.jar" "/opt/ibm-acs/acsbundle.jar" "755"
seed_asset "${BOOTSTRAP_DIR}/auth.json" "/opt/ibmi-web-console/auth.json" "600"
seed_asset "${BOOTSTRAP_DIR}/roles.json" "/opt/ibmi-web-console/roles.json" "644"
seed_asset "${BOOTSTRAP_DIR}/lpars.json" "/opt/ibmi-web-console/lpars.json" "644"

echo "==> [4/6] Uploading gateway bundle & configuring services on ${GATEWAY_HOST}..."
scp ${SSH_OPTS} "${TARBALL}" "root@${GATEWAY_HOST}:/tmp/gateway-bundle.tar.gz" < /dev/null
rm -f "${TARBALL}"

GATEWAY_ADMIN_PASSWORD_B64=""
if [ -n "${GATEWAY_ADMIN_PASSWORD}" ]; then
  GATEWAY_ADMIN_PASSWORD_B64=$(printf '%s' "${GATEWAY_ADMIN_PASSWORD}" | base64 | tr -d '\n')
fi

ssh ${SSH_OPTS} "root@${GATEWAY_HOST}" "GATEWAY_ADMIN_USER='${GATEWAY_ADMIN_USER}' GATEWAY_ADMIN_PASSWORD_B64='${GATEWAY_ADMIN_PASSWORD_B64}' bash -s" << 'REMOTE_EOF'
set -euo pipefail

GATEWAY_ADMIN_USER="${GATEWAY_ADMIN_USER:-gwadmin}"
GATEWAY_ADMIN_PASSWORD=""
if [ -n "${GATEWAY_ADMIN_PASSWORD_B64:-}" ]; then
  GATEWAY_ADMIN_PASSWORD=$(printf '%s' "$GATEWAY_ADMIN_PASSWORD_B64" | base64 -d)
fi

# 1. Ensure Linux-native RBAC groups exist (gw-admin, gw-developer, gw-business, gw-support)
for grp in gw-admin gw-developer gw-business gw-support; do
  groupadd -f "$grp"
done

# 1b. Ensure dedicated non-root Linux gateway admin & service account exists in gw-admin
if ! id "$GATEWAY_ADMIN_USER" &>/dev/null; then
  useradd -m -s /bin/bash "$GATEWAY_ADMIN_USER"
  if [ -n "${GATEWAY_ADMIN_PASSWORD:-}" ]; then
    printf '%s:%s\n' "$GATEWAY_ADMIN_USER" "$GATEWAY_ADMIN_PASSWORD" | chpasswd
  fi
elif [ -n "${GATEWAY_ADMIN_PASSWORD:-}" ]; then
  printf '%s:%s\n' "$GATEWAY_ADMIN_USER" "$GATEWAY_ADMIN_PASSWORD" | chpasswd
fi
usermod -aG gw-admin "$GATEWAY_ADMIN_USER"

# 1c. Install locked-down root-owned helpers & least-privilege sudoers for non-root gateway execution
mkdir -p /usr/local/libexec
cat << 'HELPER_EOF' > /usr/local/libexec/ibmi-gw-auth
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
HELPER_EOF
chmod 700 /usr/local/libexec/ibmi-gw-auth
chown root:root /usr/local/libexec/ibmi-gw-auth

cat << 'HELPER_EOF' > /usr/local/libexec/ibmi-gw-list-users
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
HELPER_EOF
chmod 700 /usr/local/libexec/ibmi-gw-list-users
chown root:root /usr/local/libexec/ibmi-gw-list-users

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
visudo -cf /etc/sudoers.d/ibmi-web-gateway

# 5. Extract new modular gateway into /opt/ibmi-web-console (preserving cert.pem, key.pem, config.json, audit.log, roles.json, tools.json, logs/)
mkdir -p /opt/ibmi-web-console /opt/ibmi-web-console/logs
rm -rf /opt/ibmi-web-console/src /opt/ibmi-web-console/public /opt/ibmi-web-console/catalog /opt/ibmi-web-console/tests
tar -xzf /tmp/gateway-bundle.tar.gz -C /opt/ibmi-web-console
rm -f /tmp/gateway-bundle.tar.gz
chmod +x /opt/ibmi-web-console/catalog/*/install.sh 2>/dev/null || true

# 6. Install production Node.js dependencies & ensure static noVNC + TLS cert exist
cd /opt/ibmi-web-console
npm install --omit=dev --no-audit --no-fund

if [ ! -f /usr/share/novnc/vnc.html ]; then
  mkdir -p /usr/share/novnc
  curl -fsSL https://github.com/novnc/noVNC/archive/refs/tags/v1.5.0.tar.gz \
    | tar -xz --strip-components=1 -C /usr/share/novnc
fi
if [ ! -f /opt/ibmi-web-console/cert.pem ] || [ ! -f /opt/ibmi-web-console/key.pem ]; then
  openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
    -keyout /opt/ibmi-web-console/key.pem \
    -out /opt/ibmi-web-console/cert.pem \
    -subj "/CN=ibmi-web-console" || true
fi

# 6b. Update pure-Node.js user-acs.sh, user-vscode.sh & user-browser.sh launchers and ensure gw-business defaults to emulator_only
if [ -x /opt/ibmi-web-console/catalog/acs/install.sh ] && [ -f /opt/ibm-acs/acsbundle.jar ]; then
  /opt/ibmi-web-console/catalog/acs/install.sh >/dev/null || true
fi
if [ -x /opt/ibmi-web-console/catalog/vscode/install.sh ] && [ -x /usr/local/bin/code-server ]; then
  INSTALL_IBMI_EXTS=false /opt/ibmi-web-console/catalog/vscode/install.sh >/dev/null || true
fi
if [ -x /opt/ibmi-web-console/catalog/browser/install.sh ] && command -v firefox >/dev/null 2>&1; then
  /opt/ibmi-web-console/catalog/browser/install.sh >/dev/null || true
fi
if [ -f /opt/ibmi-web-console/roles.json ]; then
  node -e '
const fs = require("fs");
const p = "/opt/ibmi-web-console/roles.json";
const d = JSON.parse(fs.readFileSync(p, "utf8"));
for (const [k, v] of Object.entries(d)) {
  if (v && v.portal === "workspace" && !("acsMode" in v)) {
    v.acsMode = k === "gw-business" ? "emulator_only" : "full";
  }
}
fs.writeFileSync(p, JSON.stringify(d, null, 2));
'
fi

# 6c. Record admin_user in config.json and apply least-privilege ownership (catalog scripts stay root-owned!)
if [ -f /opt/ibmi-web-console/config.json ]; then
  node -e '
const fs = require("fs");
const p = "/opt/ibmi-web-console/config.json";
const d = JSON.parse(fs.readFileSync(p, "utf8"));
d.admin_user = process.env.GATEWAY_ADMIN_USER || "gwadmin";
fs.writeFileSync(p, JSON.stringify(d, null, 2));
'
fi
chown -R "$GATEWAY_ADMIN_USER:gw-admin" /opt/ibmi-web-console
chown -R root:root /opt/ibmi-web-console/catalog
chmod 755 /opt/ibmi-web-console
chmod 750 /opt/ibmi-web-console/logs 2>/dev/null || true
chmod 600 /opt/ibmi-web-console/key.pem /opt/ibmi-web-console/auth.json 2>/dev/null || true
chmod 644 /opt/ibmi-web-console/roles.json /opt/ibmi-web-console/lpars.json /opt/ibmi-web-console/tools.json /opt/ibmi-web-console/config.json 2>/dev/null || true

# 7. Point systemd service at modular entrypoint src/index.js running as non-root GATEWAY_ADMIN_USER
cat << UNIT_EOF > /etc/systemd/system/ibmi-web-console.service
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
systemctl restart ibmi-web-console.service
systemctl is-active ibmi-web-console.service
curl -sf --retry 8 --retry-delay 1 --retry-connrefused http://127.0.0.1:8080/healthz
echo ""
REMOTE_EOF

echo "==> [5/6] Deployment succeeded!"
echo "==> [6/6] Summary:"
echo "    - Gateway service running /opt/ibmi-web-console/src/index.js as non-root user: ${GATEWAY_ADMIN_USER} (gw-admin)"
echo "    - Admin Console: /admin (Linux ${GATEWAY_ADMIN_USER} account in gw-admin)"
echo "    - Workspace Portal: / (Microsoft Entra ID SSO -> JIT auto-provisioned sandboxes)"
