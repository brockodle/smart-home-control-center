let books = [];
/** @type {{ key: 'title' | 'author' | 'asin' | 'status', dir: 'asc' | 'desc' }} */
let sortState = { key: 'title', dir: 'asc' };

try {
  const saved = JSON.parse(localStorage.getItem('audible-library-sort') || 'null');
  if (saved?.key && (saved.dir === 'asc' || saved.dir === 'desc')) {
    sortState = { key: saved.key, dir: saved.dir };
  }
} catch {
  /* ignore */
}

function saveSortState() {
  try {
    localStorage.setItem('audible-library-sort', JSON.stringify(sortState));
  } catch {
    /* ignore */
  }
}

async function api(path, opts = {}) {
  const r = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.statusText || String(r.status));
  return data;
}

function $(id) {
  return document.getElementById(id);
}

function setMsg(el, text, isError) {
  el.textContent = text || '';
  el.style.color = isError ? '#e88' : '';
}

async function refreshStatus() {
  const s = await api('/api/status');
  const lines = [
    `Books folder: ${s.booksPath}`,
    `Audiobookshelf: ${s.absConfigured ? (s.absOk ? 'ok' : 'unreachable') : 'API key missing'} (${s.absUrl})`,
    s.absLibraries?.length
      ? `ABS libraries: ${s.absLibraries.map((l) => l.name).join(', ')}`
      : 'ABS libraries: (none yet)',
    s.accounts?.length
      ? `Audible accounts: ${s.accounts.map((a) => a.account || a.raw).join(', ')}`
      : `Audible accounts: none${s.accountsError ? ` (${s.accountsError.slice(0, 120)})` : ''}`,
    s.job?.running ? `Job running: ${s.job.kind}` : s.job?.kind ? `Last job: ${s.job.kind} (code ${s.job.code})` : 'No job yet',
  ];
  $('status').innerHTML = lines.map((l) => `<div>${escapeHtml(l)}</div>`).join('');
  if (s.job?.logTail?.length) {
    $('log').textContent = s.job.logTail.join('\n');
    $('log').scrollTop = $('log').scrollHeight;
  }
  updateProgress(s.job);
  setBusy(Boolean(s.job?.running));
  return s;
}

function updateProgress(jobState) {
  const track = $('progress-track');
  const bar = $('progress-bar');
  const labelEl = $('progress-label');
  const countEl = $('progress-count');
  if (!track || !bar) return;

  const p = jobState?.progress || {};
  const running = Boolean(jobState?.running);
  const total = Number(p.total) || 0;
  const done = Number(p.done) || 0;
  const pct = p.pct == null ? null : Number(p.pct);
  const title = p.label || p.current || (running ? `Running ${jobState.kind || 'job'}…` : 'Idle');

  labelEl.textContent = title;
  if (total > 0) {
    countEl.textContent = `${done} / ${total}${pct != null ? ` (${pct}%)` : ''}`;
  } else if (running) {
    countEl.textContent = '…';
  } else if (jobState?.kind) {
    countEl.textContent = jobState.code === 0 ? 'Complete' : jobState.code == null ? '' : `Exit ${jobState.code}`;
  } else {
    countEl.textContent = '';
  }

  track.classList.toggle('is-indeterminate', running && !(total > 0));
  track.classList.toggle('is-complete', !running && total > 0 && done >= total && jobState?.code === 0);

  if (total > 0 && pct != null) {
    bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    track.setAttribute('aria-valuenow', String(pct));
    track.setAttribute('aria-valuemax', '100');
  } else if (running) {
    bar.style.width = '35%';
    track.removeAttribute('aria-valuenow');
  } else if (!jobState?.kind) {
    bar.style.width = '0%';
    track.setAttribute('aria-valuenow', '0');
  } else {
    bar.style.width = jobState.code === 0 ? '100%' : `${Math.max(8, pct || 0)}%`;
    track.setAttribute('aria-valuenow', jobState.code === 0 ? '100' : String(pct || 0));
  }
}

function setBusy(busy) {
  [
    'btn-login-start',
    'btn-login-complete',
    'btn-scan',
    'btn-liberate-selected',
    'btn-liberate-all',
    'btn-abs-scan',
  ].forEach((id) => {
    const el = $(id);
    if (el) el.disabled = busy;
  });
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sortValue(book, key) {
  if (key === 'status') return book.liberated ? 'downloaded' : 'new';
  if (key === 'author') return String(book.author || '');
  if (key === 'asin') return String(book.asin || '');
  return String(book.title || '');
}

function sortedBooks(list) {
  const { key, dir } = sortState;
  const mult = dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    const cmp = sortValue(a, key).localeCompare(sortValue(b, key), undefined, {
      sensitivity: 'base',
      numeric: true,
    });
    if (cmp !== 0) return cmp * mult;
    return String(a.title || '').localeCompare(String(b.title || ''), undefined, {
      sensitivity: 'base',
      numeric: true,
    });
  });
}

function updateSortHeaders() {
  const keyEl = $('sort-key');
  const dirBtn = $('btn-sort-dir');
  if (keyEl) keyEl.value = sortState.key;
  if (dirBtn) {
    dirBtn.textContent = sortState.dir === 'asc' ? 'A→Z' : 'Z→A';
    dirBtn.title =
      sortState.dir === 'asc' ? 'Sorted A→Z — click for Z→A' : 'Sorted Z→A — click for A→Z';
  }
  document.querySelectorAll('.th-sort').forEach((btn) => {
    const active = btn.dataset.sort === sortState.key;
    btn.classList.toggle('th-sort--active', active);
    btn.setAttribute('aria-sort', active ? (sortState.dir === 'asc' ? 'ascending' : 'descending') : 'none');
    const dir = btn.querySelector('.th-sort__dir');
    if (!dir) return;
    if (!active) {
      dir.textContent = '';
      return;
    }
    dir.textContent = sortState.dir === 'asc' ? 'A→Z' : 'Z→A';
  });
}

function renderBooks() {
  const hideLib = $('hide-liberated').checked;
  const q = $('filter').value.trim().toLowerCase();
  const rows = sortedBooks(
    books.filter((b) => {
      if (hideLib && b.liberated) return false;
      if (!q) return true;
      return `${b.title} ${b.author} ${b.asin}`.toLowerCase().includes(q);
    })
  );
  updateSortHeaders();
  const body = $('books-body');
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="5" class="muted">No books match.</td></tr>`;
    return;
  }
  body.innerHTML = rows
    .map(
      (b) => `<tr>
      <td><input type="checkbox" data-asin="${escapeHtml(b.asin)}" ${b.liberated ? 'disabled' : ''} /></td>
      <td>${escapeHtml(b.title)}</td>
      <td>${escapeHtml(b.author)}</td>
      <td><code>${escapeHtml(b.asin)}</code></td>
      <td>${
        b.liberated
          ? '<span class="badge badge-ok">downloaded</span>'
          : '<span class="badge badge-new">new</span>'
      }</td>
    </tr>`
    )
    .join('');
}

async function refreshLibrary() {
  const data = await api('/api/library');
  books = data.books || [];
  renderBooks();
}

$('btn-login-start').onclick = async () => {
  setMsg($('login-msg'), 'Starting…');
  try {
    const data = await api('/api/login/start', {
      method: 'POST',
      body: JSON.stringify({
        account: $('account').value.trim(),
        locale: $('locale').value,
      }),
    });
    $('login-step2').classList.remove('hidden');
    const a = $('login-url');
    a.href = data.loginUrl;
    a.textContent = data.loginUrl;
    setMsg($('login-msg'), 'Open that exact link, sign in, paste the final URL below — do not Start login again.');
    await refreshStatus();
  } catch (err) {
    setMsg($('login-msg'), err.message, true);
  }
};

$('btn-login-complete').onclick = async () => {
  setMsg($('login-msg'), 'Finishing login…');
  try {
    await api('/api/login/complete', {
      method: 'POST',
      body: JSON.stringify({
        account: $('account').value.trim(),
        locale: $('locale').value,
        responseUrl: $('response-url').value.trim(),
      }),
    });
    setMsg($('login-msg'), 'Logged in. Scanning library…');
    await refreshLibrary();
    await refreshStatus();
    setMsg($('login-msg'), 'Done.');
  } catch (err) {
    setMsg($('login-msg'), err.message, true);
  }
};

$('btn-refresh').onclick = async () => {
  try {
    await refreshLibrary();
    await refreshStatus();
  } catch (err) {
    alert(err.message);
  }
};

$('btn-scan').onclick = async () => {
  try {
    await api('/api/scan', { method: 'POST', body: '{}' });
    await refreshLibrary();
    await refreshStatus();
  } catch (err) {
    alert(err.message);
  }
};

$('btn-abs-scan').onclick = async () => {
  try {
    await api('/api/abs/scan', { method: 'POST', body: '{}' });
    await refreshStatus();
  } catch (err) {
    alert(err.message);
  }
};

function selectedAsins() {
  return [...document.querySelectorAll('tbody input[type=checkbox]:checked')].map((el) => el.dataset.asin);
}

$('btn-liberate-selected').onclick = async () => {
  const asins = selectedAsins();
  if (!asins.length) {
    alert('Select one or more books');
    return;
  }
  try {
    await api('/api/liberate', { method: 'POST', body: JSON.stringify({ asins }) });
    pollJob();
  } catch (err) {
    alert(err.message);
  }
};

$('btn-liberate-all').onclick = async () => {
  if (!confirm('Download all not-yet-liberated books? Prefer small batches if you have Plus titles.')) return;
  try {
    await api('/api/liberate', { method: 'POST', body: JSON.stringify({ all: true }) });
    pollJob();
  } catch (err) {
    alert(err.message);
  }
};

$('check-all').onchange = (e) => {
  document.querySelectorAll('tbody input[type=checkbox]:not(:disabled)').forEach((el) => {
    el.checked = e.target.checked;
  });
};
$('hide-liberated').onchange = renderBooks;
$('filter').oninput = renderBooks;

function setSort(key, dir) {
  sortState = { key, dir };
  saveSortState();
  renderBooks();
}

$('sort-key').onchange = (e) => {
  setSort(e.target.value, sortState.dir);
};

$('btn-sort-dir').onclick = () => {
  setSort(sortState.key, sortState.dir === 'asc' ? 'desc' : 'asc');
};

document.querySelectorAll('.th-sort').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.sort;
    if (!key) return;
    if (sortState.key === key) {
      setSort(key, sortState.dir === 'asc' ? 'desc' : 'asc');
    } else {
      setSort(key, 'asc');
    }
  });
});

let pollTimer = 0;
function pollJob() {
  window.clearInterval(pollTimer);
  const tick = async () => {
    const s = await refreshStatus();
    if (!s.job?.running) {
      window.clearInterval(pollTimer);
      try {
        await refreshLibrary();
      } catch {
        /* ignore */
      }
    }
  };
  tick().catch(() => {});
  pollTimer = window.setInterval(() => {
    tick().catch(() => {});
  }, 800);
}

(async () => {
  try {
    const s = await refreshStatus();
    await refreshLibrary();
    if (s.job?.running) pollJob();
  } catch (err) {
    $('status').textContent = err.message;
  }
})();
