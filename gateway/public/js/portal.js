(function () {
  const tools = window.GATEWAY_TOOLS || [];

  window.switchTab = function switchTab(toolId) {
    try {
      fetch('/api/activity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tab: toolId })
      }).catch(() => {});
    } catch (_) {}

    tools.forEach((t) => {
      const btn = document.getElementById('btn-' + t.id);
      const panel = document.getElementById('panel-' + t.id);
      if (btn) btn.classList.toggle('active', t.id === toolId);
      if (panel) panel.classList.toggle('active', t.id === toolId);
    });

    const selected = tools.find((t) => t.id === toolId);
    const fsLink = document.getElementById('fullscreen-link');
    if (selected && fsLink) {
      fsLink.href = selected.iframeUrl;
      fsLink.textContent = 'Open ' + selected.name + ' ↗';
    }

    const frame = document.getElementById('frame-' + toolId);
    if (frame) {
      try {
        if (!frame.getAttribute('data-loaded')) {
          frame.src = frame.getAttribute('data-target-src');
          frame.setAttribute('data-loaded', 'true');
        } else if (frame.contentWindow) {
          frame.contentWindow.dispatchEvent(new Event('resize'));
          frame.focus();
        }
      } catch (_) {}
    }
  };

  window.switchLpar = async function switchLpar(lparId) {
    try {
      const res = await fetch('/api/lpar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lparId })
      });
      const data = await res.json();
      if (!res.ok || !data.activeLpar) {
        alert(data.error || 'Could not switch IBM i LPAR.');
        return;
      }
      const lpar = data.activeLpar;
      window.GATEWAY_ACTIVE_LPAR = lpar;
      document.title = `IBM i ACS Web Access — ${lpar.name} (${lpar.host})`;

      // Update any navigator banner & reload navigator iframe against the newly selected LPAR
      tools.filter((t) => t.type === 'navigator').forEach((t) => {
        const banner = document.getElementById('banner-text-' + t.id);
        if (banner) {
          banner.innerHTML = `${t.name} &bull; Connected to <strong>${lpar.name}</strong> (${lpar.host}:${lpar.navigatorPort})`;
        }
        const navFrame = document.getElementById('frame-' + t.id);
        if (navFrame) {
          navFrame.src = `/Navigator/?_lpar=${encodeURIComponent(lpar.id)}&_t=${Date.now()}`;
          navFrame.setAttribute('data-loaded', 'true');
        }
      });
    } catch (e) {
      console.error('LPAR switch failed:', e);
    }
  };

  setInterval(() => {
    fetch('/api/heartbeat', { method: 'POST' }).catch(() => {});
  }, 45000);
})();
