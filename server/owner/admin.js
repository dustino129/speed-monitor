(function () {
  'use strict';

  const tbody = document.getElementById('accounts');
  const countEl = document.getElementById('account-count');
  const errorEl = document.getElementById('admin-error');
  const refreshBtn = document.getElementById('refresh');
  const logoutBtn = document.getElementById('logout');
  let me = '';

  function showError(message) {
    errorEl.textContent = message;
    errorEl.classList.remove('hidden');
  }

  function hideError() {
    errorEl.classList.add('hidden');
  }

  function formatDate(ms) {
    if (!ms) return '-';
    return new Date(Number(ms)).toLocaleDateString();
  }

  function planLabel(account) {
    if (account.admin) return 'Owner (no plan needed)';
    if (account.freePlan) return 'Free plan (until ' + formatDate(account.expiresAt) + ')';
    if (account.subscribed) return 'Paid plan';
    return 'No plan';
  }

  async function api(url, method) {
    const response = await fetch(url, { method: method || 'GET' });
    const data = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(data.error || 'Something went wrong. Try again.');
    return data;
  }

  function button(label, className, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'owner-btn ' + (className || '');
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }

  async function run(action, buttonEl) {
    hideError();
    buttonEl.disabled = true;
    try {
      await action();
      await load();
    } catch (err) {
      showError(err && err.message ? err.message : 'Something went wrong. Try again.');
      buttonEl.disabled = false;
    }
  }

  function render(accounts) {
    tbody.textContent = '';
    countEl.textContent = accounts.length + (accounts.length === 1 ? ' account' : ' accounts');
    if (accounts.length === 0) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 6;
      cell.className = 'owner-empty';
      cell.textContent = 'No parent accounts yet.';
      row.appendChild(cell);
      tbody.appendChild(row);
      return;
    }
    for (const account of accounts) {
      const row = document.createElement('tr');

      const email = document.createElement('td');
      email.className = 'owner-email';
      email.textContent = account.email;
      row.appendChild(email);

      const created = document.createElement('td');
      created.textContent = formatDate(account.createdAt);
      row.appendChild(created);

      const plan = document.createElement('td');
      plan.textContent = planLabel(account);
      if (account.subscribed || account.admin) plan.className = 'owner-ok';
      row.appendChild(plan);

      const code = document.createElement('td');
      code.textContent = account.inviteCode || '-';
      row.appendChild(code);

      const kids = document.createElement('td');
      kids.textContent = String(account.driverCount);
      row.appendChild(kids);

      const actions = document.createElement('td');
      actions.className = 'owner-actions';
      if (!account.admin && !account.freePlan) {
        const give = button('Give free plan', 'primary', function () {
          run(function () { return api('/api/admin/accounts/' + encodeURIComponent(account.id) + '/free', 'POST'); }, give);
        });
        actions.appendChild(give);
      }
      if (account.freePlan) {
        const remove = button('Remove free plan', '', function () {
          run(function () { return api('/api/admin/accounts/' + encodeURIComponent(account.id) + '/revoke', 'POST'); }, remove);
        });
        actions.appendChild(remove);
      }
      if (account.id !== me) {
        const reset = button('New password', '', function () {
          if (!window.confirm('Set a new temporary password for ' + account.email + '? They will be logged out on all devices.')) return;
          run(async function () {
            const data = await api('/api/admin/accounts/' + encodeURIComponent(account.id) + '/reset-password', 'POST');
            window.prompt('Temporary password for ' + account.email + '. Copy it and send it to the parent. They must change it in the app after they log in.', data.password);
          }, reset);
        });
        actions.appendChild(reset);
        const del = button('Delete', 'danger', function () {
          if (!window.confirm('Delete the account ' + account.email + ' and all its family data?')) return;
          run(function () { return api('/api/admin/accounts/' + encodeURIComponent(account.id) + '/delete', 'POST'); }, del);
        });
        actions.appendChild(del);
      }
      row.appendChild(actions);
      tbody.appendChild(row);
    }
  }

  async function load() {
    hideError();
    try {
      const data = await api('/api/admin/accounts');
      me = data.me;
      render(Array.isArray(data.accounts) ? data.accounts : []);
    } catch (err) {
      showError(err && err.message ? err.message : 'Could not load the accounts. Try again.');
    }
  }

  refreshBtn.addEventListener('click', load);
  logoutBtn.addEventListener('click', function () {
    fetch('/api/auth/web-logout', { method: 'POST' }).then(function () {
      location.href = '/login';
    });
  });

  load();
})();
