/**
 * service-worker.js — 漫畫櫃助手 Background Service Worker (Manifest V3)
 *
 * This is the central hub of the extension. It handles:
 *   1. Message routing from content scripts & popup
 *   2. Periodic update checking via chrome.alarms
 *   3. Badge count management for unread chapters
 *   4. Browser notifications for new updates
 *   5. Data import/export
 *
 * Since service workers have no DOMParser and the manifest declares
 * type:"module", we inline all required logic (LZString decompression,
 * regex-based HTML parsing) to stay fully self-contained.
 */

'use strict';

// ═══════════════════════════════════════════════════════════════════
// §1  LZString — inline decompressFromBase64
//     Full LZString v1.5.0 (MIT License — pieroxy/lz-string)
//     We only invoke decompressFromBase64, but the internal helpers
//     (_decompress) are needed, so we keep the relevant subset.
// ═══════════════════════════════════════════════════════════════════

const LZString = (function () {
  const f = String.fromCharCode;
  const keyStrBase64 =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';

  // Reverse-lookup cache
  const baseReverseDic = {};
  function getBaseValue(alphabet, character) {
    if (!baseReverseDic[alphabet]) {
      baseReverseDic[alphabet] = {};
      for (let i = 0; i < alphabet.length; i++) {
        baseReverseDic[alphabet][alphabet.charAt(i)] = i;
      }
    }
    return baseReverseDic[alphabet][character];
  }

  /**
   * Core decompression engine (bit-level reader).
   * @param {number} length       — number of input characters
   * @param {number} resetValue   — initial position reset value
   * @param {Function} getNextVal — returns the numeric value of the
   *                                character at a given index
   * @returns {string|null}
   */
  function _decompress(length, resetValue, getNextVal) {
    const dictionary = [];
    let enlargeIn = 4;
    let dictSize = 4;
    let numBits = 3;
    let entry = '';
    const result = [];
    let w;
    let bits, resb, maxpower, power;
    let c;
    const data = { val: getNextVal(0), position: resetValue, index: 1 };

    // Seed dictionary with 0,1,2 (literal-8, literal-16, end-of-stream)
    for (let i = 0; i < 3; i++) dictionary[i] = i;

    // Read first token
    bits = 0;
    maxpower = Math.pow(2, 2);
    power = 1;
    while (power !== maxpower) {
      resb = data.val & data.position;
      data.position >>= 1;
      if (data.position === 0) {
        data.position = resetValue;
        data.val = getNextVal(data.index++);
      }
      bits |= (resb > 0 ? 1 : 0) * power;
      power <<= 1;
    }

    switch (bits) {
      case 0:
        bits = 0;
        maxpower = Math.pow(2, 8);
        power = 1;
        while (power !== maxpower) {
          resb = data.val & data.position;
          data.position >>= 1;
          if (data.position === 0) {
            data.position = resetValue;
            data.val = getNextVal(data.index++);
          }
          bits |= (resb > 0 ? 1 : 0) * power;
          power <<= 1;
        }
        c = f(bits);
        break;
      case 1:
        bits = 0;
        maxpower = Math.pow(2, 16);
        power = 1;
        while (power !== maxpower) {
          resb = data.val & data.position;
          data.position >>= 1;
          if (data.position === 0) {
            data.position = resetValue;
            data.val = getNextVal(data.index++);
          }
          bits |= (resb > 0 ? 1 : 0) * power;
          power <<= 1;
        }
        c = f(bits);
        break;
      case 2:
        return '';
    }

    dictionary[3] = c;
    w = c;
    result.push(c);

    // Main decode loop
    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (data.index > length) return '';

      bits = 0;
      maxpower = Math.pow(2, numBits);
      power = 1;
      while (power !== maxpower) {
        resb = data.val & data.position;
        data.position >>= 1;
        if (data.position === 0) {
          data.position = resetValue;
          data.val = getNextVal(data.index++);
        }
        bits |= (resb > 0 ? 1 : 0) * power;
        power <<= 1;
      }

      switch ((c = bits)) {
        case 0:
          bits = 0;
          maxpower = Math.pow(2, 8);
          power = 1;
          while (power !== maxpower) {
            resb = data.val & data.position;
            data.position >>= 1;
            if (data.position === 0) {
              data.position = resetValue;
              data.val = getNextVal(data.index++);
            }
            bits |= (resb > 0 ? 1 : 0) * power;
            power <<= 1;
          }
          dictionary[dictSize++] = f(bits);
          c = dictSize - 1;
          enlargeIn--;
          break;
        case 1:
          bits = 0;
          maxpower = Math.pow(2, 16);
          power = 1;
          while (power !== maxpower) {
            resb = data.val & data.position;
            data.position >>= 1;
            if (data.position === 0) {
              data.position = resetValue;
              data.val = getNextVal(data.index++);
            }
            bits |= (resb > 0 ? 1 : 0) * power;
            power <<= 1;
          }
          dictionary[dictSize++] = f(bits);
          c = dictSize - 1;
          enlargeIn--;
          break;
        case 2:
          return result.join('');
      }

      if (enlargeIn === 0) {
        enlargeIn = Math.pow(2, numBits);
        numBits++;
      }

      if (dictionary[c]) {
        entry = dictionary[c];
      } else {
        if (c === dictSize) {
          entry = w + w.charAt(0);
        } else {
          return null;
        }
      }

      result.push(entry);
      dictionary[dictSize++] = w + entry.charAt(0);
      enlargeIn--;
      w = entry;

      if (enlargeIn === 0) {
        enlargeIn = Math.pow(2, numBits);
        numBits++;
      }
    }
  }

  return {
    /**
     * Decompress a Base64-encoded LZString.
     * @param {string} input
     * @returns {string|null}
     */
    decompressFromBase64(input) {
      if (input == null) return '';
      if (input === '') return null;
      return _decompress(input.length, 32, (index) =>
        getBaseValue(keyStrBase64, input.charAt(index))
      );
    }
  };
})();

// ═══════════════════════════════════════════════════════════════════
// §2  Constants & Default Settings
// ═══════════════════════════════════════════════════════════════════

const ALARM_NAME = 'mhg-update-checker';

const DEFAULT_SETTINGS = {
  updateIntervalMinutes: 360,   // 6 hours
  notificationsEnabled: true,
  readingDirection: 'ltr',
  keyBindings: {
    nextPage: 'ArrowRight',
    prevPage: 'ArrowLeft',
    nextChapter: 'ArrowDown',
    prevChapter: 'ArrowUp'
  }
};

const DEFAULT_STATS = {
  totalChaptersRead: 0,
  totalPagesRead: 0,
  readingStreak: 0,
  lastReadDate: null,
  readHistory: []    // Array of { date, chapters, pages }
};

// ═══════════════════════════════════════════════════════════════════
// §3  Helper Utilities
// ═══════════════════════════════════════════════════════════════════

/** Simple async sleep */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Retrieve settings with defaults merged in */
async function getSettings() {
  const result = await chrome.storage.local.get('settings');
  const stored = result.settings || {};
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    // Deep-merge keyBindings so partial overrides work
    keyBindings: {
      ...DEFAULT_SETTINGS.keyBindings,
      ...(stored.keyBindings || {})
    }
  };
}

/** Retrieve stats with defaults merged in */
async function getStats() {
  const result = await chrome.storage.local.get('stats');
  return { ...DEFAULT_STATS, ...(result.stats || {}) };
}

/** Get all subscriptions as an object keyed by comicId */
async function getSubscriptions() {
  const result = await chrome.storage.local.get('subscriptions');
  return result.subscriptions || {};
}

/** Get all progress data keyed by comicId */
async function getAllProgress() {
  const result = await chrome.storage.local.get('progress');
  return result.progress || {};
}

// ═══════════════════════════════════════════════════════════════════
// §4  Badge Management
// ═══════════════════════════════════════════════════════════════════

/**
 * Update the toolbar badge to show the number of comics with unread
 * new chapters. Clears the badge text when the count is zero.
 */
async function updateBadge() {
  try {
    const subs = await getSubscriptions();
    const count = Object.values(subs).filter((s) => s.hasNewChapter).length;
    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
  } catch (err) {
    console.warn('[MHG] Failed to update badge:', err);
  }
}

// ═══════════════════════════════════════════════════════════════════
// §5  Regex-based HTML Parser (no DOMParser in service workers)
// ═══════════════════════════════════════════════════════════════════

/**
 * Parse chapter links from an HTML string using regex.
 * Extracts all <a> tags whose href matches /comic/NNN/NNN.html.
 *
 * @param {string} html — raw or decompressed HTML fragment
 * @returns {Array<{ id: string, title: string, url: string }>}
 */
function parseChapterLinksFromHtml(html) {
  const chapters = [];
  if (!html) return chapters;

  // Global regex to find all comic chapter links
  const linkRe = /<a[^>]*href="(\/comic\/\d+\/(\d+)\.html)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRe.exec(html)) !== null) {
    const url = match[1];
    const id = match[2];
    // Strip inner HTML tags to get plain text title
    const title = match[3].replace(/<[^>]*>/g, '').trim();
    if (id && title) {
      chapters.push({ id, title, url });
    }
  }
  return chapters;
}

/**
 * Extract the latest chapter info from a comic detail page's HTML.
 *
 * Strategy:
 *   1. Look for the hidden __VIEWSTATE input, which holds an
 *      LZString-compressed chapter list. Decompress and parse it.
 *   2. Fallback: scan the raw HTML for chapter links directly.
 *
 * @param {string} html — the full HTML of the comic detail page
 * @returns {{ id: string, title: string, url: string } | null}
 */
function parseLatestChapterFromHtml(html) {
  if (!html) return null;

  // ── Strategy 1: __VIEWSTATE compressed chapter list ──
  const vsMatch = html.match(
    /id="__VIEWSTATE"[^>]*value="([^"]*)"/i
  );
  if (vsMatch && vsMatch[1]) {
    try {
      const decompressed = LZString.decompressFromBase64(vsMatch[1]);
      if (decompressed) {
        const chapters = parseChapterLinksFromHtml(decompressed);
        if (chapters.length > 0) {
          return chapters[0]; // First chapter = latest on manhuagui
        }
      }
    } catch (e) {
      console.warn('[MHG] LZString decompression failed:', e);
    }
  }

  // ── Strategy 2: Fallback — parse raw HTML for chapter links ──
  const chapters = parseChapterLinksFromHtml(html);
  if (chapters.length > 0) {
    return chapters[0];
  }

  // ── Strategy 3: Look for "最新" (latest) labelled link ──
  const latestRe =
    /最新[^<]*<a[^>]*href="(\/comic\/\d+\/(\d+)\.html)"[^>]*>([\s\S]*?)<\/a>/i;
  const latestMatch = html.match(latestRe);
  if (latestMatch) {
    return {
      id: latestMatch[2],
      title: latestMatch[3].replace(/<[^>]*>/g, '').trim(),
      url: latestMatch[1]
    };
  }

  return null;
}

/**
 * Extract the comic title from the detail page HTML.
 * @param {string} html
 * @returns {string}
 */
function parseTitleFromHtml(html) {
  // Try <title> tag first — typically "漫畫名 - 漫畫櫃"
  const titleMatch = html.match(/<title>([^<]*)<\/title>/i);
  if (titleMatch) {
    return titleMatch[1].replace(/\s*[-—|].*$/, '').trim();
  }
  // Fallback: <h1>
  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1Match) {
    return h1Match[1].replace(/<[^>]*>/g, '').trim();
  }
  return '';
}

/**
 * Extract the cover image URL from the detail page HTML.
 * @param {string} html
 * @returns {string}
 */
function parseCoverUrlFromHtml(html) {
  if (!html) return '';
  const coverMatch = html.match(
    /<div[^>]*class="[^"]*(?:book-cover|hcover|book-detail)[^"]*"[^>]*>[\s\S]*?<img[^>]*?(?:src|data-src)="([^"]*)"/i
  );
  if (coverMatch && coverMatch[1]) {
    let url = coverMatch[1];
    if (url.startsWith('//')) url = 'https:' + url;
    return url;
  }
  const genericMatch = html.match(/<img[^>]*class="[^"]*(?:cover|thumb)[^"]*"[^>]*?(?:src|data-src)="([^"]*)"/i);
  if (genericMatch && genericMatch[1]) {
    let url = genericMatch[1];
    if (url.startsWith('//')) url = 'https:' + url;
    return url;
  }
  return '';
}

/**
 * Extract the author name from the detail page HTML.
 * @param {string} html
 * @returns {string}
 */
function parseAuthorFromHtml(html) {
  if (!html) return '';
  const authorMatch = html.match(/<a[^>]*href="\/author\/[^"]*"[^>]*>([^<]*)<\/a>/i);
  if (authorMatch && authorMatch[1]) {
    return authorMatch[1].trim();
  }
  return '';
}

/**
 * Fetch detail page to enrich subscription metadata (e.g. cover, author)
 * when subscribed from the reader view.
 * @param {string} comicId
 */
async function fetchAndEnrichSubscription(comicId) {
  console.log(`[MHG] Fetching metadata to enrich comic ${comicId}...`);
  const url = `https://m.manhuagui.com/comic/${comicId}/`;
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 ' +
          '(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
      }
    });
    if (!response.ok) return;

    const html = await response.text();
    const subs = await getSubscriptions();
    const sub = subs[comicId];
    if (!sub) return;

    let updated = false;
    if (!sub.coverUrl) {
      const cover = parseCoverUrlFromHtml(html);
      if (cover) {
        sub.coverUrl = cover;
        updated = true;
      }
    }
    if (!sub.author) {
      const author = parseAuthorFromHtml(html);
      if (author) {
        sub.author = author;
        updated = true;
      }
    }
    if (!sub.latestChapter) {
      const latest = parseLatestChapterFromHtml(html);
      if (latest) {
        sub.latestChapter = latest;
        updated = true;
      }
    }
    const chapters = parseChapterLinksFromHtml(html);
    if (chapters.length > 0 && sub.totalChapters !== chapters.length) {
      sub.totalChapters = chapters.length;
      updated = true;
    }

    if (updated) {
      subs[comicId] = sub;
      await chrome.storage.local.set({ subscriptions: subs });
      console.log(`[MHG] Enriched subscription details for ${comicId}`);
    }
  } catch (err) {
    console.warn(`[MHG] Failed to enrich subscription for ${comicId}:`, err);
  }
}

// ═══════════════════════════════════════════════════════════════════
// §6  Update Checker — fetches comic pages & detects new chapters
// ═══════════════════════════════════════════════════════════════════

/**
 * Check all subscribed comics for new chapters.
 * Requests are staggered with random 2–5 s delays to be polite
 * to the server. Sends notifications when new chapters are found.
 */
async function checkForUpdates() {
  console.log('[MHG] Starting update check…');

  const subs = await getSubscriptions();
  const comicIds = Object.keys(subs);

  if (comicIds.length === 0) {
    console.log('[MHG] No subscriptions to check.');
    return;
  }

  let newUpdatesCount = 0;

  for (const comicId of comicIds) {
    const sub = subs[comicId];

    // Skip comics explicitly marked as on hiatus
    if (sub.hiatus) continue;

    try {
      // Polite stagger: 2–5 seconds between requests
      await sleep(2000 + Math.random() * 3000);

      // Fetch the mobile detail page (lighter than desktop)
      const url = `https://m.manhuagui.com/comic/${comicId}/`;
      const response = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 ' +
            '(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
        }
      });

      if (!response.ok) {
        console.warn(
          `[MHG] HTTP ${response.status} for comic ${comicId}`
        );
        continue;
      }

      const html = await response.text();
      const latestChapter = parseLatestChapterFromHtml(html);

      // Enrich missing details if subscribed via reader (where cover and author aren't parsed)
      let enriched = false;
      if (!sub.coverUrl) {
        const cover = parseCoverUrlFromHtml(html);
        if (cover) {
          sub.coverUrl = cover;
          enriched = true;
        }
      }
      if (!sub.author) {
        const author = parseAuthorFromHtml(html);
        if (author) {
          sub.author = author;
          enriched = true;
        }
      }
      const chapters = parseChapterLinksFromHtml(html);
      if (chapters.length > 0 && sub.totalChapters !== chapters.length) {
        sub.totalChapters = chapters.length;
        enriched = enriched || true;
      }

      if (latestChapter && sub.latestChapter) {
        // Compare chapter IDs to detect updates
        if (latestChapter.id !== sub.latestChapter.id) {
          // ✨ New chapter discovered!
          subs[comicId].latestChapter = latestChapter;
          subs[comicId].hasNewChapter = true;
          subs[comicId].lastChecked = new Date().toISOString();
          newUpdatesCount++;

          // Send browser notification if enabled
          const settings = await getSettings();
          if (settings.notificationsEnabled) {
            try {
              chrome.notifications.create(`mhg-update-${comicId}`, {
                type: 'basic',
                iconUrl: chrome.runtime.getURL('icons/icon128.png'),
                title: '漫畫更新通知',
                message: `${sub.title} 更新了：${latestChapter.title}`,
                priority: 1
              });
            } catch (notifErr) {
              console.warn('[MHG] Notification creation failed:', notifErr);
            }
          }
        } else {
          // No change — just update the check timestamp
          subs[comicId].lastChecked = new Date().toISOString();
        }
      } else if (latestChapter && !sub.latestChapter) {
        // First time we have chapter data — store it (no notification)
        subs[comicId].latestChapter = latestChapter;
        subs[comicId].lastChecked = new Date().toISOString();
      } else {
        // Could not parse — still update timestamp
        subs[comicId].lastChecked = new Date().toISOString();
      }
    } catch (err) {
      console.warn(`[MHG] Failed to check updates for ${comicId}:`, err);
      // Don't let one failure stop the whole batch
    }
  }

  // Persist updated subscriptions
  await chrome.storage.local.set({ subscriptions: subs });

  // Refresh badge count
  await updateBadge();

  console.log(
    `[MHG] Update check complete. ${newUpdatesCount} new update(s) found.`
  );
}

// ═══════════════════════════════════════════════════════════════════
// §7  Alarm Management
// ═══════════════════════════════════════════════════════════════════

/**
 * Ensure the periodic update-check alarm exists.
 * If it's missing (first install, or browser restart), create it.
 */
async function ensureAlarm() {
  const existing = await chrome.alarms.get(ALARM_NAME);
  if (!existing) {
    const settings = await getSettings();
    chrome.alarms.create(ALARM_NAME, {
      delayInMinutes: 1,  // First check 1 minute after install/startup
      periodInMinutes: settings.updateIntervalMinutes
    });
    console.log(
      `[MHG] Alarm created: every ${settings.updateIntervalMinutes} min`
    );
  }
}

/**
 * Recreate the alarm with a new interval (called when settings change).
 * @param {number} intervalMinutes
 */
async function recreateAlarm(intervalMinutes) {
  await chrome.alarms.clear(ALARM_NAME);
  chrome.alarms.create(ALARM_NAME, {
    delayInMinutes: intervalMinutes,
    periodInMinutes: intervalMinutes
  });
  console.log(`[MHG] Alarm recreated: every ${intervalMinutes} min`);
}

// ═══════════════════════════════════════════════════════════════════
// §8  Stats Update Logic
// ═══════════════════════════════════════════════════════════════════

/**
 * Update reading statistics. Tracks daily totals, overall totals,
 * and maintains a 30-day reading streak.
 *
 * @param {number} pagesRead       — number of pages read in this session
 * @param {boolean} chapterCompleted — whether a chapter was just finished
 * @returns {object} updated stats
 */
async function updateStats(pagesRead = 0, chapterCompleted = false) {
  const stats = await getStats();
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD

  // Aggregate lifetime totals
  stats.totalPagesRead += pagesRead;
  if (chapterCompleted) stats.totalChaptersRead += 1;

  // Reading streak logic
  if (stats.lastReadDate !== today) {
    const yesterday = new Date(Date.now() - 86_400_000)
      .toISOString()
      .slice(0, 10);
    if (stats.lastReadDate === yesterday) {
      // Consecutive day — extend streak
      stats.readingStreak += 1;
    } else {
      // Streak broken — restart from 1
      stats.readingStreak = 1;
    }
    stats.lastReadDate = today;
  }

  // Daily history entry
  let todayEntry = stats.readHistory.find((h) => h.date === today);
  if (!todayEntry) {
    todayEntry = { date: today, chapters: 0, pages: 0 };
    stats.readHistory.push(todayEntry);
  }
  todayEntry.pages += pagesRead;
  if (chapterCompleted) todayEntry.chapters += 1;

  // Keep only the last 30 days
  if (stats.readHistory.length > 30) {
    stats.readHistory = stats.readHistory.slice(-30);
  }

  await chrome.storage.local.set({ stats });
  return stats;
}

// ═══════════════════════════════════════════════════════════════════
// §9  Message Handler — routes messages from content scripts & popup
// ═══════════════════════════════════════════════════════════════════

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  // All handlers are async; we MUST return true to keep the
  // sendResponse channel open.
  handleMessage(message, sendResponse);
  return true;
});

/**
 * Central async message dispatcher.
 * @param {object} message       — { type, payload }
 * @param {Function} sendResponse
 */
async function handleMessage(message, sendResponse) {
  const { type, payload } = message || {};

  try {
    switch (type) {
      // ─── Progress ───────────────────────────────────────────
      case 'SAVE_PROGRESS': {
        const progress = await getAllProgress();
        progress[payload.comicId] = {
          comicId: payload.comicId,
          chapterId: payload.chapterId,
          chapterTitle: payload.chapterTitle || '',
          page: payload.page,
          totalPages: payload.totalPages,
          url: payload.url || '',
          updatedAt: new Date().toISOString(),
          completed: payload.completed || false,
          nextChapterId: payload.nextChapterId || null
        };
        await chrome.storage.local.set({ progress });
        sendResponse({ success: true });
        break;
      }

      case 'GET_PROGRESS': {
        const progress = await getAllProgress();
        sendResponse(progress[payload.comicId] || null);
        break;
      }

      case 'MARK_READ': {
        // Mark a specific chapter as read and clear the "new" flag
        const progress = await getAllProgress();
        progress[payload.comicId] = {
          ...(progress[payload.comicId] || {}),
          comicId: payload.comicId,
          chapterId: payload.chapterId,
          updatedAt: new Date().toISOString()
        };
        await chrome.storage.local.set({ progress });

        // Clear hasNewChapter on the subscription
        const subs = await getSubscriptions();
        if (subs[payload.comicId]) {
          subs[payload.comicId].hasNewChapter = false;
          await chrome.storage.local.set({ subscriptions: subs });
          await updateBadge();
        }
        sendResponse({ success: true });
        break;
      }

      case 'MARK_UNREAD': {
        // Remove progress for a comic entirely
        const progress = await getAllProgress();
        delete progress[payload.comicId];
        await chrome.storage.local.set({ progress });
        sendResponse({ success: true });
        break;
      }

      // ─── Subscriptions ─────────────────────────────────────
      case 'SUBSCRIBE': {
        const subs = await getSubscriptions();
        const sub = {
          comicId: payload.comicId,
          title: payload.title,
          coverUrl: payload.coverUrl || '',
          author: payload.author || '',
          status: payload.status || 'reading',
          subscribedAt: payload.subscribedAt || new Date().toISOString(),
          latestChapter: payload.latestChapter || null,
          totalChapters: payload.totalChapters || 0,
          lastChecked: new Date().toISOString(),
          hasNewChapter: false,
          hiatus: false
        };
        subs[payload.comicId] = sub;
        await chrome.storage.local.set({ subscriptions: subs });

        // Enrich subscription in the background if metadata is missing (e.g. subscribed from reader)
        if (!sub.coverUrl || !sub.author) {
          fetchAndEnrichSubscription(payload.comicId).catch(err => {
            console.warn(`[MHG] Failed to enrich subscription for ${payload.comicId}:`, err);
          });
        }

        sendResponse({ success: true, subscription: sub });
        break;
      }

      case 'UNSUBSCRIBE': {
        const subs = await getSubscriptions();
        delete subs[payload.comicId];
        await chrome.storage.local.set({ subscriptions: subs });
        await updateBadge();
        sendResponse({ success: true });
        break;
      }

      case 'GET_SUBSCRIPTION': {
        const subs = await getSubscriptions();
        sendResponse(subs[payload.comicId] || null);
        break;
      }

      case 'UPDATE_SUBSCRIPTION': {
        const subs = await getSubscriptions();
        if (subs[payload.comicId]) {
          Object.assign(subs[payload.comicId], payload.updates || {});
          await chrome.storage.local.set({ subscriptions: subs });
        }
        await updateBadge();
        sendResponse({ success: true });
        break;
      }

      // ─── Settings ──────────────────────────────────────────
      case 'GET_SETTINGS': {
        const settings = await getSettings();
        sendResponse(settings);
        break;
      }

      case 'UPDATE_SETTINGS': {
        const current = await getSettings();
        const merged = { ...current, ...payload };
        // Deep-merge keyBindings so partial overrides work
        if (payload.keyBindings) {
          merged.keyBindings = {
            ...current.keyBindings,
            ...payload.keyBindings
          };
        }
        await chrome.storage.local.set({ settings: merged });

        // If update interval changed, recreate the alarm
        if (
          payload.updateIntervalMinutes &&
          payload.updateIntervalMinutes !== current.updateIntervalMinutes
        ) {
          await recreateAlarm(payload.updateIntervalMinutes);
        }

        sendResponse({ success: true, settings: merged });
        break;
      }

      // ─── Stats ─────────────────────────────────────────────
      case 'UPDATE_STATS': {
        const updatedStats = await updateStats(
          payload.pagesRead || 0,
          payload.chapterCompleted || false
        );
        sendResponse({ success: true, stats: updatedStats });
        break;
      }

      // ─── Update Check ──────────────────────────────────────
      case 'CHECK_UPDATES_NOW': {
        // Fire-and-forget; the check runs in the background
        checkForUpdates();
        sendResponse({ success: true });
        break;
      }

      // ─── Data Export / Import ──────────────────────────────
      case 'EXPORT_DATA': {
        const data = await chrome.storage.local.get([
          'subscriptions',
          'progress',
          'settings',
          'stats'
        ]);
        sendResponse({
          data: {
            version: '1.0.0',
            exportedAt: new Date().toISOString(),
            subscriptions: data.subscriptions || {},
            progress: data.progress || {},
            settings: data.settings || DEFAULT_SETTINGS,
            stats: data.stats || DEFAULT_STATS
          }
        });
        break;
      }

      case 'IMPORT_DATA': {
        if (!payload || !payload.version) {
          sendResponse({ success: false, error: '無效的匯入資料' });
          break;
        }
        const toSet = {};
        if (payload.subscriptions) toSet.subscriptions = payload.subscriptions;
        if (payload.progress) toSet.progress = payload.progress;
        if (payload.settings) toSet.settings = payload.settings;
        if (payload.stats) toSet.stats = payload.stats;
        await chrome.storage.local.set(toSet);
        await updateBadge();
        sendResponse({ success: true });
        break;
      }

      // ─── Bulk Data Retrieval ───────────────────────────────
      case 'GET_ALL_DATA': {
        const allData = await chrome.storage.local.get([
          'subscriptions',
          'progress',
          'settings',
          'stats'
        ]);
        sendResponse({
          subscriptions: allData.subscriptions || {},
          progress: allData.progress || {},
          settings: { ...DEFAULT_SETTINGS, ...(allData.settings || {}) },
          stats: { ...DEFAULT_STATS, ...(allData.stats || {}) }
        });
        break;
      }

      // ─── Unknown message type ──────────────────────────────
      default:
        console.warn(`[MHG] Unknown message type: ${type}`);
        sendResponse({ error: `未知的訊息類型: ${type}` });
    }
  } catch (err) {
    console.error(`[MHG] Error handling message "${type}":`, err);
    sendResponse({ error: err.message || '處理訊息時發生錯誤' });
  }
}

// ═══════════════════════════════════════════════════════════════════
// §10  Lifecycle Events
// ═══════════════════════════════════════════════════════════════════

/**
 * Fired on first install, extension update, or Chrome update.
 * Sets up the alarm and configures the badge style.
 */
chrome.runtime.onInstalled.addListener(async (details) => {
  console.log(`[MHG] Extension installed/updated (${details.reason})`);

  // Set badge background colour (purple accent)
  chrome.action.setBadgeBackgroundColor({ color: '#7C3AED' });
  chrome.action.setBadgeTextColor({ color: '#FFFFFF' });

  // Ensure the update-check alarm is running
  await ensureAlarm();

  // Refresh badge in case there are existing subscriptions with updates
  await updateBadge();
});

/**
 * Fired every time the browser starts and the extension loads.
 * Re-ensures the alarm (it may have been cleared when the worker died).
 */
chrome.runtime.onStartup.addListener(async () => {
  console.log('[MHG] Browser startup — re-ensuring alarm');
  await ensureAlarm();
  await updateBadge();
});

// ═══════════════════════════════════════════════════════════════════
// §11  Alarm Listener
// ═══════════════════════════════════════════════════════════════════

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    console.log('[MHG] Alarm fired — checking for updates');
    checkForUpdates();
  }
});

// ═══════════════════════════════════════════════════════════════════
// §12  Notification Click Handler
// ═══════════════════════════════════════════════════════════════════

/**
 * When a user clicks an update notification, open the comic's detail
 * page in a new tab and dismiss the notification.
 */
chrome.notifications.onClicked.addListener((notificationId) => {
  const match = notificationId.match(/^mhg-update-(\d+)$/);
  if (match) {
    const comicId = match[1];
    chrome.tabs.create({
      url: `https://m.manhuagui.com/comic/${comicId}/`
    });
    chrome.notifications.clear(notificationId);
  }
});

// ═══════════════════════════════════════════════════════════════════
// §13  Initialisation — runs every time the service worker wakes up
// ═══════════════════════════════════════════════════════════════════

// Eagerly refresh the badge whenever the worker starts, so the
// count is always accurate even after a cold restart.
updateBadge();

console.log('[MHG] Service worker loaded');
