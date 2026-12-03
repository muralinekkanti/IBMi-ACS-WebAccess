const crypto = require('crypto');
const config = require('../config/env');

class SessionStore {
  constructor() {
    this.userSessions = new Map();
    this.adminSessions = new Map();
  }

  createUserSession({ username, roles, client, initialTab = 'acs', initialTabName = 'IBM ACS', authProvider = 'linux', activeLparId = null }) {
    const token = crypto.randomBytes(32).toString('hex');
    const sessionId = 'sess_' + crypto.randomBytes(4).toString('hex');
    const now = Date.now();
    const session = {
      token,
      sessionId,
      username,
      roles: roles || [],
      authProvider,
      activeLparId,
      ip: client.ip,
      location: client.location,
      country: client.country,
      device: client.device,
      userAgent: client.userAgent,
      createdAt: now,
      lastSeen: now,
      expiresAt: now + config.sessionTtlMs,
      currentTab: initialTab,
      tabHistory: [{ tab: initialTab, name: initialTabName, time: new Date().toISOString() }]
    };
    this.userSessions.set(token, session);
    return session;
  }

  createAdminSession({ username, client, authProvider = 'linux' }) {
    const token = crypto.randomBytes(32).toString('hex');
    const sessionId = 'admin_' + token.substring(0, 6);
    const now = Date.now();
    const session = {
      token,
      sessionId,
      username,
      authProvider,
      roles: [config.adminRoleGroup],
      ip: client.ip,
      location: client.location,
      country: client.country,
      device: client.device,
      createdAt: now,
      lastSeen: now,
      expiresAt: now + config.adminSessionTtlMs,
      currentTab: 'admin',
      currentTabLabel: 'Security & Administration Console'
    };
    this.adminSessions.set(token, session);
    return session;
  }

  getUserSession(token) {
    if (!token) return null;
    const session = this.userSessions.get(token);
    if (!session) return null;
    if (Date.now() > session.expiresAt) {
      this.userSessions.delete(token);
      return null;
    }
    return session;
  }

  getAdminSession(token) {
    if (!token) return null;
    const session = this.adminSessions.get(token);
    if (!session) return null;
    if (Date.now() > session.expiresAt) {
      this.adminSessions.delete(token);
      return null;
    }
    return session;
  }

  deleteUserSession(token) {
    const s = this.userSessions.get(token);
    if (s) this.userSessions.delete(token);
    return s || null;
  }

  deleteAdminSession(token) {
    const s = this.adminSessions.get(token);
    if (s) this.adminSessions.delete(token);
    return s || null;
  }

  revokeUserSessionById(sessionId) {
    for (const [token, s] of this.userSessions.entries()) {
      if (s.sessionId === sessionId) {
        this.userSessions.delete(token);
        return s;
      }
    }
    return null;
  }

  revokeAllForUser(username) {
    let count = 0;
    for (const [token, s] of this.userSessions.entries()) {
      if (s.username === username) {
        this.userSessions.delete(token);
        count++;
      }
    }
    return count;
  }

  enrichIpLocation(ip, loc) {
    this.userSessions.forEach((s) => {
      if (s.ip === ip) s.location = loc;
    });
    this.adminSessions.forEach((s) => {
      if (s.ip === ip) s.location = loc;
    });
  }

  getAllActive(geoResolver) {
    const now = Date.now();
    const list = [];
    for (const [token, s] of this.userSessions.entries()) {
      if (now > s.expiresAt) {
        this.userSessions.delete(token);
        continue;
      }
      list.push({
        sessionId: s.sessionId,
        username: s.username,
        roles: s.roles || [],
        ip: s.ip,
        location: (geoResolver && geoResolver(s.ip)) || s.location,
        country: s.country,
        device: s.device,
        createdAt: s.createdAt,
        lastSeen: s.lastSeen,
        currentTab: s.currentTab,
        tabHistory: s.tabHistory,
        isAdmin: false
      });
    }
    for (const [token, s] of this.adminSessions.entries()) {
      if (now > s.expiresAt) {
        this.adminSessions.delete(token);
        continue;
      }
      list.push({
        sessionId: s.sessionId,
        username: s.username,
        roles: [config.adminRoleGroup],
        ip: s.ip,
        location: (geoResolver && geoResolver(s.ip)) || s.location,
        country: s.country,
        device: s.device,
        createdAt: s.createdAt,
        lastSeen: s.lastSeen,
        currentTab: 'admin',
        currentTabLabel: 'Admin Console',
        tabHistory: [],
        isAdmin: true
      });
    }
    return list;
  }
}

module.exports = new SessionStore();
