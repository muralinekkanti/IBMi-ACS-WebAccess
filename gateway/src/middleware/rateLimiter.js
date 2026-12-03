const config = require('../config/env');

class RateLimiter {
  constructor(options = {}) {
    this.windowMs = options.windowMs || config.rateLimitWindowMs;
    this.maxAttempts = options.maxAttempts || config.rateLimitMaxAttempts;
    this.attemptsByIp = new Map();
  }

  isAllowed(ip, now = Date.now()) {
    const recent = (this.attemptsByIp.get(ip) || []).filter((t) => now - t < this.windowMs);
    if (recent.length === 0) {
      this.attemptsByIp.delete(ip);
    } else {
      this.attemptsByIp.set(ip, recent);
    }
    return recent.length < this.maxAttempts;
  }

  recordFailure(ip, now = Date.now()) {
    const recent = (this.attemptsByIp.get(ip) || []).filter((t) => now - t < this.windowMs);
    recent.push(now);
    this.attemptsByIp.set(ip, recent);
  }

  reset(ip) {
    this.attemptsByIp.delete(ip);
  }
}

module.exports = new RateLimiter();
module.exports.RateLimiter = RateLimiter;
