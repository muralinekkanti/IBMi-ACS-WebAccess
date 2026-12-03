const fs = require('fs');
const path = require('path');
const config = require('./env');

function loadSslOptions() {
  const keyPath = path.join(config.dataDir, 'key.pem');
  const certPath = path.join(config.dataDir, 'cert.pem');
  try {
    if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
      return {
        key: fs.readFileSync(keyPath),
        cert: fs.readFileSync(certPath)
      };
    }
  } catch (e) {
    console.warn('[ssl] Unable to load TLS certificates:', e.message);
  }
  return null;
}

module.exports = { loadSslOptions };
