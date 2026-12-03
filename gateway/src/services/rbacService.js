const fs = require('fs');
const { spawnSync } = require('child_process');
const config = require('../config/env');
const { VALID_USERNAME_RE } = require('./linuxAuth');

const VALID_ROLE_SLUG_RE = /^[a-z][a-z0-9_-]{1,20}$/;
const RESERVED_SLUGS = new Set(['root', 'wheel', 'sudo', 'adm', 'sys', 'bin', 'daemon', 'shadow', 'docker', 'podman']);

const VALID_ACS_MODES = new Set([
  'full',
  'emulator_only',
  'emulator_splf',
  'emulator_xfer',
  'emulator_splf_xfer'
]);

const DEFAULT_ROLES = {
  'gw-admin': {
    label: 'Administrator',
    portal: 'admin_only',
    description: 'Security, Monitoring, Role & Tool Administration (strictly isolated from workspace tools)',
    tools: [],
    acsMode: 'none',
    externalGroups: ['gw-admin'],
    builtin: true
  },
  'gw-developer': {
    label: 'Developer',
    portal: 'workspace',
    description: 'Full IBM i development workstation (ACS, Navigator, VS Code, Browser)',
    tools: ['acs', 'navigator', 'vscode', 'browser'],
    acsMode: 'full',
    externalGroups: ['gw-developer'],
    builtin: true
  },
  'gw-business': {
    label: 'Business',
    portal: 'workspace',
    description: 'Business user access (5250 Emulator + System Configurations only)',
    tools: ['acs'],
    acsMode: 'emulator_only',
    externalGroups: ['gw-business'],
    builtin: true
  },
  'gw-support': {
    label: 'Support',
    portal: 'workspace',
    description: 'Operations & troubleshooting access (ACS, Navigator, Browser)',
    tools: ['acs', 'navigator', 'browser'],
    acsMode: 'full',
    externalGroups: ['gw-support'],
    builtin: true
  }
};

const LIST_USERS_HELPER_PATH = '/usr/local/libexec/ibmi-gw-list-users';

function runPrivSync(binPath, args, opts = {}) {
  const isNonRoot = typeof process.getuid === 'function' && process.getuid() !== 0;
  if (isNonRoot) {
    return spawnSync('sudo', ['-n', binPath, ...args], opts);
  }
  return spawnSync(binPath, args, opts);
}

function defaultOsAdapter() {
  return {
    getUserGroups(username) {
      const res = spawnSync('id', ['-Gn', username], { encoding: 'utf8', timeout: 2000 });
      if (res.status !== 0) return [];
      return (res.stdout || '').trim().split(/\s+/).filter(Boolean);
    },
    getUserUid(username) {
      const res = spawnSync('id', ['-u', username], { encoding: 'utf8', timeout: 2000 });
      if (res.status !== 0) return null;
      const uid = parseInt((res.stdout || '').trim(), 10);
      return Number.isNaN(uid) ? null : uid;
    },
    listHumanUsers() {
      const isNonRoot = typeof process.getuid === 'function' && process.getuid() !== 0;
      if (isNonRoot && fs.existsSync(LIST_USERS_HELPER_PATH)) {
        const res = spawnSync('sudo', ['-n', LIST_USERS_HELPER_PATH], { encoding: 'utf8', timeout: 3000 });
        if (res.status !== 0) return [];
        try {
          return JSON.parse(res.stdout || '[]');
        } catch (_) {
          return [];
        }
      }
      const script = `
import pwd, spwd, json
users = []
for p in pwd.getpwall():
    if 1000 <= p.pw_uid < 65534 and p.pw_shell not in ['/sbin/nologin', '/bin/false', '/dev/null', '/usr/sbin/nologin']:
        locked = False
        try:
            sp = spwd.getspnam(p.pw_name)
            if not sp.sp_pwd or sp.sp_pwd in ['*', '!'] or sp.sp_pwd.startswith('!'):
                locked = True
        except Exception:
            pass
        users.append({
            'username': p.pw_name,
            'uid': p.pw_uid,
            'home': p.pw_dir,
            'shell': p.pw_shell,
            'locked': locked
        })
print(json.dumps(users))
`;
      const res = spawnSync('python3', ['-c', script], { encoding: 'utf8', timeout: 3000 });
      if (res.status !== 0) return [];
      try {
        return JSON.parse(res.stdout || '[]');
      } catch (_) {
        return [];
      }
    },
    groupExists(groupName) {
      const res = spawnSync('getent', ['group', groupName], { encoding: 'utf8', timeout: 2000 });
      return res.status === 0;
    },
    createGroup(groupName) {
      const res = runPrivSync('/usr/sbin/groupadd', ['-f', groupName], { encoding: 'utf8', timeout: 3000 });
      if (res.status !== 0) {
        throw new Error(res.stderr || `Failed to create Linux group ${groupName}`);
      }
    },
    deleteGroup(groupName) {
      const res = runPrivSync('/usr/sbin/groupdel', [groupName], { encoding: 'utf8', timeout: 3000 });
      if (res.status !== 0 && !String(res.stderr || '').includes('does not exist')) {
        throw new Error(res.stderr || `Failed to delete Linux group ${groupName}`);
      }
    },
    addUserToGroup(username, groupName) {
      const res = runPrivSync('/usr/sbin/usermod', ['-aG', groupName, username], { encoding: 'utf8', timeout: 3000 });
      if (res.status !== 0) {
        throw new Error(res.stderr || `Failed to add ${username} to ${groupName}`);
      }
    },
    removeUserFromGroup(username, groupName) {
      const res = runPrivSync('/usr/bin/gpasswd', ['-d', username, groupName], { encoding: 'utf8', timeout: 3000 });
      if (res.status !== 0 && !String(res.stderr || '').includes('not a member')) {
        throw new Error(res.stderr || `Failed to remove ${username} from ${groupName}`);
      }
    },
    createLinuxUser(username, password) {
      const addRes = runPrivSync('/usr/sbin/useradd', ['-m', '-s', '/bin/bash', username], { encoding: 'utf8', timeout: 5000 });
      if (addRes.status !== 0) {
        throw new Error(addRes.stderr || `Failed to create Linux user ${username}`);
      }
      const pwdRes = runPrivSync('/usr/sbin/chpasswd', [], {
        input: `${username}:${password}\n`,
        encoding: 'utf8',
        timeout: 3000
      });
      if (pwdRes.status !== 0) {
        throw new Error(pwdRes.stderr || `Failed to set password for ${username}`);
      }
    },
    createPasswordlessLinuxUser(username) {
      const addRes = runPrivSync('/usr/sbin/useradd', ['-m', '-s', '/bin/bash', username], { encoding: 'utf8', timeout: 5000 });
      if (addRes.status !== 0 && !String(addRes.stderr || '').includes('already exists')) {
        throw new Error(addRes.stderr || `Failed to create sandbox user ${username}`);
      }
      // Keep Linux password locked so SSO users cannot SSH with a password
      runPrivSync('/usr/sbin/usermod', ['-L', username], { encoding: 'utf8', timeout: 3000 });
    },
    setUserLocked(username, locked) {
      const flag = locked ? '-L' : '-U';
      const res = runPrivSync('/usr/sbin/usermod', [flag, username], { encoding: 'utf8', timeout: 3000 });
      if (res.status !== 0) {
        throw new Error(res.stderr || `Failed to ${locked ? 'lock' : 'unlock'} ${username}`);
      }
    }
  };
}

class RbacService {
  constructor(options = {}) {
    this.rolesFile = options.rolesFile || config.rolesFile;
    this.prefix = options.prefix || config.roleGroupPrefix;
    this.adminGroup = options.adminGroup || config.adminRoleGroup;
    this.hiddenUsers = new Set(options.hiddenUsers || config.hiddenLinuxUsers || ['root', 'sa', 'cloud-user', config.gatewayAdminUser]);
    this.os = options.osAdapter || defaultOsAdapter();
    this.roles = this.loadRoles();
  }

  isHiddenUser(username) {
    return this.hiddenUsers.has(String(username || '').trim());
  }

  loadRoles() {
    try {
      if (fs.existsSync(this.rolesFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.rolesFile, 'utf8'));
        // Ensure admin role always exists and remains admin_only
        if (!parsed[this.adminGroup]) {
          parsed[this.adminGroup] = { ...DEFAULT_ROLES['gw-admin'] };
        }
        parsed[this.adminGroup].portal = 'admin_only';
        parsed[this.adminGroup].tools = [];
        return parsed;
      }
    } catch (e) {
      console.warn('[rbac] Could not parse roles.json, seeding defaults:', e.message);
    }
    const seeded = JSON.parse(JSON.stringify(DEFAULT_ROLES));
    this.saveRoles(seeded);
    return seeded;
  }

  saveRoles(rolesObj = this.roles) {
    this.roles = rolesObj;
    try {
      fs.writeFileSync(this.rolesFile, JSON.stringify(rolesObj, null, 2));
    } catch (e) {
      console.error('[rbac] Could not persist roles.json:', e.message);
    }
  }

  isGatewayGroup(groupName) {
    return typeof groupName === 'string' && groupName.startsWith(this.prefix);
  }

  getUserGatewayRoles(username) {
    if (!VALID_USERNAME_RE.test(username || '')) return [];
    const groups = this.os.getUserGroups(username);
    return groups.filter((g) => this.isGatewayGroup(g) && Boolean(this.roles[g]));
  }

  isAdminUser(username) {
    const gwRoles = this.getUserGatewayRoles(username);
    return gwRoles.includes(this.adminGroup);
  }

  getUserAllowedToolIds(username) {
    const gwRoles = this.getUserGatewayRoles(username);
    if (gwRoles.includes(this.adminGroup)) {
      return []; // Admin is strictly isolated from workspace tools
    }
    const toolSet = new Set();
    for (const g of gwRoles) {
      const roleDef = this.roles[g];
      if (roleDef && roleDef.portal === 'workspace' && Array.isArray(roleDef.tools)) {
        for (const t of roleDef.tools) toolSet.add(t);
      }
    }
    return Array.from(toolSet);
  }

  listRoles() {
    const users = this.listUsersWithRoles();
    return Object.entries(this.roles).map(([group, def]) => {
      const members = users.filter((u) => u.roles.includes(group)).map((u) => u.username);
      return {
        group,
        slug: group.startsWith(this.prefix) ? group.slice(this.prefix.length) : group,
        label: def.label,
        portal: def.portal,
        description: def.description || '',
        tools: def.portal === 'admin_only' ? [] : def.tools || [],
        acsMode: def.portal === 'admin_only' ? 'none' : (def.acsMode || (group === 'gw-business' ? 'emulator_only' : 'full')),
        externalGroups: Array.isArray(def.externalGroups) ? def.externalGroups : [group],
        builtin: Boolean(def.builtin),
        members
      };
    });
  }

  /**
   * Maps external Okta/Entra group names or GUIDs to gateway gw-* roles.
   */
  resolveRolesFromExternalGroups(externalClaims) {
    const claimSet = new Set((externalClaims || []).map((c) => String(c).trim().toLowerCase()).filter(Boolean));
    const matched = [];
    for (const [group, def] of Object.entries(this.roles)) {
      const candidates = [group, ...(Array.isArray(def.externalGroups) ? def.externalGroups : [])]
        .map((s) => String(s).trim().toLowerCase())
        .filter(Boolean);
      if (candidates.some((c) => claimSet.has(c))) {
        matched.push(group);
      }
    }
    return matched;
  }

  /**
   * Auto-provisions a passwordless Linux sandbox user for an SSO-authenticated user
   * and synchronizes their workspace gw-* Linux groups to match their live IdP claims.
   */
  ensureSsoSandboxUser(username, workspaceRoles) {
    if (!VALID_USERNAME_RE.test(username || '')) {
      throw new Error(`Invalid derived sandbox username: ${username}`);
    }
    const cleanRoles = (workspaceRoles || []).filter((g) => g !== this.adminGroup && Boolean(this.roles[g]));
    if (this.os.getUserUid(username) === null) {
      if (typeof this.os.createPasswordlessLinuxUser === 'function') {
        this.os.createPasswordlessLinuxUser(username);
      } else {
        this.os.createLinuxUser(username, '!' + Math.random().toString(36));
      }
    }
    this.setUserRoles(username, cleanRoles);
    return { username, roles: cleanRoles };
  }

  getRoleMembers(groupName) {
    return this.listUsersWithRoles()
      .filter((u) => u.roles.includes(groupName))
      .map((u) => u.username);
  }

  listUsersWithRoles() {
    const users = this.os.listHumanUsers();
    return users.map((u) => {
      const gwRoles = this.os
        .getUserGroups(u.username)
        .filter((g) => this.isGatewayGroup(g) && Boolean(this.roles[g]));
      return {
        ...u,
        roles: gwRoles,
        isAdmin: gwRoles.includes(this.adminGroup),
        allowedTools: this.getUserAllowedToolIds(u.username)
      };
    });
  }

  /**
   * Returns Linux users visible in the Admin UI — excludes OS service/system accounts
   * (root, sa, cloud-user) and the Terraform-provisioned gateway admin account.
   */
  listVisibleUsersWithRoles() {
    return this.listUsersWithRoles().filter((u) => !this.isHiddenUser(u.username));
  }

  createRole({ slug, label, description = '', tools = [], acsMode = 'full', externalGroups = [] }) {
    const cleanSlug = String(slug || '').trim().toLowerCase();
    if (!VALID_ROLE_SLUG_RE.test(cleanSlug) || RESERVED_SLUGS.has(cleanSlug)) {
      throw new Error('Role slug must be 2–21 lowercase alphanumeric characters (letters, digits, _ or -) and not reserved.');
    }
    const groupName = `${this.prefix}${cleanSlug}`;
    if (this.roles[groupName]) {
      throw new Error(`Role "${groupName}" already exists.`);
    }
    const cleanAcsMode = String(acsMode || 'full').trim();
    if (!VALID_ACS_MODES.has(cleanAcsMode)) {
      throw new Error(`Invalid ACS mode "${cleanAcsMode}".`);
    }
    const cleanLabel = String(label || cleanSlug).trim().slice(0, 60);
    const cleanDesc = String(description || '').trim().slice(0, 200);
    const cleanTools = Array.isArray(tools) ? [...new Set(tools.map(String))] : [];
    const cleanExt = Array.isArray(externalGroups)
      ? [...new Set(externalGroups.map((s) => String(s).trim()).filter(Boolean))]
      : [];

    this.os.createGroup(groupName);
    this.roles[groupName] = {
      label: cleanLabel,
      portal: 'workspace',
      description: cleanDesc,
      tools: cleanTools,
      acsMode: cleanAcsMode,
      externalGroups: cleanExt.length > 0 ? cleanExt : [groupName],
      builtin: false
    };
    this.saveRoles();
    return { group: groupName, ...this.roles[groupName] };
  }

  updateRole(groupName, { label, description, tools, acsMode, externalGroups }) {
    if (!this.isGatewayGroup(groupName) || !this.roles[groupName]) {
      throw new Error(`Unknown gateway role "${groupName}".`);
    }
    const role = this.roles[groupName];
    if (label !== undefined) role.label = String(label).trim().slice(0, 60);
    if (description !== undefined) role.description = String(description).trim().slice(0, 200);
    if (Array.isArray(externalGroups)) {
      role.externalGroups = [...new Set(externalGroups.map((s) => String(s).trim()).filter(Boolean))];
    }
    if (role.portal === 'admin_only') {
      role.tools = [];
      role.acsMode = 'none';
    } else {
      if (Array.isArray(tools)) {
        role.tools = [...new Set(tools.map(String))];
      }
      if (acsMode !== undefined) {
        const cleanAcsMode = String(acsMode).trim();
        if (!VALID_ACS_MODES.has(cleanAcsMode)) {
          throw new Error(`Invalid ACS mode "${cleanAcsMode}".`);
        }
        role.acsMode = cleanAcsMode;
      }
    }
    this.saveRoles();
    return { group: groupName, ...role };
  }

  deleteRole(groupName) {
    if (!this.isGatewayGroup(groupName) || !this.roles[groupName]) {
      throw new Error(`Unknown gateway role "${groupName}".`);
    }
    if (this.roles[groupName].builtin || groupName === this.adminGroup) {
      throw new Error(`Built-in role "${groupName}" cannot be deleted.`);
    }
    // Remove all members from Linux group first
    const users = this.listUsersWithRoles();
    for (const u of users) {
      if (u.roles.includes(groupName)) {
        this.os.removeUserFromGroup(u.username, groupName);
      }
    }
    this.os.deleteGroup(groupName);
    delete this.roles[groupName];
    this.saveRoles();
    return { deleted: groupName };
  }

  setUserRoles(username, targetGroups) {
    if (!VALID_USERNAME_RE.test(username || '')) {
      throw new Error('Invalid username.');
    }
    if (this.isHiddenUser(username)) {
      throw new Error(`System/service account "${username}" cannot be modified from the Admin UI.`);
    }
    const uid = this.os.getUserUid(username);
    if (uid === null || uid < 1000 || uid >= 65534) {
      throw new Error(`User "${username}" is not a valid non-system Linux account.`);
    }
    if (!Array.isArray(targetGroups)) {
      throw new Error('Roles must be an array of gw-* group names.');
    }
    const uniqueTargets = [...new Set(targetGroups.map(String))];
    for (const g of uniqueTargets) {
      if (!this.isGatewayGroup(g) || !this.roles[g]) {
        throw new Error(`Invalid or non-gateway group "${g}". Only gw-* roles may be assigned.`);
      }
    }

    // Strict Separation of Duties: gw-admin cannot be combined with workspace roles
    if (uniqueTargets.includes(this.adminGroup) && uniqueTargets.length > 1) {
      throw new Error(
        `Separation of duties violation: "${this.adminGroup}" accounts cannot also be assigned workspace roles.`
      );
    }

    const currentGwRoles = this.getUserGatewayRoles(username);

    // Prevent locking out the last remaining admin
    if (currentGwRoles.includes(this.adminGroup) && !uniqueTargets.includes(this.adminGroup)) {
      const allAdmins = this.listUsersWithRoles().filter((u) => u.isAdmin && !u.locked);
      if (allAdmins.length <= 1) {
        throw new Error('Cannot remove the last active administrator from gw-admin.');
      }
    }

    // Ensure target Linux groups exist
    for (const g of uniqueTargets) {
      if (!this.os.groupExists(g)) {
        this.os.createGroup(g);
      }
      if (!currentGwRoles.includes(g)) {
        this.os.addUserToGroup(username, g);
      }
    }
    // Remove revoked gw-* groups (never touches non-gw-* Linux groups!)
    for (const g of currentGwRoles) {
      if (!uniqueTargets.includes(g)) {
        this.os.removeUserFromGroup(username, g);
      }
    }

    return { username, roles: uniqueTargets };
  }

  createUser({ username, password, roles = [] }) {
    const cleanUser = String(username || '').trim();
    if (!VALID_USERNAME_RE.test(cleanUser) || RESERVED_SLUGS.has(cleanUser)) {
      throw new Error('Invalid username. Use lowercase letters, digits, underscore, or hyphen.');
    }
    if (!password || String(password).length < 6) {
      throw new Error('Password must be at least 6 characters.');
    }
    if (this.os.getUserUid(cleanUser) !== null) {
      throw new Error(`Linux user "${cleanUser}" already exists.`);
    }
    const uniqueRoles = [...new Set((Array.isArray(roles) ? roles : []).map(String))];
    if (uniqueRoles.includes(this.adminGroup) && uniqueRoles.length > 1) {
      throw new Error(`Separation of duties violation: "${this.adminGroup}" cannot be combined with workspace roles.`);
    }
    for (const g of uniqueRoles) {
      if (!this.isGatewayGroup(g) || !this.roles[g]) {
        throw new Error(`Invalid role "${g}".`);
      }
    }

    this.os.createLinuxUser(cleanUser, String(password));
    if (uniqueRoles.length > 0) {
      this.setUserRoles(cleanUser, uniqueRoles);
    }
    return { username: cleanUser, roles: uniqueRoles };
  }

  setUserLocked(username, locked, actorUsername) {
    if (!VALID_USERNAME_RE.test(username || '')) {
      throw new Error('Invalid username.');
    }
    if (this.isHiddenUser(username)) {
      throw new Error(`System/service account "${username}" cannot be locked or modified from the Admin UI.`);
    }
    if (locked && username === actorUsername) {
      throw new Error('You cannot lock your own active admin account.');
    }
    if (locked && this.isAdminUser(username)) {
      const activeAdmins = this.listUsersWithRoles().filter((u) => u.isAdmin && !u.locked);
      if (activeAdmins.length <= 1) {
        throw new Error('Cannot lock the last active administrator.');
      }
    }
    this.os.setUserLocked(username, Boolean(locked));
    return { username, locked: Boolean(locked) };
  }
}

module.exports = new RbacService();
module.exports.RbacService = RbacService;
