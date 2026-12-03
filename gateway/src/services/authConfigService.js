const fs = require('fs');
const path = require('path');
const config = require('../config/env');

const VALID_AUTH_METHODS = new Set(['local', 'entra', 'okta']);

function buildDefaultAuthConfig() {
  return {
    // Strictly ONE active user authentication method at a time: 'local' | 'entra' | 'okta'
    activeMethod: 'local',
    // Unified Enterprise SSO configuration (used only when activeMethod is 'entra' or 'okta')
    sso: {
      provider: 'entra', // 'entra' | 'okta'
      tenantOrIssuer: '',
      issuerUrl: '',
      clientId: '',
      clientSecret: '',
      callbackUrl: '',
      groupsClaim: 'groups',
      scopes: 'openid profile email'
    }
  };
}

class AuthConfigService {
  constructor(options = {}) {
    this.authFile = options.authConfigFile || config.authConfigFile;
    this.state = this.load();
  }

  load() {
    const defaults = buildDefaultAuthConfig();
    try {
      if (fs.existsSync(this.authFile)) {
        const raw = JSON.parse(fs.readFileSync(this.authFile, 'utf8'));

        // Migrate legacy multi-provider auth.json cleanly to single activeMethod + unified sso
        let activeMethod = VALID_AUTH_METHODS.has(raw.activeMethod) ? raw.activeMethod : 'local';
        let sso = { ...defaults.sso, ...(raw.sso || {}) };

        if (!raw.activeMethod && raw.providers) {
          if (raw.providers.entra?.enabled) {
            activeMethod = 'entra';
            sso = {
              provider: 'entra',
              tenantOrIssuer: raw.providers.entra.tenantId || raw.providers.entra.issuerUrl || '',
              issuerUrl: raw.providers.entra.issuerUrl || '',
              clientId: raw.providers.entra.clientId || '',
              clientSecret: raw.providers.entra.clientSecret || '',
              callbackUrl: raw.providers.entra.callbackUrl || '',
              groupsClaim: raw.providers.entra.groupsClaim || 'groups',
              scopes: raw.providers.entra.scopes || 'openid profile email'
            };
          } else if (raw.providers.okta?.enabled) {
            activeMethod = 'okta';
            sso = {
              provider: 'okta',
              tenantOrIssuer: raw.providers.okta.issuerUrl || '',
              issuerUrl: raw.providers.okta.issuerUrl || '',
              clientId: raw.providers.okta.clientId || '',
              clientSecret: raw.providers.okta.clientSecret || '',
              callbackUrl: raw.providers.okta.callbackUrl || '',
              groupsClaim: raw.providers.okta.groupsClaim || 'groups',
              scopes: raw.providers.okta.scopes || 'openid profile email groups'
            };
          } else {
            activeMethod = 'local';
          }
        }

        return { activeMethod, sso };
      }
    } catch (e) {
      console.warn('[authConfig] Could not parse auth.json, seeding defaults:', e.message);
    }
    this.save(defaults);
    return defaults;
  }

  save(nextState = this.state) {
    this.state = nextState;
    try {
      const dir = path.dirname(this.authFile);
      if (fs.existsSync(dir)) {
        fs.writeFileSync(this.authFile, JSON.stringify(nextState, null, 2), { mode: 0o600 });
        fs.chmodSync(this.authFile, 0o600);
      }
    } catch (e) {
      console.error('[authConfig] Could not persist auth.json:', e.message);
    }
  }

  getActiveMethod() {
    return this.state.activeMethod || 'local';
  }

  isLocalEnabled() {
    return this.getActiveMethod() === 'local';
  }

  isSsoProviderActive(providerKey) {
    return (providerKey === 'entra' || providerKey === 'okta') && this.getActiveMethod() === providerKey;
  }

  /**
   * Atomically sets the single active authentication method:
   * - 'local': activates Local Linux OS Accounts and deactivates Enterprise SSO.
   * - 'entra' | 'okta': validates & saves unified SSO config and deactivates Local Linux OS login.
   */
  updateAuthMethod(payload = {}) {
    const method = String(payload.activeMethod || '').trim().toLowerCase();
    if (!VALID_AUTH_METHODS.has(method)) {
      throw new Error('Authentication method must be strictly one of: "local", "entra", or "okta".');
    }

    if (method === 'local') {
      this.state.activeMethod = 'local';
      this.save();
      return this.getPublicConfig();
    }

    const prevSso = this.state.sso || {};
    const switchingProvider = prevSso.provider && prevSso.provider !== method;

    const tenantOrIssuer = String(payload.tenantOrIssuer ?? '').trim();
    const clientId = String(payload.clientId ?? '').trim();
    const incomingSecret = String(payload.clientSecret ?? '').trim();
    const clientSecret = incomingSecret || (!switchingProvider ? prevSso.clientSecret || '' : '');
    const callbackUrl = String(payload.callbackUrl ?? '').trim();
    const groupsClaim = String(payload.groupsClaim ?? 'groups').trim() || 'groups';
    const defaultScopes = method === 'okta' ? 'openid profile email groups' : 'openid profile email';
    const scopes = String(payload.scopes ?? defaultScopes).trim() || defaultScopes;

    let issuerUrl = '';
    if (method === 'entra') {
      if (!tenantOrIssuer) {
        throw new Error('Microsoft Entra ID / AD requires a Directory (Tenant) ID or Issuer URL.');
      }
      issuerUrl = /^https:\/\//i.test(tenantOrIssuer)
        ? tenantOrIssuer.replace(/\/+$/, '')
        : `https://login.microsoftonline.com/${tenantOrIssuer}/v2.0`;
    } else {
      if (!/^https:\/\/[a-zA-Z0-9._:/-]+$/.test(tenantOrIssuer)) {
        throw new Error('Okta requires a valid https:// Issuer URL (e.g. https://yourcompany.okta.com/oauth2/default).');
      }
      issuerUrl = tenantOrIssuer.replace(/\/+$/, '');
    }

    if (!clientId) throw new Error('Client ID is required.');
    if (!clientSecret) throw new Error('Client Secret is required.');

    this.state.activeMethod = method;
    this.state.sso = {
      provider: method,
      tenantOrIssuer,
      issuerUrl,
      clientId,
      clientSecret,
      callbackUrl,
      groupsClaim,
      scopes
    };

    this.save();
    return this.getPublicConfig();
  }

  getActiveSsoInternal(providerKey) {
    if (!this.isSsoProviderActive(providerKey)) return null;
    return {
      enabled: true,
      ...this.state.sso
    };
  }

  /**
   * Safe view for Admin UI & Login UI (never exposes client secrets).
   */
  getPublicConfig() {
    const { activeMethod, sso } = this.state;
    return {
      activeMethod,
      sso: {
        provider: sso.provider || 'entra',
        tenantOrIssuer: sso.tenantOrIssuer || '',
        issuerUrl: sso.issuerUrl || '',
        clientId: sso.clientId || '',
        hasClientSecret: Boolean(sso.clientSecret),
        callbackUrl: sso.callbackUrl || '',
        groupsClaim: sso.groupsClaim || 'groups',
        scopes: sso.scopes || (sso.provider === 'okta' ? 'openid profile email groups' : 'openid profile email')
      }
    };
  }
}

module.exports = new AuthConfigService();
module.exports.AuthConfigService = AuthConfigService;
