const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AuthConfigService } = require('../src/services/authConfigService');
const { OidcService } = require('../src/services/oidcService');
const { RbacService } = require('../src/services/rbacService');

function b64u(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

test('AuthConfigService: enforces single active auth method (local OR entra OR okta) and masks secrets', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'authcfg-test-'));
  const authFile = path.join(tmpDir, 'auth.json');

  const authCfg = new AuthConfigService({
    authConfigFile: authFile
  });

  // 1. Default: local active, no SSO active
  assert.equal(authCfg.getActiveMethod(), 'local');
  assert.equal(authCfg.isLocalEnabled(), true);
  assert.equal(authCfg.isSsoProviderActive('okta'), false);
  assert.equal(authCfg.isSsoProviderActive('entra'), false);
  assert.equal(authCfg.getPublicConfig().appAdmin, undefined);

  // 2. Activating Okta requires secret, deactivates Local & Entra, and masks secret
  assert.throws(() => authCfg.updateAuthMethod({ activeMethod: 'okta', tenantOrIssuer: 'https://dev.okta.com/oauth2/default', clientId: 'cid' }));
  const pubOkta = authCfg.updateAuthMethod({
    activeMethod: 'okta',
    tenantOrIssuer: 'https://dev.okta.com/oauth2/default',
    clientId: 'okta-cid-123',
    clientSecret: 'super-secret-value'
  });
  assert.equal(pubOkta.activeMethod, 'okta');
  assert.equal(authCfg.isLocalEnabled(), false);
  assert.equal(authCfg.isSsoProviderActive('okta'), true);
  assert.equal(authCfg.isSsoProviderActive('entra'), false);
  assert.equal(pubOkta.sso.hasClientSecret, true);
  assert.equal(pubOkta.sso.clientSecret, undefined); // Never leaked!

  // 4. Switching from Okta -> Entra requires fresh Entra secret and disables Okta
  assert.throws(() => authCfg.updateAuthMethod({
    activeMethod: 'entra',
    tenantOrIssuer: '11111111-2222-3333-4444-555555555555',
    clientId: 'entra-cid'
  }));
  const pubEntra = authCfg.updateAuthMethod({
    activeMethod: 'entra',
    tenantOrIssuer: '11111111-2222-3333-4444-555555555555',
    clientId: 'entra-cid',
    clientSecret: 'entra-secret'
  });
  assert.equal(pubEntra.activeMethod, 'entra');
  assert.equal(authCfg.isSsoProviderActive('okta'), false);
  assert.equal(authCfg.isSsoProviderActive('entra'), true);
  assert.equal(
    pubEntra.sso.issuerUrl,
    'https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0'
  );

  // 5. Switching back to Local disables both Okta and Entra
  const pubLocal = authCfg.updateAuthMethod({ activeMethod: 'local' });
  assert.equal(pubLocal.activeMethod, 'local');
  assert.equal(authCfg.isLocalEnabled(), true);
  assert.equal(authCfg.isSsoProviderActive('entra'), false);
});

test('OidcService: executes full PKCE authorize -> token exchange -> RS256 JWKS verification', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oidc-test-'));
  const authCfg = new AuthConfigService({ authConfigFile: path.join(tmpDir, 'auth.json') });
  authCfg.updateAuthMethod({
    activeMethod: 'okta',
    tenantOrIssuer: 'https://mock.okta.com/oauth2/default',
    clientId: 'test-client-id',
    clientSecret: 'test-client-secret',
    groupsClaim: 'groups'
  });

  // Generate real RSA keypair for JWT signing & JWKS verification
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid-1', use: 'sig', alg: 'RS256' };

  let capturedNonce = null;
  const mockFetch = async (url) => {
    if (url.endsWith('/.well-known/openid-configuration')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          issuer: 'https://mock.okta.com/oauth2/default',
          authorization_endpoint: 'https://mock.okta.com/oauth2/default/v1/authorize',
          token_endpoint: 'https://mock.okta.com/oauth2/default/v1/token',
          jwks_uri: 'https://mock.okta.com/oauth2/default/v1/keys'
        })
      };
    }
    if (url.endsWith('/v1/keys')) {
      return { ok: true, status: 200, json: async () => ({ keys: [jwk] }) };
    }
    if (url.endsWith('/v1/token')) {
      const header = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-kid-1' }));
      const payload = b64u(JSON.stringify({
        iss: 'https://mock.okta.com/oauth2/default',
        aud: 'test-client-id',
        sub: '00u123456',
        email: 'jane.doe@company.com',
        preferred_username: 'jane.doe@company.com',
        name: 'Jane Doe',
        nonce: capturedNonce,
        groups: ['Everyone', 'IBMi-Business-Users'],
        exp: Math.floor(Date.now() / 1000) + 300
      }));
      const sig = b64u(crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey));
      return { ok: true, status: 200, json: async () => ({ id_token: `${header}.${payload}.${sig}` }) };
    }
    throw new Error('Unexpected fetch: ' + url);
  };

  const oidc = new OidcService({ authConfig: authCfg, fetch: mockFetch });
  const fakeReq = { headers: { host: 'gateway.example.com', 'x-forwarded-proto': 'https' }, secure: true };

  // Non-active provider ('entra') must be rejected
  await assert.rejects(() => oidc.buildAuthorizationUrl(fakeReq, 'entra'));

  const authUrl = await oidc.buildAuthorizationUrl(fakeReq, 'okta');
  const parsed = new URL(authUrl);
  const state = parsed.searchParams.get('state');
  capturedNonce = parsed.searchParams.get('nonce');
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');

  const identity = await oidc.handleCallback('okta', { code: 'auth-code-xyz', state });
  assert.equal(identity.linuxUsername, 'jane.doe');
  assert.deepEqual(identity.externalGroups, ['Everyone', 'IBMi-Business-Users']);

  // Verify RbacService maps Okta group 'IBMi-Business-Users' -> gw-business
  const rbac = new RbacService({
    rolesFile: path.join(tmpDir, 'roles.json'),
    osAdapter: {
      getUserGroups: () => [],
      getUserUid: () => null,
      listHumanUsers: () => [],
      groupExists: () => true,
      createGroup: () => {},
      deleteGroup: () => {},
      addUserToGroup: () => {},
      removeUserFromGroup: () => {},
      createLinuxUser: () => {},
      createPasswordlessLinuxUser: () => {},
      setUserLocked: () => {}
    }
  });
  rbac.updateRole('gw-business', { externalGroups: ['gw-business', 'IBMi-Business-Users'] });
  assert.deepEqual(rbac.resolveRolesFromExternalGroups(identity.externalGroups), ['gw-business']);
});
