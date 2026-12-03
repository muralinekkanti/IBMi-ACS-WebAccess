const fs = require('fs');
const { spawnSync } = require('child_process');

const VALID_USERNAME_RE = /^[a-z_][a-z0-9_.-]{0,31}$/;
const AUTH_HELPER_PATH = '/usr/local/libexec/ibmi-gw-auth';

/**
 * Direct Linux OS Authentication:
 * Verifies username/password against /etc/shadow.
 * - When running as non-root gateway service user, invokes the locked-down root-owned
 *   helper /usr/local/libexec/ibmi-gw-auth via `sudo -n` (password passed exclusively on stdin).
 * - Rejects system users (UID < 1000 or UID >= 65534), non-interactive shells, and locked passwords.
 */
function authenticateLinuxUser(username, password) {
  if (!username || !password) return false;
  if (!VALID_USERNAME_RE.test(username)) return false;

  const isNonRoot = typeof process.getuid === 'function' && process.getuid() !== 0;

  try {
    if (isNonRoot && fs.existsSync(AUTH_HELPER_PATH)) {
      const result = spawnSync('sudo', ['-n', AUTH_HELPER_PATH, username], {
        input: password,
        encoding: 'utf8',
        timeout: 3000
      });
      return result.status === 0;
    }

    const script = `
import sys, pwd, spwd, crypt
user = sys.argv[1]
pwd_input = sys.stdin.read().rstrip('\\r\\n')
try:
    p = pwd.getpwnam(user)
    if p.pw_uid < 1000 or p.pw_uid >= 65534:
        sys.exit(1)
    if p.pw_shell in ['/sbin/nologin', '/bin/false', '/dev/null', '/usr/sbin/nologin']:
        sys.exit(1)
    sp = spwd.getspnam(user)
    if not sp.sp_pwd or sp.sp_pwd in ['*', '!'] or sp.sp_pwd.startswith('!'):
        sys.exit(1)
    if crypt.crypt(pwd_input, sp.sp_pwd) == sp.sp_pwd:
        sys.exit(0)
    sys.exit(1)
except Exception:
    sys.exit(1)
`;
    const result = spawnSync('python3', ['-c', script, username], {
      input: password,
      encoding: 'utf8',
      timeout: 3000
    });
    return result.status === 0;
  } catch (e) {
    console.error('[linuxAuth] Verification error:', e.message);
    return false;
  }
}

module.exports = { authenticateLinuxUser, VALID_USERNAME_RE };
