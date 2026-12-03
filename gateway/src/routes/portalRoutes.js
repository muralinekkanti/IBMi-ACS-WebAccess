const express = require('express');
const config = require('../config/env');
const rbacService = require('../services/rbacService');
const toolRegistry = require('../services/toolRegistry');
const lparRegistry = require('../services/lparRegistry');
const sandboxManager = require('../services/sandboxManager');
const auditLogger = require('../services/auditLogger');

const router = express.Router();
const jsonParser = express.json();

router.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  const username = req.currentUser;
  const roles = req.userSession?.roles || rbacService.getUserGatewayRoles(username);
  const allowedIds = rbacService.getUserAllowedToolIds(username);
  const entitledTools = toolRegistry.getEntitledTools(allowedIds);
  const entitledLpars = lparRegistry.getEntitledLpars(roles);
  const activeLpar = lparRegistry.getActiveLparForSession(req.userSession, roles);

  if (req.userSession && activeLpar && req.userSession.activeLparId !== activeLpar.id) {
    req.userSession.activeLparId = activeLpar.id;
  }

  // Ensure user's entitled sandboxes are running
  sandboxManager.ensureUserToolServices(username, entitledTools);

  res.render('portal', {
    targetHost: activeLpar ? activeLpar.host : config.targetHost,
    activeLpar,
    lpars: entitledLpars,
    username,
    roles,
    tools: entitledTools
  });
});

router.post('/api/lpar', jsonParser, (req, res) => {
  const session = req.userSession;
  if (!session) return res.status(401).json({ error: 'Unauthorized' });

  const lparId = String(req.body?.lparId || '').trim();
  const roles = session.roles || rbacService.getUserGatewayRoles(session.username);
  const entitled = lparRegistry.getEntitledLpars(roles);
  const selected = entitled.find((l) => l.id === lparId);
  if (!selected) {
    return res.status(403).json({ error: 'LPAR not found or not entitled for your role.' });
  }

  session.activeLparId = selected.id;
  session.lastSeen = Date.now();

  auditLogger.log({
    sessionId: session.sessionId,
    username: session.username,
    ip: session.ip,
    location: session.location,
    device: session.device,
    event: 'LPAR_SWITCH',
    details: `Switched active IBM i LPAR to ${selected.name} (${selected.host}:${selected.navigatorPort})`
  });

  res.json({ ok: true, activeLpar: selected });
});

router.post('/api/activity', jsonParser, (req, res) => {
  const session = req.userSession;
  if (!session) return res.status(401).json({ error: 'Unauthorized' });

  const { tab } = req.body || {};
  const tool = toolRegistry.getToolById(tab);
  if (tool) {
    // If the user clicked an entitled lazyLoad tool (e.g. Firefox Browser), start its sandbox on-demand now
    const allowedIds = rbacService.getUserAllowedToolIds(session.username);
    if (tool.lazyLoad && allowedIds.includes(tool.id)) {
      sandboxManager.ensureSingleToolService(session.username, tool);
    }

    session.currentTab = tool.id;
    session.lastSeen = Date.now();
    session.tabHistory.push({ tab: tool.id, name: tool.name, time: new Date().toISOString() });
    if (session.tabHistory.length > 50) session.tabHistory.shift();

    auditLogger.log({
      sessionId: session.sessionId,
      username: session.username,
      ip: session.ip,
      location: session.location,
      device: session.device,
      event: 'TAB_CLICK',
      details: `Switched to ${tool.name}`
    });
  }
  res.json({ ok: true });
});

router.post('/api/heartbeat', (req, res) => {
  if (req.userSession) {
    req.userSession.lastSeen = Date.now();
  }
  res.json({ ok: true });
});

module.exports = router;
