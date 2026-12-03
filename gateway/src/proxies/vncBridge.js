const net = require('net');
const { WebSocketServer, WebSocket } = require('ws');

/**
 * Pure Node.js WebSocket-to-TCP VNC Bridge (replaces python3-websockify).
 *
 * - Negotiates noVNC's 'binary' subprotocol when requested.
 * - Automatically retries TCP connection to Xvnc during 2–3s sandbox cold starts
 *   so noVNC connects seamlessly without a 502/disconnect error.
 * - Pipes raw RFB binary frames bidirectionally between browser WebSocket and Xvnc TCP.
 */
const vncWss = new WebSocketServer({
  noServer: true,
  handleProtocols(protocols) {
    if (protocols.has('binary')) return 'binary';
    for (const p of protocols) return p;
    return false;
  }
});

function connectWithRetry({ host, port, maxWaitMs = 10000, retryIntervalMs = 350, isAborted }) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + maxWaitMs;

    function attempt() {
      if (isAborted && isAborted()) {
        return reject(new Error('WebSocket closed before VNC TCP connected'));
      }
      const tcp = net.createConnection({ host, port });
      tcp.setNoDelay(true);

      const onConnect = () => {
        tcp.removeListener('error', onError);
        resolve(tcp);
      };

      const onError = (err) => {
        tcp.destroy();
        if ((err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET') && Date.now() < deadline) {
          setTimeout(attempt, retryIntervalMs);
        } else {
          reject(err);
        }
      };

      tcp.once('connect', onConnect);
      tcp.once('error', onError);
    }

    attempt();
  });
}

function handleVncUpgrade(req, socket, head, { host = '127.0.0.1', port, maxWaitMs = 10000 }) {
  vncWss.handleUpgrade(req, socket, head, async (ws) => {
    let tcp = null;
    let closed = false;
    const queuedClientFrames = [];

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (tcp && !tcp.destroyed) tcp.destroy();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close();
        } catch (_) {}
      }
    };

    ws.on('message', (data) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (tcp && !tcp.destroyed) {
        tcp.write(buf);
      } else if (!closed) {
        queuedClientFrames.push(buf);
      }
    });

    ws.on('close', cleanup);
    ws.on('error', cleanup);

    try {
      tcp = await connectWithRetry({
        host,
        port,
        maxWaitMs,
        isAborted: () => closed || ws.readyState !== WebSocket.OPEN
      });

      if (closed || ws.readyState !== WebSocket.OPEN) {
        tcp.destroy();
        return;
      }

      // Flush any early client frames sent while Xvnc was starting
      while (queuedClientFrames.length > 0) {
        tcp.write(queuedClientFrames.shift());
      }

      tcp.on('data', (chunk) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(chunk, { binary: true }, (err) => {
            if (err) cleanup();
          });
        }
      });

      tcp.on('end', cleanup);
      tcp.on('close', cleanup);
      tcp.on('error', cleanup);
    } catch (err) {
      console.error(`[vncBridge] Failed connecting to Xvnc ${host}:${port}:`, err.message);
      cleanup();
    }
  });
}

module.exports = { handleVncUpgrade };
