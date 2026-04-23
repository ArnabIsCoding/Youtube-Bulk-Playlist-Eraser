async function getJob() {
  const { job } = await chrome.storage.local.get('job');
  return job || null;
}

async function setJob(job) {
  await chrome.storage.local.set({ job });
  chrome.runtime.sendMessage({ type: 'JOB_UPDATE', job }).catch(() => {});
}

async function clearJob() {
  await chrome.storage.local.remove('job');
  chrome.runtime.sendMessage({ type: 'JOB_UPDATE', job: null }).catch(() => {});
}
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'START_DELETE') {
    startDeleteJob(msg.tabId, msg.playlists);
    sendResponse({ ok: true });
  }
  if (msg.type === 'CANCEL_DELETE') {
    cancelJob();
    sendResponse({ ok: true });
  }
  if (msg.type === 'GET_JOB') {
    getJob().then(sendResponse);
    return true;
  }
  return false;
});
let cancelFlag = false;

async function cancelJob() {
  cancelFlag = true;
  const job = await getJob();
  if (job) {
    await setJob({ ...job, status: 'cancelled' });
    await clearJob();
  }
}
async function startDeleteJob(tabId, playlists) {
  cancelFlag = false;

  const total = playlists.length;
  let done = 0;
  const failed = [];

  await setJob({ status: 'running', total, done, failed, current: null });

  for (const playlist of playlists) {
    if (cancelFlag) {
      await setJob({ status: 'cancelled', total, done, failed, current: null });
      await clearJob();
      return;
    }

    await setJob({ status: 'running', total, done, failed, current: playlist.name });

    try {
      await deleteOne(tabId, playlist.playlistId);
    } catch (err) {
      failed.push(playlist.name);
    }

    done++;
    await sleep(900);
  }

  const finalJob = {
    status: failed.length === 0 ? 'done' : 'done_with_errors',
    total,
    done,
    failed,
    current: null,
  };
  await setJob(finalJob);
  setTimeout(clearJob, 10_000);
}
async function deleteOne(tabId, playlistId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (pid) => {
      try {
        const get = (k) => window.ytcfg && window.ytcfg.get ? window.ytcfg.get(k) : null;
        const apiKey = get('INNERTUBE_API_KEY') || 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
        const clientVersion = get('INNERTUBE_CLIENT_VERSION') || '2.20240101.00.00';
        const clientName = get('INNERTUBE_CLIENT_NAME') || 'WEB';
        const visitorData = get('VISITOR_DATA') || '';

        const now = Math.floor(Date.now() / 1000);
        const sapisidMatch =
          document.cookie.match(/(?:^|;\s*)__Secure-3PAPISID=([^;]+)/) ||
          document.cookie.match(/(?:^|;\s*)SAPISID=([^;]+)/);
        if (!sapisidMatch) return { ok: false, error: 'Not logged in' };

        const sapisid = sapisidMatch[1];
        const origin = 'https://www.youtube.com';
        const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`${now} ${sapisid} ${origin}`));
        const hex = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');

        const resp = await fetch(
          `https://www.youtube.com/youtubei/v1/playlist/delete?key=${apiKey}&prettyPrint=false`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `SAPISIDHASH ${now}_${hex}`,
              'X-Origin': origin,
              'X-Goog-AuthUser': '0',
              'X-Youtube-Client-Name': '1',
              'X-Youtube-Client-Version': clientVersion,
            },
            credentials: 'include',
            body: JSON.stringify({
              context: { client: { clientName, clientVersion, visitorData, hl: 'en', gl: 'US' } },
              playlistId: pid,
            }),
          }
        );

        if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
        const data = await resp.json();
        if (data.status && data.status !== 'STATUS_SUCCEEDED') return { ok: false, error: data.status };
        return { ok: true };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
    args: [playlistId],
  });

  const result = results?.[0]?.result;
  if (!result?.ok) throw new Error(result?.error || 'Unknown error');
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}
