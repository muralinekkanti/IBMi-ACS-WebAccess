const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const config = require('../config/env');
const toolRegistry = require('./toolRegistry');
const auditLogger = require('./auditLogger');
const updateChecker = require('./updateChecker');

/**
 * Curated App Catalog Blueprints (Pre-Vetted, ppc64le-Compatible Recipes)
 *
 * Security Principle:
 * - NO RPM uploads and NO arbitrary shell commands from the browser.
 * - Admin can ONLY trigger whitelisted blueprint scripts stored in gateway/catalog/<id>/install.sh
 *   and configure safe, validated parameters (e.g., IBM i host, ACS mode, extension selection).
 */
const CATALOG_BLUEPRINTS = [
  {
    id: 'acs',
    name: 'IBM Access Client Solutions (ACS)',
    category: 'IBM i Desktop',
    description: 'Java Swing IBM ACS suite & 5250 emulator rendered via per-user Xvnc/noVNC sandboxes. Feature modes (Full vs 5250-Only vs Printer Output) are configured per role under Roles & Groups.',
    detectPath: '/opt/ibm-acs/acsbundle.jar',
    scriptPath: 'acs/install.sh',
    toolDefinition: {
      id: 'acs',
      name: 'IBM Access Client Solutions (Full ACS)',
      shortName: 'IBM ACS',
      type: 'vnc_per_user',
      route: '/websockify-acs',
      basePort: 5910,
      systemdTemplate: 'user-acs@',
      detectPath: '/opt/ibm-acs/acsbundle.jar',
      catalogId: 'acs',
      builtin: true
    },
    options: []
  },
  {
    id: 'vscode',
    name: 'VS Code in Browser (code-server)',
    category: 'Developer IDE',
    description: 'Browser-native VS Code with ppc64le patches and pre-seeded Code for IBM i extensions.',
    detectPath: '/usr/local/bin/code-server',
    scriptPath: 'vscode/install.sh',
    toolDefinition: {
      id: 'vscode',
      name: 'VS Code',
      shortName: 'VS Code',
      type: 'web_per_user',
      route: '/vscode',
      basePort: 8400,
      systemdTemplate: 'user-vscode@',
      detectPath: '/usr/local/bin/code-server',
      catalogId: 'vscode',
      builtin: true
    },
    options: [
      {
        key: 'IBMI_HOST',
        label: 'Default IBM i LPAR Host',
        type: 'text',
        default: config.targetHost
      },
      {
        key: 'INSTALL_IBMI_EXTS',
        label: 'Install IBM i Extensions (Code for IBM i, DB2i, RPGLE)',
        type: 'checkbox',
        default: true
      }
    ]
  },
  {
    id: 'browser',
    name: 'Isolated Linux Web Browser (Firefox)',
    category: 'Remote Browser',
    description: 'Sandboxed Firefox desktop per user to access internal IBM i HTTP services safely.',
    detectPath: '/usr/bin/firefox',
    scriptPath: 'browser/install.sh',
    toolDefinition: {
      id: 'browser',
      name: 'Web Browser',
      shortName: 'Web Browser',
      type: 'vnc_per_user',
      route: '/websockify-browser',
      basePort: 5920,
      systemdTemplate: 'user-browser@',
      detectPath: '/usr/bin/firefox',
      lazyLoad: true,
      catalogId: 'browser',
      builtin: true
    },
    options: [
      {
        key: 'START_URL',
        label: 'Default Home Page URL',
        type: 'text',
        default: 'https://www.google.com'
      }
    ]
  },
  {
    id: 'bob',
    name: 'IBM Bob Web IDE',
    category: 'AI & Modernization IDE',
    description: 'Dedicated IBM Bob extension workspace running on isolated per-user code-server ports (8500+).',
    detectPath: '/opt/ibm-bob-ide/extensions/bob-code',
    scriptPath: 'bob/install.sh',
    toolDefinition: {
      id: 'bob',
      name: 'IBM Bob',
      shortName: 'IBM Bob',
      type: 'web_per_user',
      route: '/bob',
      basePort: 8500,
      systemdTemplate: 'user-bob@',
      detectPath: '/opt/ibm-bob-ide/extensions/bob-code',
      catalogId: 'bob',
      builtin: false
    },
    options: []
  }
];

class CatalogInstaller {
  constructor(options = {}) {
    this.catalogDir = options.catalogDir || config.catalogDir;
    this.jobs = new Map(); // jobId -> { id, blueprintId, status, logs[], startedAt, finishedAt, actor }
  }

  listCatalog() {
    const updateStatus = updateChecker.getStatus();
    return CATALOG_BLUEPRINTS.map((bp) => {
      const installed = bp.detectPath ? fs.existsSync(bp.detectPath) : true;
      const registered = Boolean(toolRegistry.getToolById(bp.id));
      const activeJob = Array.from(this.jobs.values()).find(
        (j) => j.blueprintId === bp.id && j.status === 'running'
      );
      const uInfo = (updateStatus.tools && updateStatus.tools[bp.id]) || {};
      return {
        id: bp.id,
        name: bp.name,
        category: bp.category,
        description: bp.description,
        installed,
        registered,
        installing: Boolean(activeJob),
        activeJobId: activeJob ? activeJob.id : null,
        installedVersion: uInfo.installedVersion || null,
        availableVersion: uInfo.availableVersion || null,
        updateAvailable: Boolean(uInfo.updateAvailable),
        offline: Boolean(uInfo.offline),
        options: bp.options
      };
    });
  }

  sanitizeParam(key, rawValue) {
    const val = String(rawValue ?? '').trim();
    if (key === 'IBMI_HOST') {
      if (!/^[a-zA-Z0-9._-]+$/.test(val)) throw new Error('Invalid IBM i host name or IP.');
      return val;
    }
    if (key === 'START_URL') {
      if (!/^https?:\/\/[a-zA-Z0-9._:/?&#=-]+$/.test(val)) throw new Error('Invalid start URL.');
      return val;
    }
    if (key === 'INSTALL_IBMI_EXTS' || key === 'UPGRADE_SW') {
      return val === 'true' || rawValue === true ? 'true' : 'false';
    }
    throw new Error(`Unsupported parameter "${key}".`);
  }

  startInstall(blueprintId, params = {}, actor = 'admin', clientIp = '127.0.0.1') {
    const bp = CATALOG_BLUEPRINTS.find((b) => b.id === blueprintId);
    if (!bp) {
      throw new Error(`Unknown catalog blueprint "${blueprintId}".`);
    }

    const alreadyRunning = Array.from(this.jobs.values()).find(
      (j) => j.blueprintId === blueprintId && j.status === 'running'
    );
    if (alreadyRunning) {
      return alreadyRunning;
    }

    const scriptAbs = path.join(this.catalogDir, bp.scriptPath);
    if (!fs.existsSync(scriptAbs)) {
      throw new Error(`Catalog installer script missing on server: ${bp.scriptPath}`);
    }

    const upgradeSw = this.sanitizeParam('UPGRADE_SW', params.UPGRADE_SW === true || params.UPGRADE_SW === 'true');
    const safeEnv = { ...process.env, IBMI_HOST: config.targetHost, UPGRADE_SW: upgradeSw };
    for (const opt of bp.options) {
      const provided = params[opt.key] !== undefined ? params[opt.key] : opt.default;
      safeEnv[opt.key] = this.sanitizeParam(opt.key, provided);
    }

    const actionLabel = upgradeSw === 'true' ? 'Upgrading software' : 'Starting curated blueprint';
    const jobId = 'job_' + crypto.randomBytes(4).toString('hex');
    const job = {
      id: jobId,
      blueprintId: bp.id,
      name: bp.name,
      status: 'running',
      logs: [`[${new Date().toISOString()}] ${actionLabel}: ${bp.name} (initiated by ${actor})`],
      startedAt: Date.now(),
      finishedAt: null,
      exitCode: null,
      actor
    };
    this.jobs.set(jobId, job);

    auditLogger.log({
      sessionId: 'catalog',
      username: actor,
      ip: clientIp,
      location: 'Admin Console',
      device: 'Catalog Installer',
      event: upgradeSw === 'true' ? 'CATALOG_UPGRADE_START' : 'CATALOG_INSTALL_START',
      details: `${actionLabel} "${bp.name}" (${jobId})`
    });

    const isNonRoot = typeof process.getuid === 'function' && process.getuid() !== 0;
    const child = isNonRoot
      ? spawn('sudo', ['-n', '--preserve-env=IBMI_HOST,START_URL,INSTALL_IBMI_EXTS,UPGRADE_SW', '/bin/bash', scriptAbs], {
          env: safeEnv,
          stdio: ['ignore', 'pipe', 'pipe']
        })
      : spawn('/bin/bash', [scriptAbs], {
          env: safeEnv,
          stdio: ['ignore', 'pipe', 'pipe']
        });

    const appendLog = (chunk) => {
      const lines = chunk.toString('utf8').split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        job.logs.push(line);
        if (job.logs.length > 500) job.logs.shift();
      }
    };

    child.stdout.on('data', appendLog);
    child.stderr.on('data', appendLog);

    child.on('close', (code) => {
      job.exitCode = code;
      job.finishedAt = Date.now();
      if (code === 0) {
        job.status = 'success';
        job.logs.push(`[${new Date().toISOString()}] Blueprint "${bp.name}" completed successfully.`);
        try {
          toolRegistry.registerTool({
            ...bp.toolDefinition,
            enabled: true,
            allowUpdate: true
          });
        } catch (e) {
          job.logs.push(`[warn] Tool registry update notice: ${e.message}`);
        }
        auditLogger.log({
          sessionId: 'catalog',
          username: actor,
          ip: clientIp,
          location: 'Admin Console',
          device: 'Catalog Installer',
          event: upgradeSw === 'true' ? 'CATALOG_UPGRADE_SUCCESS' : 'CATALOG_INSTALL_SUCCESS',
          details: `${upgradeSw === 'true' ? 'Upgraded' : 'Installed & configured'} "${bp.name}" (${jobId})`
        });
        updateChecker.checkAll().catch(() => {});
      } else {
        job.status = 'failed';
        job.logs.push(`[${new Date().toISOString()}] Blueprint exited with error code ${code}.`);
        auditLogger.log({
          sessionId: 'catalog',
          username: actor,
          ip: clientIp,
          location: 'Admin Console',
          device: 'Catalog Installer',
          event: 'CATALOG_INSTALL_FAILED',
          details: `Failed installing "${bp.name}" (exit code ${code})`
        });
      }
    });

    return job;
  }

  getJob(jobId) {
    return this.jobs.get(jobId) || null;
  }

  listJobs() {
    return Array.from(this.jobs.values()).sort((a, b) => b.startedAt - a.startedAt).slice(0, 20);
  }
}

module.exports = new CatalogInstaller();
