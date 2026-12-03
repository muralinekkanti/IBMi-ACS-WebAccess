const express = require('express');
const rbacService = require('../services/rbacService');
const toolRegistry = require('../services/toolRegistry');
const lparRegistry = require('../services/lparRegistry');
const sandboxManager = require('../services/sandboxManager');
const { getDynamicProxy } = require('../proxies/proxyFactory');
const { getNavigatorProxy } = require('../proxies/navigatorProxy');

const router = express.Router();

router.use((req, res, next) => {
  if (req.path === '/') return next();

  const username = req.currentUser;
  const allowedIds = rbacService.getUserAllowedToolIds(username);
  const entitledTools = toolRegistry.getEntitledTools(allowedIds);

  // Check if path matches ANY registered tool (to enforce strict 403 RBAC if user lacks entitlement)
  const matchedAny = toolRegistry.findToolByRequestPath(req.path);
  if (matchedAny) {
    const entitled = entitledTools.find((t) => t.id === matchedAny.id);
    if (!entitled) {
      return res.status(403).send(`Forbidden: Your role does not have access to "${matchedAny.name}".`);
    }

    // Redirect bare prefix /vscode -> /vscode/ (except navigator and websockify endpoints)
    if (req.path === entitled.route && (entitled.type === 'web_per_user' || entitled.type === 'web_fixed')) {
      return res.redirect(302, `${entitled.route}/`);
    }

    if (entitled.type === 'navigator') {
      const roles = req.userSession?.roles || rbacService.getUserGatewayRoles(username);
      const activeLpar = lparRegistry.getActiveLparForSession(req.userSession, roles);
      const navTarget = activeLpar
        ? `http://${activeLpar.host}:${activeLpar.navigatorPort || 2002}`
        : entitled.target;
      return getNavigatorProxy(navTarget).web(req, res);
    }

    if (entitled.type === 'web_fixed') {
      if (entitled.stripPrefix) {
        req.url = req.url.replace(new RegExp('^' + entitled.route), '') || '/';
        if (!req.url.startsWith('/')) req.url = '/' + req.url;
      }
      return getDynamicProxy(entitled.target, { changeOrigin: true }).web(req, res);
    }

    if (entitled.type === 'web_per_user') {
      const port = sandboxManager.resolveToolPort(username, entitled);
      if (!port) return res.status(500).send('User sandbox port could not be resolved.');
      req.url = req.url.replace(new RegExp('^' + entitled.route), '') || '/';
      if (!req.url.startsWith('/')) req.url = '/' + req.url;
      return getDynamicProxy(`http://127.0.0.1:${port}`, { changeOrigin: false }).web(req, res);
    }

    if (entitled.type === 'vnc_per_user') {
      return res.status(426).send('WebSocket upgrade required for VNC endpoint.');
    }
  }

  return res.status(404).send('Not Found');
});

module.exports = router;
