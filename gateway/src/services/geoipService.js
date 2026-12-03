const http = require('http');

const geoCache = new Map();

function isPrivateIp(ip) {
  return (
    !ip ||
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip.startsWith('192.168.') ||
    ip.startsWith('10.') ||
    ip.startsWith('172.16.')
  );
}

function getCachedLocation(ip) {
  return geoCache.get(ip) || null;
}

function enrichGeoLocation(ip, onResolved) {
  if (isPrivateIp(ip)) return;
  if (geoCache.has(ip)) {
    if (onResolved) onResolved(geoCache.get(ip));
    return;
  }
  http
    .get(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,countryCode,region,city`, (res) => {
      let raw = '';
      res.on('data', (chunk) => (raw += chunk));
      res.on('end', () => {
        try {
          const json = JSON.parse(raw);
          if (json.status === 'success' && json.city) {
            const loc = `${json.city}, ${json.region}, ${json.countryCode}`;
            geoCache.set(ip, loc);
            if (onResolved) onResolved(loc);
          }
        } catch (_) {}
      });
    })
    .on('error', () => {});
}

module.exports = { getCachedLocation, enrichGeoLocation };
