/**
 * popup.js — 漫畫櫃助手 Popup UI Logic
 *
 * Controls the extension popup: library view, settings, stats.
 * All data operations go through chrome.runtime.sendMessage to the
 * background service worker.
 */

'use strict';

// ═══════════════════════════════════════════════════════════════════
// §1  Application State
// ═══════════════════════════════════════════════════════════════════

const App = {
  state: {
    subscriptions: {},
    progress: {},
    settings: {},
    stats: {},
    activeTab: 'library',
    searchQuery: '',
    statusFilter: 'all',
    sortBy: 'lastRead',
    contextMenuComicId: null
  },

  // Interval value mapping for the settings slider
  INTERVAL_MAP: [60, 180, 360, 720, 1440],
  INTERVAL_LABELS: ['每 1 小時', '每 3 小時', '每 6 小時', '每 12 小時', '每 24 小時'],

  STATUS_LABELS: {
    reading: '在讀',
    plan_to_read: '想讀',
    completed: '已讀完',
    dropped: '棄坑',
    on_hold: '暫停'
  },

  STATUS_DOTS: {
    reading: 'dot-reading',
    plan_to_read: 'dot-plan',
    completed: 'dot-completed',
    dropped: 'dot-dropped',
    on_hold: 'dot-hiatus'
  }
};

// ═══════════════════════════════════════════════════════════════════
// §2  Messaging Helper
// ═══════════════════════════════════════════════════════════════════

async function sendMessage(type, payload = {}) {
  try {
    return await chrome.runtime.sendMessage({ type, payload });
  } catch (err) {
    console.error(`[Popup] sendMessage(${type}) failed:`, err);
    return null;
  }
}

// ═══════════════════════════════════════════════════════════════════
// §3  Data Loading
// ═══════════════════════════════════════════════════════════════════

async function loadAllData() {
  const data = await sendMessage('GET_ALL_DATA');
  if (data) {
    App.state.subscriptions = data.subscriptions || {};
    App.state.progress = data.progress || {};
    App.state.settings = data.settings || {};
    App.state.stats = data.stats || {};
  }
}

// ═══════════════════════════════════════════════════════════════════
// §4  Tab Navigation
// ═══════════════════════════════════════════════════════════════════

function initTabs() {
  const tabBtns = document.querySelectorAll('.tab-btn');
  const indicator = document.querySelector('.tab-indicator');

  tabBtns.forEach((btn, index) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      App.state.activeTab = tab;

      // Update active states
      tabBtns.forEach(b => {
        b.classList.remove('active');
        b.setAttribute('aria-selected', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-selected', 'true');

      // Move indicator
      if (indicator) {
        indicator.style.transform = `translateX(${index * 100}%)`;
      }

      // Switch tab content with animation
      document.querySelectorAll('.tab-content').forEach(tc => {
        tc.classList.remove('active');
      });
      const target = document.getElementById(`tab-${tab}`);
      if (target) {
        target.classList.add('active');
      }

      // Refresh tab content
      if (tab === 'library') renderLibrary();
      else if (tab === 'settings') renderSettings();
      else if (tab === 'stats') renderStats();
    });
  });
}

// ═══════════════════════════════════════════════════════════════════
// §5  Library Tab — Comic Card Rendering
// ═══════════════════════════════════════════════════════════════════

function renderLibrary() {
  const list = document.getElementById('comic-list');
  const shimmer = document.getElementById('shimmer-list');
  const emptyState = document.getElementById('empty-state');

  if (!list) return;

  // Get filtered and sorted comics
  const comics = getFilteredSortedComics();

  // Hide shimmer
  if (shimmer) shimmer.style.display = 'none';

  // Clear existing cards (keep shimmer)
  list.querySelectorAll('.comic-card').forEach(c => c.remove());

  if (comics.length === 0) {
    // Check if it's truly empty or just filtered empty
    const totalSubs = Object.keys(App.state.subscriptions).length;
    if (totalSubs === 0) {
      if (emptyState) emptyState.classList.remove('hidden');
    } else {
      if (emptyState) emptyState.classList.add('hidden');
      // Show "no results" message
      const noResults = document.createElement('div');
      noResults.className = 'empty-state no-results';
      noResults.innerHTML = '<p class="empty-title">沒有找到符合的漫畫</p>';
      list.appendChild(noResults);
    }
    return;
  }

  if (emptyState) emptyState.classList.add('hidden');

  // Remove any no-results message
  list.querySelectorAll('.no-results').forEach(n => n.remove());

  // Render each card with staggered animation
  comics.forEach((comic, index) => {
    const card = createComicCard(comic);
    card.style.animationDelay = `${index * 0.04}s`;
    list.appendChild(card);
  });
}

function getFilteredSortedComics() {
  const subs = App.state.subscriptions;
  const progress = App.state.progress;
  let comics = Object.values(subs);

  // Status filter
  const filter = App.state.statusFilter;
  if (filter !== 'all') {
    if (filter === 'hiatus') {
      comics = comics.filter(c => c.hiatus);
    } else {
      const statusMap = {
        'reading': 'reading',
        'plan': 'plan_to_read',
        'completed': 'completed',
        'dropped': 'dropped'
      };
      comics = comics.filter(c => c.status === (statusMap[filter] || filter));
    }
  }

  // Search filter
  const query = App.state.searchQuery.toLowerCase().trim();
  if (query) {
    comics = comics.filter(c =>
      (c.title || '').toLowerCase().includes(query) ||
      (c.author || '').toLowerCase().includes(query)
    );
  }

  // Sort
  const sortBy = App.state.sortBy;
  comics.sort((a, b) => {
    switch (sortBy) {
      case 'lastRead': {
        const pa = progress[a.comicId]?.updatedAt || '0';
        const pb = progress[b.comicId]?.updatedAt || '0';
        return pb.localeCompare(pa);
      }
      case 'lastUpdated': {
        const la = a.lastChecked || a.subscribedAt || '0';
        const lb = b.lastChecked || b.subscribedAt || '0';
        return lb.localeCompare(la);
      }
      case 'name':
        return (a.title || '').localeCompare(b.title || '', 'zh-Hant');
      case 'subscribeTime':
        return (b.subscribedAt || '0').localeCompare(a.subscribedAt || '0');
      default:
        return 0;
    }
  });

  return comics;
}

function createComicCard(comic) {
  const prog = App.state.progress[comic.comicId];
  const card = document.createElement('div');
  card.className = 'comic-card';
  card.dataset.comicId = comic.comicId;

  // Status class for the cover indicator
  const statusClass = {
    reading: 'reading', plan_to_read: 'plan',
    completed: 'completed', dropped: 'dropped', on_hold: 'hiatus'
  }[comic.status] || 'reading';

  // Progress info
  let progressText = '尚未開始閱讀';
  let progressPct = 0;
  let barClass = 'low';
  if (prog) {
    progressText = `讀到 ${prog.chapterTitle || '未知章節'} 第${prog.page || 1}/${prog.totalPages || '?'}頁`;
    if (prog.totalPages > 0) {
      progressPct = Math.min((prog.page / prog.totalPages) * 100, 100);
      if (progressPct >= 100) barClass = 'complete';
      else if (progressPct >= 66) barClass = 'high';
      else if (progressPct >= 33) barClass = 'mid';
    }
  }

  // Latest chapter
  const latestText = comic.latestChapter?.title || '未知';

  // Cover URL with fallback — normalize protocol-relative URLs
  let coverUrl = comic.coverUrl || '';
  if (coverUrl.startsWith('//')) coverUrl = 'https:' + coverUrl;

  // NEW badge
  const newBadge = comic.hasNewChapter
    ? '<span class="badge-new">NEW</span>'
    : '';

  card.innerHTML = `
    <div class="comic-cover">
      ${coverUrl
        ? `<img src="${escapeAttr(coverUrl)}" alt="${escapeAttr(comic.title)}" loading="lazy" onerror="this.classList.add('error')">`
        : ''
      }
      <div class="cover-fallback">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
        </svg>
      </div>
      <div class="status-indicator ${statusClass}"></div>
    </div>
    <div class="comic-info">
      <div class="comic-title-row">
        <h3 class="comic-title">${escapeHtml(comic.title || '未知漫畫')}</h3>
        ${newBadge}
      </div>
      <div class="comic-meta">
        <div class="comic-progress-text">${escapeHtml(progressText)}</div>
        <div class="comic-latest">最新：${escapeHtml(latestText)}</div>
      </div>
      <div class="progress-bar-track">
        <div class="progress-bar-fill ${barClass}" style="width: ${progressPct}%"></div>
      </div>
      <div class="comic-actions">
        <button class="btn-continue" data-comic-id="${comic.comicId}" title="繼續閱讀">
          繼續閱讀
        </button>
        <button class="btn-latest" data-comic-id="${comic.comicId}" title="最新章節">
          最新章節
        </button>
        <button class="btn-more" data-comic-id="${comic.comicId}" title="更多選項">
          ⋮
        </button>
      </div>
    </div>
  `;

  // Event listeners
  const continueBtn = card.querySelector('.btn-continue');
  const latestBtn = card.querySelector('.btn-latest');
  const menuBtn = card.querySelector('.btn-more');

  continueBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    handleContinueReading(comic.comicId);
  });

  latestBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    handleJumpToLatest(comic.comicId);
  });

  menuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    showContextMenu(e, comic.comicId);
  });

  // Card click opens the comic detail page
  card.addEventListener('click', () => {
    chrome.tabs.create({ url: `https://m.manhuagui.com/comic/${comic.comicId}/` });
  });

  return card;
}

// ═══════════════════════════════════════════════════════════════════
// §6  Library Actions
// ═══════════════════════════════════════════════════════════════════

function handleContinueReading(comicId) {
  const prog = App.state.progress[comicId];
  const sub = App.state.subscriptions[comicId];

  if (prog?.completed && prog?.nextChapterId) {
    // Finished last chapter — go to next
    chrome.tabs.create({
      url: `https://m.manhuagui.com/comic/${comicId}/${prog.nextChapterId}.html`
    });
  } else if (prog?.url) {
    chrome.tabs.create({ url: `https://m.manhuagui.com${prog.url}` });
  } else if (sub) {
    // No progress — go to detail page
    chrome.tabs.create({ url: `https://m.manhuagui.com/comic/${comicId}/` });
  }

  // Clear new chapter badge
  if (sub?.hasNewChapter) {
    sendMessage('UPDATE_SUBSCRIPTION', {
      comicId,
      updates: { hasNewChapter: false }
    }).then(() => {
      if (App.state.subscriptions[comicId]) {
        App.state.subscriptions[comicId].hasNewChapter = false;
      }
    });
  }
}

function handleJumpToLatest(comicId) {
  const sub = App.state.subscriptions[comicId];
  if (sub?.latestChapter?.url) {
    chrome.tabs.create({
      url: `https://m.manhuagui.com${sub.latestChapter.url}`
    });
  } else {
    chrome.tabs.create({ url: `https://m.manhuagui.com/comic/${comicId}/` });
  }

  // Clear new chapter badge
  if (sub?.hasNewChapter) {
    sendMessage('UPDATE_SUBSCRIPTION', {
      comicId,
      updates: { hasNewChapter: false }
    }).then(() => {
      if (App.state.subscriptions[comicId]) {
        App.state.subscriptions[comicId].hasNewChapter = false;
      }
    });
  }
}

// ═══════════════════════════════════════════════════════════════════
// §7  Context Menu
// ═══════════════════════════════════════════════════════════════════

function showContextMenu(event, comicId) {
  const menu = document.getElementById('context-menu');
  if (!menu) return;

  App.state.contextMenuComicId = comicId;
  const sub = App.state.subscriptions[comicId];

  // Update hiatus button text
  const hiatusBtn = menu.querySelector('[data-action="toggleHiatus"] span');
  if (hiatusBtn) {
    hiatusBtn.textContent = sub?.hiatus ? '恢復更新' : '暫停更新';
  }

  // Position menu
  const rect = event.target.getBoundingClientRect();
  const appRect = document.getElementById('app').getBoundingClientRect();

  let top = rect.bottom - appRect.top + 4;
  let left = rect.right - appRect.left - 180;

  // Keep within bounds
  if (left < 8) left = 8;
  if (top + 300 > appRect.height) {
    top = rect.top - appRect.top - 300;
  }

  menu.style.top = `${top}px`;
  menu.style.left = `${left}px`;
  menu.classList.remove('hidden');

  // Hide submenu initially
  const submenu = document.getElementById('status-submenu');
  if (submenu) submenu.classList.remove('open');
}

function hideContextMenu() {
  const menu = document.getElementById('context-menu');
  if (menu) menu.classList.add('hidden');
  App.state.contextMenuComicId = null;
}

function initContextMenu() {
  const menu = document.getElementById('context-menu');
  if (!menu) return;

  // Close on outside click
  document.addEventListener('click', (e) => {
    if (!menu.contains(e.target) && !e.target.closest('.btn-more')) {
      hideContextMenu();
    }
  });

  // Handle menu item clicks
  menu.addEventListener('click', async (e) => {
    const item = e.target.closest('.ctx-item');
    if (!item) return;

    const action = item.dataset.action;
    const comicId = App.state.contextMenuComicId;
    if (!comicId) return;

    switch (action) {
      case 'markRead': {
        const sub = App.state.subscriptions[comicId];
        if (sub?.latestChapter?.id) {
          await sendMessage('MARK_READ', {
            comicId,
            chapterId: sub.latestChapter.id
          });
        }
        await sendMessage('UPDATE_SUBSCRIPTION', {
          comicId,
          updates: { hasNewChapter: false }
        });
        showToast('已標記為已讀');
        break;
      }
      case 'markUnread':
        await sendMessage('MARK_UNREAD', { comicId });
        showToast('已標記為未讀');
        break;

      case 'changeStatus': {
        // Toggle submenu visibility
        const submenu = document.getElementById('status-submenu');
        if (submenu) submenu.classList.toggle('open');
        return; // Don't close menu
      }

      case 'setStatus': {
        const newStatus = item.dataset.value;
        await sendMessage('UPDATE_SUBSCRIPTION', {
          comicId,
          updates: { status: newStatus }
        });
        if (App.state.subscriptions[comicId]) {
          App.state.subscriptions[comicId].status = newStatus;
        }
        showToast(`狀態已變更為「${App.STATUS_LABELS[newStatus] || newStatus}」`);
        break;
      }

      case 'toggleHiatus': {
        const sub = App.state.subscriptions[comicId];
        const newHiatus = !sub?.hiatus;
        await sendMessage('UPDATE_SUBSCRIPTION', {
          comicId,
          updates: { hiatus: newHiatus }
        });
        if (App.state.subscriptions[comicId]) {
          App.state.subscriptions[comicId].hiatus = newHiatus;
        }
        showToast(newHiatus ? '已暫停此漫畫的更新檢查' : '已恢復更新檢查');
        break;
      }

      case 'unsubscribe': {
        hideContextMenu();
        const confirmed = await showConfirm(
          '取消訂閱',
          `確定要取消訂閱「${App.state.subscriptions[comicId]?.title || ''}」嗎？`
        );
        if (confirmed) {
          await sendMessage('UNSUBSCRIBE', { comicId });
          delete App.state.subscriptions[comicId];
          showToast('已取消訂閱');
        }
        break;
      }
    }

    if (action !== 'changeStatus') {
      hideContextMenu();
      await loadAllData();
      renderLibrary();
    }
  });
}

// ═══════════════════════════════════════════════════════════════════
// §8  Search & Filter
// ═══════════════════════════════════════════════════════════════════

function initSearch() {
  const input = document.getElementById('search-input');
  const clearBtn = document.getElementById('search-clear');

  if (input) {
    input.addEventListener('input', () => {
      App.state.searchQuery = input.value;
      if (clearBtn) {
        clearBtn.classList.toggle('hidden', !input.value);
      }
      renderLibrary();
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (input) input.value = '';
      App.state.searchQuery = '';
      clearBtn.classList.add('hidden');
      renderLibrary();
    });
  }
}

function initFilters() {
  const pills = document.querySelectorAll('#status-filters .filter-pill');
  pills.forEach(pill => {
    pill.addEventListener('click', () => {
      pills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      App.state.statusFilter = pill.dataset.status;
      renderLibrary();
    });
  });

  const sortSelect = document.getElementById('sort-select');
  if (sortSelect) {
    sortSelect.addEventListener('change', () => {
      App.state.sortBy = sortSelect.value;
      renderLibrary();
    });
  }
}

// ═══════════════════════════════════════════════════════════════════
// §9  Settings Tab
// ═══════════════════════════════════════════════════════════════════

function renderSettings() {
  const settings = App.state.settings;

  // Update interval slider
  const slider = document.getElementById('update-interval');
  const label = document.getElementById('update-interval-label');
  if (slider && label) {
    const idx = App.INTERVAL_MAP.indexOf(settings.updateIntervalMinutes);
    slider.value = idx >= 0 ? idx : 2;
    label.textContent = App.INTERVAL_LABELS[slider.value] || '每 6 小時';
  }

  // Notifications toggle
  const notifToggle = document.getElementById('notifications-toggle');
  if (notifToggle) {
    notifToggle.checked = settings.notificationsEnabled !== false;
  }

  // Reading direction
  const dirBtns = document.querySelectorAll('#direction-toggle .dir-btn');
  dirBtns.forEach(btn => {
    btn.classList.toggle('active', btn.dataset.dir === (settings.readingDirection || 'ltr'));
  });

  // Key bindings
  const bindings = settings.keyBindings || {};
  document.querySelectorAll('.keybind-input').forEach(btn => {
    const action = btn.dataset.action;
    if (bindings[action]) {
      btn.textContent = formatKeyName(bindings[action]);
    }
  });
}

function initSettings() {
  // Update interval slider
  const slider = document.getElementById('update-interval');
  const label = document.getElementById('update-interval-label');
  if (slider) {
    slider.addEventListener('input', () => {
      const idx = parseInt(slider.value);
      if (label) label.textContent = App.INTERVAL_LABELS[idx] || '';
    });
    slider.addEventListener('change', async () => {
      const idx = parseInt(slider.value);
      const minutes = App.INTERVAL_MAP[idx] || 360;
      await sendMessage('UPDATE_SETTINGS', { updateIntervalMinutes: minutes });
      App.state.settings.updateIntervalMinutes = minutes;
      showToast(`更新頻率已設為${App.INTERVAL_LABELS[idx]}`);
    });
  }

  // Notifications toggle
  const notifToggle = document.getElementById('notifications-toggle');
  if (notifToggle) {
    notifToggle.addEventListener('change', async () => {
      await sendMessage('UPDATE_SETTINGS', {
        notificationsEnabled: notifToggle.checked
      });
      App.state.settings.notificationsEnabled = notifToggle.checked;
      showToast(notifToggle.checked ? '已開啟桌面通知' : '已關閉桌面通知');
    });
  }

  // Reading direction toggle
  const dirBtns = document.querySelectorAll('#direction-toggle .dir-btn');
  dirBtns.forEach(btn => {
    btn.addEventListener('click', async () => {
      dirBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const dir = btn.dataset.dir;
      await sendMessage('UPDATE_SETTINGS', { readingDirection: dir });
      App.state.settings.readingDirection = dir;
      showToast(`閱讀方向已設為 ${dir === 'rtl' ? '由右至左' : '由左至右'}`);
    });
  });

  // Key bindings
  document.querySelectorAll('.keybind-input').forEach(btn => {
    btn.addEventListener('click', () => {
      btn.textContent = '按下按鍵…';
      btn.classList.add('listening');

      const handler = async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const key = e.key;
        btn.textContent = formatKeyName(key);
        btn.classList.remove('listening');

        const action = btn.dataset.action;
        const keyBindings = { ...App.state.settings.keyBindings, [action]: key };
        await sendMessage('UPDATE_SETTINGS', { keyBindings });
        App.state.settings.keyBindings = keyBindings;

        document.removeEventListener('keydown', handler, true);
      };
      document.addEventListener('keydown', handler, true);
    });
  });

  // Check updates now button
  const checkBtn = document.getElementById('check-updates-btn');
  if (checkBtn) {
    checkBtn.addEventListener('click', async () => {
      const spinner = checkBtn.querySelector('.spin-target');
      if (spinner) spinner.classList.add('spinning');
      checkBtn.disabled = true;

      await sendMessage('CHECK_UPDATES_NOW');
      showToast('正在檢查更新…');

      // Re-enable after 3 seconds
      setTimeout(async () => {
        if (spinner) spinner.classList.remove('spinning');
        checkBtn.disabled = false;
        await loadAllData();
        renderLibrary();
        showToast('更新檢查完成');
      }, 3000);
    });
  }

  // Export button
  const exportBtn = document.getElementById('export-btn');
  if (exportBtn) {
    exportBtn.addEventListener('click', async () => {
      const result = await sendMessage('EXPORT_DATA');
      if (result?.data) {
        const json = JSON.stringify(result.data, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `manhuagui-helper-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('資料已匯出');
      } else {
        showToast('匯出失敗', 'error');
      }
    });
  }

  // Import button
  const importBtn = document.getElementById('import-btn');
  const importFile = document.getElementById('import-file');
  if (importBtn && importFile) {
    importBtn.addEventListener('click', () => importFile.click());
    importFile.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;

      try {
        const text = await file.text();
        const data = JSON.parse(text);
        const result = await sendMessage('IMPORT_DATA', data);
        if (result?.success) {
          showToast('資料已匯入成功');
          await loadAllData();
          renderLibrary();
          renderSettings();
          renderStats();
        } else {
          showToast(result?.error || '匯入失敗', 'error');
        }
      } catch (err) {
        showToast('檔案格式錯誤', 'error');
      }
      importFile.value = '';
    });
  }
}

// ═══════════════════════════════════════════════════════════════════
// §10  Stats Tab
// ═══════════════════════════════════════════════════════════════════

function renderStats() {
  const stats = App.state.stats;

  // Hero stat values
  const chaptersEl = document.getElementById('stat-chapters');
  const pagesEl = document.getElementById('stat-pages');
  const streakEl = document.getElementById('stat-streak');

  if (chaptersEl) chaptersEl.textContent = formatNumber(stats.totalChaptersRead || 0);
  if (pagesEl) pagesEl.textContent = formatNumber(stats.totalPagesRead || 0);
  if (streakEl) streakEl.textContent = stats.readingStreak || 0;

  // 30-day chart
  renderReadingChart(stats.readHistory || []);

  // Chart period label
  const periodEl = document.getElementById('chart-period');
  if (periodEl && stats.readHistory?.length > 0) {
    const first = stats.readHistory[0]?.date || '';
    const last = stats.readHistory[stats.readHistory.length - 1]?.date || '';
    periodEl.textContent = `${first} ~ ${last}`;
  }

  // Recent activity
  renderRecentActivity();
}

function renderReadingChart(history) {
  const container = document.getElementById('reading-chart');
  if (!container) return;

  container.innerHTML = '';

  // Build 30-day data (fill gaps with zeros)
  const today = new Date();
  const days = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const dateStr = d.toISOString().slice(0, 10);
    const entry = history.find(h => h.date === dateStr);
    days.push({
      date: dateStr,
      pages: entry?.pages || 0,
      chapters: entry?.chapters || 0,
      isToday: i === 0
    });
  }

  // Find max for scaling
  const maxPages = Math.max(...days.map(d => d.pages), 1);

  days.forEach(day => {
    const bar = document.createElement('div');
    bar.className = 'chart-bar' + (day.isToday ? ' today' : '');
    const height = Math.max((day.pages / maxPages) * 100, day.pages > 0 ? 4 : 0);
    bar.style.height = `${height}%`;
    bar.title = `${day.date}\n${day.pages} 頁 · ${day.chapters} 章`;

    const tooltip = document.createElement('div');
    tooltip.className = 'chart-tooltip';
    tooltip.textContent = `${day.pages}頁`;
    bar.appendChild(tooltip);

    container.appendChild(bar);
  });
}

function renderRecentActivity() {
  const container = document.getElementById('recent-activity');
  if (!container) return;

  container.innerHTML = '';

  // Get recently read comics from progress
  const entries = Object.values(App.state.progress)
    .filter(p => p.updatedAt)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    .slice(0, 5);

  if (entries.length === 0) {
    container.innerHTML = '<div class="empty-activity">還沒有閱讀記錄</div>';
    return;
  }

  entries.forEach(entry => {
    const sub = App.state.subscriptions[entry.comicId];
    const item = document.createElement('div');
    item.className = 'activity-item';
    item.innerHTML = `
      <div class="activity-info">
        <span class="activity-title">${escapeHtml(sub?.title || '未知漫畫')}</span>
        <span class="activity-detail">${escapeHtml(entry.chapterTitle || '')} 第${entry.page || 1}頁</span>
      </div>
      <span class="activity-time">${formatRelativeTime(entry.updatedAt)}</span>
    `;
    container.appendChild(item);
  });
}

// ═══════════════════════════════════════════════════════════════════
// §11  Toast Notifications
// ═══════════════════════════════════════════════════════════════════

function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;

  const icon = type === 'success' ? '✓' : type === 'error' ? '✕' : 'ℹ';
  toast.innerHTML = `<span class="toast-icon">${icon}</span><span>${escapeHtml(message)}</span>`;

  container.appendChild(toast);

  // Auto-dismiss
  setTimeout(() => {
    toast.classList.add('dismissing');
    setTimeout(() => toast.remove(), 300);
  }, 2500);
}

// ═══════════════════════════════════════════════════════════════════
// §12  Confirm Dialog
// ═══════════════════════════════════════════════════════════════════

function showConfirm(title, message) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('confirm-dialog');
    const titleEl = document.getElementById('confirm-title');
    const msgEl = document.getElementById('confirm-message');
    const cancelBtn = document.getElementById('confirm-cancel');
    const okBtn = document.getElementById('confirm-ok');

    if (!overlay) return resolve(false);

    if (titleEl) titleEl.textContent = title;
    if (msgEl) msgEl.textContent = message;
    overlay.classList.remove('hidden');

    const cleanup = (result) => {
      overlay.classList.add('hidden');
      resolve(result);
    };

    cancelBtn?.addEventListener('click', () => cleanup(false), { once: true });
    okBtn?.addEventListener('click', () => cleanup(true), { once: true });
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) cleanup(false);
    }, { once: true });
  });
}

// ═══════════════════════════════════════════════════════════════════
// §13  Utility Functions
// ═══════════════════════════════════════════════════════════════════

function escapeHtml(str) {
  if (!str) return '';
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

function escapeAttr(str) {
  return (str || '').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatNumber(n) {
  if (n >= 10000) return (n / 10000).toFixed(1) + '萬';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
}

function formatRelativeTime(isoStr) {
  if (!isoStr) return '';
  const now = Date.now();
  const then = new Date(isoStr).getTime();
  const diff = now - then;

  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (minutes < 1) return '剛剛';
  if (minutes < 60) return `${minutes}分鐘前`;
  if (hours < 24) return `${hours}小時前`;
  if (days === 1) return '昨天';
  if (days < 30) return `${days}天前`;
  if (days < 365) return `${Math.floor(days / 30)}個月前`;
  return `${Math.floor(days / 365)}年前`;
}

function formatKeyName(key) {
  const map = {
    'ArrowLeft': '←',
    'ArrowRight': '→',
    'ArrowUp': '↑',
    'ArrowDown': '↓',
    ' ': 'Space',
    'Enter': '↵',
    'Escape': 'Esc',
    'Backspace': '⌫',
    'Tab': 'Tab',
    'Control': 'Ctrl',
    'Shift': 'Shift',
    'Alt': 'Alt',
    'Meta': '⌘'
  };
  return map[key] || key.toUpperCase();
}

// ═══════════════════════════════════════════════════════════════════
// §14  Live Data Updates
// ═══════════════════════════════════════════════════════════════════

function initStorageListener() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;

    let needRefresh = false;
    if (changes.subscriptions) {
      App.state.subscriptions = changes.subscriptions.newValue || {};
      needRefresh = true;
    }
    if (changes.progress) {
      App.state.progress = changes.progress.newValue || {};
      needRefresh = true;
    }
    if (changes.stats) {
      App.state.stats = changes.stats.newValue || {};
      if (App.state.activeTab === 'stats') renderStats();
    }
    if (changes.settings) {
      App.state.settings = changes.settings.newValue || {};
      if (App.state.activeTab === 'settings') renderSettings();
    }

    if (needRefresh && App.state.activeTab === 'library') {
      renderLibrary();
    }
  });
}

// ═══════════════════════════════════════════════════════════════════
// §15  Bootstrap
// ═══════════════════════════════════════════════════════════════════

async function init() {
  console.log('[Popup] Initializing…');

  // Load all data
  await loadAllData();

  // Initialize UI components
  initTabs();
  initSearch();
  initFilters();
  initSettings();
  initContextMenu();
  initStorageListener();

  // Render initial view
  renderLibrary();
  renderSettings();
  renderStats();

  console.log('[Popup] Ready');
}

// Run when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
