const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR || '/opt/ibmi-web-console';

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const idx = line.indexOf('=');
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch (e) {
    console.warn(`[config] Could not read env file ${filePath}:`, e.message);
  }
}

// Load optional .env from data dir or project root
loadDotEnv(path.join(DATA_DIR, 'gateway.env'));
loadDotEnv(path.join(__dirname, '../../.env'));

let fileConfig = {};
try {
  const cfgPath = path.join(DATA_DIR, 'config.json');
  if (fs.existsSync(cfgPath)) {
    fileConfig = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  }
} catch (e) {
  console.warn('[config] Using default config:', e.message);
}

const gatewayAdminUser = (process.env.GATEWAY_ADMIN_USER || fileConfig.admin_user || 'gwadmin').trim();
const extraHiddenUsers = String(process.env.HIDDEN_LINUX_USERS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const config = {
  port: parseInt(process.env.PORT || fileConfig.port || '8080', 10),
  httpsPort: parseInt(process.env.HTTPS_PORT || fileConfig.https_port || '443', 10),
  tlsGroups: (process.env.TLS_GROUPS || fileConfig.tls_groups || '').trim(),
  targetHost: process.env.IBMI_HOST || fileConfig.ibmi_ip || '192.168.1.100',
  targetNavigatorPort: parseInt(process.env.IBMI_NAVIGATOR_PORT || '2002', 10),
  dataDir: DATA_DIR,
  logDir: process.env.LOG_DIR || path.join(DATA_DIR, 'logs'),
  logMaxBytes: parseInt(process.env.LOG_MAX_SIZE_MB || '10', 10) * 1024 * 1024,
  logMaxFiles: parseInt(process.env.LOG_MAX_FILES || '5', 10),
  auditLogFile: path.join(DATA_DIR, 'audit.log'),
  rolesFile: path.join(DATA_DIR, 'roles.json'),
  toolsFile: path.join(DATA_DIR, 'tools.json'),
  lparsFile: path.join(DATA_DIR, 'lpars.json'),
  authConfigFile: path.join(DATA_DIR, 'auth.json'),
  updateStatusFile: path.join(DATA_DIR, 'update-status.json'),
  updateCheckIntervalMs: parseInt(process.env.UPDATE_CHECK_INTERVAL_HOURS || '24', 10) * 60 * 60 * 1000,
  gatewayAdminUser,
  hiddenLinuxUsers: [...new Set(['root', 'sa', 'cloud-user', gatewayAdminUser, ...extraHiddenUsers])],
  catalogDir: path.join(__dirname, '../../catalog'),
  roleGroupPrefix: process.env.ROLE_GROUP_PREFIX || 'gw-',
  adminRoleGroup: process.env.ADMIN_ROLE_GROUP || 'gw-admin',
  rateLimitWindowMs: parseInt(process.env.LOGIN_RATE_LIMIT_WINDOW_MS || '60000', 10),
  rateLimitMaxAttempts: parseInt(process.env.LOGIN_RATE_LIMIT_MAX_ATTEMPTS || '10', 10),
  sessionTtlMs: parseInt(process.env.SESSION_TTL_HOURS || '168', 10) * 60 * 60 * 1000,
  adminSessionTtlMs: parseInt(process.env.ADMIN_SESSION_TTL_HOURS || '24', 10) * 60 * 60 * 1000
};

module.exports = config;
