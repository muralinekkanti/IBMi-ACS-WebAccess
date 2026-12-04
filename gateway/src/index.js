const http = require('http');
const https = require('https');
const appLogger = require('./services/appLogger');

// Mirror runtime stdout/stderr to persistent rotating log files (app.log & error.log) and capture fatal crashes
appLogger.installConsoleBridge();
appLogger.installProcessHandlers();

const config = require('./config/env');
const { loadSslOptions } = require('./config/ssl');
const { createApp } = require('./app');
const { handleUpgrade } = require('./proxies/wsUpgradeHandler');
const updateChecker = require('./services/updateChecker');

const app = createApp();
const sslOptions = loadSslOptions();

const httpServer = http.createServer(app);
httpServer.on('upgrade', handleUpgrade);

let httpsServer = null;
if (sslOptions) {
  httpsServer = https.createServer(sslOptions, app);
  httpsServer.on('upgrade', handleUpgrade);
}

httpServer.listen(config.port, '0.0.0.0', () => {
  console.log(`[gateway] HTTP listening on port ${config.port} (IBM i target: ${config.targetHost})`);
  updateChecker.startPeriodicChecks();
});

if (httpsServer) {
  httpsServer.listen(config.httpsPort, '0.0.0.0', () => {
    console.log(`[gateway] HTTPS listening on port ${config.httpsPort} (minVersion=${sslOptions.minVersion}, groups=${sslOptions.ecdhCurve})`);
  });
}

function shutdown(signal) {
  console.log(`[gateway] Received ${signal}, shutting down gracefully...`);
  updateChecker.stopPeriodicChecks();
  httpServer.close(() => {
    if (httpsServer) {
      httpsServer.close(() => process.exit(0));
    } else {
      process.exit(0);
    }
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
