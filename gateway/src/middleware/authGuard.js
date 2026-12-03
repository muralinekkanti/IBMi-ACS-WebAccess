const sessionStore = require('../services/sessionStore');
const rbacService = require('../services/rbacService');
const { parseCookies } = require('./clientContext');

function getAuthenticatedSession(req) {
  const cookies = parseCookies(req.headers.cookie);
  return sessionStore.getUserSession(cookies.ibmi_auth_token);
}

function getAuthenticatedAdminSession(req) {
  const cookies = parseCookies(req.headers.cookie);
  return sessionStore.getAdminSession(cookies.ibmi_admin_token);
}

/**
 * Guard for all developer/workspace routes.
 * Enforces strict separation of duties:
 * - gw-admin users are redirected back to /admin (or 403 on JSON/XHR) and NEVER allowed on workspace routes.
 * - Unauthenticated requests redirect to /login.
 * - Re-verifies user still holds at least one non-admin gw-* role on Linux.
 */
function workspaceAuthGuard(req, res, next) {
  if (
    req.path === '/login' ||
    req.path === '/logout' ||
    req.path === '/healthz' ||
    req.path === '/favicon.ico' ||
    req.path.startsWith('/auth/oidc') ||
    req.path.startsWith('/admin') ||
    req.path.startsWith('/public/')
  ) {
    return next();
  }

  const adminSession = getAuthenticatedAdminSession(req);
  const userSession = getAuthenticatedSession(req);

  if (adminSession && !userSession) {
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(403).json({
        error: 'Forbidden: Administrators in gw-admin are restricted to the Security & Administration Console.'
      });
    }
    return res.redirect('/admin');
  }

  if (!userSession) {
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    return res.redirect('/login');
  }

  // Enforce dynamic RBAC: if user was moved to gw-admin or stripped of all gw-* roles, invalidate
  const liveRoles = rbacService.getUserGatewayRoles(userSession.username);
  if (liveRoles.length === 0 || rbacService.isAdminUser(userSession.username)) {
    sessionStore.deleteUserSession(userSession.token);
    return res.redirect('/login?error=norole');
  }

  userSession.roles = liveRoles;
  req.userSession = userSession;
  req.currentUser = userSession.username;
  next();
}

/**
 * Guard for /admin endpoints & APIs.
 */
function requireAdmin(req, res, next) {
  const adminSession = getAuthenticatedAdminSession(req);
  if (!adminSession) {
    if (req.path.startsWith('/admin/api/') || req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(401).json({ error: 'Admin authentication required' });
    }
    return res.redirect('/admin/login');
  }
  // If admin authenticated via local Linux gw-admin group, verify live membership;
  // SSO-verified admin sessions remain valid independently of OS accounts.
  if (adminSession.authProvider === 'linux' && !rbacService.isAdminUser(adminSession.username)) {
    sessionStore.deleteAdminSession(adminSession.token);
    if (req.path.startsWith('/admin/api/')) {
      return res.status(403).json({ error: 'Admin role revoked' });
    }
    return res.redirect('/admin/login?error=1');
  }
  adminSession.lastSeen = Date.now();
  req.adminSession = adminSession;
  req.currentAdmin = adminSession.username;
  next();
}

module.exports = {
  getAuthenticatedSession,
  getAuthenticatedAdminSession,
  workspaceAuthGuard,
  requireAdmin
};
