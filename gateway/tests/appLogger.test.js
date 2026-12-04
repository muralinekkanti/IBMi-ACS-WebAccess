const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AppLogger } = require('../src/services/appLogger');

test('AppLogger: routes INFO only to app.log and WARN/ERROR/FATAL with stack traces to both app.log and error.log', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ibmi-applog-test-'));
  const logDir = path.join(tmpBase, 'logs');
  try {
    const logger = new AppLogger({ logDir, maxBytes: 1024 * 1024, maxFiles: 3 });
    logger.info('[gateway] Started cleanly');
    logger.warn('[ssl] Minor warning');
    logger.error('[proxy] Boom:', new Error('Connection refused'));
    logger.fatal('[process] Fatal crash:', new Error('Out of memory'));

    const appLog = fs.readFileSync(path.join(logDir, 'app.log'), 'utf8');
    const errLog = fs.readFileSync(path.join(logDir, 'error.log'), 'utf8');

    assert.match(appLog, /\[INFO\] \[gateway\] Started cleanly/);
    assert.match(appLog, /\[WARN\] \[ssl\] Minor warning/);
    assert.match(appLog, /\[ERROR\] \[proxy\] Boom: Error: Connection refused/);
    assert.match(appLog, /\[FATAL\] \[process\] Fatal crash: Error: Out of memory/);

    assert.doesNotMatch(errLog, /Started cleanly/);
    assert.match(errLog, /\[WARN\] \[ssl\] Minor warning/);
    assert.match(errLog, /\[ERROR\] \[proxy\] Boom: Error: Connection refused/);
    assert.match(errLog, /at TestContext|appLogger\.test\.js/);
    assert.match(errLog, /\[FATAL\] \[process\] Fatal crash: Error: Out of memory/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('AppLogger: rotates log files when maxBytes threshold is exceeded and respects maxFiles cap', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ibmi-applog-rot-'));
  const logDir = path.join(tmpBase, 'logs');
  try {
    const logger = new AppLogger({ logDir, maxBytes: 80, maxFiles: 2 });
    for (let i = 1; i <= 10; i++) {
      logger.error(`Exception entry number ${i} with enough payload text to trigger rotation`);
    }

    assert.ok(fs.existsSync(path.join(logDir, 'error.log')));
    assert.ok(fs.existsSync(path.join(logDir, 'error.log.1')));
    assert.ok(fs.existsSync(path.join(logDir, 'error.log.2')));
    assert.equal(fs.existsSync(path.join(logDir, 'error.log.3')), false);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('AppLogger: console bridge mirrors console.log/error and Express error middleware logs stack without leaking details', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ibmi-applog-bridge-'));
  const logDir = path.join(tmpBase, 'logs');
  const logger = new AppLogger({ logDir });
  try {
    logger.installConsoleBridge();
    console.log('[test-bridge] hello info');
    console.error('[test-bridge] bad thing happened');
    logger.uninstallConsoleBridge();

    const appLog = fs.readFileSync(path.join(logDir, 'app.log'), 'utf8');
    const errLog = fs.readFileSync(path.join(logDir, 'error.log'), 'utf8');
    assert.match(appLog, /\[INFO\] \[test-bridge\] hello info/);
    assert.match(errLog, /\[ERROR\] \[test-bridge\] bad thing happened/);

    // Exercise Express 4-arg error middleware
    const mw = logger.expressErrorHandler();
    let statusCode = null;
    let body = null;
    const req = { method: 'POST', originalUrl: '/admin/api/test', headers: { accept: 'application/json' } };
    const res = {
      headersSent: false,
      status(code) { statusCode = code; return this; },
      json(payload) { body = payload; return this; },
      send(payload) { body = payload; return this; }
    };
    mw(new Error('Simulated DB explosion'), req, res, () => {});

    assert.equal(statusCode, 500);
    assert.deepEqual(body, { error: 'Internal server error' });
    const errLogAfter = fs.readFileSync(path.join(logDir, 'error.log'), 'utf8');
    assert.match(errLogAfter, /POST \/admin\/api\/test: Error: Simulated DB explosion/);
  } finally {
    logger.uninstallConsoleBridge();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
