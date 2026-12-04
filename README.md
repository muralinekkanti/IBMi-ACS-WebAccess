# IBM i ACS Web Access (Enterprise Gateway for IBM PowerVS)

A **zero-client, multi-tenant browser workspace and security gateway** for **IBM i** running on **Linux on Power (`ppc64le` — CentOS Stream 9 / RHEL 9)** in **IBM Cloud PowerVS**.

End users open a single corporate HTTPS URL in any modern browser to access **IBM Access Client Solutions (ACS / 5250)**, **IBM Navigator for i**, **VS Code (`code-server` with Code for IBM i, DB2i & RPGLE)**, and an **isolated Linux Web Browser** across **multiple IBM i LPARs** — with zero desktop software installation, zero VPN client on endpoints, and full isolation per user.

---

## Why IBM i ACS Web Access? (vs. Workstation / WorkSpaces / Traditional VDI)

Dedicated workstations and traditional VDI platforms (Cloud WorkSpaces, Azure Virtual Desktop, Citrix, VMware Horizon) are built to deliver **entire general-purpose Windows desktops**. When enterprises deploy workstations or VDI solely to give business, support, and development teams access to IBM i, they pay heavy per-seat licensing fees, maintain Windows golden images and EDR agents, and route IBM i traffic across clouds—just to run ACS, Navigator, and VS Code.

**IBM i ACS Web Access** is a **purpose-built, zero-client IBM i application gateway** that runs directly inside the same **IBM PowerVS private network** as your IBM i LPARs:

| Dimension | Workstation / WorkSpaces / Traditional VDI | **IBM i ACS Web Access (PowerVS)** |
|---|---|---|
| **Cost Model (TCO)** | High per-seat cost (`$85+ /user/mo` for workstation/VDI seats, Windows CALs, dedicated VM overhead, and cloud egress). | **70–85% lower TCO** — shared multi-tenant PowerVS Linux LPAR, **$0 per-seat VDI fees**, **$0 Windows licenses**, open-source web stack. |
| **Latency to IBM i** | Cross-cloud / WAN hops (AWS/Azure → Transit/VPN → PowerVS), adding latency to 5250, SQL transfers, and VS Code SSH. | **Sub-millisecond (`<1 ms`) private-subnet locality** inside the same PowerVS workspace with zero cross-cloud egress fees. |
| **IBM i Purpose-Built** | Generic blank Windows desktop; IT must manually package/patch Java, ACS, `AcsConfig.properties`, and VS Code extensions across images. | **Native IBM i controls**: per-role ACS `IncludeComps` enforcement (5250-only vs. Full ACS), **Multi-LPAR Switcher**, pre-seeded **Code for IBM i / DB2i / RPGLE**, and automated update checks. |
| **User Onboarding** | **20–45+ min** per user (VDI provisioning, AD join, software push, VPN setup). | **Instant (`<5 sec`)** — add user to an Entra ID / Okta group → passwordless Linux sandbox auto-created on first browser login; remove from group → immediate revoke. |
| **Security Surface** | Exposes a full Windows OS per user (Patch Tuesday, PowerShell, EDR licensing, local drive exfiltration risk). | **Zero-trust app delivery**: browser-only HTTPS, no VPN client, unprivileged cgroup-capped sandboxes, strict `gw-admin` separation of duties, centralized audit logging. |
| **Endpoint Footprint** | Requires VDI client software + often VPN agent. | **100% browser-native** (Chrome, Edge, Safari on Windows, macOS, Linux, or contractor laptops) — zero local installs. |

---

## End-User Experience (Developer, Support & Business Users)

Once deployed, end users access all entitled IBM i tools from a single corporate browser URL. Visible tabs, IBM ACS component modes, and accessible IBM i LPARs adapt automatically based on each user's **Entra ID / Okta group** (`gw-developers`, `gw-support`, `gw-business`, etc.):

| Persona / Role Group | Visible Workspace Tabs | IBM ACS Mode (`IncludeComps`) |
|---|---|---|
| **Developers** (`gw-developers`) | IBM ACS, IBM Navigator for i, VS Code (`Code for IBM i` + `IBM Bob`), Web Browser | Full ACS Suite (5250, SQL Scripts, IFS, Data Transfer, Printer Output) |
| **Support / Ops** (`gw-support`) | IBM ACS, IBM Navigator for i, VS Code, Web Browser *(plus any registered internal web apps)* | Full ACS Suite + Multi-LPAR Switcher |
| **Business Users** (`gw-business`) | IBM ACS *(minimal, distraction-free UI; developer & admin tabs hidden)* | Scoped 5250 Emulator + System Config *(optional Printer Output / Data Transfer)* |

### 1. Enterprise SSO Sign-In
Users authenticate through your single active corporate identity provider (**Microsoft Entra ID / AD**, **Okta**, or **Local Linux Accounts**). Administrators use the dedicated **Administrator Sign In** portal (`/admin/login`) enforcing strict separation of duties.

![Enterprise SSO Sign-In](docs/images/01-sso-login.png)

### 2. IBM Access Client Solutions (ACS) & 5250 Emulator
Streams per-user **IBM ACS** and **5250 green-screen** sessions directly in the browser via the native Node.js WebSockets VNC bridge. The top bar displays the user's **Multi-LPAR Switcher**, active **Role badge** (`gw-support`), and entitled workspace tabs. Business users (`gw-business`) automatically receive a scoped 5250-only ACS view.

![IBM ACS and 5250 Emulator in Browser](docs/images/02-acs-5250-workspace.jpg)

### 3. IBM Navigator for i (Multi-LPAR Reverse Proxy)
Support and operations teams switch between entitled IBM i partitions from the top-navbar **LPAR Switcher** to reach each partition's native **IBM Navigator for i** web console seamlessly — with zero VPN clients or URL changes.

![IBM Navigator for i in Browser](docs/images/03-navigator-for-i.jpg)

### 4. VS Code in Browser (`code-server` + Code for IBM i & IBM Bob)
Developers and support engineers get a dedicated, persistent `ppc64le` VS Code workspace pre-configured with **Code for IBM i**, **DB2 for i**, **RPGLE Language Tools**, and **IBM Bob Premium Package for i** (`Open Bob Chat`, `Connect to an IBM i`, `Understand Dashboard`) — with all entitled LPARs pre-seeded.

![VS Code with IBM Bob and Code for IBM i](docs/images/04-vscode-ibmi-bob.jpg)

---

## Architecture Overview

```mermaid
flowchart LR
    User["End-User Browser<br/>(HTTPS / WSS)"]
    IdP["Microsoft Entra ID / Okta<br/>(OIDC PKCE + Groups)"]
    DNS["Enterprise Internal DNS<br/>& Corporate Load Balancer / TLS"]

    subgraph PowerVS["IBM Cloud PowerVS Workspace (ppc64le)"]
        subgraph GW["Linux Web Gateway LPAR (Non-Root: gwadmin)"]
            Node["Node.js v24 Enterprise Gateway<br/>• Express Portal & /admin Console<br/>• Pure Node.js VNC Bridge (ws + net)<br/>• Session-Aware Navigator Proxy<br/>• Periodic Update Checker"]
            ACS["user-acs@&lt;user&gt;<br/>Xvnc + Openbox + IBM ACS<br/>(127.0.0.1:5910+offset)"]
            VSC["user-vscode@&lt;user&gt;<br/>code-server + Code for IBM i<br/>(127.0.0.1:8400+offset)"]
            BRW["user-browser@&lt;user&gt;<br/>Xvnc + Firefox (Lazy-Loaded)<br/>(127.0.0.1:5920+offset)"]
            Node --> ACS
            Node --> VSC
            Node --> BRW
        end

        subgraph PrivateNet["Private PowerVS Subnet"]
            LPAR1["IBM i LPAR 1<br/>(5250 / SSH:22 / Navigator:2002)"]
            LPAR2["IBM i LPAR 2<br/>(5250 / SSH:22 / Navigator:2002)"]
        end
    end

    User --> DNS --> Node
    User <--> IdP
    Node <--> IdP
    ACS --> PrivateNet
    VSC --> PrivateNet
    BRW --> PrivateNet
    Node -->|Dynamic /Navigator Proxy| PrivateNet
```

---

## Key Capabilities

### 1. Clientless IBM i Workspace (4 Unified Tabs)
* **IBM Access Client Solutions (ACS)**: Runs per-user `Xvnc` + `openbox` + `acsbundle.jar` streamed over a **native Node.js WebSockets-to-TCP VNC bridge** ([vncBridge.js](gateway/src/proxies/vncBridge.js)) and static **noVNC**.
* **IBM Navigator for i**: Session-aware reverse proxy supporting live switching across multiple IBM i LPARs while preserving the native `/Navigator/` path.
* **VS Code in Browser (`code-server`)**: Compiled natively for `ppc64le` with pre-seeded **Code for IBM i**, **DB2 for i**, **RPGLE Language Tools**, **IBM i Bob**, and **IBM i Testing** extensions, plus per-user writable extension directories.
* **Isolated Linux Browser (Firefox)**: Lazy-loaded on tab click (`lazyLoad: true`) to conserve memory and allow secure access to internal IBM i web interfaces.

### 2. Multi-LPAR Management & Switcher
* Externalized LPAR inventory stored in `/opt/ibmi-web-console/lpars.json` and managed live in **`/admin` → IBM i LPARs**.
* Supports **per-LPAR RBAC** (`allowedRoles`) so different teams see only their entitled IBM i partitions.
* Top navbar **LPAR Switcher** dynamically switches **IBM Navigator for i** per user session, while **IBM ACS** and **VS Code** automatically seed all entitled LPARs on launch.

### 3. Enterprise Authentication, RBAC & Separation of Duties
* **Single Active Authentication Method** (`/admin` → **Identity & SSO**): Choose strictly one active workspace login method — **Microsoft Entra ID / AD (OIDC + PKCE `S256`)**, **Okta (OIDC + PKCE `S256`)**, or **Local Linux OS Accounts**.
* **JIT Sandbox Auto-Provisioning**: On first Entra ID / Okta login, the gateway maps external IdP group claims/GUIDs to Linux `gw-*` groups and auto-creates an unprivileged, passwordless Linux sandbox user (`usermod -L`).
* **Per-Role ACS Feature Profiles**: Enforce IBM ACS `-Dcom.ibm.iaccess.IncludeComps` per role (`Full ACS`, `5250 + System Config Only`, `5250 + Printer Output`, `5250 + Data Transfer`, etc.).
* **Strict Separation of Duties**: `gw-admin` accounts can access `/admin` only and are blocked from workspace tools; workspace roles are blocked from `/admin`.
* **Brute-Force Login Rate Limiting**: Built-in sliding-window per-IP rate limiter ([rateLimiter.js](gateway/src/middleware/rateLimiter.js)) protects `POST /login` and `POST /admin/login` against credential stuffing (default: `10` failed attempts per `60` seconds → HTTP `429 Too Many Requests`, configurable via `LOGIN_RATE_LIMIT_MAX_ATTEMPTS` and `LOGIN_RATE_LIMIT_WINDOW_MS`).
* **Persistent Application & Exception Logging**: Rotating runtime and exception log files (`/opt/ibmi-web-console/logs/app.log` and `error.log`, `10 MB × 5` backups) capture all warnings, errors, Express 500 stack traces, `unhandledRejection`, and fatal `uncaughtException` events alongside `journald` ([appLogger.js](gateway/src/services/appLogger.js)).

### 4. Least-Privilege Non-Root Execution
* The Node.js gateway service runs as a dedicated **non-root Linux user** (`gateway_admin_user`, default `gwadmin`, member of `gw-admin`) provisioned via Terraform variables — **never as `root`**.
* Binds HTTPS port `443` via systemd `AmbientCapabilities=CAP_NET_BIND_SERVICE`.
* Uses locked-down root-owned OS helpers (`/usr/local/libexec/ibmi-gw-auth`, `/usr/local/libexec/ibmi-gw-list-users`) and a tightly scoped `/etc/sudoers.d/ibmi-web-gateway` allowlist (restricted to `gw-*` groups, `user-*` systemd sandboxes, and whitelisted catalog scripts — blanket root `sudo` is denied).
* System/service accounts (`root`, `sa`, `cloud-user`, and `gwadmin`) are hidden from the Admin **Linux Users** screen and protected against UI modification.

### 5. App Catalog, Periodic Update Checker & One-Click Upgrades
* Automatic **24-hour background update check** (plus a manual **Check for Updates Now** button) compares installed versions of `code-server`, `Firefox`, `Java 17`, `TigerVNC`, `noVNC`, and `IBM Bob` against OS/upstream repositories.
* Surfaces an amber update badge directly on the **App Catalog (Blueprints)** tab and supports one-click **`Upgrade Software`** with live streaming logs and audit trails.

### 6. Post-Quantum Cryptography (PQC) Ready TLS 1.3
* Runs **Node.js v24 + OpenSSL 3.5+** natively on IBM Power, automatically preferring NIST FIPS 203 hybrid post-quantum key exchange (**`X25519MLKEM768`**, **`SecP256r1MLKEM768`**) with classical TLS 1.3/1.2 fallback (`X25519`, `prime256v1`, `secp384r1`) for browser-to-gateway HTTPS/WSS traffic ([ssl.js](gateway/src/config/ssl.js)).
* Protects external/WAN browser sessions against *"Harvest Now, Decrypt Later"* (HNDL) threats today while keeping legacy IBM i protocols (`5250`, Navigator, Host Servers) isolated strictly inside the private PowerVS subnet.
* Optionally pairs cleanly behind an enterprise PQC perimeter proxy such as **IBM Quantum Safe Remediator Adaptive Proxy** or a PQC-enabled corporate Load Balancer.

---

## Repository Structure

```text
.
├── README.md
├── deploy_gateway.sh              # Packages, tests, seeds bootstrap_assets/, and deploys gateway/ via SSH
├── docs/
│   ├── ARCHITECTURE.md            # Deep-dive technical & security architecture guide
│   └── images/                    # End-user portal screenshots (SSO, ACS/5250, Navigator, VS Code)
├── terraform/
│   ├── main.tf                    # PowerVS Linux Gateway LPAR definition
│   ├── variables.tf               # Parameterized sizing, networking, and non-root admin credentials
│   ├── terraform.tfvars.example   # Safe placeholder template (copy to git-ignored terraform.tfvars)
│   ├── cloud-init.sh              # Automated ppc64le bootstrap (Node 24, Xvnc, noVNC, Java 17, code-server, sudoers)
│   ├── outputs.tf                 # Provisioned instance ID & network IPs
│   └── provider.tf                # IBM Cloud Terraform provider config
└── gateway/
    ├── package.json               # Production dependencies (express, ejs, http-proxy, ws)
    ├── .env.example               # Optional environment overrides
    ├── catalog/                   # Curated ppc64le install & upgrade blueprints (acs, vscode, browser, bob)
    ├── public/                    # Portal & Admin Console frontend JS/CSS
    ├── src/
    │   ├── index.js               # HTTP/HTTPS entrypoint + WebSocket upgrade & periodic update scheduler
    │   ├── app.js                 # Express app, auth guards, static noVNC serving, scoped body parsers
    │   ├── config/                # Environment & TLS certificate loader
    │   ├── middleware/            # Auth guards, client context, brute-force rate limiter
    │   ├── proxies/               # Pure Node.js VNC bridge (vncBridge.js), Navigator & dynamic HTTP/WS proxies
    │   ├── routes/                # Auth/OIDC, Workspace Portal, Reverse Proxy, and Admin Control Plane APIs
    │   ├── services/              # RBAC, LPAR Registry, Tool Registry, AuthConfig, OIDC, SandboxManager, UpdateChecker
    │   └── views/                 # EJS templates (login, admin-login, portal, admin-dashboard)
    └── tests/                     # Built-in Node.js test suite (node --test)
```

---

## Quickstart Deployment

### Prerequisites
* **IBM Cloud PowerVS Workspace** with a **CentOS Stream 9** or **RHEL 9 (`ppc64le`)** image, an SSH key pair, and private subnet connectivity to your IBM i LPAR(s).
* **Terraform >= 1.5** and **Node.js >= 20** on your deployment workstation.
* **Licensed IBM Access Client Solutions (`acsbundle.jar`)** downloaded from IBM Entitled Systems Support (ESS).

### 1. Create or Select an SSH Key Pair
Run this on the workstation where you will execute `terraform` and `./deploy_gateway.sh` (skip if you already have a PowerVS SSH key pair):

```bash
ssh-keygen -t rsa -b 4096 -f ~/.ssh/ibmi-gw-key -C "ibmi-acs-web-access"
chmod 600 ~/.ssh/ibmi-gw-key
chmod 644 ~/.ssh/ibmi-gw-key.pub
```

### 2. Configure Terraform Variables
Copy the example template and fill in your IBM Cloud / PowerVS IDs, SSH key paths, and a strong password for the non-root Linux gateway admin account:

```bash
cp terraform/terraform.tfvars.example terraform/terraform.tfvars
# Edit terraform/terraform.tfvars (git-ignored — never commit this file)
```

In `terraform/terraform.tfvars`, configure **Networking** (private-only by default for enterprise security):
* **`private_network_id` (required)**: Supply the **existing PowerVS private subnet ID** where your IBM i LPAR workloads already co-exist (ensuring sub-millisecond private connectivity).
* **`enable_public_ip`** *(default `false`)*:
  * **`false` (Enterprise recommended)**: Attaches **only** the existing IBM i private subnet with **no public IP**. Expose the gateway internally via corporate DNS / Load Balancer / Transit Gateway.
  * **`true` (PoC / direct public access)**: Also attaches `public_network_id` and assigns a PowerVS public IP.

```hcl
private_network_id = "<YOUR_EXISTING_IBMI_PRIVATE_SUBNET_ID>"
enable_public_ip   = false
public_network_id  = "" # Required only when enable_public_ip = true
```

In `terraform/terraform.tfvars`, configure your SSH key using either option:
* **Auto-register a new local key in PowerVS (recommended)**:
  ```hcl
  ssh_key_name         = "ibmi-gw-key"
  ssh_public_key_path  = "~/.ssh/ibmi-gw-key.pub"
  ssh_private_key_path = "~/.ssh/ibmi-gw-key"
  ```
  Terraform will register `~/.ssh/ibmi-gw-key.pub` in your PowerVS workspace via `ibm_pi_key` and attach it to the new LPAR.
* **Reuse an existing SSH key already registered in PowerVS**:
  ```hcl
  ssh_key_name         = "my-existing-powervs-key"
  ssh_public_key_path  = ""
  ssh_private_key_path = "~/.ssh/my-existing-powervs-key"
  ```

> `deploy_gateway.sh` automatically collects the private key from the deployment workstation in this order:
> `SSH_KEY` environment variable → `ssh_private_key_path` in `terraform/terraform.tfvars` → `~/.ssh/<ssh_key_name>` → `~/.ssh/id_ed25519`.

### 3. Provision the PowerVS Linux Gateway LPAR
```bash
cd terraform
terraform init
terraform plan
terraform apply
```

Wait for `cloud-init` to complete (installs Node.js 24, `Xvnc`, `openbox`, static `noVNC`, `Java 17`, `Firefox`, `code-server`, 4 GB swap, cgroup memory limits, `gw-*` groups, and least-privilege sudoers):
```bash
GATEWAY_IP=$(terraform output -raw gateway_ip)
SSH_PRIV_KEY=$(terraform output -raw ssh_private_key_path)
ssh -i "$SSH_PRIV_KEY" root@"$GATEWAY_IP" 'cloud-init status --wait'
```

### 4. Stage Licensed IBM ACS & Optional Seed Configs
Create a local git-ignored `bootstrap_assets/` directory at the project root:
```bash
mkdir -p bootstrap_assets
cp /path/to/acsbundle.jar bootstrap_assets/acsbundle.jar
# Optional: pre-seed bootstrap_assets/lpars.json, roles.json, or auth.json
```

### 5. Deploy the Node.js Gateway
```bash
cd ..
./deploy_gateway.sh "$GATEWAY_IP"
# Or override the private key path explicitly:
# SSH_KEY=/custom/path/to/key ./deploy_gateway.sh "$GATEWAY_IP"
```
`deploy_gateway.sh` automatically runs the local unit test suite, reads your SSH private key path from `terraform/terraform.tfvars`, uploads `bootstrap_assets/` if missing on the VM, configures the non-root `gwadmin` systemd service with `CAP_NET_BIND_SERVICE`, and verifies `GET /healthz`.

### 6. Configure Enterprise Ingress, SSO & LPARs
1. Point your **corporate internal DNS / Load Balancer** (with your corporate CA TLS certificate) to the gateway VM (`:443` or `:8080`), e.g. `https://ibmi-gateway.corp.internal`.
2. Open `https://<your-gateway-domain>/admin` and sign in with the Linux `gateway_admin_user` / `gateway_admin_password` configured in `terraform.tfvars`.
3. Under **IBM i LPARs**, add your IBM i partitions (`host`, Navigator port `2002`, SSH port `22`, and optional role restrictions).
4. Under **Identity & SSO**, configure **Microsoft Entra ID** or **Okta** (register `https://<your-gateway-domain>/auth/oidc/<provider>/callback` in your IdP) and map IdP group names/GUIDs under **Roles & Groups**.

---

## Sizing Guidelines (Linux Gateway LPAR on PowerVS)

| Workload / User Persona | Memory per Active User | CPU Share per Active User |
|---|---|---|
| **Base Linux Gateway OS + Node.js** | `~1.0 – 1.5 GB` | `0.25 core` |
| **Business User** (5250 / Restricted ACS only) | `~350 – 500 MB` | `0.05 – 0.10 core` |
| **Support User** (Full ACS + Navigator + lazy Firefox) | `~600 MB` (`+1.0 GB` when Browser tab opened) | `0.15 – 0.25 core` |
| **Developer** (Full ACS + VS Code + Navigator + lazy Firefox) | `~1.2 – 2.0 GB` | `0.25 – 0.50 core` |

* **PoC / Small Team (1–4 concurrent users)**: `0.5 shared cores`, `8 GB RAM`, `4 GB swap` (default in `terraform/variables.tf`).
* **Production Team (10–25 concurrent users)**: `2–4 shared cores`, `32–64 GB RAM`, `120–250 GB` Tier 3/Tier 1 storage.

---

## Running Unit Tests

```bash
cd gateway
npm install
npm test
```

All services (`AppLogger`, `AuthConfigService`, `OidcService`, `RbacService`, `LparRegistry`, `ToolRegistry`, `SandboxManager`, `RateLimiter`, `UpdateChecker`, `ssl`, and `vncBridge`) are covered by Node.js's built-in test runner (`node --test`).

---

## Further Documentation
* [Architecture & Security Deep Dive](docs/ARCHITECTURE.md)
