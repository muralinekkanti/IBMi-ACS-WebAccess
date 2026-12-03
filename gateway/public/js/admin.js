(function () {
  const cfg = window.ADMIN_CONFIG || {};
  let allLogs = [];
  let cachedRoles = [];
  let cachedTools = [];
  let cachedUsers = [];
  let activeJobPoll = null;

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg, isError = false) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.className = 'toast ' + (isError ? 'err' : 'ok');
    el.style.display = 'block';
    clearTimeout(el._timer);
    el._timer = setTimeout(() => { el.style.display = 'none'; }, 3600);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  window.showSection = function showSection(tabName) {
    document.querySelectorAll('.subnav-tab').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-tab') === tabName);
    });
    document.querySelectorAll('.section').forEach((s) => {
      s.classList.toggle('active', s.id === 'sec-' + tabName);
    });
    if (tabName === 'lpars') loadLpars();
    if (tabName === 'identity') loadAuthConfig();
    if (tabName === 'roles') loadRoles();
    if (tabName === 'users') loadUsers();
    if (tabName === 'tools') loadTools();
    if (tabName === 'catalog') loadCatalog();
  };

  function fmtTime(ts) {
    if (!ts) return '-';
    return new Date(ts).toLocaleString();
  }

  function renderEventTag(ev) {
    const e = String(ev || '');
    if (e.includes('FAILED') || e.includes('DENIED') || e.includes('REVOKED') || e.includes('LOCKED')) {
      return `<span class="tag tag-red">${esc(e)}</span>`;
    }
    if (e.includes('ADMIN') || e.includes('ROLE') || e.includes('TOOL') || e.includes('CATALOG')) {
      return `<span class="tag tag-amber">${esc(e)}</span>`;
    }
    if (e.includes('LOGIN_SUCCESS') || e.includes('CREATED')) {
      return `<span class="tag tag-green">${esc(e)}</span>`;
    }
    return `<span class="tag tag-blue">${esc(e)}</span>`;
  }

  // ===================== 1. SESSIONS & AUDIT =====================
  async function loadTelemetry() {
    try {
      const data = await api('/admin/api/data');
      document.getElementById('stat-sessions').textContent = data.activeCount;
      updateCatalogBadge(data.updatesAvailable || 0);
      allLogs = data.auditLogs || [];

      const sBody = document.getElementById('sessions-tbody');
      if (!data.sessions || data.sessions.length === 0) {
        sBody.innerHTML = '<tr><td colspan="7" class="empty-state">No active sessions right now.</td></tr>';
      } else {
        sBody.innerHTML = data.sessions.map((s) => `
          <tr>
            <td><code>${esc(s.sessionId)}</code></td>
            <td>
              <strong>${esc(s.username)}</strong><br>
              ${(s.roles || []).map((r) => `<span class="tag ${r === cfg.adminRoleGroup ? 'tag-amber' : 'tag-blue'}">${esc(r)}</span>`).join('')}
            </td>
            <td>${esc(s.ip)} <div style="font-size:11px;color:#9ca3af;">${esc(s.location || 'Direct')}</div></td>
            <td>${esc(s.device)}</td>
            <td>
              <span class="tag tag-green">${esc(s.currentTabLabel || s.currentTab)}</span>
              ${s.activeLparLabel ? `<div style="font-size:11px;color:#7dd3fc;margin-top:3px;">LPAR: ${esc(s.activeLparLabel)}</div>` : ''}
            </td>
            <td style="font-size:12px;color:#9ca3af;">${fmtTime(s.lastSeen)}</td>
            <td>
              ${s.isAdmin
                ? '<span style="font-size:11px;color:#6b7280;">Admin Session</span>'
                : `<button class="btn btn-danger btn-sm" onclick="revokeSession('${esc(s.sessionId)}')">Revoke</button>`}
            </td>
          </tr>
        `).join('');
      }
      window.filterLogs();
    } catch (e) {
      console.error('Telemetry load failed:', e);
    }
  }

  window.filterLogs = function filterLogs() {
    const q = (document.getElementById('log-search')?.value || '').toLowerCase().trim();
    const filtered = q
      ? allLogs.filter((l) =>
          `${l.username} ${l.ip} ${l.sessionId} ${l.event} ${l.details} ${l.location}`.toLowerCase().includes(q)
        )
      : allLogs;
    const lBody = document.getElementById('logs-tbody');
    if (filtered.length === 0) {
      lBody.innerHTML = '<tr><td colspan="6" class="empty-state">No audit events match.</td></tr>';
      return;
    }
    lBody.innerHTML = filtered.slice(0, 200).map((l) => `
      <tr>
        <td style="font-family:monospace;font-size:11px;color:#9ca3af;">${fmtTime(l.timestamp)}</td>
        <td><code>${esc(l.sessionId)}</code></td>
        <td><strong>${esc(l.username)}</strong></td>
        <td>${esc(l.ip)} <span style="font-size:11px;color:#6b7280;">(${esc(l.location || 'Direct')})</span></td>
        <td>${renderEventTag(l.event)}</td>
        <td>${esc(l.details)}</td>
      </tr>
    `).join('');
  };

  window.revokeSession = async function revokeSession(sessionId) {
    try {
      await api('/admin/api/revoke-session', { method: 'POST', body: JSON.stringify({ sessionId }) });
      showToast(`Revoked session ${sessionId}`);
      loadTelemetry();
    } catch (e) {
      showToast(e.message, true);
    }
  };

  // ===================== 2. ROLES & GROUPS =====================
  async function loadRoles() {
    try {
      const data = await api('/admin/api/roles');
      cachedRoles = data.roles || [];
      cachedTools = data.tools || [];
      document.getElementById('stat-roles').textContent = cachedRoles.length;
      document.getElementById('stat-tools').textContent = cachedTools.filter((t) => t.enabled && t.installed).length;

      // Populate tool checkboxes for "Create New Role"
      const newRoleTools = document.getElementById('new-role-tools');
      newRoleTools.innerHTML = cachedTools.map((t) => `
        <label class="checkbox-pill">
          <input type="checkbox" name="newRoleTool" value="${esc(t.id)}" ${t.id === 'acs' ? 'checked' : ''}>
          ${esc(t.shortName || t.name)} ${!t.installed ? '<span style="color:#f59e0b;">(not installed)</span>' : ''}
        </label>
      `).join('');

      const ACS_MODE_OPTIONS = [
        { value: 'full', label: 'Full ACS Suite' },
        { value: 'emulator_only', label: '5250 + System Config Only (EMULATOR)' },
        { value: 'emulator_splf', label: '5250 + Printer Output (EMULATOR,SPLF)' },
        { value: 'emulator_xfer', label: '5250 + Data Transfer (EMULATOR,DATAXFER)' },
        { value: 'emulator_splf_xfer', label: '5250 + Printer + Transfer' }
      ];

      const tbody = document.getElementById('roles-tbody');
      tbody.innerHTML = cachedRoles.map((r) => {
        const isAdminRole = r.portal === 'admin_only';
        const toolChecks = isAdminRole
          ? '<span class="tag tag-amber">Admin Console ONLY (Workspace blocked)</span>'
          : cachedTools.map((t) => `
              <label class="checkbox-pill" style="margin:2px;">
                <input type="checkbox" data-role-tool="${esc(r.group)}" value="${esc(t.id)}" ${(r.tools || []).includes(t.id) ? 'checked' : ''}>
                ${esc(t.shortName || t.name)}
              </label>
            `).join('');

        const acsSelect = isAdminRole
          ? '<span style="color:#6b7280;font-size:12px;">N/A</span>'
          : `<select data-role-acs="${esc(r.group)}" style="background:#090d16;border:1px solid #374151;color:#f9fafb;padding:5px 8px;border-radius:6px;font-size:12px;max-width:230px;">
              ${ACS_MODE_OPTIONS.map((o) => `<option value="${o.value}" ${(r.acsMode || 'full') === o.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
            </select>`;

        const extGroupsInput = `<input type="text" data-role-ext="${esc(r.group)}" value="${esc((r.externalGroups || [r.group]).join(', '))}" placeholder="e.g. IBMi-Devs, Entra-GUID" style="background:#090d16;border:1px solid #374151;color:#f9fafb;padding:5px 8px;border-radius:6px;font-size:12px;width:190px;">`;

        return `
          <tr>
            <td><code>${esc(r.group)}</code> ${r.builtin ? '<span class="tag tag-gray">built-in</span>' : ''}</td>
            <td><strong>${esc(r.label)}</strong><div style="font-size:11px;color:#9ca3af;">${esc(r.description)}</div></td>
            <td>${r.members.length ? r.members.map((m) => `<span class="tag tag-green">${esc(m)}</span>`).join('') : '<span style="color:#6b7280;">None</span>'}</td>
            <td>${toolChecks}</td>
            <td>${acsSelect}</td>
            <td>${extGroupsInput}</td>
            <td>
              <button class="btn btn-primary btn-sm" onclick="saveRoleTools('${esc(r.group)}')">Save Role</button>
              ${!r.builtin ? `<button class="btn btn-danger btn-sm" style="margin-left:6px;" onclick="deleteRole('${esc(r.group)}')">Delete</button>` : ''}
            </td>
          </tr>
        `;
      }).join('');
    } catch (e) {
      showToast(e.message, true);
    }
  }

  window.handleCreateRole = async function handleCreateRole(ev) {
    ev.preventDefault();
    const slug = document.getElementById('role-slug').value.trim();
    const label = document.getElementById('role-label').value.trim();
    const description = document.getElementById('role-desc').value.trim();
    const acsMode = document.getElementById('role-acs-mode').value;
    const tools = Array.from(document.querySelectorAll('input[name="newRoleTool"]:checked')).map((el) => el.value);
    try {
      const res = await api('/admin/api/roles', {
        method: 'POST',
        body: JSON.stringify({ slug, label, description, tools, acsMode })
      });
      showToast(`Created Linux role group ${res.role.group}`);
      document.getElementById('create-role-form').reset();
      loadRoles();
    } catch (e) {
      showToast(e.message, true);
    }
  };

  window.saveRoleTools = async function saveRoleTools(group) {
    const tools = Array.from(document.querySelectorAll(`input[data-role-tool="${group}"]:checked`)).map((el) => el.value);
    const acsSelect = document.querySelector(`select[data-role-acs="${group}"]`);
    const acsMode = acsSelect ? acsSelect.value : undefined;
    const extInput = document.querySelector(`input[data-role-ext="${group}"]`);
    const externalGroups = extInput
      ? extInput.value.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
    try {
      await api(`/admin/api/roles/${encodeURIComponent(group)}`, {
        method: 'PUT',
        body: JSON.stringify({ tools, acsMode, externalGroups })
      });
      showToast(`Saved role ${group} (active ACS sessions updated automatically)`);
      loadRoles();
    } catch (e) {
      showToast(e.message, true);
    }
  };

  // ===================== 1B. IDENTITY & SSO (SINGLE ACTIVE METHOD) =====================
  let lastAuthData = null;
  let lastSuggestedCallbacks = { okta: '', entra: '' };

  function applySsoProviderLabels(provider, resetDefaults = false) {
    const isOkta = provider === 'okta';
    document.getElementById('lbl-sso-endpoint').textContent = isOkta
      ? 'Okta Issuer URL'
      : 'Entra Directory (Tenant) ID';
    document.getElementById('sso-endpoint').placeholder = isOkta
      ? 'https://yourcompany.okta.com/oauth2/default'
      : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx';

    document.getElementById('lbl-sso-client-id').textContent = isOkta
      ? 'Okta Client ID'
      : 'Application (Client) ID';
    document.getElementById('sso-client-id').placeholder = isOkta
      ? '0oa...'
      : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx';

    document.getElementById('lbl-sso-callback').textContent = isOkta
      ? 'Callback URL (configure in Okta App)'
      : 'Redirect / Callback URI (configure in Entra App)';
    document.getElementById('sso-callback').placeholder = lastSuggestedCallbacks[provider] || '';

    document.getElementById('lbl-sso-groups-claim').textContent = isOkta
      ? 'Groups Claim Name'
      : 'Groups / Roles Claim Name';

    document.getElementById('btn-test-sso').textContent = isOkta
      ? 'Test Okta Discovery'
      : 'Test Entra / AD Discovery';
    document.getElementById('btn-save-sso').textContent = isOkta
      ? 'Save & Activate Okta SSO'
      : 'Save & Activate Entra / AD SSO';

    if (resetDefaults) {
      const savedMatches = lastAuthData && lastAuthData.sso && lastAuthData.sso.provider === provider;
      if (savedMatches) {
        const s = lastAuthData.sso;
        document.getElementById('sso-endpoint').value = s.tenantOrIssuer || '';
        document.getElementById('sso-client-id').value = s.clientId || '';
        document.getElementById('sso-client-secret').value = '';
        document.getElementById('sso-secret-hint').textContent = s.hasClientSecret ? '(saved)' : '';
        document.getElementById('sso-client-secret').placeholder = s.hasClientSecret
          ? 'Leave blank to keep saved secret'
          : 'Enter Client Secret';
        document.getElementById('sso-callback').value = s.callbackUrl || lastSuggestedCallbacks[provider] || '';
        document.getElementById('sso-groups-claim').value = s.groupsClaim || 'groups';
        document.getElementById('sso-scopes').value = s.scopes || (isOkta ? 'openid profile email groups' : 'openid profile email');
      } else {
        document.getElementById('sso-endpoint').value = '';
        document.getElementById('sso-client-id').value = '';
        document.getElementById('sso-client-secret').value = '';
        document.getElementById('sso-secret-hint').textContent = '';
        document.getElementById('sso-client-secret').placeholder = 'Enter Client Secret';
        document.getElementById('sso-callback').value = lastSuggestedCallbacks[provider] || '';
        document.getElementById('sso-groups-claim').value = 'groups';
        document.getElementById('sso-scopes').value = isOkta ? 'openid profile email groups' : 'openid profile email';
      }
    }
  }

  window.onAuthModeChange = function onAuthModeChange(mode) {
    const isSso = mode === 'sso';
    document.getElementById('panel-auth-local').style.display = isSso ? 'none' : 'block';
    document.getElementById('panel-auth-sso').style.display = isSso ? 'block' : 'none';
  };

  window.onSsoProviderChange = function onSsoProviderChange(provider) {
    applySsoProviderLabels(provider, true);
  };

  async function loadAuthConfig() {
    try {
      const { auth, suggestedCallbacks } = await api('/admin/api/auth');
      lastAuthData = auth;
      lastSuggestedCallbacks = suggestedCallbacks || { okta: '', entra: '' };

      const method = auth.activeMethod || 'local';
      const badge = document.getElementById('badge-active-auth');
      const labels = {
        local: 'Active: Local Linux OS Accounts',
        entra: 'Active: Microsoft Entra ID / AD',
        okta: 'Active: Okta SSO'
      };
      badge.textContent = labels[method] || `Active: ${method}`;
      badge.className = 'tag ' + (method === 'local' ? 'tag-green' : 'tag-blue');

      const isSso = method === 'entra' || method === 'okta';
      document.getElementById('mode-local').checked = !isSso;
      document.getElementById('mode-sso').checked = isSso;
      window.onAuthModeChange(isSso ? 'sso' : 'local');

      const ssoProv = isSso ? method : (auth.sso?.provider || 'entra');
      document.getElementById('sso-prov-entra').checked = ssoProv === 'entra';
      document.getElementById('sso-prov-okta').checked = ssoProv === 'okta';
      applySsoProviderLabels(ssoProv, true);
    } catch (e) {
      showToast(e.message, true);
    }
  }

  window.handleActivateLocalAuth = async function handleActivateLocalAuth() {
    try {
      await api('/admin/api/auth/method', {
        method: 'PUT',
        body: JSON.stringify({ activeMethod: 'local' })
      });
      showToast('Activated Local Linux OS Accounts (Enterprise SSO disabled)');
      loadAuthConfig();
    } catch (e) {
      showToast(e.message, true);
    }
  };

  window.handleSaveSsoAuth = async function handleSaveSsoAuth(ev) {
    ev.preventDefault();
    const provider = document.getElementById('sso-prov-okta').checked ? 'okta' : 'entra';
    const payload = {
      activeMethod: provider,
      tenantOrIssuer: document.getElementById('sso-endpoint').value.trim(),
      clientId: document.getElementById('sso-client-id').value.trim(),
      clientSecret: document.getElementById('sso-client-secret').value.trim(),
      callbackUrl: document.getElementById('sso-callback').value.trim(),
      groupsClaim: document.getElementById('sso-groups-claim').value.trim(),
      scopes: document.getElementById('sso-scopes').value.trim()
    };
    try {
      await api('/admin/api/auth/method', {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      showToast(`Activated ${provider === 'okta' ? 'Okta' : 'Microsoft Entra ID / AD'} SSO (Local Linux login disabled)`);
      loadAuthConfig();
    } catch (e) {
      showToast(e.message, true);
    }
  };

  window.handleTestSso = async function handleTestSso() {
    const provider = document.getElementById('sso-prov-okta').checked ? 'okta' : 'entra';
    const tenantOrIssuer = document.getElementById('sso-endpoint').value.trim();
    try {
      const res = await api('/admin/api/auth/sso/test', {
        method: 'POST',
        body: JSON.stringify({ provider, tenantOrIssuer })
      });
      showToast(`Discovery OK: ${res.discovery.issuer}`);
    } catch (e) {
      showToast(`Discovery failed: ${e.message}`, true);
    }
  };

  window.deleteRole = async function deleteRole(group) {
    if (!confirm(`Delete custom Linux role group "${group}"?`)) return;
    try {
      await api(`/admin/api/roles/${encodeURIComponent(group)}`, { method: 'DELETE' });
      showToast(`Deleted role ${group}`);
      loadRoles();
    } catch (e) {
      showToast(e.message, true);
    }
  };

  // ===================== 3. LINUX USERS =====================
  async function loadUsers() {
    try {
      const data = await api('/admin/api/users');
      cachedUsers = data.users || [];
      cachedRoles = data.roles || cachedRoles;
      document.getElementById('stat-users').textContent = cachedUsers.length;

      const newUserRolesDiv = document.getElementById('new-user-roles');
      newUserRolesDiv.innerHTML = cachedRoles.map((r) => `
        <label class="checkbox-pill">
          <input type="checkbox" name="newUserRole" value="${esc(r.group)}">
          ${esc(r.group)} (${esc(r.label)})
        </label>
      `).join('');

      const tbody = document.getElementById('users-tbody');
      tbody.innerHTML = cachedUsers.map((u) => {
        const roleChecks = cachedRoles.map((r) => `
          <label class="checkbox-pill" style="margin:2px;">
            <input type="checkbox" data-user-role="${esc(u.username)}" value="${esc(r.group)}" ${(u.roles || []).includes(r.group) ? 'checked' : ''}>
            ${esc(r.group)}
          </label>
        `).join('');

        return `
          <tr>
            <td><strong>${esc(u.username)}</strong> <span style="color:#6b7280;font-size:11px;">(UID ${u.uid})</span></td>
            <td><code>${esc(u.home)}</code></td>
            <td>
              ${u.locked
                ? '<span class="tag tag-red">Locked</span>'
                : (u.roles.length === 0 ? '<span class="tag tag-gray">No Web Role</span>' : '<span class="tag tag-green">Active</span>')}
            </td>
            <td>${roleChecks}</td>
            <td>
              <button class="btn btn-primary btn-sm" onclick="saveUserRoles('${esc(u.username)}')">Save Roles</button>
              <button class="btn ${u.locked ? 'btn-warn' : 'btn-danger'} btn-sm" style="margin-left:6px;" onclick="toggleUserLock('${esc(u.username)}', ${!u.locked})">
                ${u.locked ? 'Unlock' : 'Lock'}
              </button>
            </td>
          </tr>
        `;
      }).join('');
    } catch (e) {
      showToast(e.message, true);
    }
  }

  window.handleCreateUser = async function handleCreateUser(ev) {
    ev.preventDefault();
    const username = document.getElementById('new-user-name').value.trim();
    const password = document.getElementById('new-user-pass').value;
    const roles = Array.from(document.querySelectorAll('input[name="newUserRole"]:checked')).map((el) => el.value);
    try {
      await api('/admin/api/users', {
        method: 'POST',
        body: JSON.stringify({ username, password, roles })
      });
      showToast(`Provisioned Linux user "${username}"`);
      document.getElementById('create-user-form').reset();
      loadUsers();
      loadRoles();
    } catch (e) {
      showToast(e.message, true);
    }
  };

  window.saveUserRoles = async function saveUserRoles(username) {
    const roles = Array.from(document.querySelectorAll(`input[data-user-role="${username}"]:checked`)).map((el) => el.value);
    try {
      await api(`/admin/api/users/${encodeURIComponent(username)}/roles`, {
        method: 'PUT',
        body: JSON.stringify({ roles })
      });
      showToast(`Updated roles for ${username}`);
      loadUsers();
      loadRoles();
    } catch (e) {
      showToast(e.message, true);
    }
  };

  window.toggleUserLock = async function toggleUserLock(username, lock) {
    try {
      await api(`/admin/api/users/${encodeURIComponent(username)}/lock`, {
        method: 'PUT',
        body: JSON.stringify({ locked: lock })
      });
      showToast(`${lock ? 'Locked' : 'Unlocked'} Linux account ${username}`);
      loadUsers();
    } catch (e) {
      showToast(e.message, true);
    }
  };

  // ===================== 4. TOOLS & WEB APPS =====================
  async function loadTools() {
    try {
      const data = await api('/admin/api/tools');
      cachedTools = data.tools || [];
      document.getElementById('stat-tools').textContent = cachedTools.filter((t) => t.enabled && t.installed).length;

      const tbody = document.getElementById('tools-tbody');
      tbody.innerHTML = cachedTools.map((t) => `
        <tr>
          <td><strong>${esc(t.name)}</strong><div style="font-size:11px;color:#9ca3af;">id: <code>${esc(t.id)}</code> &mdash; ${esc(t.description)}</div></td>
          <td><span class="tag tag-blue">${esc(t.type)}</span></td>
          <td>
            <code>${esc(t.route)}</code>
            <div style="font-size:11px;color:#9ca3af;">
              ${t.target ? esc(t.target) : `Per-user base port ${t.basePort} (${esc(t.systemdTemplate || 'manual')})`}
            </div>
          </td>
          <td>${t.installed ? '<span class="tag tag-green">Installed</span>' : '<span class="tag tag-amber">Not Installed</span>'}</td>
          <td>${t.enabled ? '<span class="tag tag-green">Enabled</span>' : '<span class="tag tag-gray">Disabled</span>'}</td>
          <td>
            <button class="btn btn-sm" onclick="toggleTool('${esc(t.id)}', ${!t.enabled})">${t.enabled ? 'Disable' : 'Enable'}</button>
            ${!t.builtin ? `<button class="btn btn-danger btn-sm" style="margin-left:6px;" onclick="deleteTool('${esc(t.id)}')">Delete</button>` : ''}
          </td>
        </tr>
      `).join('');
    } catch (e) {
      showToast(e.message, true);
    }
  }

  window.handleCreateTool = async function handleCreateTool(ev) {
    ev.preventDefault();
    const payload = {
      id: document.getElementById('tool-id').value.trim(),
      name: document.getElementById('tool-name').value.trim(),
      type: 'web_fixed',
      route: document.getElementById('tool-route').value.trim(),
      target: document.getElementById('tool-target').value.trim(),
      description: document.getElementById('tool-desc').value.trim(),
      stripPrefix: document.getElementById('tool-strip').value === 'true'
    };
    try {
      await api('/admin/api/tools', { method: 'POST', body: JSON.stringify(payload) });
      showToast(`Registered tool "${payload.name}" (remember to assign it to a role!)`);
      document.getElementById('create-tool-form').reset();
      loadTools();
      loadRoles();
    } catch (e) {
      showToast(e.message, true);
    }
  };

  window.toggleTool = async function toggleTool(id, enabled) {
    try {
      await api(`/admin/api/tools/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled })
      });
      showToast(`${enabled ? 'Enabled' : 'Disabled'} tool "${id}"`);
      loadTools();
    } catch (e) {
      showToast(e.message, true);
    }
  };

  window.deleteTool = async function deleteTool(id) {
    if (!confirm(`Remove custom tool "${id}"?`)) return;
    try {
      await api(`/admin/api/tools/${encodeURIComponent(id)}`, { method: 'DELETE' });
      showToast(`Removed tool "${id}"`);
      loadTools();
    } catch (e) {
      showToast(e.message, true);
    }
  };

  function updateCatalogBadge(count) {
    const badge = document.getElementById('badge-catalog-updates');
    if (!badge) return;
    if (count > 0) {
      badge.textContent = `${count} update${count === 1 ? '' : 's'}`;
      badge.style.display = 'inline-block';
    } else {
      badge.style.display = 'none';
    }
  }

  // ===================== 5. APP CATALOG BLUEPRINTS =====================
  async function loadCatalog() {
    try {
      const data = await api('/admin/api/catalog');
      const uStatus = data.updateStatus || {};
      updateCatalogBadge(uStatus.totalUpdates || 0);

      const lastEl = document.getElementById('catalog-last-checked');
      if (lastEl) {
        lastEl.textContent = uStatus.checking
          ? 'Checking OS & upstream repositories for available software updates...'
          : (uStatus.lastCheckedAt
            ? `Last checked: ${fmtTime(uStatus.lastCheckedAt)} (automatic check every 24h)`
            : 'Automatic periodic check runs every 24h (click "Check for Updates Now" to run immediately).');
      }

      const grid = document.getElementById('catalog-grid');
      grid.innerHTML = (data.catalog || []).map((bp) => {
        const optsHtml = (bp.options || []).map((o) => {
          const fid = `bp-${bp.id}-${o.key}`;
          if (o.type === 'select') {
            return `
              <div class="field" style="margin-top:8px;">
                <label>${esc(o.label)}</label>
                <select id="${esc(fid)}">
                  ${o.choices.map((c) => `<option value="${esc(c.value)}" ${c.value === o.default ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
                </select>
              </div>`;
          }
          if (o.type === 'checkbox') {
            return `
              <label class="checkbox-pill" style="margin-top:8px;">
                <input type="checkbox" id="${esc(fid)}" ${o.default ? 'checked' : ''}> ${esc(o.label)}
              </label>`;
          }
          return `
            <div class="field" style="margin-top:8px;">
              <label>${esc(o.label)}</label>
              <input type="text" id="${esc(fid)}" value="${esc(o.default || '')}">
            </div>`;
        }).join('');

        const statusBadge = bp.installing
          ? '<span class="tag tag-amber">Running...</span>'
          : (bp.updateAvailable
            ? '<span class="tag tag-amber">Update Available</span>'
            : (bp.installed ? '<span class="tag tag-green">Up to Date</span>' : '<span class="tag tag-gray">Not Installed</span>'));

        const versionBlock = (bp.installedVersion || bp.availableVersion)
          ? `<div style="margin:8px 0;padding:8px 10px;background:#0b1220;border:1px solid #1f2937;border-radius:6px;font-size:11px;line-height:1.5;">
               <div><span style="color:#9ca3af;">Installed:</span> <code style="color:#e5e7eb;">${esc(bp.installedVersion || 'Not installed')}</code></div>
               ${bp.updateAvailable
                 ? `<div><span style="color:#fbbf24;">Available:</span> <code style="color:#fde68a;">${esc(bp.availableVersion)}</code></div>`
                 : (bp.availableVersion ? `<div><span style="color:#9ca3af;">Latest:</span> <code style="color:#86efac;">${esc(bp.availableVersion)}</code></div>` : '')}
             </div>`
          : '';

        const optsJson = esc(JSON.stringify(bp.options || []));
        const actionsHtml = bp.installed
          ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
               <button class="btn ${bp.updateAvailable ? 'btn-warn' : 'btn-primary'} btn-sm" ${bp.installing ? 'disabled' : ''} onclick="runBlueprint('${esc(bp.id)}', ${optsJson}, true)">
                 ${bp.updateAvailable ? '⬆ Upgrade Software' : 'Upgrade Software'}
               </button>
               <button class="btn btn-sm" ${bp.installing ? 'disabled' : ''} onclick="runBlueprint('${esc(bp.id)}', ${optsJson}, false)">
                 Re-Configure
               </button>
             </div>`
          : `<div style="margin-top:10px;">
               <button class="btn btn-primary btn-sm" ${bp.installing ? 'disabled' : ''} onclick="runBlueprint('${esc(bp.id)}', ${optsJson}, false)">
                 + Install &amp; Configure
               </button>
             </div>`;

        return `
          <div class="catalog-card">
            <div>
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <span class="tag tag-blue">${esc(bp.category)}</span>
                ${statusBadge}
              </div>
              <h3>${esc(bp.name)}</h3>
              <p>${esc(bp.description)}</p>
              ${versionBlock}
              ${optsHtml}
            </div>
            ${actionsHtml}
          </div>
        `;
      }).join('');
    } catch (e) {
      showToast(e.message, true);
    }
  }

  window.checkCatalogUpdates = async function checkCatalogUpdates() {
    const btn = document.getElementById('btn-check-updates');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Checking...';
    }
    try {
      const res = await api('/admin/api/catalog/check-updates', { method: 'POST' });
      const count = res.updateStatus?.totalUpdates || 0;
      showToast(count > 0 ? `Found ${count} software update(s) available` : 'All installed gateway tools are up to date');
      await loadCatalog();
    } catch (e) {
      showToast(e.message, true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Check for Updates Now';
      }
    }
  };

  window.runBlueprint = async function runBlueprint(bpId, options, upgradeSw = false) {
    const params = { UPGRADE_SW: Boolean(upgradeSw) };
    for (const o of options || []) {
      const el = document.getElementById(`bp-${bpId}-${o.key}`);
      if (!el) continue;
      params[o.key] = o.type === 'checkbox' ? el.checked : el.value;
    }
    try {
      const res = await api(`/admin/api/catalog/${encodeURIComponent(bpId)}/install`, {
        method: 'POST',
        body: JSON.stringify(params)
      });
      showToast(`${upgradeSw ? 'Started software upgrade' : 'Started blueprint'} "${bpId}" (${res.job.id})`);
      pollJob(res.job.id);
      loadCatalog();
    } catch (e) {
      showToast(e.message, true);
    }
  };

  function pollJob(jobId) {
    const card = document.getElementById('job-log-card');
    const title = document.getElementById('job-log-title');
    const badge = document.getElementById('job-log-badge');
    const out = document.getElementById('job-log-output');
    card.style.display = 'block';

    clearInterval(activeJobPoll);
    const fetchJob = async () => {
      try {
        const { job } = await api(`/admin/api/catalog/jobs/${encodeURIComponent(jobId)}`);
        title.textContent = `Blueprint Log: ${job.name} (${job.id})`;
        badge.textContent = job.status;
        badge.className = 'tag ' + (job.status === 'success' ? 'tag-green' : job.status === 'failed' ? 'tag-red' : 'tag-amber');
        out.textContent = (job.logs || []).join('\n');
        out.scrollTop = out.scrollHeight;
        if (job.status !== 'running') {
          clearInterval(activeJobPoll);
          loadCatalog();
          loadTools();
          loadRoles();
        }
      } catch (_) {}
    };
    fetchJob();
    activeJobPoll = setInterval(fetchJob, 1500);
  }

  // ===================== 1A. IBM i LPARs =====================
  async function loadLpars() {
    try {
      const data = await api('/admin/api/lpars');
      const lpars = data.lpars || [];
      const wsRoles = data.roles || [];

      const roleBox = document.getElementById('new-lpar-roles');
      if (roleBox) {
        roleBox.innerHTML = wsRoles.map((r) => `
          <label class="checkbox-pill">
            <input type="checkbox" name="newLparRole" value="${esc(r.group)}"> ${esc(r.group)} (${esc(r.label)})
          </label>
        `).join('');
      }

      const tbody = document.getElementById('lpars-tbody');
      if (!tbody) return;
      if (lpars.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No IBM i LPARs configured.</td></tr>';
        return;
      }

      tbody.innerHTML = lpars.map((l) => {
        const roleChecks = wsRoles.map((r) => `
          <label class="checkbox-pill">
            <input type="checkbox" data-lpar-role="${esc(l.id)}" value="${esc(r.group)}" ${(l.allowedRoles || []).includes(r.group) ? 'checked' : ''}>
            ${esc(r.group)}
          </label>
        `).join('');
        return `
          <tr>
            <td>
              <strong>${esc(l.name)}</strong> ${l.isDefault ? '<span class="tag tag-amber">Default</span>' : ''}<br>
              <code>${esc(l.id)}</code>
              ${l.description ? `<div style="font-size:11px;color:#9ca3af;">${esc(l.description)}</div>` : ''}
            </td>
            <td>
              <input type="text" id="edit-lpar-host-${esc(l.id)}" value="${esc(l.host)}" style="width:140px;padding:4px 6px;font-family:monospace;font-size:12px;"><br>
              <span style="font-size:11px;color:#9ca3af;">Nav: ${esc(l.navigatorPort)} &bull; SSH: ${esc(l.sshPort)}</span>
            </td>
            <td>
              <div class="checkbox-group">${roleChecks}</div>
              <div style="font-size:11px;color:#9ca3af;margin-top:4px;">${(l.allowedRoles || []).length === 0 ? 'All workspace roles' : 'Restricted to checked roles'}</div>
            </td>
            <td>
              <span class="tag ${l.enabled !== false ? 'tag-green' : 'tag-red'}">${l.enabled !== false ? 'Enabled' : 'Disabled'}</span>
            </td>
            <td>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button class="btn btn-primary btn-sm" onclick="saveLpar('${esc(l.id)}')">Save</button>
                ${!l.isDefault ? `<button class="btn btn-sm" onclick="setDefaultLpar('${esc(l.id)}')">Set Default</button>` : ''}
                <button class="btn btn-sm" onclick="toggleLpar('${esc(l.id)}', ${l.enabled === false})">${l.enabled !== false ? 'Disable' : 'Enable'}</button>
                ${lpars.length > 1 ? `<button class="btn btn-danger btn-sm" onclick="deleteLpar('${esc(l.id)}')">Delete</button>` : ''}
              </div>
            </td>
          </tr>
        `;
      }).join('');
    } catch (e) {
      showToast(e.message, true);
    }
  }

  window.handleCreateLpar = async function handleCreateLpar(e) {
    e.preventDefault();
    const allowedRoles = Array.from(document.querySelectorAll('input[name="newLparRole"]:checked')).map((c) => c.value);
    try {
      await api('/admin/api/lpars', {
        method: 'POST',
        body: JSON.stringify({
          id: document.getElementById('lpar-id').value.trim(),
          name: document.getElementById('lpar-name').value.trim(),
          host: document.getElementById('lpar-host').value.trim(),
          navigatorPort: parseInt(document.getElementById('lpar-nav-port').value, 10) || 2002,
          sshPort: parseInt(document.getElementById('lpar-ssh-port').value, 10) || 22,
          description: document.getElementById('lpar-desc').value.trim(),
          allowedRoles,
          isDefault: document.getElementById('lpar-default').checked
        })
      });
      document.getElementById('create-lpar-form').reset();
      showToast('Added IBM i LPAR');
      loadLpars();
    } catch (err) {
      showToast(err.message, true);
    }
  };

  window.saveLpar = async function saveLpar(id) {
    const host = document.getElementById(`edit-lpar-host-${id}`)?.value.trim();
    const allowedRoles = Array.from(document.querySelectorAll(`input[data-lpar-role="${id}"]:checked`)).map((c) => c.value);
    try {
      await api(`/admin/api/lpars/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify({ host, allowedRoles })
      });
      showToast(`Saved LPAR "${id}"`);
      loadLpars();
    } catch (err) {
      showToast(err.message, true);
    }
  };

  window.setDefaultLpar = async function setDefaultLpar(id) {
    try {
      await api(`/admin/api/lpars/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify({ isDefault: true })
      });
      showToast(`Set "${id}" as default LPAR`);
      loadLpars();
    } catch (err) {
      showToast(err.message, true);
    }
  };

  window.toggleLpar = async function toggleLpar(id, enabled) {
    try {
      await api(`/admin/api/lpars/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify({ enabled })
      });
      showToast(`${enabled ? 'Enabled' : 'Disabled'} LPAR "${id}"`);
      loadLpars();
    } catch (err) {
      showToast(err.message, true);
    }
  };

  window.deleteLpar = async function deleteLpar(id) {
    if (!confirm(`Remove IBM i LPAR "${id}"?`)) return;
    try {
      await api(`/admin/api/lpars/${encodeURIComponent(id)}`, { method: 'DELETE' });
      showToast(`Removed LPAR "${id}"`);
      loadLpars();
    } catch (err) {
      showToast(err.message, true);
    }
  };

  window.refreshAll = async function refreshAll() {
    await Promise.all([loadTelemetry(), loadLpars(), loadRoles(), loadUsers(), loadTools()]);
  };

  refreshAll();
  setInterval(() => {
    if (document.getElementById('auto-refresh')?.checked) {
      loadTelemetry();
    }
  }, 5000);
})();
