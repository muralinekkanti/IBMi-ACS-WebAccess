const test = require('node:test');
const assert = require('node:assert/strict');
const { SandboxManager } = require('../src/services/sandboxManager');
const { RateLimiter } = require('../src/middleware/rateLimiter');

test('SandboxManager: computes deterministic UID ports and launches only entitled services', () => {
  const started = [];
  const uidMap = { devuser1: '1001', devuser2: '1002', root: '0' };

  const sm = new SandboxManager({
    spawnSync: (_cmd, args) => {
      const user = args[1];
      return uidMap[user] !== undefined ? { status: 0, stdout: uidMap[user] + '\n' } : { status: 1, stdout: '' };
    },
    spawn: (_cmd, args) => {
      started.push(args);
      return { unref() {} };
    }
  });

  assert.equal(sm.resolveToolPort('devuser1', { basePort: 8400 }), 8401);
  assert.equal(sm.resolveToolPort('devuser2', { basePort: 6100 }), 6102);
  assert.equal(sm.resolveToolPort('root', { basePort: 8400 }), null);

  const units = sm.ensureUserToolServices('devuser1', [
    { id: 'acs', systemdTemplate: 'user-acs@' },
    { id: 'navigator' },
    { id: 'vscode', systemdTemplate: 'user-vscode@' },
    { id: 'browser', systemdTemplate: 'user-browser@', lazyLoad: true }
  ]);
  // lazyLoad tools (e.g. Firefox browser) must NOT start eagerly at login
  assert.deepEqual(units, ['user-acs@devuser1', 'user-vscode@devuser1']);
  assert.deepEqual(started[0], ['start', 'user-acs@devuser1', 'user-vscode@devuser1']);

  // Starting a single lazyLoad tool on tab click works on-demand
  const lazyUnits = sm.ensureSingleToolService('devuser1', { id: 'browser', systemdTemplate: 'user-browser@', lazyLoad: true });
  assert.deepEqual(lazyUnits, ['user-browser@devuser1']);
});

test('RateLimiter: blocks brute-force bursts and recovers after window', () => {
  const rl = new RateLimiter({ windowMs: 1000, maxAttempts: 3 });
  assert.equal(rl.isAllowed('1.2.3.4', 100), true);
  rl.recordFailure('1.2.3.4', 100);
  rl.recordFailure('1.2.3.4', 200);
  rl.recordFailure('1.2.3.4', 300);
  assert.equal(rl.isAllowed('1.2.3.4', 400), false);
  // After 1000ms window passes
  assert.equal(rl.isAllowed('1.2.3.4', 1400), true);
});
