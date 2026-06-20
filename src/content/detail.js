/**
 * detail.js — 漫畫櫃助手 Detail Page Enhancement Script
 *
 * Runs as a content script on comic detail pages: /comic/XXXXX/
 * Adds subscribe button, status dropdown, and reading progress info.
 *
 * Dependencies (loaded before this via manifest):
 *   - src/utils/lz-string.min.js (LZString decompression)
 *   - src/utils/storage.js (mhg* helpers, MHG_STATUS, MHG_STATUS_LABELS)
 */

(function () {
  'use strict';

  // ─── State ──────────────────────────────────────────────────────
  let comicId = null;
  let comicMeta = {
    title: '',
    coverUrl: '',
    author: '',
    status: 'ongoing',
    latestChapter: null,
    totalChapters: 0,
    chapters: []
  };
  let isSubscribed = false;
  let currentSubscription = null;

  // ─── 1. Parse Comic ID from URL ────────────────────────────────

  function parseComicId() {
    const match = location.pathname.match(/\/comic\/(\d+)/);
    if (match) {
      comicId = match[1];
    }
    return comicId;
  }

  // ─── 2. Parse Comic Metadata from DOM ──────────────────────────

  function parseComicMetadata() {
    // Title
    comicMeta.title = document.querySelector('.book-title h1, h1')?.textContent?.trim() || '';

    // Cover image
    const coverImg = document.querySelector('.book-detail img, .book-cover img, .hcover img');
    if (coverImg) {
      let url = coverImg.getAttribute('src') || coverImg.getAttribute('data-src') || '';
      // Fix protocol-relative URLs (//cf.mhgui.com/...) for popup context
      if (url.startsWith('//')) url = 'https:' + url;
      comicMeta.coverUrl = url;
    }

    // Author
    comicMeta.author = document.querySelector('a[href*="/author/"]')?.textContent?.trim() || '';

    // Status: search page text for 連載中 vs 已完結
    const bodyText = document.body?.textContent || '';
    if (bodyText.includes('已完結') || bodyText.includes('完结')) {
      comicMeta.status = 'completed';
    } else {
      comicMeta.status = 'ongoing';
    }

    // Chapter list from __VIEWSTATE
    parseChapterList();

    console.log('[MHG Detail] Parsed metadata:', comicMeta);
  }

  // ─── 3. Parse Chapter List ─────────────────────────────────────

  function parseChapterList() {
    const chapters = [];

    // Try __VIEWSTATE decompression first
    const viewStateEl = document.getElementById('__VIEWSTATE');
    if (viewStateEl?.value && typeof LZString !== 'undefined') {
      try {
        const decompressed = LZString.decompressFromBase64(viewStateEl.value);
        if (decompressed) {
          // Parse decompressed HTML for chapter links
          const tempDiv = document.createElement('div');
          tempDiv.innerHTML = decompressed;

          const links = tempDiv.querySelectorAll('a[href*="/comic/"]');
          links.forEach(a => {
            const href = a.getAttribute('href');
            const match = href?.match(/\/comic\/\d+\/(\d+)\.html/);
            if (match) {
              chapters.push({
                id: match[1],
                title: a.textContent?.trim() || a.getAttribute('title')?.trim() || '',
                url: href
              });
            }
          });
        }
      } catch (e) {
        console.warn('[MHG Detail] Failed to decompress __VIEWSTATE:', e);
      }
    }

    // Fallback: parse visible chapter links in the DOM
    if (chapters.length === 0) {
      const chapterLinks = document.querySelectorAll(
        '.chapter-list a[href*="/comic/"], .chapter a[href*="/comic/"], a[href*="/comic/"][class*="chapter"]'
      );
      chapterLinks.forEach(a => {
        const href = a.getAttribute('href');
        const match = href?.match(/\/comic\/\d+\/(\d+)\.html/);
        if (match) {
          chapters.push({
            id: match[1],
            title: a.textContent?.trim() || '',
            url: href
          });
        }
      });
    }

    comicMeta.chapters = chapters;
    comicMeta.totalChapters = chapters.length;
    comicMeta.latestChapter = chapters.length > 0 ? chapters[0] : null;
  }

  // ─── 4. Check Subscription Status ─────────────────────────────

  async function checkSubscription() {
    if (!comicId) return;

    try {
      const sub = await chrome.runtime.sendMessage({
        type: 'GET_SUBSCRIPTION',
        payload: { comicId }
      });
      currentSubscription = sub || null;
      isSubscribed = !!sub;
    } catch {
      const sub = await mhgGetSubscription(comicId);
      currentSubscription = sub || null;
      isSubscribed = !!sub;
    }
  }

  // ─── 5. Inject/Update UI Panel ────────────────────────────────

  function injectDetailPanel() {
    let panel = document.getElementById('mhg-detail-panel');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'mhg-detail-panel';

      const insertTarget = document.querySelector('.book-title') ||
                           document.querySelector('.book-detail') ||
                           document.querySelector('.main-bar');
      if (insertTarget) {
        insertTarget.insertAdjacentElement('afterend', panel);
      } else {
        document.body.prepend(panel);
      }
    }

    updateDetailPanel();
  }

  async function updateDetailPanel() {
    const panel = document.getElementById('mhg-detail-panel');
    if (!panel) return;

    // Get reading progress
    let progress = null;
    if (isSubscribed) {
      try {
        progress = await chrome.runtime.sendMessage({
          type: 'GET_PROGRESS',
          payload: { comicId }
        });
      } catch {
        progress = await mhgGetProgress(comicId);
      }
    }

    let html = `
      <div class="mhg-detail-row">
        <button id="mhg-detail-subscribe" class="${isSubscribed ? 'subscribed' : ''}">
          ${isSubscribed ? '✓ 已訂閱' : '＋ 訂閱'}
        </button>
    `;

    if (isSubscribed) {
      // Add status select
      html += `
        <select id="mhg-status-select">
      `;
      Object.keys(MHG_STATUS_LABELS).forEach(key => {
        const selected = currentSubscription?.status === key ? 'selected' : '';
        html += `<option value="${key}" ${selected}>${MHG_STATUS_LABELS[key]}</option>`;
      });
      html += `</select>`;

      // Add continue reading button if progress exists
      if (progress?.url) {
        html += `
          <a id="mhg-continue-read" href="${escapeHtml(progress.url)}">繼續閱讀 ▸</a>
        `;
      }
    }

    html += `</div>`;

    // Add progress text if subscribed and progress exists
    if (isSubscribed && progress?.chapterTitle) {
      html += `
        <div id="mhg-detail-progress-text">
          上次讀到：${escapeHtml(progress.chapterTitle)} 第${progress.page}頁
        </div>
      `;
    }

    panel.innerHTML = html;

    // Wire events
    panel.querySelector('#mhg-detail-subscribe').addEventListener('click', handleSubscribeClick);

    const statusSelect = panel.querySelector('#mhg-status-select');
    if (statusSelect) {
      statusSelect.addEventListener('change', handleStatusChange);
    }
  }

  async function handleStatusChange(e) {
    const newStatus = e.target.value;
    try {
      await chrome.runtime.sendMessage({
        type: 'UPDATE_SUBSCRIPTION',
        payload: {
          comicId,
          updates: { status: newStatus }
        }
      });
    } catch {
      await mhgUpdateSubscription(comicId, { status: newStatus });
    }
    if (currentSubscription) {
      currentSubscription.status = newStatus;
    }
  }

  async function handleSubscribeClick() {
    const btn = document.getElementById('mhg-detail-subscribe');
    if (!btn || !comicId) return;

    btn.disabled = true;

    try {
      if (isSubscribed) {
        // Unsubscribe
        try {
          await chrome.runtime.sendMessage({
            type: 'UNSUBSCRIBE',
            payload: { comicId }
          });
        } catch {
          await mhgRemoveSubscription(comicId);
        }
        isSubscribed = false;
        currentSubscription = null;
      } else {
        // Subscribe with full metadata
        const payload = {
          comicId,
          title: comicMeta.title,
          coverUrl: comicMeta.coverUrl,
          author: comicMeta.author,
          latestChapter: comicMeta.latestChapter,
          totalChapters: comicMeta.totalChapters,
          status: comicMeta.status === 'completed' ? 'completed' : 'reading'
        };

        try {
          const sub = await chrome.runtime.sendMessage({
            type: 'SUBSCRIBE',
            payload
          });
          currentSubscription = sub || payload;
        } catch {
          currentSubscription = await mhgAddSubscription(payload);
        }
        isSubscribed = true;
      }
    } catch (err) {
      console.error('[MHG Detail] Subscribe toggle error:', err);
    }

    await updateDetailPanel();
  }

  // ─── Utility ──────────────────────────────────────────────────

  function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // ─── Bootstrap ─────────────────────────────────────────────────

  async function init() {
    console.log('[MHG Detail] Initializing detail page enhancement...');

    // Step 1: Parse comic ID from URL
    if (!parseComicId()) {
      console.warn('[MHG Detail] Could not extract comic ID from URL');
      return;
    }

    // Step 2: Parse metadata from DOM
    parseComicMetadata();

    // Step 3: Check subscription status
    await checkSubscription();

    // Step 4: Inject UI components
    injectDetailPanel();

    console.log('[MHG Detail] Detail page enhancement ready.');
  }

  // Run on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
