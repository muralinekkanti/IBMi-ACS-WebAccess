const fs = require('fs');
const path = require('path');
const util = require('util');
const config = require('../config/env');

class AppLogger {
  constructor(options = {}) {
    this.logDir = options.logDir || config.logDir;
    this.appLogFile = path.join(this.logDir, 'app.log');
    this.errorLogFile = path.join(this.logDir, 'error.log');
    this.maxBytes = options.maxBytes || config.logMaxBytes || 10 * 1024 * 1024;
    this.maxFiles = options.maxFiles !== undefined ? options.maxFiles : (config.logMaxFiles || 5);
    this._origConsole = null;
    this._processHandlersInstalled = false;
  }

  ensureLogDir() {
    try {
      if (!fs.existsSync(this.logDir)) {
        // Only auto-create if parent dataDir already exists (avoids polluting /opt during unit tests)
        const parentDir = path.dirname(this.logDir);
        if (!fs.existsSync(parentDir)) return false;
        fs.mkdirSync(this.logDir, { recursive: true, mode: 0o750 });
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  rotateIfNeeded(filePath) {
    if (this.maxBytes <= 0 || this.maxFiles <= 0) return;
    try {
      if (!fs.existsSync(filePath)) return;
      const stats = fs.statSync(filePath);
      if (stats.size < this.maxBytes) return;

      // Remove oldest backup if at cap
      const oldest = `${filePath}.${this.maxFiles}`;
      if (fs.existsSync(oldest)) {
        fs.unlinkSync(oldest);
      }
      // Shift .N-1 -> .N
      for (let i = this.maxFiles - 1; i >= 1; i--) {
        const src = `${filePath}.${i}`;
        const dst = `${filePath}.${i + 1}`;
        if (fs.existsSync(src)) {
          fs.renameSync(src, dst);
        }
      }
      fs.renameSync(filePath, `${filePath}.1`);
    } catch (_) {
      // Never crash the gateway due to log rotation errors
    }
  }

  formatArgs(args) {
    return args
      .map((arg) => {
        if (arg instanceof Error) {
          return arg.stack || `${arg.name}: ${arg.message}`;
        }
        if (typeof arg === 'string') return arg;
        return util.inspect(arg, { depth: 4, breakLength: Infinity });
      })
      .join(' ');
  }

  writeLine(level, args) {
    if (!this.ensureLogDir()) return;
    const ts = new Date().toISOString();
    const message = this.formatArgs(args);
    const line = `[${ts}] [${level}] ${message}\n`;

    try {
      this.rotateIfNeeded(this.appLogFile);
      fs.appendFileSync(this.appLogFile, line, { mode: 0o640 });
    } catch (_) {}

    if (level === 'WARN' || level === 'ERROR' || level === 'FATAL') {
      try {
        this.rotateIfNeeded(this.errorLogFile);
        fs.appendFileSync(this.errorLogFile, line, { mode: 0o640 });
      } catch (_) {}
    }
  }

  info(...args) {
    this.writeLine('INFO', args);
  }

  warn(...args) {
    this.writeLine('WARN', args);
  }

  error(...args) {
    this.writeLine('ERROR', args);
  }

  fatal(...args) {
    this.writeLine('FATAL', args);
  }

  /**
   * Mirrors console.log/info/warn/error into app.log & error.log while preserving stdout/stderr (journald).
   */
  installConsoleBridge() {
    if (this._origConsole) return;
    const orig = {
      log: console.log.bind(console),
      info: console.info.bind(console),
      warn: console.warn.bind(console),
      error: console.error.bind(console)
    };
    this._origConsole = orig;

    console.log = (...args) => {
      orig.log(...args);
      this.writeLine('INFO', args);
    };
    console.info = (...args) => {
      orig.info(...args);
      this.writeLine('INFO', args);
    };
    console.warn = (...args) => {
      orig.warn(...args);
      this.writeLine('WARN', args);
    };
    console.error = (...args) => {
      orig.error(...args);
      this.writeLine('ERROR', args);
    };
  }

  uninstallConsoleBridge() {
    if (!this._origConsole) return;
    console.log = this._origConsole.log;
    console.info = this._origConsole.info;
    console.warn = this._origConsole.warn;
    console.error = this._origConsole.error;
    this._origConsole = null;
  }

  /**
   * Captures process-level uncaught exceptions and unhandled promise rejections into error.log & app.log.
   */
  installProcessHandlers() {
    if (this._processHandlersInstalled) return;
    this._processHandlersInstalled = true;

    process.on('uncaughtException', (err, origin) => {
      const msg = `[process] Uncaught exception (${origin || 'unknown'}):`;
      if (this._origConsole) {
        this._origConsole.error(msg, err);
      } else {
        console.error(msg, err);
      }
      this.fatal(msg, err);
      process.exit(1);
    });

    process.on('unhandledRejection', (reason) => {
      const msg = '[process] Unhandled promise rejection:';
      if (this._origConsole) {
        this._origConsole.error(msg, reason);
      } else {
        console.error(msg, reason);
      }
      this.error(msg, reason instanceof Error ? reason : String(reason));
    });
  }

  /**
   * Express error-handling middleware (4-arg signature).
   * Logs full stack trace to error.log / app.log without leaking internals to the client.
   */
  expressErrorHandler() {
    return (err, req, res, next) => {
      if (!err) return next();
      const method = req ? req.method : 'UNKNOWN';
      const url = req ? req.originalUrl || req.url : '';
      const msg = `[http] Unhandled error on ${method} ${url}:`;
      if (this._origConsole) {
        this._origConsole.error(msg, err);
      } else {
        console.error(msg, err);
      }
      this.error(msg, err);

      if (res.headersSent) return next(err);
      const wantsJson =
        (req.headers && String(req.headers.accept || '').includes('application/json')) ||
        String(url).includes('/api/');
      if (wantsJson) {
        return res.status(500).json({ error: 'Internal server error' });
      }
      return res.status(500).send('Internal server error');
    };
  }
}

const defaultLogger = new AppLogger();
module.exports = defaultLogger;
module.exports.AppLogger = AppLogger;
