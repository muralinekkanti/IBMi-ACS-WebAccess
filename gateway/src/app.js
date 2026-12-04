const path = require('path');
const express = require('express');
const { workspaceAuthGuard } = require('./middleware/authGuard');
const authRoutes = require('./routes/authRoutes');
const adminRoutes = require('./routes/adminRoutes');
const portalRoutes = require('./routes/portalRoutes');
const proxyRoutes = require('./routes/proxyRoutes');
const appLogger = require('./services/appLogger');

function createApp() {
  const app = express();

  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.disable('x-powered-by');

  // Health check endpoint (unauthenticated)
  app.get('/healthz', (req, res) => res.json({ status: 'ok', version: '2.0.0' }));

  // Static frontend assets
  app.use('/public', express.static(path.join(__dirname, '../public')));

  // IMPORTANT: Do NOT mount express.json() or express.urlencoded() globally!
  // Global body parsers drain request streams and cause http-proxy POST requests
  // (such as IBM Navigator's getAppInitData) to hang indefinitely.

  // 1. Public & Authentication Routes
  app.use(authRoutes);

  // 2. Admin Console Routes & APIs (strictly guarded by gw-admin)
  app.use(adminRoutes);

  // 3. Workspace Authentication & Role Isolation Guard
  app.use(workspaceAuthGuard);

  // 4. Developer / Workspace Portal Routes
  app.use(portalRoutes);

  // 4b. Serve noVNC static assets directly from Node.js (replaces python3-websockify --web)
  // index: false ensures noVNC's index.html can never shadow the '/' workspace portal route.
  const novncDir = process.env.NOVNC_DIR || '/usr/share/novnc';
  app.use(express.static(novncDir, { index: false }));

  // 5. Dynamic Reverse Proxy Routes (entitlement-enforced)
  app.use(proxyRoutes);

  // 6. Centralized Express Exception Handler (logs full stack traces to error.log / app.log)
  app.use(appLogger.expressErrorHandler());

  return app;
}

module.exports = { createApp };
