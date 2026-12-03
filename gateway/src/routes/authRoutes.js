const express = require('express');
const config = require('../config/env');
const authConfigService = require('../services/authConfigService');
const oidcService = require('../services/oidcService');
const { authenticateLinuxUser } = require('../services/linuxAuth');
const rbacService = require('../services/rbacService');
const toolRegistry = require('../services/toolRegistry');
const sandboxManager = require('../services/sandboxManager');
const sessionStore = require('../services/sessionStore');
const auditLogger = require('../services/auditLogger');
const rateLimiter = require('../middleware/rateLimiter');
const { getClientDetails, parseCookies } = require('../middleware/clientContext');
const { getAuthenticatedSession, getAuthenticatedAdminSession } = require('../middleware/authGuard');

const router = express.Router();
const urlencodedParser = express.urlencoded({ extended: false });

function buildCookieFlag(req) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  return isHttps ? '; Secure' : '';
}

function issueAdminLogin(req, res, { username, authProvider, client, details }) {
  const secFlag = buildCookieFlag(req);
  const adminSession = sessionStore.createAdminSession({ username, client, authProvider });
  auditLogger.log({
    sessionId: adminSession.sessionId,
    username,
    ip: client.ip,
    location: client.location,
    device: client.device,
    event: 'ADMIN_LOGIN_SUCCESS',
    details
  });
  res.setHeader('Set-Cookie', [
    `ibmi_admin_token=${adminSession.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(config.adminSessionTtlMs / 1000)}${secFlag}`,
    'ibmi_auth_token=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax'
  ]);
  return res.redirect('/admin');
}

function issueWorkspaceLogin(req, res, { username, roles, authProvider, client, details }) {
  const secFlag = buildCookieFlag(req);
  const allowedIds = rbacService.getUserAllowedToolIds(username);
  const entitledTools = toolRegistry.getEntitledTools(allowedIds);
  sandboxManager.ensureUserToolServices(username, entitledTools);

  const firstTool = entitledTools[0] || { id: 'none', name: 'No tools assigned' };
  const userSession = sessionStore.createUserSession({
    username,
    roles,
    authProvider,
    client,
    initialTab: firstTool.id,
    initialTabName: firstTool.name
  });

  auditLogger.log({
    sessionId: userSession.sessionId,
    username,
    ip: client.ip,
    location: client.location,
    device: client.device,
    event: 'LOGIN_SUCCESS',
    details
  });

  res.setHeader('Set-Cookie', [
    `ibmi_auth_token=${userSession.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(config.sessionTtlMs / 1000)}${secFlag}`,
    'ibmi_admin_token=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax'
  ]);
  return res.redirect('/');
}

function handleLoginPost(req, res, source = 'login') {
  const { username, password } = req.body || {};
  const client = getClientDetails(req);
  const failRedirect = source === 'admin' ? '/admin/login' : '/login';

  if (!rateLimiter.isAllowed(client.ip)) {
    return res.status(429).send(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Too Many Requests</title></head>
<body style="background:#0b1120;color:#f8fafc;font-family:sans-serif;text-align:center;padding:60px 20px;">
  <h2 style="color:#ef4444;">429 &mdash; Rate Limit Exceeded</h2>
  <p style="color:#94a3b8;">Too many failed login attempts detected. Please wait 1 minute before retrying.</p>
  <p style="margin-top:24px;"><a href="${failRedirect}" style="color:#38bdf8;text-decoration:none;">&larr; Back to Sign In</a></p>
</body></html>`);
  }

  // Linux OS Authentication (always allowed on /admin/login for gw-admin; allowed on /login when activeMethod === 'local')
  const localActive = authConfigService.isLocalEnabled();
  if (!localActive && source !== 'admin') {
    return res.redirect('/login?error=local_disabled');
  }

  if (!username || !authenticateLinuxUser(username, password)) {
    rateLimiter.recordFailure(client.ip);
    auditLogger.log({
      sessionId: 'none',
      username: username || 'unknown',
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: source === 'admin' ? 'ADMIN_LOGIN_FAILED' : 'LOGIN_FAILED',
      details: 'Invalid credentials attempted'
    });
    return res.redirect(`${failRedirect}?error=1`);
  }

  const gwRoles = rbacService.getUserGatewayRoles(username);
  if (gwRoles.length === 0) {
    auditLogger.log({
      sessionId: 'none',
      username,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'LOGIN_DENIED_NO_ROLE',
      details: 'Linux user authenticated but has no assigned gw-* gateway role'
    });
    return res.redirect(`${failRedirect}?error=norole`);
  }

  // Linux gw-admin -> Admin Console ONLY
  if (gwRoles.includes(config.adminRoleGroup)) {
    return issueAdminLogin(req, res, {
      username,
      authProvider: 'linux',
      client,
      details: `Linux administrator (${username}) authenticated via ${config.adminRoleGroup}`
    });
  }

  if (source === 'admin') {
    auditLogger.log({
      sessionId: 'none',
      username,
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'ADMIN_LOGIN_DENIED',
      details: `Non-admin Linux user (${username}) attempted /admin/login`
    });
    return res.redirect('/admin/login?error=norole');
  }

  if (!localActive) {
    return res.redirect('/login?error=local_disabled');
  }

  // Workspace user (gw-developer, gw-business, gw-support, or custom gw-*)
  return issueWorkspaceLogin(req, res, {
    username,
    roles: gwRoles,
    authProvider: 'linux',
    client,
    details: `Authenticated via Linux OS (${gwRoles.join(', ')})`
  });
}

// ==============================================================================
// Standard Login / Logout Routes
// ==============================================================================
router.get('/login', (req, res) => {
  if (getAuthenticatedAdminSession(req)) return res.redirect('/admin');
  if (getAuthenticatedSession(req)) return res.redirect('/');
  const authCfg = authConfigService.getPublicConfig();
  res.render('login', {
    targetHost: config.targetHost,
    errorCode: req.query.error || null,
    errorMessage: req.query.msg || null,
    activeMethod: authCfg.activeMethod
  });
});

router.post('/login', urlencodedParser, (req, res) => handleLoginPost(req, res, 'login'));

router.get('/logout', (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  const session = sessionStore.deleteUserSession(cookies.ibmi_auth_token);
  if (session) {
    auditLogger.log({
      sessionId: session.sessionId,
      username: session.username,
      ip: session.ip,
      location: session.location,
      device: session.device,
      event: 'LOGOUT',
      details: 'User logged out'
    });
  }
  res.setHeader('Set-Cookie', 'ibmi_auth_token=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax');
  return res.redirect('/login');
});

// ==============================================================================
// OIDC SSO Routes (Okta & Microsoft Entra ID)
// ==============================================================================
router.get('/auth/oidc/:provider', async (req, res) => {
  const provider = String(req.params.provider || '').toLowerCase();
  if (!['okta', 'entra'].includes(provider)) {
    return res.status(404).send('Unknown SSO provider');
  }
  try {
    const authUrl = await oidcService.buildAuthorizationUrl(req, provider);
    return res.redirect(authUrl);
  } catch (e) {
    console.error(`[oidc:${provider}] Start error:`, e.message);
    return res.redirect(`/login?error=sso&msg=${encodeURIComponent(e.message)}`);
  }
});

router.get('/auth/oidc/:provider/callback', async (req, res) => {
  const provider = String(req.params.provider || '').toLowerCase();
  const client = getClientDetails(req);
  if (!['okta', 'entra'].includes(provider)) {
    return res.status(404).send('Unknown SSO provider');
  }
  try {
    const identity = await oidcService.handleCallback(provider, req.query || {});
    const mappedRoles = rbacService.resolveRolesFromExternalGroups(identity.externalGroups);

    if (mappedRoles.length === 0) {
      auditLogger.log({
        sessionId: 'none',
        username: identity.email || identity.linuxUsername,
        ip: client.ip,
        location: client.location,
        device: client.device,
        event: 'SSO_DENIED_NO_ROLE',
        details: `${provider.toUpperCase()} claims [${identity.externalGroups.join(', ')}] did not match any gateway role`
      });
      return res.redirect('/login?error=norole');
    }

    // Strict Separation of Duties: if mapped to gw-admin -> Admin Console ONLY
    if (mappedRoles.includes(config.adminRoleGroup)) {
      return issueAdminLogin(req, res, {
        username: identity.email || identity.linuxUsername,
        authProvider: provider,
        client,
        details: `Administrator authenticated via ${provider.toUpperCase()} SSO (${identity.email})`
      });
    }

    // Provision passwordless Linux sandbox user + sync gw-* groups for workspace isolation
    rbacService.ensureSsoSandboxUser(identity.linuxUsername, mappedRoles);

    return issueWorkspaceLogin(req, res, {
      username: identity.linuxUsername,
      roles: mappedRoles,
      authProvider: provider,
      client,
      details: `Authenticated via ${provider.toUpperCase()} SSO (${identity.email} -> ${mappedRoles.join(', ')})`
    });
  } catch (e) {
    auditLogger.log({
      sessionId: 'none',
      username: 'sso_user',
      ip: client.ip,
      location: client.location,
      device: client.device,
      event: 'SSO_LOGIN_FAILED',
      details: `${provider.toUpperCase()} callback error: ${e.message}`
    });
    return res.redirect(`/login?error=sso&msg=${encodeURIComponent(e.message)}`);
  }
});

module.exports = router;
module.exports.handleLoginPost = handleLoginPost;
