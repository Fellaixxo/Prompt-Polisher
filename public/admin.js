(function () {
  var KEY_STORAGE = 'pp_admin_key';
  var key = sessionStorage.getItem(KEY_STORAGE) || '';
  function $(id) { return document.getElementById(id); }
  function msg(t) { $('msg').textContent = t; }
  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ 'X-Admin-Key': key }, opts.headers || {});
    return fetch(path, opts).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, data: j }; }); });
  }
  function showPanel(on) {
    $('loginBox').classList.toggle('hidden', on);
    $('panel').classList.toggle('hidden', !on);
  }
  function cell(tr, text) { var td = document.createElement('td'); td.textContent = text == null ? '' : String(text); tr.appendChild(td); return td; }
  function renderLicenses(rows) {
    var tb = $('licTable').querySelector('tbody'); tb.innerHTML = '';
    (rows || []).forEach(function (r) {
      var tr = document.createElement('tr');
      cell(tr, r.key); cell(tr, r.email); cell(tr, r.current_uses); cell(tr, r.max_uses); cell(tr, r.expires_at);
      var td = document.createElement('td');
      var b = document.createElement('button'); b.type = 'button'; b.textContent = 'Revoke';
      b.addEventListener('click', function () { revoke(r.key); });
      td.appendChild(b); tr.appendChild(td); tb.appendChild(tr);
    });
  }
  function renderEvents(rows) {
    var tb = $('evTable').querySelector('tbody'); tb.innerHTML = '';
    (rows || []).forEach(function (r) {
      var tr = document.createElement('tr');
      cell(tr, r.sale_id); cell(tr, r.resource_name); cell(tr, r.sig_ok); cell(tr, r.received_at);
      tb.appendChild(tr);
    });
  }
  function load() {
    var q = encodeURIComponent($('qInput').value.trim());
    api('/api/v1/admin/licenses?limit=100&q=' + q).then(function (res) {
      if (!res.ok) { msg('Error ' + res.status + ': ' + (res.data.error || '')); if (res.status === 401) lock(); return; }
      renderLicenses(res.data.licenses); msg('Loaded ' + (res.data.licenses || []).length + ' licenses.');
    }).catch(function (e) { msg('Network error: ' + e); });
  }
  function events() {
    var k = encodeURIComponent($('evInput').value.trim());
    api('/api/v1/admin/events?license_key=' + k).then(function (res) {
      if (!res.ok) { msg('Error ' + res.status); return; }
      renderEvents(res.data.events); msg('Events: ' + (res.data.events || []).length);
    }).catch(function (e) { msg('Network error: ' + e); });
  }
  function revoke(k) {
    if (!confirm('Revoke ' + k + '? Sets max_uses to 0.')) return;
    api('/api/v1/admin/revoke', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ licenseKey: k }) })
      .then(function (res) { msg(res.ok ? 'Revoked ' + k : 'Error ' + res.status); load(); })
      .catch(function (e) { msg('Network error: ' + e); });
  }
  function unlock() {
    key = $('keyInput').value.trim();
    if (!key) { $('loginMsg').textContent = 'Enter the master key.'; return; }
    sessionStorage.setItem(KEY_STORAGE, key);
    $('keyInput').value = '';
    showPanel(true); load();
  }
  function lock() { key = ''; sessionStorage.removeItem(KEY_STORAGE); showPanel(false); }
  document.addEventListener('DOMContentLoaded', function () {
    $('loginBtn').addEventListener('click', unlock);
    $('keyInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') unlock(); });
    $('loadBtn').addEventListener('click', load);
    $('evBtn').addEventListener('click', events);
    $('logoutBtn').addEventListener('click', lock);
    if (key) { showPanel(true); load(); } else { showPanel(false); }
  });
})();
