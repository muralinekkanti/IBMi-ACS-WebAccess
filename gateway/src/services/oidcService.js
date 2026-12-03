const crypto = require('crypto');
const authConfigService = require('./authConfigService');

function base64UrlEncode(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str) {
  let s = str.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64');
}

class OidcService {
  constructor(options = {}) {
    this.authConfig = options.authConfig || authConfigService;
    this.fetchFn = options.fetch || global.fetch;
    this.discoveryCache = new Map(); // issuer -> { doc, fetchedAt }
    this.jwksCache = new Map(); // jwksUri -> { keys, fetchedAt }
    this.pendingStates = new Map(); // state -> { provider, verifier, nonce, redirectUri, createdAt }
  }

  getCallbackUrl(req, providerKey, providerCfg) {
    if (providerCfg.callbackUrl) return providerCfg.callbackUrl;
    const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
    const host = req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1:8080';
    return `${proto}://${host}/auth/oidc/${providerKey}/callback`;
  }

  async discover(issuerUrl, forceRefresh = false) {
    const clean = String(issuerUrl || '').trim().replace(/\/+$/, '');
    if (!/^https:\/\/.+/.test(clean)) {
      throw new Error('Issuer URL must start with https://');
    }
    const cached = this.discoveryCache.get(clean);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < 10 * 60 * 1000) {
      return cached.doc;
    }
    const wellKnownUrl = `${clean}/.well-known/openid-configuration`;
    const res = await this.fetchFn(wellKnownUrl, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      throw new Error(`OIDC discovery failed (${res.status}) at ${wellKnownUrl}`);
    }
    const doc = await res.json();
    if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
      throw new Error('OIDC discovery document is missing required endpoints.');
    }
    this.discoveryCache.set(clean, { doc, fetchedAt: Date.now() });
    return doc;
  }

  async testDiscovery(providerKey, overridePayload = {}) {
    const raw = String(overridePayload.tenantOrIssuer || overridePayload.issuerUrl || overridePayload.tenantId || '').trim();
    let issuerUrl = '';
    if (providerKey === 'entra') {
      if (raw) {
        issuerUrl = /^https:\/\//i.test(raw) ? raw : `https://login.microsoftonline.com/${raw}/v2.0`;
      }
    } else {
      issuerUrl = raw;
    }
    if (!issuerUrl) {
      const saved = this.authConfig.getActiveSsoInternal(providerKey);
      issuerUrl = saved?.issuerUrl || '';
    }
    const doc = await this.discover(issuerUrl, true);
    return {
      issuer: doc.issuer,
      authorization_endpoint: doc.authorization_endpoint,
      token_endpoint: doc.token_endpoint,
      jwks_uri: doc.jwks_uri
    };
  }

  async fetchJwks(jwksUri, forceRefresh = false) {
    const cached = this.jwksCache.get(jwksUri);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < 10 * 60 * 1000) {
      return cached.keys;
    }
    const res = await this.fetchFn(jwksUri, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Failed to fetch JWKS (${res.status})`);
    const body = await res.json();
    const keys = Array.isArray(body.keys) ? body.keys : [];
    this.jwksCache.set(jwksUri, { keys, fetchedAt: Date.now() });
    return keys;
  }

  async buildAuthorizationUrl(req, providerKey) {
    const cfg = this.authConfig.getActiveSsoInternal(providerKey);
    if (!cfg || !cfg.enabled) {
      throw new Error(`SSO provider "${providerKey}" is not the active authentication method.`);
    }
    const doc = await this.discover(cfg.issuerUrl);
    const redirectUri = this.getCallbackUrl(req, providerKey, cfg);

    // Prune expired pending states (> 5 mins)
    const now = Date.now();
    for (const [k, v] of this.pendingStates.entries()) {
      if (now - v.createdAt > 5 * 60 * 1000) this.pendingStates.delete(k);
    }

    const state = base64UrlEncode(crypto.randomBytes(24));
    const nonce = base64UrlEncode(crypto.randomBytes(24));
    const verifier = base64UrlEncode(crypto.randomBytes(32));
    const challenge = base64UrlEncode(crypto.createHash('sha256').update(verifier).digest());

    this.pendingStates.set(state, {
      provider: providerKey,
      verifier,
      nonce,
      redirectUri,
      createdAt: now
    });

    const params = new URLSearchParams({
      client_id: cfg.clientId,
      response_type: 'code',
      scope: cfg.scopes || 'openid profile email',
      redirect_uri: redirectUri,
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256'
    });

    return `${doc.authorization_endpoint}?${params.toString()}`;
  }

  async verifyIdToken(idToken, { expectedIssuer, expectedAudience, expectedNonce, jwksUri }) {
    const parts = String(idToken || '').split('.');
    if (parts.length !== 3) throw new Error('Malformed OIDC ID token.');

    const header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8'));
    const payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
    const signature = base64UrlDecode(parts[2]);
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');

    let keys = await this.fetchJwks(jwksUri, false);
    let jwk = keys.find((k) => (!header.kid || k.kid === header.kid) && (!k.use || k.use === 'sig'));
    if (!jwk) {
      keys = await this.fetchJwks(jwksUri, true);
      jwk = keys.find((k) => (!header.kid || k.kid === header.kid) && (!k.use || k.use === 'sig'));
    }
    if (!jwk) throw new Error(`No matching signing key (kid=${header.kid}) found in JWKS.`);

    const algMap = {
      RS256: 'RSA-SHA256',
      RS384: 'RSA-SHA384',
      RS512: 'RSA-SHA512',
      ES256: 'sha256',
      ES384: 'sha384',
      ES512: 'sha512'
    };
    const nodeAlg = algMap[header.alg];
    if (!nodeAlg) throw new Error(`Unsupported JWT algorithm: ${header.alg}`);

    const pubKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const verifyOpts = header.alg.startsWith('ES') ? { key: pubKey, dsaEncoding: 'ieee-p1363' } : pubKey;
    const validSig = crypto.verify(nodeAlg, signingInput, verifyOpts, signature);
    if (!validSig) throw new Error('Invalid OIDC ID token signature.');

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.exp && nowSec > payload.exp + 60) throw new Error('OIDC ID token has expired.');
    if (expectedIssuer && payload.iss && payload.iss.replace(/\/+$/, '') !== expectedIssuer.replace(/\/+$/, '')) {
      throw new Error(`OIDC issuer mismatch: expected ${expectedIssuer}, got ${payload.iss}`);
    }
    const audList = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (expectedAudience && !audList.includes(expectedAudience)) {
      throw new Error('OIDC audience mismatch.');
    }
    if (expectedNonce && payload.nonce !== expectedNonce) {
      throw new Error('OIDC nonce mismatch.');
    }

    return payload;
  }

  async handleCallback(providerKey, query) {
    if (query.error) {
      throw new Error(query.error_description || query.error);
    }
    const state = String(query.state || '');
    const code = String(query.code || '');
    const pending = this.pendingStates.get(state);
    this.pendingStates.delete(state);

    if (!pending || pending.provider !== providerKey || Date.now() - pending.createdAt > 5 * 60 * 1000) {
      throw new Error('Invalid or expired SSO login state. Please try signing in again.');
    }

    const cfg = this.authConfig.getActiveSsoInternal(providerKey);
    if (!cfg || !cfg.enabled) {
      throw new Error(`SSO provider "${providerKey}" is not the active authentication method.`);
    }

    const doc = await this.discover(cfg.issuerUrl);
    const tokenBody = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: pending.redirectUri,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code_verifier: pending.verifier
    });

    const tokenRes = await this.fetchFn(doc.token_endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json'
      },
      body: tokenBody.toString()
    });
    const tokens = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokens.id_token) {
      throw new Error(tokens.error_description || tokens.error || `Token exchange failed (${tokenRes.status})`);
    }

    const claims = await this.verifyIdToken(tokens.id_token, {
      expectedIssuer: doc.issuer,
      expectedAudience: cfg.clientId,
      expectedNonce: pending.nonce,
      jwksUri: doc.jwks_uri
    });

    // Extract groups from configured claim (also check 'roles' for Entra App Roles)
    const primaryClaim = claims[cfg.groupsClaim || 'groups'];
    const roleClaim = claims.roles;
    const rawGroups = [];
    if (Array.isArray(primaryClaim)) rawGroups.push(...primaryClaim);
    else if (typeof primaryClaim === 'string') rawGroups.push(primaryClaim);
    if (Array.isArray(roleClaim)) rawGroups.push(...roleClaim);

    const rawUser = claims.preferred_username || claims.email || claims.upn || claims.sub || '';
    // Derive safe Linux sandbox username (lowercase prefix before @, max 24 chars)
    const baseName = String(rawUser).split('@')[0].toLowerCase().replace(/[^a-z0-9_.-]/g, '').replace(/^[^a-z]+/, '');
    const linuxUsername = (baseName || 'sso_' + crypto.createHash('sha1').update(String(rawUser)).digest('hex').slice(0, 8)).slice(0, 24);

    return {
      provider: providerKey,
      subject: claims.sub,
      email: claims.email || rawUser,
      displayName: claims.name || rawUser,
      linuxUsername,
      externalGroups: [...new Set(rawGroups.map(String))]
    };
  }
}

module.exports = new OidcService();
module.exports.OidcService = OidcService;
