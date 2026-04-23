(function () {
  function scan() {
    const seen = new Set();
    const results = [];
    const allLinks = document.querySelectorAll('a[href*="list="]');

    allLinks.forEach((link) => {
      const href = link.getAttribute('href') || '';
      const match = href.match(/[?&]list=([A-Za-z0-9_-]+)/);
      if (!match) return;

      const playlistId = match[1];
      if (seen.has(playlistId)) return;
      if (
        playlistId === 'WL' ||
        playlistId === 'LL' ||
        playlistId.startsWith('RD') ||
        playlistId.startsWith('FL')
      ) return;

      seen.add(playlistId);
      let card = link;
      for (let i = 0; i < 10; i++) {
        if (!card.parentElement) break;
        card = card.parentElement;
        const tag = card.tagName.toLowerCase();
        if (
          tag.startsWith('ytd-') ||
          tag.startsWith('yt-') ||
          card.getAttribute('role') === 'listitem'
        ) break;
      }
      let name = '';
      const titleCandidates = [
        card.querySelector('#video-title'),
        card.querySelector('h3 a[title]'),
        card.querySelector('a[title]'),
        card.querySelector('[title]'),
        card.querySelector('h3'),
        card.querySelector('.title'),
        link,
      ];
      for (const el of titleCandidates) {
        if (!el) continue;
        const t = (el.getAttribute('title') || el.textContent || '').trim();
        if (t && t.length > 0 && t.length < 300) {
          name = t;
          break;
        }
      }
      if (!name) name = 'Untitled Playlist';
      let thumb = '';
      const img =
        card.querySelector('img[src*="ytimg"]') ||
        card.querySelector('img[src*="googleusercontent"]') ||
        card.querySelector('img');
      if (img) {
        thumb = img.src || '';
        if (!thumb || thumb.startsWith('data:')) {
          thumb = img.getAttribute('data-thumb') || img.getAttribute('data-src') || '';
        }
      }
      let count = '';
      const countEl =
        card.querySelector('span.ytd-thumbnail-overlay-side-panel-renderer') ||
        card.querySelector('[overlay-style] span') ||
        card.querySelector('.badge-shape-wiz__text');
      if (countEl) count = countEl.textContent.trim();

      results.push({ name, playlistId, thumb, count });
    });
    try {
      const ytData = window.ytInitialData;
      if (ytData) {
        const json = JSON.stringify(ytData);
        const re = /"playlistId"\s*:\s*"(PL[A-Za-z0-9_-]{10,})"/g;
        let m;
        while ((m = re.exec(json)) !== null) {
          const pid = m[1];
          if (!seen.has(pid)) {
            seen.add(pid);
            results.push({
              name: extractTitleFromInitialData(ytData, pid),
              playlistId: pid,
              thumb: '',
              count: '',
            });
          }
        }
      }
    } catch (_) {}

    return results;
  }

  function extractTitleFromInitialData(data, playlistId) {
    function search(obj, depth) {
      if (depth > 20 || !obj || typeof obj !== 'object') return null;
      if (obj.playlistId === playlistId) {
        const t = obj.title;
        if (t) {
          if (typeof t === 'string') return t;
          if (t.simpleText) return t.simpleText;
          if (t.runs) return t.runs.map((r) => r.text).join('');
        }
        return null;
      }
      for (const key of Object.keys(obj)) {
        const res = search(obj[key], depth + 1);
        if (res) return res;
      }
      return null;
    }
    return search(data, 0) || `Playlist ${playlistId}`;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.action === 'scan') {
      try {
        sendResponse({ playlists: scan(), ok: true });
      } catch (e) {
        sendResponse({ playlists: [], ok: false, error: String(e) });
      }
    }

    if (msg.action === 'diagnose') {
      sendResponse({
        url: location.href,
        sampleLinks: Array.from(document.querySelectorAll('a[href*="list="]'))
          .slice(0, 10)
          .map((a) => ({ href: a.getAttribute('href'), text: a.textContent.trim().slice(0, 60) })),
        rendererCounts: [
          'ytd-playlist-renderer',
          'ytd-grid-playlist-renderer',
          'ytd-compact-playlist-renderer',
          'ytd-shelf-renderer',
          'ytd-item-section-renderer',
        ].map((s) => `${s}: ${document.querySelectorAll(s).length}`),
        hasYtInitialData: !!window.ytInitialData,
        bodyLength: document.body.innerHTML.length,
      });
    }
    return true;
  });
})();
