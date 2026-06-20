/**
 * storage.js — 漫畫櫃助手 Storage Schema & CRUD Helpers
 *
 * Shared by content scripts, background, and popup.
 * All data is stored in chrome.storage.local.
 *
 * Keys:
 *   'subscriptions' → { [comicId]: SubscriptionData }
 *   'progress'      → { [comicId]: ProgressData }
 *   'settings'      → SettingsData
 *   'stats'         → StatsData
 */

const MHG_DEFAULTS = {
  settings: {
    updateIntervalMinutes: 360,
    notificationsEnabled: true,
    readingDirection: 'ltr',
    keyBindings: {
      nextPage: 'ArrowRight',
      prevPage: 'ArrowLeft',
      nextChapter: 'ArrowDown',
      prevChapter: 'ArrowUp'
    }
  },
  stats: {
    totalChaptersRead: 0,
    totalPagesRead: 0,
    readingStreak: 0,
    lastReadDate: null,
    readHistory: []
  }
};

/**
 * Reading status categories (like MAL)
 * 'reading' | 'plan_to_read' | 'completed' | 'dropped' | 'on_hold'
 */
const MHG_STATUS = {
  READING: 'reading',
  PLAN_TO_READ: 'plan_to_read',
  COMPLETED: 'completed',
  DROPPED: 'dropped',
  ON_HOLD: 'on_hold'
};

const MHG_STATUS_LABELS = {
  reading: '在讀',
  plan_to_read: '想讀',
  completed: '已讀完',
  dropped: '棄坑',
  on_hold: '暫停'
};

// ─── Generic helpers ──────────────────────────────────────────────

async function mhgStorageGet(key) {
  try {
    if (typeof chrome !== 'undefined' && chrome && chrome.storage && chrome.storage.local) {
      const result = await chrome.storage.local.get(key);
      return result[key];
    }
  } catch (err) {
    console.warn('[MHG Storage] Failed to get storage key:', key, err);
  }
  return null;
}

async function mhgStorageSet(key, value) {
  try {
    if (typeof chrome !== 'undefined' && chrome && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ [key]: value });
    }
  } catch (err) {
    console.warn('[MHG Storage] Failed to set storage key:', key, err);
  }
}

// ─── Subscriptions ────────────────────────────────────────────────

async function mhgGetSubscriptions() {
  return (await mhgStorageGet('subscriptions')) || {};
}

async function mhgGetSubscription(comicId) {
  const subs = await mhgGetSubscriptions();
  return subs[comicId] || null;
}

async function mhgAddSubscription(data) {
  const subs = await mhgGetSubscriptions();
  subs[data.comicId] = {
    comicId: data.comicId,
    title: data.title,
    coverUrl: data.coverUrl || '',
    author: data.author || '',
    status: data.status || MHG_STATUS.READING,
    subscribedAt: data.subscribedAt || new Date().toISOString(),
    latestChapter: data.latestChapter || null,
    totalChapters: data.totalChapters || 0,
    lastChecked: new Date().toISOString(),
    hasNewChapter: false,
    hiatus: false
  };
  await mhgStorageSet('subscriptions', subs);
  return subs[data.comicId];
}

async function mhgRemoveSubscription(comicId) {
  const subs = await mhgGetSubscriptions();
  delete subs[comicId];
  await mhgStorageSet('subscriptions', subs);
}

async function mhgUpdateSubscription(comicId, updates) {
  const subs = await mhgGetSubscriptions();
  if (subs[comicId]) {
    Object.assign(subs[comicId], updates);
    await mhgStorageSet('subscriptions', subs);
  }
  return subs[comicId] || null;
}

// ─── Progress ─────────────────────────────────────────────────────

async function mhgGetAllProgress() {
  return (await mhgStorageGet('progress')) || {};
}

async function mhgGetProgress(comicId) {
  const prog = await mhgGetAllProgress();
  return prog[comicId] || null;
}

async function mhgSaveProgress(data) {
  const prog = await mhgGetAllProgress();
  prog[data.comicId] = {
    comicId: data.comicId,
    chapterId: data.chapterId,
    chapterTitle: data.chapterTitle || '',
    page: data.page,
    totalPages: data.totalPages,
    url: data.url || '',
    updatedAt: new Date().toISOString(),
    completed: data.completed || false,
    nextChapterId: data.nextChapterId || null
  };
  await mhgStorageSet('progress', prog);
  return prog[data.comicId];
}

// ─── Settings ─────────────────────────────────────────────────────

async function mhgGetSettings() {
  const settings = await mhgStorageGet('settings');
  return { ...MHG_DEFAULTS.settings, ...settings };
}

async function mhgUpdateSettings(updates) {
  const current = await mhgGetSettings();
  const merged = { ...current, ...updates };
  if (updates.keyBindings) {
    merged.keyBindings = { ...current.keyBindings, ...updates.keyBindings };
  }
  await mhgStorageSet('settings', merged);
  return merged;
}

// ─── Stats ────────────────────────────────────────────────────────

async function mhgGetStats() {
  const stats = await mhgStorageGet('stats');
  return { ...MHG_DEFAULTS.stats, ...stats };
}

async function mhgUpdateStats(pagesRead = 0, chapterCompleted = false) {
  const stats = await mhgGetStats();
  const today = new Date().toISOString().slice(0, 10);

  stats.totalPagesRead += pagesRead;
  if (chapterCompleted) stats.totalChaptersRead += 1;

  // Reading streak
  if (stats.lastReadDate !== today) {
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    if (stats.lastReadDate === yesterday) {
      stats.readingStreak += 1;
    } else if (stats.lastReadDate !== today) {
      stats.readingStreak = 1;
    }
    stats.lastReadDate = today;
  }

  // Daily history (keep 30 days)
  let todayEntry = stats.readHistory.find(h => h.date === today);
  if (!todayEntry) {
    todayEntry = { date: today, chapters: 0, pages: 0 };
    stats.readHistory.push(todayEntry);
  }
  todayEntry.pages += pagesRead;
  if (chapterCompleted) todayEntry.chapters += 1;

  // Trim to 30 days
  if (stats.readHistory.length > 30) {
    stats.readHistory = stats.readHistory.slice(-30);
  }

  await mhgStorageSet('stats', stats);
  return stats;
}

// ─── Import / Export ──────────────────────────────────────────────

async function mhgExportAll() {
  const data = await chrome.storage.local.get(['subscriptions', 'progress', 'settings', 'stats']);
  return {
    version: '1.0.0',
    exportedAt: new Date().toISOString(),
    ...data
  };
}

async function mhgImportAll(data) {
  if (!data || !data.version) throw new Error('無效的匯入資料');
  const toSet = {};
  if (data.subscriptions) toSet.subscriptions = data.subscriptions;
  if (data.progress) toSet.progress = data.progress;
  if (data.settings) toSet.settings = data.settings;
  if (data.stats) toSet.stats = data.stats;
  await chrome.storage.local.set(toSet);
  return true;
}
