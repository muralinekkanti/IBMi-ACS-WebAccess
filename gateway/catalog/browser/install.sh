#!/usr/bin/env bash
# Curated Blueprint: Isolated Linux Web Browser (Firefox) per-user VNC sandbox
set -e

START_URL="${START_URL:-https://www.google.com}"
UPGRADE_SW="${UPGRADE_SW:-false}"

echo "==> [1/2] Ensuring Firefox, TigerVNC, Openbox, xdotool, and static noVNC (UPGRADE_SW=${UPGRADE_SW})..."
# python3-websockify and EPEL novnc RPM (which transitively requires python3-websockify) are NOT needed.
if [ "$UPGRADE_SW" = "true" ]; then
  echo "    Upgrading Firefox, xdotool, TigerVNC, and Openbox..."
  dnf upgrade -y firefox xdotool tigervnc-server openbox || true
elif ! command -v firefox >/dev/null 2>&1 || ! command -v xdotool >/dev/null 2>&1 || ! command -v Xvnc >/dev/null 2>&1 || ! command -v openbox >/dev/null 2>&1; then
  # dnf install -y novnc python3-websockify  # Disabled: replaced by native Node.js VNC bridge + static noVNC
  dnf install -y firefox xdotool tigervnc-server openbox || true
fi
if [ ! -f /usr/share/novnc/vnc.html ]; then
  mkdir -p /usr/share/novnc
  curl -fsSL https://github.com/novnc/noVNC/archive/refs/tags/v1.5.0.tar.gz | tar -xz --strip-components=1 -C /usr/share/novnc
fi

echo "==> [2/2] Writing user-browser.sh & user-browser@.service..."
cat << EOF > /usr/local/bin/user-browser.sh
#!/bin/bash
USER_NAME="\${1:-\$USER}"
UID_NUM=\$(id -u "\$USER_NAME")
OFFSET=\$((UID_NUM - 1000))
DISPLAY_NUM=\$((20 + OFFSET))
VNC_PORT=\$((5900 + DISPLAY_NUM))
# WS_PORT=\$((6200 + OFFSET))  # Legacy python3-websockify port (no longer used)

HOME_DIR="/home/\$USER_NAME"
mkdir -p "\$HOME_DIR/.mozilla" "\$HOME_DIR/.config/openbox"
chown -R "\$USER_NAME:\$USER_NAME" "\$HOME_DIR/.mozilla" "\$HOME_DIR/.config" 2>/dev/null || true

export DISPLAY=":\$DISPLAY_NUM"
export HOME="\$HOME_DIR"
cd "\$HOME_DIR"

rm -f "/tmp/.X\${DISPLAY_NUM}-lock" "/tmp/.X11-unix/X\${DISPLAY_NUM}" 2>/dev/null || true

Xvnc ":\$DISPLAY_NUM" -geometry 1440x900 -depth 24 -SecurityTypes None -localhost &
XVNC_PID=\$!
sleep 2
openbox &
sleep 1

(
  while true; do
    firefox --no-remote "${START_URL}" &
    PID=\$!
    for i in {1..20}; do
      sleep 0.5
      WID=\$(xdotool search --class firefox 2>/dev/null | head -n 1)
      if [ -n "\$WID" ]; then
        xdotool windowactivate "\$WID" windowmap "\$WID" windowsize "\$WID" 1440 900 windowmove "\$WID" 0 0 2>/dev/null || true
        break
      fi
    done
    wait "\$PID"
    sleep 1
  done
) &

# Legacy python3-websockify disabled — Node.js gateway bridges WebSockets directly to 127.0.0.1:\$VNC_PORT
# exec /usr/bin/websockify --web=/usr/share/novnc "\$WS_PORT" 127.0.0.1:"\$VNC_PORT"
trap 'kill "\$XVNC_PID" 2>/dev/null || true' TERM INT
wait "\$XVNC_PID"
EOF
chmod +x /usr/local/bin/user-browser.sh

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

systemctl daemon-reload
systemctl restart 'user-browser@*' 2>/dev/null || true
echo "==> Isolated Firefox Browser blueprint ready!"
