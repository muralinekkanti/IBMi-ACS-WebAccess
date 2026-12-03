const geoipService = require('../services/geoipService');
const sessionStore = require('../services/sessionStore');
const auditLogger = require('../services/auditLogger');

function parseCookies(cookieHeader) {
  const list = {};
  if (!cookieHeader) return list;
  cookieHeader.split(';').forEach((cookie) => {
    const parts = cookie.split('=');
    const name = parts.shift().trim();
    const val = decodeURIComponent(parts.join('='));
    if (name) list[name] = val;
  });
  return list;
}

function parseUserAgent(ua) {
  if (!ua) return 'Unknown Device';
  let browser = 'Browser';
  let os = 'OS';
  if (ua.includes('Edg/')) browser = 'Edge';
  else if (ua.includes('Chrome/')) browser = 'Chrome';
  else if (ua.includes('Safari/') && !ua.includes('Chrome')) browser = 'Safari';
  else if (ua.includes('Firefox/')) browser = 'Firefox';
  else if (ua.includes('MSIE') || ua.includes('Trident/')) browser = 'IE';

  if (ua.includes('Macintosh') || ua.includes('Mac OS')) os = 'macOS';
  else if (ua.includes('Windows')) os = 'Windows';
  else if (ua.includes('Linux')) os = 'Linux';
  else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';
  else if (ua.includes('Android')) os = 'Android';

  return `${browser} on ${os}`;
}

function getClientDetails(req) {
  let ip =
    req.headers['cf-connecting-ip'] ||
    (req.headers['x-forwarded-for'] ? req.headers['x-forwarded-for'].split(',')[0].trim() : null) ||
    req.socket?.remoteAddress ||
    '127.0.0.1';
  if (ip.startsWith('::ffff:')) {
    ip = ip.substring(7);
  }
  const country = req.headers['cf-ipcountry'] || '';
  const city = req.headers['cf-ipcity'] || '';
  const region = req.headers['cf-region'] || req.headers['cf-region-code'] || '';
  const userAgent = req.headers['user-agent'] || 'Unknown';
  const device = parseUserAgent(userAgent);

  let location = geoipService.getCachedLocation(ip) || 'Direct / Public IP';
  if (country) {
    if (city && region) location = `${city}, ${region}, ${country}`;
    else if (city) location = `${city}, ${country}`;
    else location = geoipService.getCachedLocation(ip) || country;
  }

  if (!geoipService.getCachedLocation(ip)) {
    geoipService.enrichGeoLocation(ip, (loc) => {
      sessionStore.enrichIpLocation(ip, loc);
      auditLogger.enrichIpLocation(ip, loc);
    });
  }

  return { ip, country, city, region, location, userAgent, device };
}

module.exports = { parseCookies, getClientDetails };
