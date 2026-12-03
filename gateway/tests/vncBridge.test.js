const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { WebSocket } = require('ws');
const { handleVncUpgrade } = require('../src/proxies/vncBridge');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

test('vncBridge: negotiates binary subprotocol, retries cold-starting Xvnc TCP, and pipes RFB frames bidirectionally', async () => {
  const vncPort = await getFreePort();
  const receivedFromClient = [];
  let tcpServer = null;

  // Start HTTP server invoking handleVncUpgrade directly
  const httpServer = http.createServer((req, res) => {
    res.writeHead(426);
    res.end();
  });

  httpServer.on('upgrade', (req, socket, head) => {
    handleVncUpgrade(req, socket, head, { host: '127.0.0.1', port: vncPort, maxWaitMs: 5000 });
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port: httpPort } = httpServer.address();

  // Delay starting the mock Xvnc TCP server by 400ms to exercise cold-start retry logic
  const startMockVncTimer = setTimeout(() => {
    tcpServer = net.createServer((sock) => {
      sock.write(Buffer.from('RFB 003.008\n'));
      sock.on('data', (chunk) => {
        receivedFromClient.push(chunk.toString('utf8'));
        // Echo back an RFB-style security response
        sock.write(Buffer.from([0x01, 0x01]));
      });
    });
    tcpServer.listen(vncPort, '127.0.0.1');
  }, 400);

  try {
    const ws = new WebSocket(`ws://127.0.0.1:${httpPort}/websockify-acs`, ['binary']);

    const messages = [];
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for RFB handshake')), 4000);
      ws.on('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
      ws.on('message', (data, isBinary) => {
        assert.equal(isBinary, true, 'VNC frames must be sent as binary WebSocket frames');
        messages.push(Buffer.from(data));
        if (messages.length === 1) {
          assert.equal(messages[0].toString('utf8'), 'RFB 003.008\n');
          assert.equal(ws.protocol, 'binary', 'Must negotiate noVNC binary subprotocol');
          // Send client RFB version response back through the bridge
          ws.send(Buffer.from('RFB 003.008\n'), { binary: true });
        } else if (messages.length === 2) {
          assert.deepEqual(messages[1], Buffer.from([0x01, 0x01]));
          clearTimeout(timeout);
          resolve();
        }
      });
    });

    assert.equal(receivedFromClient.join(''), 'RFB 003.008\n');
    ws.close();
  } finally {
    clearTimeout(startMockVncTimer);
    if (tcpServer) await new Promise((r) => tcpServer.close(r));
    await new Promise((r) => httpServer.close(r));
  }
});
