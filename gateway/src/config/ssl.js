const fs = require('fs');
const path = require('path');
const tls = require('tls');
const config = require('./env');

// Hybrid Post-Quantum (NIST FIPS 203 ML-KEM) + Classical TLS 1.3/1.2 fallback groups
const PQC_PREFERRED_GROUPS = 'X25519MLKEM768:SecP256r1MLKEM768:X25519:prime256v1:secp384r1';
const CLASSICAL_FALLBACK_GROUPS = 'X25519:prime256v1:secp384r1';

function isTlsGroupListSupported(groups) {
  try {
    tls.createSecureContext({ ecdhCurve: groups });
    return true;
  } catch (_) {
    return false;
  }
}

function resolveTlsGroups(customGroups = config.tlsGroups) {
  if (customGroups) {
    if (isTlsGroupListSupported(customGroups)) return customGroups;
    console.warn(`[ssl] Custom TLS_GROUPS "${customGroups}" not supported by OpenSSL ${process.versions.openssl}; falling back.`);
  }
  if (isTlsGroupListSupported(PQC_PREFERRED_GROUPS)) {
    return PQC_PREFERRED_GROUPS;
  }
  return CLASSICAL_FALLBACK_GROUPS;
}

function loadSslOptions(options = {}) {
  const dataDir = options.dataDir || config.dataDir;
  const keyPath = path.join(dataDir, 'key.pem');
  const certPath = path.join(dataDir, 'cert.pem');
  try {
    if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
      const ecdhCurve = resolveTlsGroups(options.tlsGroups);
      return {
        key: fs.readFileSync(keyPath),
        cert: fs.readFileSync(certPath),
        minVersion: 'TLSv1.2',
        ecdhCurve
      };
    }
  } catch (e) {
    console.warn('[ssl] Unable to load TLS certificates:', e.message);
  }
  return null;
}

module.exports = {
  loadSslOptions,
  resolveTlsGroups,
  isTlsGroupListSupported,
  PQC_PREFERRED_GROUPS,
  CLASSICAL_FALLBACK_GROUPS
};
