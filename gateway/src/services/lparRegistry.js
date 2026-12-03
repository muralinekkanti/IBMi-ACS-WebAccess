const fs = require('fs');
const config = require('../config/env');

const VALID_LPAR_ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const VALID_HOST_RE = /^[a-zA-Z0-9._-]+$/;

function buildDefaultLpars(targetHost = config.targetHost, targetNavigatorPort = config.targetNavigatorPort) {
  return [
    {
      id: 'ibm-test-1',
      name: 'ibm-test-1',
      host: targetHost,
      navigatorPort: targetNavigatorPort,
      sshPort: 22,
      description: 'Default IBM i LPAR',
      allowedRoles: [],
      enabled: true,
      isDefault: true
    }
  ];
}

class LparRegistry {
  constructor(options = {}) {
    this.lparsFile = options.lparsFile || config.lparsFile;
    this.targetHost = options.targetHost || config.targetHost;
    this.targetNavigatorPort = options.targetNavigatorPort || config.targetNavigatorPort;
    this.lpars = this.loadLpars();
  }

  loadLpars() {
    try {
      if (fs.existsSync(this.lparsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.lparsFile, 'utf8'));
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch (e) {
      console.warn('[lpars] Could not parse lpars.json, seeding defaults:', e.message);
    }
    const defaults = buildDefaultLpars(this.targetHost, this.targetNavigatorPort);
    this.saveLpars(defaults);
    return defaults;
  }

  saveLpars(list = this.lpars) {
    this.lpars = list;
    try {
      fs.writeFileSync(this.lparsFile, JSON.stringify(list, null, 2));
    } catch (e) {
      console.error('[lpars] Could not persist lpars.json:', e.message);
    }
  }

  listLpars() {
    return this.lpars.map((l) => ({ ...l, allowedRoles: [...(l.allowedRoles || [])] }));
  }

  getDefaultLpar() {
    const enabled = this.lpars.filter((l) => l.enabled !== false);
    const pool = enabled.length > 0 ? enabled : this.lpars;
    const def = pool.find((l) => l.isDefault) || pool[0] || null;
    return def ? { ...def, allowedRoles: [...(def.allowedRoles || [])] } : null;
  }

  /**
   * Returns enabled LPARs accessible to a user with the given Linux gw-* roles.
   * An empty allowedRoles array means all workspace roles have access.
   */
  getEntitledLpars(userRoles = []) {
    const roleSet = new Set(userRoles || []);
    return this.listLpars().filter((l) => {
      if (l.enabled === false) return false;
      if (!l.allowedRoles || l.allowedRoles.length === 0) return true;
      return l.allowedRoles.some((r) => roleSet.has(r));
    });
  }

  /**
   * Resolves the currently active LPAR for a workspace session, enforcing entitlement.
   */
  getActiveLparForSession(session, userRoles = []) {
    const entitled = this.getEntitledLpars(userRoles);
    if (entitled.length === 0) return null;
    if (session && session.activeLparId) {
      const match = entitled.find((l) => l.id === session.activeLparId);
      if (match) return match;
    }
    return entitled.find((l) => l.isDefault) || entitled[0];
  }

  validatePort(val, label, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    const n = parseInt(val, 10);
    if (Number.isNaN(n) || n < 1 || n > 65535) {
      throw new Error(`${label} must be between 1 and 65535.`);
    }
    return n;
  }

  normalizeAllowedRoles(roles) {
    if (!roles) return [];
    const arr = Array.isArray(roles) ? roles : String(roles).split(',');
    return [...new Set(arr.map((r) => String(r || '').trim()).filter((r) => /^[a-z0-9_-]{2,32}$/.test(r)))];
  }

  createLpar(def) {
    const id = String(def.id || '').trim().toLowerCase();
    if (!VALID_LPAR_ID_RE.test(id)) {
      throw new Error('LPAR ID must be 2–32 lowercase letters, digits, hyphens, or underscores.');
    }
    if (this.lpars.some((l) => l.id === id)) {
      throw new Error(`LPAR ID "${id}" already exists.`);
    }
    const name = String(def.name || id).trim().slice(0, 64);
    const host = String(def.host || '').trim();
    if (!VALID_HOST_RE.test(host) || host.length > 253) {
      throw new Error('Host must be a valid IP address or hostname.');
    }

    const entry = {
      id,
      name: name || id,
      host,
      navigatorPort: this.validatePort(def.navigatorPort, 'Navigator port', 2002),
      sshPort: this.validatePort(def.sshPort, 'SSH port', 22),
      description: String(def.description || '').trim().slice(0, 160),
      allowedRoles: this.normalizeAllowedRoles(def.allowedRoles),
      enabled: def.enabled !== false,
      isDefault: Boolean(def.isDefault)
    };

    if (entry.isDefault) {
      this.lpars.forEach((l) => { l.isDefault = false; });
    } else if (!this.lpars.some((l) => l.isDefault)) {
      entry.isDefault = true;
    }

    this.lpars.push(entry);
    this.saveLpars();
    return { ...entry, allowedRoles: [...entry.allowedRoles] };
  }

  updateLpar(id, patch = {}) {
    const target = this.lpars.find((l) => l.id === id);
    if (!target) {
      throw new Error(`LPAR "${id}" not found.`);
    }
    if (patch.name !== undefined) {
      const name = String(patch.name).trim().slice(0, 64);
      if (!name) throw new Error('LPAR name cannot be empty.');
      target.name = name;
    }
    if (patch.host !== undefined) {
      const host = String(patch.host).trim();
      if (!VALID_HOST_RE.test(host) || host.length > 253) {
        throw new Error('Host must be a valid IP address or hostname.');
      }
      target.host = host;
    }
    if (patch.navigatorPort !== undefined) {
      target.navigatorPort = this.validatePort(patch.navigatorPort, 'Navigator port', 2002);
    }
    if (patch.sshPort !== undefined) {
      target.sshPort = this.validatePort(patch.sshPort, 'SSH port', 22);
    }
    if (patch.description !== undefined) {
      target.description = String(patch.description).trim().slice(0, 160);
    }
    if (patch.allowedRoles !== undefined) {
      target.allowedRoles = this.normalizeAllowedRoles(patch.allowedRoles);
    }
    if (patch.enabled !== undefined) {
      target.enabled = Boolean(patch.enabled);
    }
    if (patch.isDefault === true) {
      this.lpars.forEach((l) => { l.isDefault = l.id === id; });
    }
    this.saveLpars();
    return { ...target, allowedRoles: [...target.allowedRoles] };
  }

  deleteLpar(id) {
    if (this.lpars.length <= 1) {
      throw new Error('Cannot delete the last remaining IBM i LPAR.');
    }
    const idx = this.lpars.findIndex((l) => l.id === id);
    if (idx === -1) {
      throw new Error(`LPAR "${id}" not found.`);
    }
    const [removed] = this.lpars.splice(idx, 1);
    if (removed.isDefault && this.lpars.length > 0) {
      const nextDefault = this.lpars.find((l) => l.enabled !== false) || this.lpars[0];
      nextDefault.isDefault = true;
    }
    this.saveLpars();
    return removed;
  }
}

module.exports = new LparRegistry();
module.exports.LparRegistry = LparRegistry;
