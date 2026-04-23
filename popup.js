const $ = (id) => document.getElementById(id);

let playlists = [];
let currentTabId = null;
let pollInterval = null;

document.addEventListener('DOMContentLoaded', async () => {
  $('go-btn').addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://www.youtube.com/feed/playlists' });
  });
  $('check-all-btn').addEventListener('click', () => setAllChecked(true));
  $('uncheck-all-btn').addEventListener('click', () => setAllChecked(false));
  $('rescan-btn').addEventListener('click', scanPlaylists);
  $('delete-btn').addEventListener('click', startDelete);
  $('cancel-btn').addEventListener('click', cancelDelete);

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'JOB_UPDATE') applyJobUpdate(msg.job);
  });

  await checkCurrentTab();
  const existingJob = await chrome.runtime.sendMessage({ type: 'GET_JOB' });
  if (existingJob && existingJob.status === 'running') {
    showSection('on-page');
    showProgress(true);
    applyJobUpdate(existingJob);
    startPolling();
  }
});
async function checkCurrentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  currentTabId = tab.id;

  const isOnPage =
    tab.url && tab.url.includes('youtube.com') &&
    (tab.url.includes('/feed/playlists') || tab.url.includes('/feed/library'));

  if (isOnPage) {
    setStatus('loading', 'Injecting scanner...');
    showSection('on-page');
    await scanPlaylists();
  } else {
    setStatus('', 'Open YouTube playlists page to begin');
    showSection('not-on-page');
  }
}
async function injectContentScript() {
  try {
    await chrome.scripting.executeScript({ target: { tabId: currentTabId }, files: ['content.js'] });
  } catch (_) {}
}

async function scanPlaylists() {
  if (!currentTabId) return;
  setStatus('loading', 'Scanning...');
  $('playlist-list').innerHTML = '<div class="empty-state">Scanning for playlists...</div>';
  setStatus('loading', 'Scanning…');

  await injectContentScript();
  await sleep(300);

  let plData = null;
  try {
    plData = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), 4000);
      chrome.tabs.sendMessage(currentTabId, { action: 'scan' }, (resp) => {
        clearTimeout(t);
        if (chrome.runtime.lastError) return reject(chrome.runtime.lastError);
        resolve(resp);
      });
    });
  } catch (_) {}
  if (!plData || !plData.playlists) {
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId: currentTabId },
        func: () => {
          const seen = new Set(), results = [];
          document.querySelectorAll('a[href*="list="]').forEach(link => {
            const m = (link.getAttribute('href') || '').match(/[?&]list=([A-Za-z0-9_-]+)/);
            if (!m) return;
            const pid = m[1];
            if (seen.has(pid) || pid === 'WL' || pid === 'LL' || pid.startsWith('RD') || pid.startsWith('FL')) return;
            seen.add(pid);
            let card = link;
            for (let i = 0; i < 10; i++) {
              if (!card.parentElement) break;
              card = card.parentElement;
              const t = card.tagName.toLowerCase();
              if (t.startsWith('ytd-') || t.startsWith('yt-')) break;
            }
            let name = '';
            for (const el of [card.querySelector('#video-title'), card.querySelector('a[title]'), card.querySelector('[title]'), card.querySelector('h3'), link]) {
              if (!el) continue;
              const t = (el.getAttribute('title') || el.textContent || '').trim();
              if (t && t.length < 300) { name = t; break; }
            }
            let thumb = '';
            const img = card.querySelector('img[src*="ytimg"]') || card.querySelector('img[src*="googleusercontent"]') || card.querySelector('img');
            if (img) { thumb = img.src || ''; if (!thumb || thumb.startsWith('data:')) thumb = img.getAttribute('data-thumb') || img.getAttribute('data-src') || ''; }
            let count = '';
            const ce = card.querySelector('span.ytd-thumbnail-overlay-side-panel-renderer') || card.querySelector('.badge-shape-wiz__text');
            if (ce) count = ce.textContent.trim();
            results.push({ name: name || 'Untitled Playlist', playlistId: pid, thumb, count });
          });
          try {
            const ytData = window.ytInitialData;
            if (ytData) {
              const re = /"playlistId"\s*:\s*"(PL[A-Za-z0-9_-]{10,})"/g;
              let mx;
              while ((mx = re.exec(JSON.stringify(ytData))) !== null) {
                const pid = mx[1];
                if (!seen.has(pid)) {
                  seen.add(pid);
                  function ft(o, d) {
                    if (d > 20 || !o || typeof o !== 'object') return null;
                    if (o.playlistId === pid) { const t = o.title; if (t) { if (typeof t === 'string') return t; if (t.simpleText) return t.simpleText; if (t.runs) return t.runs.map(r => r.text).join(''); } }
                    for (const k of Object.keys(o)) { const r = ft(o[k], d + 1); if (r) return r; }
                    return null;
                  }
                  results.push({ name: ft(ytData, 0) || `Playlist ${pid}`, playlistId: pid, thumb: '', count: '' });
                }
              }
            }
          } catch (_) {}
          return results;
        }
      });
      if (res?.[0]?.result) plData = { playlists: res[0].result };
    } catch (e) { console.error('scan fallback failed', e); }
  }

  const raw = plData?.playlists || [];
  playlists = raw.map(p => ({ ...p, checked: true }));

  if (playlists.length === 0) {
    setStatus('error', 'No playlists found — scroll to load more, then rescan');
    $('playlist-list').innerHTML = `<div class="empty-state">No playlists detected.<br/><br/>• Make sure you're on <strong>youtube.com/feed/playlists</strong><br/>• Scroll down to load all playlists, then hit ↻ RESCAN<br/>• Check you're logged in to YouTube</div>`;
  } else {
    setStatus('ready', `Found ${playlists.length} playlist${playlists.length !== 1 ? 's' : ''}`);
    renderList();
  }
  updateFooter();
}
function renderList() {
  const container = $('playlist-list');
  container.innerHTML = '';
  playlists.forEach((p, i) => {
    const item = document.createElement('div');
    item.className = `playlist-item ${p.checked ? 'checked' : ''}`;
    item.innerHTML = `
      <div class="custom-check"><div class="check-mark"></div></div>
      ${p.thumb ? `<img class="thumb" src="${escHtml(p.thumb)}" alt="" onerror="this.style.display='none'" />` : `<div class="thumb-placeholder">▶</div>`}
      <div class="playlist-info">
        <div class="playlist-name ${p.checked ? 'strike' : ''}">${escHtml(p.name)}</div>
        <div class="playlist-meta">${p.count ? p.count + ' videos · ' : ''}${escHtml(p.playlistId)}</div>
      </div>`;
    item.addEventListener('click', () => {
      playlists[i].checked = !playlists[i].checked;
      item.classList.toggle('checked', playlists[i].checked);
      item.querySelector('.playlist-name').classList.toggle('strike', playlists[i].checked);
      updateFooter();
    });
    container.appendChild(item);
  });
  const tb = $('total-badge'); if(tb) tb.textContent = playlists.length || '—';
  updateFooter();
}

function setAllChecked(val) { playlists.forEach(p => p.checked = val); renderList(); }

function updateFooter() {
  const n = playlists.filter(p => p.checked).length;
  $('checked-count').textContent = `${n} selected`;
  $('delete-btn').disabled = n === 0;
}
async function startDelete() {
  const toDelete = playlists.filter(p => p.checked);
  if (!toDelete.length) return;

  const confirmed = confirm(`Permanently delete ${toDelete.length} playlist${toDelete.length !== 1 ? 's' : ''}?\n\nThis CANNOT be undone.\n\nYou can close this popup — deletion will continue in the background.`);
  if (!confirmed) return;
  await chrome.runtime.sendMessage({ type: 'START_DELETE', tabId: currentTabId, playlists: toDelete });

  showProgress(true);
  startPolling();
}

async function cancelDelete() {
  await chrome.runtime.sendMessage({ type: 'CANCEL_DELETE' });
  stopPolling();
  showProgress(false);
}
function startPolling() {
  stopPolling();
  pollInterval = setInterval(async () => {
    const job = await chrome.runtime.sendMessage({ type: 'GET_JOB' });
    applyJobUpdate(job);
  }, 800);
}

function stopPolling() {
  if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
}

function applyJobUpdate(job) {
  if (!job) {
    stopPolling();
    showProgress(false);
    return;
  }

  const { status, total, done, failed, current } = job;

  if (status === 'running') {
    showProgress(true);
    $('prog-current').textContent = current || 'Starting…';
    $('prog-label').textContent = `${done} of ${total}`;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    $('prog-bar').style.width = `${pct}%`;
    if ($('prog-pct')) $('prog-pct').textContent = `${pct}%`;
    setStatus('loading', `Deleting… ${done}/${total} done`);
  }

  if (status === 'done' || status === 'done_with_errors') {
    stopPolling();
    $('prog-bar').style.width = '100%';
    $('prog-label').textContent = `${done} of ${total} done`;
    $('prog-current').textContent = status === 'done_with_errors' ? `${failed.length} failed: ${failed.slice(0,3).join(', ')}` : 'All done!';
    setStatus('ready', `${done} deleted`);
    setTimeout(() => {
      showProgress(false);
      const deletedIds = new Set(
        playlists.filter(p => p.checked).map(p => p.playlistId)
      );
      playlists = playlists.filter(p => !deletedIds.has(p.playlistId) || (failed.includes(p.name)));
      renderList();
    }, 2500);
  }

  if (status === 'cancelled') {
    stopPolling();
    showProgress(false);
    setStatus('', 'Cancelled');
  }
}
function showSection(id) {
  $('not-on-page').style.display = id === 'not-on-page' ? 'flex' : 'none';
  $('on-page').style.display = id === 'on-page' ? 'flex' : 'none';
}

function showProgress(show) {
  $('progress-overlay').style.display = show ? 'flex' : 'none';
}

function setStatus(state, text) {
  const dot = $('status-dot');
  if (dot) dot.className = 'header-badge-dot' + (state ? ` ${state}` : '');
  const st = $('status-text');
  if (st) st.textContent = text;
}

function escHtml(str) {
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
