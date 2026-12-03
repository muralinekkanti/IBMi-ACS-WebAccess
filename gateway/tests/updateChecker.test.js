const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { UpdateChecker, compareVersions, parseDnfCheckUpdate } = require('../src/services/updateChecker');

test('UpdateChecker: detects RPM, npm, and GitHub noVNC updates and persists cache', async () => {
  assert.equal(compareVersions('4.100.1', '4.99.4'), 1);
  assert.equal(compareVersions('1.5.0', 'v1.5.0'), 0);
  assert.equal(compareVersions('153.5.0', '154.0.0'), -1);

  const parsed = parseDnfCheckUpdate(`
Last metadata expiration check: 0:12:00 ago
firefox.ppc64le                    154.0.1-1.el9               appstream
java-17-openjdk.ppc64le            1:17.0.21.0.1-1.el9         appstream
`);
  assert.equal(parsed.firefox, '154.0.1');
  assert.equal(parsed['java-17-openjdk'], '17.0.21.0.1');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'updates-test-'));
  const statusFile = path.join(tmpDir, 'update-status.json');

  const mockExec = async (cmd, args) => {
    if (cmd === 'dnf') {
      return {
        code: 100,
        stdout: 'firefox.ppc64le 154.0.0-1.el9 appstream\n',
        stderr: ''
      };
    }
    if (cmd === 'rpm') {
      const pkg = args[args.length - 1];
      const map = { 'java-17-openjdk': '17.0.20', 'tigervnc-server': '1.16.2', firefox: '153.5.0' };
      return { code: 0, stdout: map[pkg] || '', stderr: '' };
    }
    if (cmd === '/usr/local/bin/code-server') {
      return { code: 0, stdout: '4.98.0 abcdef\n', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: '' };
  };

  const mockFetch = async (url) => {
    if (url.includes('code-server')) return { ok: true, json: async () => ({ version: '4.100.2' }) };
    if (url.includes('novnc/noVNC')) return { ok: true, json: async () => ({ tag_name: 'v1.6.0' }) };
    if (url.includes('@ibm/bob')) return { ok: true, json: async () => ({ version: '2.3.0' }) };
    return { ok: false };
  };

  const mockFs = {
    existsSync: (p) => p === tmpDir || p === '/usr/share/novnc/package.json' || p === '/opt/ibm-acs/acsbundle.jar' || fs.existsSync(p),
    readFileSync: (p, enc) => {
      if (p === '/usr/share/novnc/package.json') return JSON.stringify({ version: '1.5.0' });
      return fs.readFileSync(p, enc);
    },
    statSync: (p) => (p === '/opt/ibm-acs/acsbundle.jar' ? { mtime: new Date('2026-10-30T00:00:00Z') } : fs.statSync(p)),
    writeFileSync: (p, data) => fs.writeFileSync(p, data)
  };

  const checker = new UpdateChecker({ statusFile, execFn: mockExec, fetchFn: mockFetch, fsModule: mockFs });
  const status = await checker.checkAll();

  assert.equal(status.totalUpdates, 3); // acs (noVNC 1.5.0->1.6.0), vscode (4.98.0->4.100.2), browser (153.5.0->154.0.0)
  assert.equal(status.tools.acs.updateAvailable, true);
  assert.equal(status.tools.vscode.updateAvailable, true);
  assert.equal(status.tools.browser.updateAvailable, true);
  assert.equal(status.tools.bob.updateAvailable, false);
  assert.equal(fs.existsSync(statusFile), true);
});
