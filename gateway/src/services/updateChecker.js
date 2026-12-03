const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../config/env');

function execFileAsync(cmd, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: 'utf8', timeout }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || '')
      });
    });
  });
}

function compareVersions(a, b) {
  if (!a || !b) return 0;
  const norm = (v) =>
    String(v)
      .trim()
      .replace(/^v/i, '')
      .split(/[-+]/)[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const pa = norm(a);
  const pb = norm(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function parseDnfCheckUpdate(stdout) {
  const updates = {};
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('Last metadata') || line.startsWith('Obsoleting')) continue;
    const parts = line.split(/\s+/);
    if (parts.length >= 3 && parts[0].includes('.')) {
      const pkgName = parts[0].replace(/\.[^.]+$/, '');
      const ver = parts[1].replace(/^\d+:/, '').split('-')[0];
      if (pkgName && ver && /^\d/.test(ver)) {
        updates[pkgName] = ver;
      }
    }
  }
  return updates;
}

class UpdateChecker {
  constructor(options = {}) {
    this.statusFile = options.statusFile || config.updateStatusFile;
    this.intervalMs = options.intervalMs || config.updateCheckIntervalMs;
    this.execFn = options.execFn || execFileAsync;
    this.fetchFn = options.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.fsModule = options.fsModule || fs;
    this.timer = null;
    this.bootTimer = null;
    this.inFlight = null;
    this.state = this.loadCached();
  }

  loadCached() {
    try {
      if (this.fsModule.existsSync(this.statusFile)) {
        const parsed = JSON.parse(this.fsModule.readFileSync(this.statusFile, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.tools) {
          return { ...parsed, checking: false };
        }
      }
    } catch (e) {
      console.warn('[updates] Could not read cached update-status.json:', e.message);
    }
    return {
      lastCheckedAt: null,
      checking: false,
      totalUpdates: 0,
      tools: {}
    };
  }

  saveCached() {
    try {
      const dir = path.dirname(this.statusFile);
      if (this.fsModule.existsSync(dir)) {
        const toSave = { ...this.state, checking: false };
        this.fsModule.writeFileSync(this.statusFile, JSON.stringify(toSave, null, 2));
      }
    } catch (e) {
      console.warn('[updates] Could not persist update-status.json:', e.message);
    }
  }

  getStatus() {
    return {
      ...this.state,
      checking: Boolean(this.inFlight)
    };
  }

  async getRpmVersion(pkg) {
    const res = await this.execFn('rpm', ['-q', '--qf', '%{VERSION}', pkg], 4000);
    if (res.code !== 0) return null;
    const v = res.stdout.trim();
    return v && !v.includes('not installed') ? v : null;
  }

  async fetchJson(url, timeoutMs = 6000) {
    if (!this.fetchFn) return null;
    try {
      const res = await this.fetchFn(url, {
        headers: { 'User-Agent': 'ibmi-web-gateway/2.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (_) {
      return null;
    }
  }

  async getNoVncInstalledVersion() {
    try {
      const pkgPath = '/usr/share/novnc/package.json';
      if (this.fsModule.existsSync(pkgPath)) {
        const pkg = JSON.parse(this.fsModule.readFileSync(pkgPath, 'utf8'));
        if (pkg && pkg.version) return String(pkg.version).trim();
      }
    } catch (_) {}
    return null;
  }

  async getAcsJarInfo() {
    const jarPath = '/opt/ibm-acs/acsbundle.jar';
    if (!this.fsModule.existsSync(jarPath)) return null;
    try {
      const stat = this.fsModule.statSync(jarPath);
      return `staged (${stat.mtime.toISOString().slice(0, 10)})`;
    } catch (_) {
      return 'installed';
    }
  }

  async checkAll() {
    if (this.inFlight) return this.inFlight;
    this.state.checking = true;

    this.inFlight = (async () => {
      try {
        // 1. Query OS/EPEL RPM updates in a single non-root dnf check-update call
        const rpmPkgs = ['firefox', 'xdotool', 'tigervnc-server', 'openbox', 'java-17-openjdk'];
        const [
          dnfRes,
          javaVer,
          vncVer,
          firefoxVer,
          codeRes,
          noVncInstalled,
          acsJarInfo,
          npmCodeServer,
          ghNoVnc,
          npmBob
        ] = await Promise.all([
          this.execFn('dnf', ['check-update', '-q', ...rpmPkgs], 25000),
          this.getRpmVersion('java-17-openjdk'),
          this.getRpmVersion('tigervnc-server'),
          this.getRpmVersion('firefox'),
          this.execFn('/usr/local/bin/code-server', ['--version'], 5000),
          this.getNoVncInstalledVersion(),
          this.getAcsJarInfo(),
          this.fetchJson('https://registry.npmjs.org/code-server/latest'),
          this.fetchJson('https://api.github.com/repos/novnc/noVNC/releases/latest'),
          this.fetchJson('https://registry.npmjs.org/@ibm/bob/latest')
        ]);

        const dnfUpdates = dnfRes.code === 100 ? parseDnfCheckUpdate(dnfRes.stdout) : {};
        const noVncLatest = ghNoVnc?.tag_name ? String(ghNoVnc.tag_name).replace(/^v/i, '').trim() : null;

        // --- ACS Runtime & noVNC ---
        const acsInstalledParts = [];
        if (acsJarInfo) acsInstalledParts.push(`ACS ${acsJarInfo}`);
        if (javaVer) acsInstalledParts.push(`Java ${javaVer}`);
        if (vncVer) acsInstalledParts.push(`TigerVNC ${vncVer}`);
        if (noVncInstalled) acsInstalledParts.push(`noVNC ${noVncInstalled}`);

        const acsUpdates = [];
        if (javaVer && dnfUpdates['java-17-openjdk'] && compareVersions(dnfUpdates['java-17-openjdk'], javaVer) > 0) {
          acsUpdates.push(`Java ${dnfUpdates['java-17-openjdk']}`);
        }
        if (vncVer && dnfUpdates['tigervnc-server'] && compareVersions(dnfUpdates['tigervnc-server'], vncVer) > 0) {
          acsUpdates.push(`TigerVNC ${dnfUpdates['tigervnc-server']}`);
        }
        if (noVncInstalled && noVncLatest && compareVersions(noVncLatest, noVncInstalled) > 0) {
          acsUpdates.push(`noVNC ${noVncLatest}`);
        }

        // --- VS Code (code-server) ---
        const codeInstalled = codeRes.code === 0 ? (codeRes.stdout.trim().split(/\s+/)[0] || null) : null;
        const codeLatest = npmCodeServer?.version ? String(npmCodeServer.version).trim() : null;
        const codeHasUpdate = Boolean(codeInstalled && codeLatest && compareVersions(codeLatest, codeInstalled) > 0);

        // --- Web Browser (Firefox) ---
        const ffLatest = dnfUpdates.firefox || null;
        const ffHasUpdate = Boolean(firefoxVer && ffLatest && compareVersions(ffLatest, firefoxVer) > 0);

        // --- IBM Bob ---
        let bobInstalled = null;
        try {
          const bobPkg = '/opt/ibm-bob-ide/extensions/bob-code/package.json';
          if (this.fsModule.existsSync(bobPkg)) {
            bobInstalled = JSON.parse(this.fsModule.readFileSync(bobPkg, 'utf8')).version || 'installed';
          }
        } catch (_) {}
        const bobLatest = npmBob?.version ? String(npmBob.version).trim() : null;
        const bobHasUpdate = Boolean(bobInstalled && bobLatest && compareVersions(bobLatest, bobInstalled) > 0);

        const tools = {
          acs: {
            installedVersion: acsInstalledParts.join(' · ') || null,
            availableVersion: acsUpdates.length > 0 ? acsUpdates.join(' · ') : (acsInstalledParts.length ? 'Up to date (ACS jar manual via IBM ESS)' : null),
            updateAvailable: acsUpdates.length > 0,
            offline: !ghNoVnc && dnfRes.code !== 0 && dnfRes.code !== 100
          },
          vscode: {
            installedVersion: codeInstalled ? `code-server ${codeInstalled}` : null,
            availableVersion: codeLatest ? `code-server ${codeLatest}` : null,
            updateAvailable: codeHasUpdate,
            offline: !codeLatest
          },
          browser: {
            installedVersion: firefoxVer ? `Firefox ${firefoxVer}` : null,
            availableVersion: ffLatest ? `Firefox ${ffLatest}` : (firefoxVer ? `Firefox ${firefoxVer}` : null),
            updateAvailable: ffHasUpdate,
            offline: dnfRes.code !== 0 && dnfRes.code !== 100
          },
          bob: {
            installedVersion: bobInstalled ? `Bob ${bobInstalled}` : null,
            availableVersion: bobLatest ? `Bob ${bobLatest}` : null,
            updateAvailable: bobHasUpdate,
            offline: !bobLatest
          }
        };

        const totalUpdates = Object.values(tools).filter((t) => t.updateAvailable).length;
        this.state = {
          lastCheckedAt: Date.now(),
          checking: false,
          totalUpdates,
          tools
        };
        this.saveCached();
        return this.getStatus();
      } finally {
        this.inFlight = null;
        this.state.checking = false;
      }
    })();

    return this.inFlight;
  }

  startPeriodicChecks() {
    this.stopPeriodicChecks();
    // Run an initial background check 15s after startup if cache is missing or older than 6 hours
    const sixHours = 6 * 60 * 60 * 1000;
    const isStale = !this.state.lastCheckedAt || (Date.now() - this.state.lastCheckedAt) > sixHours;
    if (isStale) {
      this.bootTimer = setTimeout(() => {
        this.checkAll().catch((e) => console.warn('[updates] Background check failed:', e.message));
      }, 15000);
      if (this.bootTimer.unref) this.bootTimer.unref();
    }
    this.timer = setInterval(() => {
      this.checkAll().catch((e) => console.warn('[updates] Periodic check failed:', e.message));
    }, this.intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  stopPeriodicChecks() {
    if (this.bootTimer) { clearTimeout(this.bootTimer); this.bootTimer = null; }
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }
}

module.exports = new UpdateChecker();
module.exports.UpdateChecker = UpdateChecker;
module.exports.compareVersions = compareVersions;
module.exports.parseDnfCheckUpdate = parseDnfCheckUpdate;
