const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RbacService } = require('../src/services/rbacService');

function makeMockOs() {
  const groups = new Set(['gw-admin', 'gw-developer', 'gw-business', 'gw-support', 'wheel']);
  const users = new Map([
    ['admin', { username: 'admin', uid: 1004, home: '/home/admin', shell: '/bin/bash', locked: false, groups: new Set(['admin', 'gw-admin']) }],
    ['devuser1', { username: 'devuser1', uid: 1001, home: '/home/devuser1', shell: '/bin/bash', locked: false, groups: new Set(['devuser1', 'gw-developer']) }],
    ['testuser', { username: 'testuser', uid: 1003, home: '/home/testuser', shell: '/bin/bash', locked: false, groups: new Set(['testuser', 'gw-business']) }],
    ['cloud-user', { username: 'cloud-user', uid: 1000, home: '/home/cloud-user', shell: '/bin/bash', locked: false, groups: new Set(['cloud-user', 'wheel']) }]
  ]);

  return {
    groups,
    users,
    adapter: {
      getUserGroups: (u) => Array.from(users.get(u)?.groups || []),
      getUserUid: (u) => (users.has(u) ? users.get(u).uid : null),
      listHumanUsers: () => Array.from(users.values()).map(({ groups: _g, ...rest }) => rest),
      groupExists: (g) => groups.has(g),
      createGroup: (g) => groups.add(g),
      deleteGroup: (g) => groups.delete(g),
      addUserToGroup: (u, g) => users.get(u).groups.add(g),
      removeUserFromGroup: (u, g) => users.get(u).groups.delete(g),
      createLinuxUser: (u) => {
        users.set(u, { username: u, uid: 1010 + users.size, home: `/home/${u}`, shell: '/bin/bash', locked: false, groups: new Set([u]) });
      },
      setUserLocked: (u, locked) => { users.get(u).locked = locked; }
    }
  };
}

test('RbacService: enforces Linux gw-* roles, separation of duties, and custom roles', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rbac-test-'));
  const rolesFile = path.join(tmpDir, 'roles.json');
  const mock = makeMockOs();
  const rbac = new RbacService({
    rolesFile,
    osAdapter: mock.adapter,
    hiddenUsers: ['root', 'sa', 'cloud-user', 'gwadmin']
  });

  // 0. Hidden system/service accounts never appear in Admin Linux Users UI and cannot be edited
  mock.users.set('gwadmin', { username: 'gwadmin', uid: 1005, home: '/home/gwadmin', shell: '/bin/bash', locked: false, groups: new Set(['gwadmin', 'gw-admin']) });
  mock.users.set('sa', { username: 'sa', uid: 1006, home: '/home/sa', shell: '/bin/bash', locked: false, groups: new Set(['sa']) });
  const visibleNames = rbac.listVisibleUsersWithRoles().map((u) => u.username);
  assert.equal(visibleNames.includes('cloud-user'), false);
  assert.equal(visibleNames.includes('gwadmin'), false);
  assert.equal(visibleNames.includes('sa'), false);
  assert.equal(visibleNames.includes('devuser1'), true);
  assert.throws(() => rbac.setUserRoles('gwadmin', ['gw-developer']));
  assert.throws(() => rbac.setUserLocked('gwadmin', true, 'admin'));
  mock.users.delete('gwadmin');
  mock.users.delete('sa');

  // 1. Default roles & admin isolation
  assert.equal(rbac.isAdminUser('admin'), true);
  assert.deepEqual(rbac.getUserAllowedToolIds('admin'), []);
  assert.equal(rbac.isAdminUser('devuser1'), false);
  assert.deepEqual(rbac.getUserAllowedToolIds('devuser1'), ['acs', 'navigator', 'vscode', 'browser']);
  assert.deepEqual(rbac.getUserAllowedToolIds('testuser'), ['acs']);
  // cloud-user has no gw-* role -> default deny
  assert.deepEqual(rbac.getUserGatewayRoles('cloud-user'), []);

  // 2. Create custom role gw-qa with restricted ACS mode (EMULATOR,SPLF)
  const qa = rbac.createRole({ slug: 'qa', label: 'QA Team', tools: ['acs', 'browser'], acsMode: 'emulator_splf' });
  assert.equal(qa.group, 'gw-qa');
  assert.equal(qa.acsMode, 'emulator_splf');
  assert.equal(mock.groups.has('gw-qa'), true);

  // Check default acsMode per built-in role & updateRole validation
  const listedRoles = rbac.listRoles();
  assert.equal(listedRoles.find((r) => r.group === 'gw-business').acsMode, 'emulator_only');
  assert.equal(listedRoles.find((r) => r.group === 'gw-developer').acsMode, 'full');
  rbac.updateRole('gw-business', { acsMode: 'emulator_splf' });
  assert.equal(rbac.listRoles().find((r) => r.group === 'gw-business').acsMode, 'emulator_splf');
  assert.throws(() => rbac.updateRole('gw-business', { acsMode: 'invalid_mode' }));

  // Reject reserved/invalid slugs
  assert.throws(() => rbac.createRole({ slug: 'wheel', label: 'Bad' }));
  assert.throws(() => rbac.createRole({ slug: 'bad slug!', label: 'Bad' }));
  assert.throws(() => rbac.createRole({ slug: 'a', label: 'Too short' }));

  // 3. Assign testuser to gw-qa (and verify non-gw-* groups untouched)
  rbac.setUserRoles('testuser', ['gw-qa']);
  assert.deepEqual(rbac.getUserGatewayRoles('testuser'), ['gw-qa']);
  assert.deepEqual(rbac.getUserAllowedToolIds('testuser'), ['acs', 'browser']);

  // 4. Reject assigning non-gw-* group like wheel
  assert.throws(() => rbac.setUserRoles('devuser1', ['wheel']));

  // 5. Strict Separation of Duties: cannot mix gw-admin with workspace role
  assert.throws(() => rbac.setUserRoles('devuser1', ['gw-admin', 'gw-developer']));

  // 6. Cannot remove or lock the last remaining admin
  assert.throws(() => rbac.setUserRoles('admin', ['gw-developer']));
  assert.throws(() => rbac.setUserLocked('admin', true, 'otheradmin'));

  // 7. Create a new Linux user directly in gw-support
  rbac.createUser({ username: 'sarah', password: 'Password123!', roles: ['gw-support'] });
  assert.deepEqual(rbac.getUserGatewayRoles('sarah'), ['gw-support']);
  assert.deepEqual(rbac.getUserAllowedToolIds('sarah'), ['acs', 'navigator', 'browser']);

  // 8. Delete custom role cleans up Linux group & membership; builtin cannot be deleted
  rbac.deleteRole('gw-qa');
  assert.equal(mock.groups.has('gw-qa'), false);
  assert.throws(() => rbac.deleteRole('gw-developer'));
});
