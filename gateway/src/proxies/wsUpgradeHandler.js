const { getAuthenticatedSession } = require('../middleware/authGuard');
const rbacService = require('../services/rbacService');
const toolRegistry = require('../services/toolRegistry');
const lparRegistry = require('../services/lparRegistry');
const sandboxManager = require('../services/sandboxManager');
const { getDynamicProxy } = require('./proxyFactory');
const { getNavigatorProxy } = require('./navigatorProxy');
const { handleVncUpgrade } = require('./vncBridge');

function handleUpgrade(req, socket, head) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  const username = session.username;
  if (rbacService.isAdminUser(username)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }

  const allowedIds = rbacService.getUserAllowedToolIds(username);
  const entitledTools = toolRegistry.getEntitledTools(allowedIds);
  const reqPath = (req.url || '/').split('?')[0];

  // Match against entitled tools (longest route prefix first)
  const sorted = [...entitledTools].sort((a, b) => (b.route || '').length - (a.route || '').length);
  for (const tool of sorted) {
    if (!tool.route) continue;
    if (reqPath === tool.route || reqPath.startsWith(tool.route + '/')) {
      if (tool.type === 'navigator') {
        const roles = session.roles || rbacService.getUserGatewayRoles(username);
        const activeLpar = lparRegistry.getActiveLparForSession(session, roles);
        const navTarget = activeLpar
          ? `http://${activeLpar.host}:${activeLpar.navigatorPort || 2002}`
          : tool.target;
        return getNavigatorProxy(navTarget).ws(req, socket, head);
      }
      if (tool.type === 'web_fixed') {
        if (tool.stripPrefix) {
          req.url = req.url.replace(new RegExp('^' + tool.route), '') || '/';
          if (!req.url.startsWith('/')) req.url = '/' + req.url;
        }
        return getDynamicProxy(tool.target, { changeOrigin: true }).ws(req, socket, head);
      }
      if (tool.type === 'web_per_user') {
        const port = sandboxManager.resolveToolPort(username, tool);
        if (!port) return socket.destroy();
        req.url = req.url.replace(new RegExp('^' + tool.route), '') || '/';
        if (!req.url.startsWith('/')) req.url = '/' + req.url;
        return getDynamicProxy(`http://127.0.0.1:${port}`, { changeOrigin: false }).ws(req, socket, head);
      }
      if (tool.type === 'vnc_per_user') {
        sandboxManager.ensureSingleToolService(username, tool);
        const port = sandboxManager.resolveToolPort(username, tool);
        if (!port) return socket.destroy();
        return handleVncUpgrade(req, socket, head, { host: '127.0.0.1', port });
      }
    }
  }

  socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
  socket.destroy();
}

module.exports = { handleUpgrade };
