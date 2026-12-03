const fs = require('fs');
const config = require('../config/env');

const VALID_TOOL_ID_RE = /^[a-z][a-z0-9_-]{1,24}$/;
const RESERVED_ROUTES = new Set(['/', '/login', '/logout', '/admin', '/api', '/healthz', '/public', '/favicon.ico']);

function buildDefaultTools(targetHost = config.targetHost, targetNavigatorPort = config.targetNavigatorPort) {
  return [
    {
      id: 'acs',
      name: 'IBM Access Client Solutions (Full ACS)',
      shortName: 'IBM ACS',
      type: 'vnc_per_user',
      route: '/websockify-acs',
      iframeUrl: '/vnc.html?autoconnect=true&resize=remote&path=websockify-acs',
      basePort: 5910,
      systemdTemplate: 'user-acs@',
      detectPath: '/opt/ibm-acs/acsbundle.jar',
      description: 'IBM Access Client Solutions desktop suite & 5250 emulator',
      enabled: true,
      builtin: true,
      catalogId: 'acs'
    },
    {
      id: 'navigator',
      name: 'IBM Navigator for i',
      shortName: 'Navigator for i',
      type: 'navigator',
      route: '/Navigator',
      iframeUrl: '/Navigator/',
      target: `http://${targetHost}:${targetNavigatorPort}`,
      stripPrefix: false,
      description: 'Modern IBM i web management console (Port 2002)',
      enabled: true,
      builtin: true,
      catalogId: null
    },
    {
      id: 'vscode',
      name: 'VS Code',
      shortName: 'VS Code',
      type: 'web_per_user',
      route: '/vscode',
      iframeUrl: '/vscode/',
      basePort: 8400,
      systemdTemplate: 'user-vscode@',
      detectPath: '/usr/local/bin/code-server',
      description: 'Browser-native VS Code IDE with Code for IBM i, DB2 & RPGLE',
      enabled: true,
      builtin: true,
      catalogId: 'vscode'
    },
    {
      id: 'browser',
      name: 'Web Browser',
      shortName: 'Web Browser',
      type: 'vnc_per_user',
      route: '/websockify-browser',
      iframeUrl: '/vnc.html?autoconnect=true&resize=remote&path=websockify-browser',
      basePort: 5920,
      systemdTemplate: 'user-browser@',
      detectPath: '/usr/bin/firefox',
      lazyLoad: true,
      description: 'Isolated Linux Firefox desktop browser on PowerVS gateway',
      enabled: true,
      builtin: true,
      catalogId: 'browser'
    }
  ];
}

class ToolRegistry {
  constructor(options = {}) {
    this.toolsFile = options.toolsFile || config.toolsFile;
    this.existsSync = options.existsSync || fs.existsSync;
    this.targetHost = options.targetHost || config.targetHost;
    this.targetNavigatorPort = options.targetNavigatorPort || config.targetNavigatorPort;
    this.tools = this.loadTools();
  }

  loadTools() {
    try {
      if (fs.existsSync(this.toolsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.toolsFile, 'utf8'));
        if (Array.isArray(parsed) && parsed.length > 0) {
          // Auto-migrate legacy python3-websockify ports (6100/6200) to direct Xvnc TCP ports (5910/5920)
          let migrated = false;
          for (const t of parsed) {
            if (t.id === 'acs' && t.basePort === 6100) {
              t.basePort = 5910;
              migrated = true;
            }
            if (t.id === 'browser' && t.basePort === 6200) {
              t.basePort = 5920;
              migrated = true;
            }
          }
          if (migrated) this.saveTools(parsed);
          return parsed;
        }
      }
    } catch (e) {
      console.warn('[tools] Could not parse tools.json, seeding defaults:', e.message);
    }
    const defaults = buildDefaultTools(this.targetHost, this.targetNavigatorPort);
    this.saveTools(defaults);
    return defaults;
  }

  saveTools(toolsArr = this.tools) {
    this.tools = toolsArr;
    try {
      fs.writeFileSync(this.toolsFile, JSON.stringify(toolsArr, null, 2));
    } catch (e) {
      console.error('[tools] Could not persist tools.json:', e.message);
    }
  }

  isInstalled(tool) {
    if (!tool.detectPath) return true;
    try {
      return Boolean(this.existsSync(tool.detectPath));
    } catch (_) {
      return false;
    }
  }

  listTools() {
    return this.tools.map((t) => ({
      ...t,
      installed: this.isInstalled(t)
    }));
  }

  getToolById(id) {
    const t = this.tools.find((item) => item.id === id);
    if (!t) return null;
    return { ...t, installed: this.isInstalled(t) };
  }

  getEntitledTools(allowedToolIds) {
    const allowedSet = new Set(allowedToolIds || []);
    return this.listTools().filter((t) => t.enabled && t.installed && allowedSet.has(t.id));
  }

  findToolByRequestPath(reqPath) {
    if (!reqPath) return null;
    // Match longest route prefix first
    const sorted = [...this.tools].sort((a, b) => (b.route || '').length - (a.route || '').length);
    for (const tool of sorted) {
      if (!tool.route) continue;
      if (reqPath === tool.route || reqPath.startsWith(tool.route + '/')) {
        return { ...tool, installed: this.isInstalled(tool) };
      }
    }
    return null;
  }

  registerTool(toolDef) {
    const id = String(toolDef.id || '').trim().toLowerCase();
    if (!VALID_TOOL_ID_RE.test(id)) {
      throw new Error('Tool ID must be 2–25 lowercase letters, digits, hyphens, or underscores.');
    }
    const name = String(toolDef.name || '').trim();
    if (!name || name.length > 80) {
      throw new Error('Tool name is required (max 80 chars).');
    }

    const type = toolDef.type || 'web_fixed';
    if (!['web_fixed', 'web_per_user', 'vnc_per_user', 'navigator'].includes(type)) {
      throw new Error(`Unsupported tool type: ${type}`);
    }

    let route = String(toolDef.route || `/${id}`).trim();
    if (!route.startsWith('/')) route = '/' + route;
    route = route.replace(/\/+$/, '');
    if (RESERVED_ROUTES.has(route) || route.startsWith('/admin') || route.startsWith('/api')) {
      throw new Error(`Route "${route}" is reserved by the gateway.`);
    }

    // Check duplicate ID or conflicting route (allow upsert if explicitly requested)
    const existingIdx = this.tools.findIndex((t) => t.id === id);
    if (existingIdx !== -1 && !toolDef.allowUpdate) {
      throw new Error(`Tool ID "${id}" already exists.`);
    }
    const routeConflict = this.tools.find((t) => t.route === route && t.id !== id);
    if (routeConflict) {
      throw new Error(`Route "${route}" is already used by tool "${routeConflict.name}".`);
    }

    const entry = {
      id,
      name,
      shortName: String(toolDef.shortName || name).slice(0, 32),
      type,
      route,
      iframeUrl: toolDef.iframeUrl || (type === 'vnc_per_user'
        ? `/vnc.html?autoconnect=true&resize=remote&path=${route.replace(/^\//, '')}`
        : `${route}/`),
      description: String(toolDef.description || '').trim().slice(0, 240),
      enabled: toolDef.enabled !== false,
      builtin: Boolean(toolDef.builtin),
      catalogId: toolDef.catalogId || null,
      lazyLoad: Boolean(toolDef.lazyLoad)
    };

    if (type === 'web_fixed' || type === 'navigator') {
      const target = String(toolDef.target || '').trim();
      if (!/^https?:\/\/[a-zA-Z0-9._-]+(:\d{1,5})?(\/.*)?$/.test(target)) {
        throw new Error('Target URL must be a valid http:// or https:// host[:port] URL.');
      }
      entry.target = target.replace(/\/+$/, '');
      entry.stripPrefix = toolDef.stripPrefix !== false;
    } else {
      const basePort = parseInt(toolDef.basePort, 10);
      if (Number.isNaN(basePort) || basePort < 1024 || basePort > 60000) {
        throw new Error('Base port must be between 1024 and 60000.');
      }
      entry.basePort = basePort;
      if (toolDef.systemdTemplate) {
        const tpl = String(toolDef.systemdTemplate).trim();
        if (!/^[a-z0-9_-]+@$/.test(tpl)) {
          throw new Error('Systemd template must look like "user-myapp@".');
        }
        entry.systemdTemplate = tpl;
      }
      if (toolDef.detectPath) {
        entry.detectPath = String(toolDef.detectPath).trim();
      }
    }

    if (existingIdx !== -1) {
      this.tools[existingIdx] = { ...this.tools[existingIdx], ...entry };
    } else {
      this.tools.push(entry);
    }
    this.saveTools();
    return { ...entry, installed: this.isInstalled(entry) };
  }

  toggleTool(id, enabled) {
    const tool = this.tools.find((t) => t.id === id);
    if (!tool) throw new Error(`Tool "${id}" not found.`);
    tool.enabled = Boolean(enabled);
    this.saveTools();
    return { ...tool, installed: this.isInstalled(tool) };
  }

  deleteTool(id) {
    const idx = this.tools.findIndex((t) => t.id === id);
    if (idx === -1) throw new Error(`Tool "${id}" not found.`);
    if (this.tools[idx].builtin) {
      throw new Error(`Built-in tool "${id}" cannot be deleted; disable it instead.`);
    }
    const [removed] = this.tools.splice(idx, 1);
    this.saveTools();
    return removed;
  }
}

module.exports = new ToolRegistry();
module.exports.ToolRegistry = ToolRegistry;
