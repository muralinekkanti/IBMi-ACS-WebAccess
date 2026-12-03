const httpProxy = require('http-proxy');

const proxyCache = new Map();

function buildWarmupHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="refresh" content="2">
  <title>Starting Sandbox...</title>
  <style>
    body {
      margin: 0;
      background: #0f172a;
      color: #e2e8f0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      height: 100vh;
      text-align: center;
    }
    .box {
      background: #1e293b;
      border: 1px solid #334155;
      border-radius: 12px;
      padding: 28px 36px;
      max-width: 420px;
    }
    .spinner {
      width: 34px;
      height: 34px;
      border: 3px solid #334155;
      border-top-color: #38bdf8;
      border-radius: 50%;
      margin: 0 auto 16px;
      animation: spin 0.9s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    h3 { margin: 0 0 8px; color: #38bdf8; font-size: 16px; }
    p { margin: 0; color: #94a3b8; font-size: 13px; }
  </style>
</head>
<body>
  <div class="box">
    <div class="spinner"></div>
    <h3>Starting your isolated workspace sandbox...</h3>
    <p>Initializing virtual display &amp; services. Connecting automatically in a moment.</p>
  </div>
</body>
</html>`;
}

function getDynamicProxy(targetUrl, options = {}) {
  const changeOrigin = Boolean(options.changeOrigin);
  const cacheKey = `${targetUrl}|co=${changeOrigin ? 1 : 0}`;
  if (proxyCache.has(cacheKey)) {
    return proxyCache.get(cacheKey);
  }
  const proxy = httpProxy.createProxyServer({
    target: targetUrl,
    changeOrigin,
    ws: true,
    xfwd: true
  });

  proxy.on('error', (err, req, res) => {
    console.error(`[proxy] Error forwarding to ${targetUrl}:`, err.message);
    if (res && res.writeHead && !res.headersSent) {
      // For local per-user sandboxes warming up (ECONNREFUSED), return HTTP 200 auto-reload spinner
      // so Cloudflare does not replace the iframe with a generic 502 Bad Gateway error page.
      if (targetUrl.startsWith('http://127.0.0.1:') && (err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET')) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=UTF-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate'
        });
        res.end(buildWarmupHtml());
        return;
      }
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end(`Backend unavailable (${targetUrl}). Please retry in a few seconds.`);
    }
  });

  proxy.on('proxyRes', (proxyRes) => {
    delete proxyRes.headers['x-frame-options'];
    delete proxyRes.headers['content-security-policy'];
  });

  proxyCache.set(cacheKey, proxy);
  return proxy;
}

module.exports = { getDynamicProxy };
