const { spawnSync, spawn } = require('child_process');
const { VALID_USERNAME_RE } = require('./linuxAuth');

class SandboxManager {
  constructor(options = {}) {
    this.uidCache = new Map();
    this.customSpawnSync = Boolean(options.spawnSync);
    this.customSpawn = Boolean(options.spawn);
    this.spawnSyncFn = options.spawnSync || spawnSync;
    this.spawnFn = options.spawn || spawn;
  }

  useSudoForSystemctl(isSync = false) {
    if (isSync ? this.customSpawnSync : this.customSpawn) return false;
    return typeof process.getuid === 'function' && process.getuid() !== 0;
  }

  getUserUid(username) {
    if (!VALID_USERNAME_RE.test(username || '')) return null;
    if (this.uidCache.has(username)) return this.uidCache.get(username);
    const res = this.spawnSyncFn('id', ['-u', username], { encoding: 'utf8', timeout: 2000 });
    if (res.status !== 0) return null;
    const uid = parseInt((res.stdout || '').trim(), 10);
    if (Number.isNaN(uid) || uid < 1000 || uid >= 65534) return null;
    this.uidCache.set(username, uid);
    return uid;
  }

  /**
   * Deterministically computes the localhost port for a per-user tool:
   * port = tool.basePort + (UID - 1000)
   */
  resolveToolPort(username, tool) {
    if (!tool || !tool.basePort) return null;
    const uid = this.getUserUid(username);
    if (uid === null) return null;
    const offset = uid - 1000;
    return tool.basePort + offset;
  }

  /**
   * Lazily starts ONLY eager (non-lazyLoad) per-user systemd templates for the tools
   * this user is entitled to. Heavy tools marked lazyLoad (e.g. Firefox) are started
   * on-demand only when the user actually clicks that tab.
   */
  ensureUserToolServices(username, entitledTools, includeLazy = false) {
    if (!VALID_USERNAME_RE.test(username || '')) return [];
    const uid = this.getUserUid(username);
    if (uid === null) return [];

    const units = [];
    for (const tool of entitledTools || []) {
      if (!includeLazy && tool.lazyLoad) continue;
      if (tool.systemdTemplate && /^[a-z0-9_-]+@$/.test(tool.systemdTemplate)) {
        units.push(`${tool.systemdTemplate}${username}`);
      }
    }
    if (units.length === 0) return [];

    try {
      if (this.useSudoForSystemctl(false)) {
        for (const unit of units) {
          const child = this.spawnFn('sudo', ['-n', '/usr/bin/systemctl', 'start', unit], {
            detached: true,
            stdio: 'ignore'
          });
          if (child && typeof child.unref === 'function') child.unref();
        }
      } else {
        const child = this.spawnFn('systemctl', ['start', ...units], {
          detached: true,
          stdio: 'ignore'
        });
        if (child && typeof child.unref === 'function') child.unref();
      }
    } catch (e) {
      console.error(`[sandbox] Failed to start services [${units.join(', ')}]:`, e.message);
    }
    return units;
  }

  ensureSingleToolService(username, tool) {
    if (!tool || !tool.systemdTemplate) return [];
    return this.ensureUserToolServices(username, [tool], true);
  }

  /**
   * Restarts a specific per-user systemd unit ONLY if it is currently active
   * (e.g. immediately applying a role's updated ACS profile).
   */
  restartIfActive(template, usernames) {
    if (!/^[a-z0-9_-]+@$/.test(template || '')) return;
    const validUsers = (usernames || []).filter((u) => VALID_USERNAME_RE.test(u || ''));
    const useSudoSync = this.useSudoForSystemctl(true);
    const useSudoAsync = this.useSudoForSystemctl(false);
    for (const u of validUsers) {
      const unit = `${template}${u}`;
      const check = useSudoSync
        ? this.spawnSyncFn('sudo', ['-n', '/usr/bin/systemctl', 'is-active', '--quiet', unit], { timeout: 2000 })
        : this.spawnSyncFn('systemctl', ['is-active', '--quiet', unit], { timeout: 2000 });
      if (check.status === 0) {
        try {
          const child = useSudoAsync
            ? this.spawnFn('sudo', ['-n', '/usr/bin/systemctl', 'restart', unit], { detached: true, stdio: 'ignore' })
            : this.spawnFn('systemctl', ['restart', unit], { detached: true, stdio: 'ignore' });
          if (child && typeof child.unref === 'function') child.unref();
        } catch (e) {
          console.error(`[sandbox] Failed to restart ${unit}:`, e.message);
        }
      }
    }
  }
}

module.exports = new SandboxManager();
module.exports.SandboxManager = SandboxManager;
