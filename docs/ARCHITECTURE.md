# Architecture & Security Reference

This document describes the internal design, security controls, and operational model of **IBM i ACS Web Access**.

---

## 1. Native Node.js VNC WebSockets Bridge

The gateway streams remote desktop sessions directly over HTML5 WebSockets using pure Node.js (`ws` + `net`) without spawning separate proxy processes per user display:

1. **Static noVNC Serving**: [app.js](../gateway/src/app.js) serves `/usr/share/novnc` (fetched directly from official GitHub `noVNC` static releases) via `express.static(novncDir, { index: false })` mounted after authentication and `portalRoutes` so `/` is never shadowed by noVNC's `index.html`.
2. **Native WebSockets-to-TCP Bridging**: [vncBridge.js](../gateway/src/proxies/vncBridge.js) accepts authenticated WebSocket upgrades (negotiating noVNC's `binary` subprotocol via `ws`) and opens a raw Node.js `net` TCP socket directly to the user's localhost `Xvnc` display (`127.0.0.1:<port>`).
3. **Cold-Start Tolerance**: When a user's `Xvnc` sandbox is cold-starting (2–3 seconds), `vncBridge.js` automatically retries `ECONNREFUSED` for up to 10 seconds before closing, preventing browser 502/disconnect errors.

---

## 2. Deterministic Per-User Sandbox Isolation

Every authenticated workspace user maps to an unprivileged Linux user (`UID >= 1000`) with deterministic localhost-only ports (`offset = UID - 1000`):

| Tool | Systemd Template | Localhost Port | Resource Limits (`memory.conf`) | Startup Behavior |
|---|---|---|---|---|
| **IBM ACS** | `user-acs@<user>` | `127.0.0.1:5910 + offset` (Xvnc `:10+offset`) | `MemoryHigh=800M` / `MemoryMax=1000M` | Eager on login |
| **VS Code** | `user-vscode@<user>` | `127.0.0.1:8400 + offset` (`code-server`) | `MemoryHigh=800M` / `MemoryMax=1000M` | Eager on login |
| **Web Browser** | `user-browser@<user>` | `127.0.0.1:5920 + offset` (Xvnc `:20+offset`) | `MemoryHigh=1000M` / `MemoryMax=1300M` | Lazy-loaded on tab click |
| **IBM Navigator** | N/A (remote LPAR) | `http://<activeLpar.host>:<navigatorPort>` | Runs on target IBM i LPAR | Dynamic per session |

* All per-user services bind strictly to `127.0.0.1` and are never directly exposed to the network.
* `code-server` proxying preserves `changeOrigin: false` so `Host` matches browser `Origin` for WebSocket CSRF validation.
* Global `express.json()` / `express.urlencoded()` middleware is intentionally never mounted in `app.js` — body parsers are scoped strictly to gateway-owned POST/PUT routes so proxied IBM Navigator POST streams are never drained.

---

## 3. Non-Root Service Account & Least-Privilege Model

The gateway daemon (`ibmi-web-console.service`) runs as a dedicated non-root Linux account (`gateway_admin_user`, default `gwadmin`, group `gw-admin`):

* **Port 443 Binding**: Granted via systemd `AmbientCapabilities=CAP_NET_BIND_SERVICE` without running Node.js as `root`.
* **Filesystem Ownership**:
  * `/opt/ibmi-web-console`: owned by `gwadmin:gw-admin` (`auth.json` and `key.pem` locked to `chmod 600`; `roles.json` and `lpars.json` `chmod 644` so per-user launchers can read them).
  * `/opt/ibmi-web-console/catalog`: owned by `root:root` (`chmod 755`) so the non-root service account cannot tamper with install/upgrade scripts.
* **Locked-Down Root Helpers & Scoped Sudoers (`/etc/sudoers.d/ibmi-web-gateway`)**:
  * `/usr/local/libexec/ibmi-gw-auth` (`root:root`, `chmod 700`): verifies a Linux user's `/etc/shadow` hash with password passed exclusively on `stdin`.
  * `/usr/local/libexec/ibmi-gw-list-users` (`root:root`, `chmod 700`): returns JSON metadata for non-system users (`UID 1000..65533`).
  * `groupadd`, `groupdel`, `usermod -aG`, `gpasswd -d` are restricted strictly to **`gw-*`** groups.
  * `systemctl` is restricted strictly to **`user-*`** sandbox units.
  * Catalog execution is restricted strictly to the 4 whitelisted `/opt/ibmi-web-console/catalog/*/install.sh` scripts.
  * Blanket root `sudo` is denied.
* **Hidden System/Service Accounts**: `root`, `sa`, `cloud-user`, and `gateway_admin_user` are filtered out of `/admin/api/users` and protected against modification or locking via API.

---

## 4. Enterprise Identity, SSO & Multi-LPAR Routing

* **OIDC Implementation**: [oidcService.js](../gateway/src/services/oidcService.js) implements OpenID Connect Discovery, PKCE (`S256`), `state` & `nonce` validation, and `RS256`/`ES256` JWKS signature verification using only Node.js built-in `crypto` and `fetch` (zero external OIDC dependencies).
* **Entra ID / Okta JIT Provisioning**: Incoming group claims/GUIDs are matched against `roles.json`. If matched to a workspace role, the gateway auto-provisions a passwordless Linux sandbox user (`usermod -L`) and syncs its `gw-*` groups on every sign-in.
* **Brute-Force Login Rate Limiting**: [rateLimiter.js](../gateway/src/middleware/rateLimiter.js) enforces an in-memory, per-IP sliding window across both `POST /login` and `POST /admin/login`. After exceeding `LOGIN_RATE_LIMIT_MAX_ATTEMPTS` (default `10`) failed attempts within `LOGIN_RATE_LIMIT_WINDOW_MS` (default `60000` ms / 1 minute), subsequent requests are rejected immediately with **HTTP `429 Too Many Requests`** before invoking credential verification, and failed attempts are recorded as `LOGIN_FAILED` / `ADMIN_LOGIN_FAILED` events in `/opt/ibmi-web-console/audit.log`.
* **Multi-LPAR Session Routing**:
  * `/opt/ibmi-web-console/lpars.json` defines all IBM i partitions and optional `allowedRoles` restrictions.
  * `POST /api/lpar` validates role entitlement, updates `session.activeLparId`, records an `LPAR_SWITCH` audit event, and reloads the Navigator iframe against the newly selected LPAR.
  * `user-acs.sh` and `user-vscode.sh` read `lpars.json` on startup to pre-register all entitled LPARs in ACS System Configurations and VS Code `code-for-ibmi.connections`.

---

## 5. Enterprise Network, TLS 1.3 & Post-Quantum Cryptography (PQC)

### Hybrid Post-Quantum TLS 1.3 (`X25519MLKEM768`)
Running **Node.js v24** linked against **OpenSSL 3.5+** on IBM Power (`ppc64le`), [ssl.js](../gateway/src/config/ssl.js) configures the native HTTPS server (`:443`) with:
* **Minimum Protocol:** `TLSv1.2` (disables obsolete TLS 1.0/1.1).
* **Preferred Key-Exchange Groups:** `X25519MLKEM768:SecP256r1MLKEM768:X25519:prime256v1:secp384r1` (NIST FIPS 203 hybrid ML-KEM preferred for modern Chrome, Edge, Firefox, and Safari clients, with automatic classical fallback for older clients or OpenSSL <3.5 runtimes).
* **Override:** Set `TLS_GROUPS` in `/opt/ibmi-web-console/gateway.env` to enforce a custom enterprise group policy.
* **Verification:**
  ```bash
  openssl s_client -connect 127.0.0.1:443 -tls1_3 -groups X25519MLKEM768 </dev/null 2>/dev/null \
    | grep -E "Protocol|Cipher|Negotiated TLS1.3 group"
  ```
* **PQC Shield for IBM i:** Because browser-to-gateway traffic terminates with hybrid PQC TLS 1.3 at the gateway while IBM i protocols (`5250`, Navigator, SSH) remain strictly inside the private PowerVS subnet, external/WAN sessions gain immediate protection against *"Harvest Now, Decrypt Later"* (HNDL) threats without requiring application rewrites on IBM i.

### Production Perimeter Recommendations
1. Place the gateway LPAR behind your corporate **internal DNS** and **TLS-terminating Load Balancer / PQC Reverse Proxy** (e.g., **IBM Quantum Safe Remediator Adaptive Proxy**, F5, or NGINX/HAProxy with OpenSSL 3.5+) or install a corporate CA-signed certificate at `/opt/ibmi-web-console/cert.pem` and `/opt/ibmi-web-console/key.pem`.
2. Keep `enable_public_ip = false` (default) in Terraform and restrict firewall rules so only your corporate Load Balancer / Transit Gateway / VPN subnet can reach ports `443` / `8080`.
3. Keep all IBM i LPARs strictly on the private PowerVS subnet with zero public IP exposure.

---

## 6. Application, Exception & Audit Logging

* **Application & Exception Logs (`AppLogger`)**: [appLogger.js](../gateway/src/services/appLogger.js) mirrors runtime stdout/stderr (`journald`) into persistent, size-rotated log files owned by `gwadmin:gw-admin` (`chmod 750` directory, `chmod 640` files):
  * `/opt/ibmi-web-console/logs/app.log` — all `INFO`, `WARN`, `ERROR`, and `FATAL` runtime events with ISO-8601 timestamps.
  * `/opt/ibmi-web-console/logs/error.log` — `WARN`, `ERROR`, and `FATAL` entries only, including full JavaScript stack traces from the centralized Express error middleware, `unhandledRejection`, and `uncaughtException` handlers.
  * **Rotation**: Configurable via `LOG_DIR`, `LOG_MAX_SIZE_MB` (default `10` MB), and `LOG_MAX_FILES` (default `5` rotated backups).
* **Security Audit Log (`AuditLogger`)**: `/opt/ibmi-web-console/audit.log` persists JSONL security events (logins, failed auth, session revocations, role/LPAR/SSO changes, and catalog upgrades), also viewable in `/admin` → **Audit Logs**.
