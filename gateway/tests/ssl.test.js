const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const {
  loadSslOptions,
  resolveTlsGroups,
  isTlsGroupListSupported,
  PQC_PREFERRED_GROUPS,
  CLASSICAL_FALLBACK_GROUPS
} = require('../src/config/ssl');

test('ssl: resolveTlsGroups selects PQC hybrid groups when supported and falls back safely on invalid custom input', () => {
  const resolved = resolveTlsGroups('');
  if (isTlsGroupListSupported(PQC_PREFERRED_GROUPS)) {
    assert.equal(resolved, PQC_PREFERRED_GROUPS);
    assert.ok(resolved.startsWith('X25519MLKEM768:'));
  } else {
    assert.equal(resolved, CLASSICAL_FALLBACK_GROUPS);
  }

  // Unsupported custom group string must fall back rather than throwing
  const fallback = resolveTlsGroups('NOT_A_REAL_CURVE_XYZ');
  assert.equal(fallback, resolved);

  // Valid custom override is respected
  assert.equal(resolveTlsGroups('X25519:prime256v1'), 'X25519:prime256v1');

  // Resulting group string must be accepted by tls.createSecureContext
  assert.doesNotThrow(() => tls.createSecureContext({ ecdhCurve: resolved }));
});

test('ssl: loadSslOptions returns null when certs missing and populates TLSv1.2 + ecdhCurve when present', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ibmi-ssl-test-'));
  try {
    assert.equal(loadSslOptions({ dataDir: tmpDir }), null);

    fs.writeFileSync(path.join(tmpDir, 'key.pem'), 'dummy-key');
    fs.writeFileSync(path.join(tmpDir, 'cert.pem'), 'dummy-cert');

    const opts = loadSslOptions({ dataDir: tmpDir });
    assert.ok(opts);
    assert.equal(opts.minVersion, 'TLSv1.2');
    assert.ok(opts.ecdhCurve.includes('X25519'));
    assert.equal(opts.key.toString('utf8'), 'dummy-key');
    assert.equal(opts.cert.toString('utf8'), 'dummy-cert');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
