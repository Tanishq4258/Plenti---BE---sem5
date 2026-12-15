/**
 * PLENTI — ROLE-BASED ROUTE GUARDS & SHARED UI HELPERS
 * Enforces strict server-verified separation between Customer, Business, and Admin portals.
 */

(function () {
  function getDashboardPathForRole(role) {
    if (role === 'admin') return 'admin-dashboard.html';
    if (role === 'business') return 'business-dashboard.html';
    return 'customer-dashboard.html';
  }

  function clearSession() {
    localStorage.removeItem('plenti_access_token');
    localStorage.removeItem('plenti_refresh_token');
    localStorage.removeItem('plenti_user');
  }

  async function enforceRole(requiredRole) {
    const token = localStorage.getItem('plenti_access_token');
    if (!token || !window.PlentiAPI) {
      window.location.href = `login.html?redirect=${encodeURIComponent(window.location.pathname.split('/').pop() || 'index.html')}`;
      return null;
    }

    try {
      const res = await PlentiAPI.auth.getMe();
      if (!res || !res.user) {
        clearSession();
        window.location.href = 'login.html';
        return null;
      }

      const user = res.user;
      localStorage.setItem('plenti_user', JSON.stringify(user));

      if (user.role !== requiredRole) {
        // Redirect strictly to the user's own authorized dashboard
        window.location.href = getDashboardPathForRole(user.role);
        return null;
      }

      return { user, business: res.business || null };
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        clearSession();
        window.location.href = 'login.html';
        return null;
      }
      // Fallback to cached user role only on transient network failure, still verify role
      try {
        const cached = JSON.parse(localStorage.getItem('plenti_user') || 'null');
        if (!cached || cached.role !== requiredRole) {
          window.location.href = cached ? getDashboardPathForRole(cached.role) : 'login.html';
          return null;
        }
        return { user: cached, business: null };
      } catch {
        window.location.href = 'login.html';
        return null;
      }
    }
  }

  function showNotificationToast(title, message, type = 'info') {
    let container = document.getElementById('plentiToastStack');
    if (!container) {
      container = document.createElement('div');
      container.id = 'plentiToastStack';
      container.style.cssText = `
        position: fixed;
        bottom: 24px;
        right: 24px;
        z-index: 99999;
        display: flex;
        flex-direction: column;
        gap: 10px;
        pointer-events: none;
      `;
      document.body.appendChild(container);
    }

    const borderColors = {
      success: '#10B981',
      warning: '#F59E0B',
      error: '#EF4444',
      info: '#10B981'
    };
    const icons = {
      success: '✅',
      warning: '⚠️',
      error: '❌',
      info: '🔔'
    };

    const toast = document.createElement('div');
    toast.style.cssText = `
      pointer-events: auto;
      min-width: 280px;
      max-width: 390px;
      background: #FFFFFF;
      border: 1px solid #E2E8F0;
      border-left: 4px solid ${borderColors[type] || '#10B981'};
      border-radius: 12px;
      padding: 13px 16px;
      box-shadow: 0 12px 28px rgba(15, 23, 42, 0.14);
      display: flex;
      align-items: flex-start;
      gap: 10px;
      transform: translateX(120%);
      transition: transform 0.3s cubic-bezier(0.16, 1, 0.3, 1);
      font-family: inherit;
    `;

    const titleEl = document.createElement('div');
    titleEl.style.cssText = 'font-weight:800; font-size:0.86rem; color:#0F172A; margin-bottom:2px;';
    titleEl.textContent = title;

    const msgEl = document.createElement('div');
    msgEl.style.cssText = 'font-size:0.8rem; color:#475569; line-height:1.4;';
    msgEl.textContent = message;

    const textWrap = document.createElement('div');
    textWrap.style.flex = '1';
    textWrap.appendChild(titleEl);
    textWrap.appendChild(msgEl);

    const iconEl = document.createElement('div');
    iconEl.style.cssText = 'font-size:1.1rem; line-height:1.2;';
    iconEl.textContent = icons[type] || '🔔';

    const closeBtn = document.createElement('button');
    closeBtn.style.cssText = 'background:none; border:none; font-size:1.1rem; color:#94A3B8; cursor:pointer; line-height:1;';
    closeBtn.innerHTML = '&times;';
    closeBtn.onclick = () => toast.remove();

    toast.appendChild(iconEl);
    toast.appendChild(textWrap);
    toast.appendChild(closeBtn);
    container.appendChild(toast);

    requestAnimationFrame(() => {
      toast.style.transform = 'translateX(0)';
    });

    setTimeout(() => {
      toast.style.transform = 'translateX(120%)';
      setTimeout(() => toast.remove(), 350);
    }, 4500);
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function logoutAndRedirect() {
    clearSession();
    window.location.href = 'login.html';
  }

  window.PlentiGuards = {
    enforceRole,
    getDashboardPathForRole,
    clearSession,
    logoutAndRedirect,
    notify: showNotificationToast,
    escapeHtml
  };
})();
