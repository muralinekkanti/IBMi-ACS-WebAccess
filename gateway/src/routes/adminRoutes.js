const express = require('express');
const config = require('../config/env');
const authConfigService = require('../services/authConfigService');
const oidcService = require('../services/oidcService');
const rbacService = require('../services/rbacService');
const toolRegistry = require('../services/toolRegistry');
const lparRegistry = require('../services/lparRegistry');
const catalogInstaller = require('../services/catalogInstaller');
const updateChecker = require('../services/updateChecker');
const sandboxManager = require('../services/sandboxManager');
const sessionStore = require('../services/sessionStore');
const auditLogger = require('../services/auditLogger');
const geoipService = require('../services/geoipService');
const { parseCookies, getClientDetails } = require('../middleware/clientContext');
const { getAuthenticatedAdminSession, requireAdmin } = require('../middleware/authGuard');
const { handleLoginPost } = require('./authRoutes');

const router = express.Router();
const urlencodedParser = express.urlencoded({ extended: false });
const jsonParser = express.json();

// Admin Login & Logout
router.get('/admin/login', (req, res) => {
  if (getAuthenticatedAdminSession(req)) return res.redirect('/admin');
  const authCfg = authConfigService.getPublicConfig();
  res.render('admin-login', {
    errorCode: req.query.error || null,
    activeMethod: authCfg.activeMethod,
    adminRoleGroup: config.adminRoleGroup
  });
});

router.post('/admin/login', urlencodedParser, (req, res) => handleLoginPost(req, res, 'admin'));

router.get('/admin/logout', (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  sessionStore.deleteAdminSession(cookies.ibmi_admin_token);
  res.setHeader('Set-Cookie', 'ibmi_admin_token=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax');
  return res.redirect('/admin/login');
});

// Admin Dashboard UI (Protected)
router.get('/admin', requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  const defLpar = lparRegistry.getDefaultLpar();
  res.render('admin-dashboard', {
    adminUsername: req.currentAdmin,
    targetHost: defLpar ? `${defLpar.name} (${defLpar.host})` : config.targetHost,
    roleGroupPrefix: config.roleGroupPrefix,
    adminRoleGroup: config.adminRoleGroup
  });
});

// ==============================================================================
// Admin API: Sessions & Audit Telemetry
// ==============================================================================
router.get('/admin/api/data', requireAdmin, (req, res) => {
  const toolsById = Object.fromEntries(toolRegistry.listTools().map((t) => [t.id, t.name]));
  const lparsById = Object.fromEntries(lparRegistry.listLpars().map((l) => [l.id, l]));
  const activeSessions = sessionStore.getAllActive((ip) => geoipService.getCachedLocation(ip)).map((s) => {
    const lpar = s.activeLparId ? lparsById[s.activeLparId] : null;
    return {
      ...s,
      activeLparLabel: lpar ? `${lpar.name} (${lpar.host})` : null,
      currentTabLabel: s.isAdmin ? 'Admin Console' : toolsById[s.currentTab] || s.currentTab
    };
  });

  res.json({
    serverTime: Date.now(),
    targetHost: lparRegistry.getDefaultLpar()?.host || config.targetHost,
    lparCount: lparRegistry.listLpars().filter((l) => l.enabled !== false).length,
    updatesAvailable: updateChecker.getStatus().totalUpdates || 0,
    adminUser: req.currentAdmin,
    activeCount: activeSessions.length,
    sessions: activeSessions,
    auditLogs: auditLogger.getRecent(500)
  });
});

router.post('/admin/api/revoke-session', requireAdmin, jsonParser, (req, res) => {
  const { sessionId } = req.body || {};
  const revoked = sessionStore.revokeUserSessionById(sessionId);
  if (!revoked) {
    return res.status(404).json({ error: 'Session not found or already expired' });
  }
  auditLogger.log({
    sessionId: revoked.sessionId,
    username: revoked.username,
    ip: revoked.ip,
    location: revoked.location,
    device: revoked.device,
    event: 'SESSION_REVOKED',
    details: `Session terminated by administrator (${req.currentAdmin})`
  });
  res.json({ ok: true, revokedSessionId: sessionId });
});

// ==============================================================================
// Admin API: Linux-Native RBAC Roles (gw-*) & Users
// ==============================================================================
router.get('/admin/api/roles', requireAdmin, (req, res) => {
  res.json({
    roles: rbacService.listRoles(),
    tools: toolRegistry.listTools()
  });
});

router.post('/admin/api/roles', requireAdmin, jsonParser, (req, res) => {
  const client = getClientDetails(req);
  try {
    const role = rbacService.createRole(req.body || {});
    auditLogger.log({
      sessionId: req.adminSession.sessionId,
      username: req.currentAdmin,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'ROLE_CREATED',
      details: `Created Linux role group ${role.group} (${role.label})`
    });
    res.status(201).json({ ok: true, role });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.put('/admin/api/roles/:group', requireAdmin, jsonParser, (req, res) => {
  const client = getClientDetails(req);
  try {
    const prevAcsMode = rbacService.roles[req.params.group]?.acsMode;
    const role = rbacService.updateRole(req.params.group, req.body || {});
    if (req.body?.acsMode !== undefined && req.body.acsMode !== prevAcsMode) {
      const members = rbacService.getRoleMembers(req.params.group);
      sandboxManager.restartIfActive('user-acs@', members);
    }
    auditLogger.log({
      sessionId: req.adminSession.sessionId,
      username: req.currentAdmin,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'ROLE_UPDATED',
      details: `Updated role ${role.group} (acsMode: ${role.acsMode || 'full'}, tools: [${(role.tools || []).join(', ')}])`
    });
    res.json({ ok: true, role });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.delete('/admin/api/roles/:group', requireAdmin, (req, res) => {
  const client = getClientDetails(req);
  try {
    const result = rbacService.deleteRole(req.params.group);
    auditLogger.log({
      sessionId: req.adminSession.sessionId,
      username: req.currentAdmin,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'ROLE_DELETED',
      details: `Deleted role group ${req.params.group}`
    });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.get('/admin/api/users', requireAdmin, (req, res) => {
  res.json({
    users: rbacService.listVisibleUsersWithRoles(),
    roles: rbacService.listRoles()
  });
});

router.post('/admin/api/users', requireAdmin, jsonParser, (req, res) => {
  const client = getClientDetails(req);
  try {
    const created = rbacService.createUser(req.body || {});
    auditLogger.log({
      sessionId: req.adminSession.sessionId,
      username: req.currentAdmin,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'USER_CREATED',
      details: `Provisioned Linux user "${created.username}" in [${created.roles.join(', ')}]`
    });
    res.status(201).json({ ok: true, user: created });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.put('/admin/api/users/:username/roles', requireAdmin, jsonParser, (req, res) => {
  const client = getClientDetails(req);
  try {
    const result = rbacService.setUserRoles(req.params.username, req.body?.roles);
    // Restart user's ACS sandbox if active so role-based ACS mode updates immediately
    sandboxManager.restartIfActive('user-acs@', [result.username]);
    auditLogger.log({
      sessionId: req.adminSession.sessionId,
      username: req.currentAdmin,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'USER_ROLES_UPDATED',
      details: `Set roles for "${result.username}" to [${result.roles.join(', ') || 'none'}]`
    });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.put('/admin/api/users/:username/lock', requireAdmin, jsonParser, (req, res) => {
  const client = getClientDetails(req);
  try {
    const locked = Boolean(req.body?.locked);
    const result = rbacService.setUserLocked(req.params.username, locked, req.currentAdmin);
    if (locked) {
      sessionStore.revokeAllForUser(req.params.username);
    }
    auditLogger.log({
      sessionId: req.adminSession.sessionId,
      username: req.currentAdmin,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: locked ? 'USER_LOCKED' : 'USER_UNLOCKED',
      details: `${locked ? 'Locked' : 'Unlocked'} Linux account "${req.params.username}"`
    });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ==============================================================================
// Admin API: Tool Registry & Curated App Catalog
// ==============================================================================
router.get('/admin/api/tools', requireAdmin, (req, res) => {
  res.json({ tools: toolRegistry.listTools() });
});

router.post('/admin/api/tools', requireAdmin, jsonParser, (req, res) => {
  const client = getClientDetails(req);
  try {
    const tool = toolRegistry.registerTool(req.body || {});
    auditLogger.log({
      sessionId: req.adminSession.sessionId,
      username: req.currentAdmin,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'TOOL_REGISTERED',
      details: `Registered tool "${tool.name}" (${tool.type} @ ${tool.route})`
    });
    res.status(201).json({ ok: true, tool });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.patch('/admin/api/tools/:id', requireAdmin, jsonParser, (req, res) => {
  const client = getClientDetails(req);
  try {
    const tool = toolRegistry.toggleTool(req.params.id, req.body?.enabled);
    auditLogger.log({
      sessionId: req.adminSession.sessionId,
      username: req.currentAdmin,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: tool.enabled ? 'TOOL_ENABLED' : 'TOOL_DISABLED',
      details: `${tool.enabled ? 'Enabled' : 'Disabled'} tool "${tool.name}"`
    });
    res.json({ ok: true, tool });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.delete('/admin/api/tools/:id', requireAdmin, (req, res) => {
  const client = getClientDetails(req);
  try {
    const removed = toolRegistry.deleteTool(req.params.id);
    auditLogger.log({
      sessionId: req.adminSession.sessionId,
      username: req.currentAdmin,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'TOOL_DELETED',
      details: `Removed custom tool "${removed.name}" (${removed.id})`
    });
    res.json({ ok: true, removed });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.get('/admin/api/catalog', requireAdmin, (req, res) => {
  res.json({
    catalog: catalogInstaller.listCatalog(),
    jobs: catalogInstaller.listJobs(),
    updateStatus: updateChecker.getStatus()
  });
});

router.post('/admin/api/catalog/check-updates', requireAdmin, async (req, res) => {
  try {
    const updateStatus = await updateChecker.checkAll();
    res.json({
      ok: true,
      updateStatus,
      catalog: catalogInstaller.listCatalog()
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post('/admin/api/catalog/:id/install', requireAdmin, jsonParser, (req, res) => {
  const client = getClientDetails(req);
  try {
    const job = catalogInstaller.startInstall(req.params.id, req.body || {}, req.currentAdmin, client.ip);
    res.status(202).json({ ok: true, job });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.get('/admin/api/catalog/jobs/:jobId', requireAdmin, (req, res) => {
  const job = catalogInstaller.getJob(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json({ job });
});

// ==============================================================================
// Admin API: Identity Providers (Local Linux, Okta, Microsoft Entra ID)
// ==============================================================================
router.get('/admin/api/auth', requireAdmin, (req, res) => {
  const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
  const host = req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1:8080';
  res.json({
    auth: authConfigService.getPublicConfig(),
    suggestedCallbacks: {
      okta: `${proto}://${host}/auth/oidc/okta/callback`,
      entra: `${proto}://${host}/auth/oidc/entra/callback`
    }
  });
});

router.put('/admin/api/auth/method', requireAdmin, jsonParser, (req, res) => {
  const client = getClientDetails(req);
  try {
    const auth = authConfigService.updateAuthMethod(req.body || {});
    auditLogger.log({
      sessionId: req.adminSession.sessionId,
      username: req.currentAdmin,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'AUTH_METHOD_UPDATED',
      details: `Set active authentication method to "${auth.activeMethod.toUpperCase()}"`
    });
    res.json({ ok: true, auth });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.post('/admin/api/auth/sso/test', requireAdmin, jsonParser, async (req, res) => {
  const provider = String(req.body?.provider || '').toLowerCase();
  if (!['okta', 'entra'].includes(provider)) {
    return res.status(400).json({ error: 'Select Entra/AD or Okta to test OIDC discovery.' });
  }
  try {
    const discovery = await oidcService.testDiscovery(provider, req.body || {});
    res.json({ ok: true, discovery });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ==============================================================================
// Admin API: Externalized IBM i LPAR Inventory (lpars.json)
// ==============================================================================
router.get('/admin/api/lpars', requireAdmin, (req, res) => {
  res.json({
    lpars: lparRegistry.listLpars(),
    roles: rbacService.listRoles().filter((r) => r.portal === 'workspace')
  });
});

router.post('/admin/api/lpars', requireAdmin, jsonParser, (req, res) => {
  const client = getClientDetails(req);
  try {
    const lpar = lparRegistry.createLpar(req.body || {});
    auditLogger.log({
      sessionId: req.adminSession.sessionId,
      username: req.currentAdmin,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'LPAR_CREATED',
      details: `Added IBM i LPAR "${lpar.name}" (${lpar.host}:${lpar.navigatorPort})`
    });
    res.status(201).json({ ok: true, lpar });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.put('/admin/api/lpars/:id', requireAdmin, jsonParser, (req, res) => {
  const client = getClientDetails(req);
  try {
    const lpar = lparRegistry.updateLpar(req.params.id, req.body || {});
    auditLogger.log({
      sessionId: req.adminSession.sessionId,
      username: req.currentAdmin,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'LPAR_UPDATED',
      details: `Updated IBM i LPAR "${lpar.name}" (${lpar.host}:${lpar.navigatorPort}, enabled=${lpar.enabled}, default=${lpar.isDefault})`
    });
    res.json({ ok: true, lpar });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.delete('/admin/api/lpars/:id', requireAdmin, (req, res) => {
  const client = getClientDetails(req);
  try {
    const removed = lparRegistry.deleteLpar(req.params.id);
    auditLogger.log({
      sessionId: req.adminSession.sessionId,
      username: req.currentAdmin,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'LPAR_DELETED',
      details: `Removed IBM i LPAR "${removed.name}" (${removed.host})`
    });
    res.json({ ok: true, removed });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

module.exports = router;
