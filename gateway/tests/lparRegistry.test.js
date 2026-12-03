const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LparRegistry } = require('../src/services/lparRegistry');

test('LparRegistry: manages multiple IBM i LPARs, per-role access, and active session resolution', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lpars-test-'));
  const lparsFile = path.join(tmpDir, 'lpars.json');

  const reg = new LparRegistry({
    lparsFile,
    targetHost: '10.0.0.10',
    targetNavigatorPort: 2002
  });

  // 1. Seeds default LPAR on first boot
  assert.equal(reg.listLpars().length, 1);
  assert.equal(reg.getDefaultLpar().host, '10.0.0.10');

  // 2. Add a second LPAR restricted to developers & support
  const lpar2 = reg.createLpar({
    id: 'ibm-test-2',
    name: 'ibm-test-2 (QA)',
    host: '10.0.0.20',
    navigatorPort: 2002,
    sshPort: 22,
    allowedRoles: ['gw-developer', 'gw-support'],
    description: 'QA PowerVS LPAR'
  });
  assert.equal(lpar2.host, '10.0.0.20');
  assert.equal(lpar2.isDefault, false);

  // 3. Per-role entitlement filtering
  assert.deepEqual(reg.getEntitledLpars(['gw-developer']).map((l) => l.id), ['ibm-test-1', 'ibm-test-2']);
  assert.deepEqual(reg.getEntitledLpars(['gw-business']).map((l) => l.id), ['ibm-test-1']);

  // 4. Session active LPAR resolution & entitlement fallback
  const devSession = { activeLparId: 'ibm-test-2' };
  assert.equal(reg.getActiveLparForSession(devSession, ['gw-developer']).id, 'ibm-test-2');
  // Business user cannot stay on ibm-test-2 -> falls back to default ibm-test-1
  assert.equal(reg.getActiveLparForSession(devSession, ['gw-business']).id, 'ibm-test-1');

  // 5. Validation & default promotion on delete
  assert.throws(() => reg.createLpar({ id: 'bad host', host: '192.168.1.1' }));
  assert.throws(() => reg.createLpar({ id: 'bad-ip', host: '192.168.1.1; rm -rf /' }));

  reg.updateLpar('ibm-test-2', { isDefault: true });
  assert.equal(reg.getDefaultLpar().id, 'ibm-test-2');

  reg.deleteLpar('ibm-test-2');
  assert.equal(reg.getDefaultLpar().id, 'ibm-test-1');
  assert.throws(() => reg.deleteLpar('ibm-test-1'));
});
