const fs = require('fs');
const crypto = require('crypto');
const config = require('../config/env');

class AuditLogger {
  constructor(logFile = config.auditLogFile) {
    this.logFile = logFile;
    this.logs = [];
    this.loadExisting();
  }

  loadExisting() {
    try {
      if (fs.existsSync(this.logFile)) {
        const lines = fs.readFileSync(this.logFile, 'utf8').trim().split('\n');
        for (let i = Math.max(0, lines.length - 1500); i < lines.length; i++) {
          if (lines[i].trim()) {
            try {
              this.logs.push(JSON.parse(lines[i]));
            } catch (_) {}
          }
        }
        // Keep newest first
        this.logs.reverse();
      }
    } catch (e) {
      console.warn('[audit] Read notice:', e.message);
    }
  }

  log(event) {
    const entry = {
      id: crypto.randomBytes(4).toString('hex'),
      timestamp: new Date().toISOString(),
      ...event
    };
    this.logs.unshift(entry);
    if (this.logs.length > 2000) {
      this.logs.pop();
    }
    try {
      fs.appendFileSync(this.logFile, JSON.stringify(entry) + '\n');
    } catch (e) {
      console.error('[audit] Write error:', e.message);
    }
    return entry;
  }

  enrichIpLocation(ip, location) {
    this.logs.forEach((l) => {
      if (l.ip === ip && (!l.location || l.location === 'US' || l.location === 'Direct / Public IP')) {
        l.location = location;
      }
    });
  }

  getRecent(limit = 500) {
    return this.logs.slice(0, limit);
  }
}

module.exports = new AuditLogger();
