const httpProxy = require('http-proxy');
const config = require('../config/env');

const navProxies = new Map();

function getNavigatorProxy(targetUrl = `http://${config.targetHost}:${config.targetNavigatorPort}`) {
  if (navProxies.has(targetUrl)) return navProxies.get(targetUrl);

  const navProxy = httpProxy.createProxyServer({
    target: targetUrl,
    changeOrigin: true,
    autoRewrite: true,
    hostRewrite: true,
    protocolRewrite: 'https',
    ws: true
  });

  navProxy.on('error', (err, req, res) => {
    console.error('[navProxy] Error:', err.message);
    if (res && res.writeHead && !res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('IBM Navigator for i Gateway Error: ' + err.message);
    }
  });

  navProxy.on('proxyRes', (proxyRes) => {
    delete proxyRes.headers['x-frame-options'];
    delete proxyRes.headers['content-security-policy'];
    delete proxyRes.headers['x-content-type-options'];

    // Ensure JS modules have standard MIME type so Chrome does not block them
    if (proxyRes.headers['content-type'] && proxyRes.headers['content-type'].includes('javascript')) {
      proxyRes.headers['content-type'] = 'text/javascript; charset=UTF-8';
    }

    if (proxyRes.headers.location) {
      let loc = proxyRes.headers.location;
      loc = loc.replace(/^https?:\/\/[^/]+:\d+/i, '');
      loc = loc.replace(/^https?:\/\/[^/]+/i, '');
      if (!loc.startsWith('/')) loc = '/' + loc;
      proxyRes.headers.location = loc;
    }

    if (proxyRes.headers['set-cookie']) {
      proxyRes.headers['set-cookie'] = proxyRes.headers['set-cookie'].map((cookie) => {
        let c = cookie.replace(/;\s*Secure/gi, '');
        if (!c.toLowerCase().includes('samesite')) {
          c += '; SameSite=Lax';
        }
        return c;
      });
    }
  });

  navProxies.set(targetUrl, navProxy);
  return navProxy;
}

module.exports = { getNavigatorProxy };
