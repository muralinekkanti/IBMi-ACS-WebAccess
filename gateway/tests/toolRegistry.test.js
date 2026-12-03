const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolRegistry } = require('../src/services/toolRegistry');

test('ToolRegistry: manages dynamic tools, installed detection, and route guards', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tools-test-'));
  const toolsFile = path.join(tmpDir, 'tools.json');
  const installedPaths = new Set(['/opt/ibm-acs/acsbundle.jar', '/usr/local/bin/code-server']);

  const registry = new ToolRegistry({
    toolsFile,
    existsSync: (p) => installedPaths.has(p),
    targetHost: '10.0.0.10'
  });

  // 1. Installed status auto-detected
  const tools = registry.listTools();
  assert.equal(tools.find((t) => t.id === 'acs').installed, true);
  assert.equal(tools.find((t) => t.id === 'vscode').installed, true);
  assert.equal(tools.find((t) => t.id === 'browser').installed, false);
  assert.equal(tools.find((t) => t.id === 'navigator').installed, true); // no detectPath

  // 2. Entitled tools filters out not-installed and disabled tools
  const entitled = registry.getEntitledTools(['acs', 'vscode', 'browser']);
  assert.deepEqual(entitled.map((t) => t.id), ['acs', 'vscode']);

  // 3. Register a custom external IBM i web app
  const nodered = registry.registerTool({
    id: 'nodered',
    name: 'Node-RED',
    type: 'web_fixed',
    route: '/nodered',
    target: 'http://10.0.0.10:1880'
  });
  assert.equal(nodered.route, '/nodered');
  assert.equal(registry.findToolByRequestPath('/nodered/flows').id, 'nodered');

  // 4. Reject reserved routes & conflicting routes
  assert.throws(() => registry.registerTool({ id: 'bad', name: 'Bad', route: '/admin', target: 'http://127.0.0.1:9999' }));
  assert.throws(() => registry.registerTool({ id: 'dup', name: 'Dup', route: '/nodered', target: 'http://127.0.0.1:9999' }));

  // 5. Toggle disable hides from entitled tools
  registry.toggleTool('vscode', false);
  assert.deepEqual(registry.getEntitledTools(['acs', 'vscode']).map((t) => t.id), ['acs']);

  // 6. Custom tool can be deleted; built-in cannot
  registry.deleteTool('nodered');
  assert.equal(registry.getToolById('nodered'), null);
  assert.throws(() => registry.deleteTool('acs'));

  // 7. Default VNC basePorts use direct Xvnc TCP ports (5910 / 5920)
  assert.equal(registry.getToolById('acs').basePort, 5910);
  assert.equal(registry.getToolById('browser').basePort, 5920);
});

test('ToolRegistry: auto-migrates legacy python3-websockify basePorts (6100/6200) to Xvnc TCP ports (5910/5920)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tools-migrate-'));
  const toolsFile = path.join(tmpDir, 'tools.json');
  fs.writeFileSync(
    toolsFile,
    JSON.stringify([
      { id: 'acs', name: 'IBM ACS', type: 'vnc_per_user', route: '/websockify-acs', basePort: 6100, builtin: true, enabled: true },
      { id: 'browser', name: 'Web Browser', type: 'vnc_per_user', route: '/websockify-browser', basePort: 6200, builtin: true, enabled: true }
    ])
  );

  const registry = new ToolRegistry({ toolsFile, existsSync: () => true });
  assert.equal(registry.getToolById('acs').basePort, 5910);
  assert.equal(registry.getToolById('browser').basePort, 5920);

  // Verify persisted to disk
  const saved = JSON.parse(fs.readFileSync(toolsFile, 'utf8'));
  assert.equal(saved.find((t) => t.id === 'acs').basePort, 5910);
  assert.equal(saved.find((t) => t.id === 'browser').basePort, 5920);
});
