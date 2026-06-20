/**
 * reader.js — 漫畫櫃助手 Reader Enhancement Script
 *
 * Runs as a content script on manga reader pages: /comic/XXXXX/YYYYY.html
 * Enhances the reading experience with keyboard navigation, progress tracking,
 * subscribe button, fit mode toggle, and custom unified chrome bars.
 *
 * Key design: DOM-based data extraction (does NOT depend on injected.js for UI).
 * injected.js only supplements with preloading data (files/path).
 *
 * Dependencies (loaded before this via manifest):
 *   - src/utils/storage.js (mhg* helpers, MHG_STATUS, MHG_STATUS_LABELS)
 */

(function () {
  'use strict';

  // ─── State ──────────────────────────────────────────────────────
  let readerData = null;        // Data from injected.js via postMessage (for preloading)
  let currentPage = 1;          // Current page number
  const initialHashMatch = location.hash.match(/#p=(\d+)/);
  if (initialHashMatch) {
    currentPage = parseInt(initialHashMatch[1]) || 1;
  }
  let settings = null;          // User settings (key bindings, reading direction)
  let lastReportedPage = 0;     // Track last page we saved progress for
  let isSubscribed = false;     // Subscription state for the current comic
  let fitModeIndex = 0;         // 0 = contain (default), 1 = fit-width, 2 = fit-height
  const FIT_MODES = ['contain', 'mhg-fit-width', 'mhg-fit-height'];
  const FIT_MODE_LABELS = ['適合', '適寬', '適高'];
  const FIT_MODE_ICONS = ['⊞', '↔', '↕'];

  // DOM-extracted data (always available, doesn't need injected.js)
  let domData = {
    mangaName: '',
    chapterName: '',
    totalPages: 0,
    comicId: '',
    chapterId: '',
  };

  // Custom chrome bar elements
  let topBar = null;
  let bottomBar = null;
  let pageCurrentEl = null;
  let pageTotalEl = null;
  let pageJumpInput = null;
  let pageJumpTotal = null;
  let fitBtn = null;
  let mangaNameEl = null;
  let chapterNameEl = null;
  let prevChapterBtn = null;
  let nextChapterBtn = null;
  let subscribeBtn = null;

  // ─── DOM Data Extraction ──────────────────────────────────────

  /** Extract manga/chapter info and page count from the DOM (works without injected.js) */
  function extractDataFromDOM() {
    // --- Extract comic/chapter IDs from URL ---
    const urlMatch = location.pathname.match(/\/comic\/(\d+)\/(\d+)\.html/);
    if (urlMatch) {
      domData.comicId = urlMatch[1];
      domData.chapterId = urlMatch[2];
    }

    // --- Extract manga name ---
    // Desktop: <div class="w980 title"><h1><a>鬼灭之刃</a></h1>...</div>
    const desktopTitle = document.querySelector('.w980.title h1 a, .title h1 a');
    if (desktopTitle) {
      domData.mangaName = desktopTitle.textContent.trim();
    }
    // Mobile: <div id="mangaTitle"><a>鬼灭之刃</a> 第01卷</div> or <title> tag
    if (!domData.mangaName) {
      const mobileTitle = document.querySelector('#mangaTitle a');
      if (mobileTitle) {
        domData.mangaName = mobileTitle.textContent.trim();
      }
    }
    // Fallback: parse from <title> tag — e.g. "鬼灭之刃_第01卷 - 看漫画手机版"
    if (!domData.mangaName) {
      const titleTag = document.title;
      const titleMatch = titleTag.match(/^(.+?)(?:_|第)/);
      if (titleMatch) {
        domData.mangaName = titleMatch[1].trim();
      }
    }

    // --- Extract chapter name ---
    // Desktop: <div class="w980 title">...<h2>第01卷</h2></div>
    const desktopChapter = document.querySelector('.w980.title h2');
    if (desktopChapter) {
      domData.chapterName = desktopChapter.textContent.trim();
    }
    // Mobile: parse from <title> or #mangaTitle
    if (!domData.chapterName) {
      const mangaTitleEl = document.querySelector('#mangaTitle');
      if (mangaTitleEl) {
        // Text content minus the <a> link text = chapter name
        const fullText = mangaTitleEl.textContent.trim();
        const linkText = mangaTitleEl.querySelector('a')?.textContent.trim() || '';
        domData.chapterName = fullText.replace(linkText, '').trim();
      }
    }
    // Fallback: parse from <title> — e.g. "鬼灭之刃_第01卷 - 看漫画手机版"
    if (!domData.chapterName) {
      const titleMatch = document.title.match(/_(.+?)(?:\s*-)/);
      if (titleMatch) {
        domData.chapterName = titleMatch[1].trim();
      }
    }
    // Mobile: parse from .main-bar — e.g. "鬼灭之刃 第01卷"
    if (!domData.chapterName) {
      const mainBar = document.querySelector('.main-bar');
      if (mainBar) {
        const barText = mainBar.textContent.trim();
        const chMatch = barText.match(/(?:第.+?[卷话話集章])/);
        if (chMatch) {
          domData.chapterName = chMatch[0];
        }
      }
    }

    // --- Extract total pages ---
    // Desktop: <select id="pageSelect"> with N options
    const pageSelect = document.querySelector('select#pageSelect');
    if (pageSelect && pageSelect.options.length > 0) {
      domData.totalPages = pageSelect.options.length;
    }
    // Desktop fallback: parse from page indicator (<span id="page">1</span>/190)
    if (!domData.totalPages) {
      const pageEl = document.querySelector('#page');
      if (pageEl && pageEl.parentNode) {
        const parentText = pageEl.parentNode.textContent;
        const pgMatch = parentText.match(/(\d+)\/(\d+)/);
        if (pgMatch) {
          domData.totalPages = parseInt(pgMatch[2]);
        }
      }
    }
    // Mobile: parse from page text like "1/190P" in .main-bar or .manga-page
    if (!domData.totalPages) {
      const pageText = document.querySelector('.manga-page')?.textContent ||
                        document.querySelector('.main-bar')?.textContent || '';
      const pgMatch = pageText.match(/(\d+)\/(\d+)P?/);
      if (pgMatch) {
        domData.totalPages = parseInt(pgMatch[2]);
        // Also get current page from native UI
        const nativeCurrent = parseInt(pgMatch[1]);
        if (nativeCurrent && currentPage === 1 && !initialHashMatch) {
          currentPage = nativeCurrent;
        }
      }
    }
    // Fallback: parse from title bar text  e.g. "(5/190)"
    if (!domData.totalPages) {
      const titleBar = document.querySelector('.w980.title');
      if (titleBar) {
        const pgMatch = titleBar.textContent.match(/\((\d+)\/(\d+)\)/);
        if (pgMatch) {
          domData.totalPages = parseInt(pgMatch[2]);
        }
      }
    }

    console.log('[MHG Reader] DOM data extracted:', domData);
  }

  // ─── Utility helpers ────────────────────────────────────────────

  function getMangaContainer() {
    return document.querySelector('.manga-box') || document.querySelector('#manga') || document.querySelector('#mangaBox');
  }

  function getTotalPages() {
    return readerData?.len || domData.totalPages || 1;
  }

  function getComicId() {
    return readerData?.bid?.toString() || domData.comicId || '';
  }

  function getChapterId() {
    return readerData?.cid?.toString() || domData.chapterId || '';
  }

  function forceImageStyles(img) {
    if (!img) return;
    if (img.style.position !== 'static') {
      img.style.position = 'static';
      img.style.left = 'auto';
      img.style.top = 'auto';
      img.style.width = 'auto';
      img.style.height = 'auto';
      img.style.maxHeight = '100vh';
      img.style.maxWidth = '100vw';
      img.style.objectFit = 'contain';
      img.style.display = 'block';
      img.style.margin = '0 auto';
    }
  }

  function forceContainerStyles(container) {
    if (!container) return;
    if (container.style.position !== 'fixed') {
      container.style.position = 'fixed';
      container.style.top = '0';
      container.style.left = '0';
      container.style.width = '100vw';
      container.style.height = '100vh';
      container.style.display = 'flex';
      container.style.alignItems = 'center';
      container.style.justifyContent = 'center';
      container.style.overflow = 'hidden';
      container.style.background = '#000';
      container.style.zIndex = '1000';
    }
  }

  // ─── 1. Inject page-context script ────────────────────────────

  function injectPageScript() {
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('src/content/injected.js');
    script.onload = () => script.remove();
    (document.head || document.documentElement).appendChild(script);
  }

  // ─── 2. Listen for reader data from injected.js ───────────────

  function listenForReaderData() {
    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      if (event.data?.type !== 'MHG_READER_DATA') return;

      readerData = event.data.payload;
      console.log('[MHG Reader] Received reader data from injected.js:', readerData);

      // Supplement DOM data with injected data
      if (readerData.bname && !domData.mangaName) domData.mangaName = readerData.bname;
      if (readerData.cname && !domData.chapterName) domData.chapterName = readerData.cname;
      if (readerData.len && !domData.totalPages) domData.totalPages = readerData.len;

      // Update chrome with new data
      updateCustomChromeData();

      // Enable preloading now that we have file data
      preloadImages();
    });
  }

  // ─── 3. Initialize ────────────────────────────────────────────

  async function initFeatures() {
    // Load user settings
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
      settings = resp || (await mhgGetSettings());
    } catch {
      settings = await mhgGetSettings();
    }

    // Check subscription status
    const comicId = getComicId();
    if (comicId) {
      try {
        const sub = await chrome.runtime.sendMessage({
          type: 'GET_SUBSCRIPTION',
          payload: { comicId }
        });
        isSubscribed = !!sub;
      } catch {
        const sub = await mhgGetSubscription(comicId);
        isSubscribed = !!sub;
      }
    }

    // Set up features
    createProgressBar();
    updateCustomChromeData();
    setupKeyboardNavigation();
    setupMutationObserver();
    setupNativePageObserver();

    // Send initial progress
    onPageChange();
  }

  // ─── 4. Custom chrome bars ────────────────────────────────────

  let chromeVisible = false;
  let chromeHideTimer = null;

  function showChrome() {
    chromeVisible = true;
    if (topBar) topBar.classList.add('mhg-bar-visible');
    if (bottomBar) bottomBar.classList.add('mhg-bar-visible');
    clearTimeout(chromeHideTimer);
    chromeHideTimer = setTimeout(hideChrome, 3000);
  }

  function hideChrome() {
    if (pageJumpInput && document.activeElement === pageJumpInput) return;
    chromeVisible = false;
    if (topBar) topBar.classList.remove('mhg-bar-visible');
    if (bottomBar) bottomBar.classList.remove('mhg-bar-visible');
    clearTimeout(chromeHideTimer);
  }

  function keepChromeAlive() {
    clearTimeout(chromeHideTimer);
    chromeHideTimer = setTimeout(hideChrome, 3000);
  }

  function createCustomChrome() {
    // ── Top bar ──
    topBar = document.createElement('div');
    topBar.id = 'mhg-top-bar';

    const titleArea = document.createElement('div');
    titleArea.className = 'mhg-bar-title';

    mangaNameEl = document.createElement('span');
    mangaNameEl.className = 'mhg-manga-name';
    mangaNameEl.textContent = domData.mangaName || '載入中…';

    const sep = document.createElement('span');
    sep.className = 'mhg-sep';
    sep.textContent = '/';

    chapterNameEl = document.createElement('span');
    chapterNameEl.className = 'mhg-chapter-name';
    chapterNameEl.textContent = domData.chapterName || '';

    titleArea.appendChild(mangaNameEl);
    titleArea.appendChild(sep);
    titleArea.appendChild(chapterNameEl);

    // Page badge
    const pageBadge = document.createElement('div');
    pageBadge.className = 'mhg-page-badge';

    pageCurrentEl = document.createElement('span');
    pageCurrentEl.className = 'mhg-page-current';
    pageCurrentEl.textContent = String(currentPage);

    const slashSpan = document.createElement('span');
    slashSpan.textContent = ' / ';

    pageTotalEl = document.createElement('span');
    pageTotalEl.textContent = domData.totalPages ? String(domData.totalPages) : '—';

    pageBadge.appendChild(pageCurrentEl);
    pageBadge.appendChild(slashSpan);
    pageBadge.appendChild(pageTotalEl);

    topBar.appendChild(titleArea);
    topBar.appendChild(pageBadge);

    // ── Bottom bar ──
    bottomBar = document.createElement('div');
    bottomBar.id = 'mhg-bottom-bar';

    // Left: chapter nav
    const barLeft = document.createElement('div');
    barLeft.className = 'mhg-bar-left';

    prevChapterBtn = document.createElement('button');
    prevChapterBtn.className = 'mhg-chapter-btn';
    prevChapterBtn.innerHTML = '<span class="mhg-btn-icon">◀</span><span class="mhg-btn-label"> 上一章</span>';
    prevChapterBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      navigatePrevChapter();
    });

    nextChapterBtn = document.createElement('button');
    nextChapterBtn.className = 'mhg-chapter-btn';
    nextChapterBtn.innerHTML = '<span class="mhg-btn-label">下一章 </span><span class="mhg-btn-icon">▶</span>';
    nextChapterBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      navigateNextChapter();
    });

    // Enable/disable based on what links exist in the DOM
    updateChapterButtonStates();

    barLeft.appendChild(prevChapterBtn);
    barLeft.appendChild(nextChapterBtn);

    // Center: page jump
    const barCenter = document.createElement('div');
    barCenter.className = 'mhg-bar-center';

    const pageJumpWrap = document.createElement('div');
    pageJumpWrap.className = 'mhg-page-jump-wrap';

    pageJumpInput = document.createElement('input');
    pageJumpInput.type = 'number';
    pageJumpInput.className = 'mhg-page-jump-input';
    pageJumpInput.value = String(currentPage);
    pageJumpInput.min = '1';
    pageJumpInput.max = String(domData.totalPages || 999);

    pageJumpTotal = document.createElement('span');
    pageJumpTotal.className = 'mhg-page-jump-total';
    pageJumpTotal.textContent = domData.totalPages ? `/ ${domData.totalPages}` : '/ —';

    pageJumpWrap.appendChild(pageJumpInput);
    pageJumpWrap.appendChild(pageJumpTotal);
    barCenter.appendChild(pageJumpWrap);

    setupPageJumpEvents();

    // Right: fit + subscribe
    const barRight = document.createElement('div');
    barRight.className = 'mhg-bar-right';

    fitBtn = document.createElement('button');
    fitBtn.className = 'mhg-icon-btn';
    fitBtn.textContent = FIT_MODE_ICONS[fitModeIndex];
    fitBtn.setAttribute('data-tooltip', FIT_MODE_LABELS[fitModeIndex]);
    fitBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      cycleFitMode();
    });

    subscribeBtn = document.createElement('button');
    subscribeBtn.id = 'mhg-subscribe-btn';
    updateSubscribeButtonUI(subscribeBtn);
    subscribeBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      subscribeBtn.disabled = true;
      await toggleSubscription();
      subscribeBtn.disabled = false;
    });

    barRight.appendChild(fitBtn);
    barRight.appendChild(subscribeBtn);

    bottomBar.appendChild(barLeft);
    bottomBar.appendChild(barCenter);
    bottomBar.appendChild(barRight);

    document.body.appendChild(topBar);
    document.body.appendChild(bottomBar);

    // Wire hover events on bars to keep them alive
    [topBar, bottomBar].forEach(bar => {
      bar.addEventListener('mouseenter', showChrome);
      bar.addEventListener('mouseleave', keepChromeAlive);
    });
  }

  function updateCustomChromeData() {
    if (mangaNameEl) {
      mangaNameEl.textContent = domData.mangaName || readerData?.bname || '';
    }
    if (chapterNameEl) {
      chapterNameEl.textContent = domData.chapterName || readerData?.cname || '';
    }

    const total = getTotalPages();
    if (pageTotalEl) pageTotalEl.textContent = total > 0 ? String(total) : '—';
    if (pageJumpTotal) pageJumpTotal.textContent = total > 0 ? `/ ${total}` : '/ —';
    if (pageJumpInput) pageJumpInput.max = String(total || 999);

    updatePageDisplay();
    updateChapterButtonStates();
    updateSubscribeButtonUI();
  }

  function updatePageDisplay() {
    if (pageCurrentEl) pageCurrentEl.textContent = String(currentPage);
    if (pageJumpInput && document.activeElement !== pageJumpInput) {
      pageJumpInput.value = String(currentPage);
    }
  }

  function updateChapterButtonStates() {
    // Check if prev/next chapter links exist in the native DOM
    const prevLink = findChapterLink('prev');
    const nextLink = findChapterLink('next');

    if (prevChapterBtn) prevChapterBtn.disabled = !prevLink && !readerData?.prevId;
    if (nextChapterBtn) nextChapterBtn.disabled = !nextLink && !readerData?.nextId;
  }

  function findChapterLink(direction) {
    // Desktop: look for links with specific text
    const links = document.querySelectorAll('a[href*="/comic/"]');
    for (const link of links) {
      const text = link.textContent.trim();
      const href = link.getAttribute('href') || '';
      if (direction === 'prev' && (text.includes('上一章') || text.includes('上一话'))) {
        return href;
      }
      if (direction === 'next' && (text.includes('下一章') || text.includes('下一话'))) {
        return href;
      }
    }
    return null;
  }

  // ─── 5. Hover zones ──────────────────────────────────────────

  function createHoverZones() {
    const topZone = document.createElement('div');
    topZone.className = 'mhg1p-hover-zone mhg1p-hover-zone--top';
    document.body.appendChild(topZone);

    const bottomZone = document.createElement('div');
    bottomZone.className = 'mhg1p-hover-zone mhg1p-hover-zone--bottom';
    document.body.appendChild(bottomZone);

    [topZone, bottomZone].forEach(zone => {
      zone.addEventListener('mouseenter', showChrome);
      zone.addEventListener('mouseleave', keepChromeAlive);
    });

    // Touch support
    [topZone, bottomZone].forEach(zone => {
      zone.addEventListener('touchstart', (e) => {
        e.preventDefault();
        if (chromeVisible) hideChrome();
        else showChrome();
      }, { passive: false });
    });
  }

  // ─── 6. Loading overlay ───────────────────────────────────────

  let loadingOverlay = null;

  function createLoadingOverlay() {
    if (document.getElementById('mhg1p-loading-overlay')) return;
    loadingOverlay = document.createElement('div');
    loadingOverlay.id = 'mhg1p-loading-overlay';
    loadingOverlay.classList.add('mhg-hidden');
    loadingOverlay.innerHTML = `
      <div class="mhg-spinner"></div>
      <div class="mhg-loading-text">載入中</div>
    `;
    document.body.appendChild(loadingOverlay);
  }

  function showLoading() {
    if (loadingOverlay) loadingOverlay.classList.remove('mhg-hidden');
  }

  function hideLoading() {
    if (loadingOverlay) loadingOverlay.classList.add('mhg-hidden');
  }

  // ─── 7. Chapter transition intercept ──────────────────────────

  function setupChapterTransitionIntercept() {
    document.addEventListener('click', (e) => {
      const link = e.target.closest('a[href]');
      if (!link) return;
      const href = link.getAttribute('href');
      if (href && /\/comic\/\d+\/\d+\.html/.test(href)) {
        showLoading();
      }
    }, true);
  }

  // ─── 8. Keyboard navigation ──────────────────────────────────

  function setupKeyboardNavigation() {
    document.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

      const bindings = settings?.keyBindings || {
        nextPage: 'ArrowRight',
        prevPage: 'ArrowLeft',
        nextChapter: 'ArrowDown',
        prevChapter: 'ArrowUp'
      };
      const direction = settings?.readingDirection || 'ltr';

      let effectiveNext = bindings.nextPage;
      let effectivePrev = bindings.prevPage;
      if (direction === 'rtl') {
        if (bindings.nextPage === 'ArrowRight' && bindings.prevPage === 'ArrowLeft') {
          effectiveNext = 'ArrowLeft';
          effectivePrev = 'ArrowRight';
        } else if (bindings.nextPage === 'ArrowLeft' && bindings.prevPage === 'ArrowRight') {
          effectiveNext = 'ArrowRight';
          effectivePrev = 'ArrowLeft';
        }
      }

      const key = e.key;
      if (key === effectiveNext) {
        e.preventDefault(); e.stopImmediatePropagation();
        navigateNextPage();
      } else if (key === effectivePrev) {
        e.preventDefault(); e.stopImmediatePropagation();
        navigatePrevPage();
      } else if (key === bindings.nextChapter) {
        e.preventDefault(); e.stopImmediatePropagation();
        navigateNextChapter();
      } else if (key === bindings.prevChapter) {
        e.preventDefault(); e.stopImmediatePropagation();
        navigatePrevChapter();
      } else if (key === 'f' || key === 'F') {
        e.preventDefault(); e.stopImmediatePropagation();
        cycleFitMode();
      }
    }, true);
  }

  function navigateNextPage() {
    const nextBtn = document.querySelector('#next') || document.querySelector('.manga-panel-next');
    if (nextBtn) nextBtn.click();
  }

  function navigatePrevPage() {
    const prevBtn = document.querySelector('#prev') || document.querySelector('.manga-panel-prev');
    if (prevBtn) prevBtn.click();
  }

  function navigateNextChapter() {
    if (readerData?.nextId) {
      showLoading();
      window.location.href = `/comic/${getComicId()}/${readerData.nextId}.html`;
      return;
    }
    const link = findChapterLink('next');
    if (link) {
      showLoading();
      window.location.href = link;
    }
  }

  function navigatePrevChapter() {
    if (readerData?.prevId) {
      showLoading();
      window.location.href = `/comic/${getComicId()}/${readerData.prevId}.html`;
      return;
    }
    const link = findChapterLink('prev');
    if (link) {
      showLoading();
      window.location.href = link;
    }
  }

  // ─── 9. Page jump ────────────────────────────────────────────

  function setupPageJumpEvents() {
    if (!pageJumpInput) return;

    pageJumpInput.addEventListener('focus', () => {
      pageJumpInput.select();
      clearTimeout(chromeHideTimer);
    });

    pageJumpInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitPageJump();
        pageJumpInput.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        pageJumpInput.value = String(currentPage);
        pageJumpInput.blur();
      }
      e.stopPropagation();
    });

    pageJumpInput.addEventListener('blur', () => {
      commitPageJump();
      keepChromeAlive();
    });

    pageJumpInput.addEventListener('keyup', (e) => e.stopPropagation());
    pageJumpInput.addEventListener('keypress', (e) => e.stopPropagation());
  }

  function commitPageJump() {
    const targetPage = parseInt(pageJumpInput.value);
    const totalPages = getTotalPages();

    if (isNaN(targetPage) || targetPage < 1 || targetPage > totalPages) {
      pageJumpInput.value = String(currentPage);
      return;
    }

    if (targetPage === currentPage) return;

    jumpToPage(targetPage);
  }

  /** Navigate to a specific page using the best available mechanism */
  function jumpToPage(targetPage) {
    // Method 1: Desktop — use the native page select dropdown (id="pageSelect")
    const pageSelect = document.querySelector('select#pageSelect');
    if (pageSelect) {
      pageSelect.value = String(targetPage);
      // Dispatch both old-style and new-style change events for compatibility
      const evt = document.createEvent('HTMLEvents');
      evt.initEvent('change', true, true);
      pageSelect.dispatchEvent(evt);
      console.log('[MHG Reader] Page jump via select dropdown to:', targetPage);
      currentPage = targetPage;
      onPageChange();
      return;
    }

    // Method 2: Send command to injected.js (runs in page context, avoids CSP)
    // Desktop uses SMH.utils.goPage(N), mobile uses SMH.selectBookPage(N)
    window.postMessage({ type: 'MHG_JUMP_TO_PAGE', page: targetPage }, '*');

    // Method 3: Set hash (works on mobile)
    location.hash = `#p=${targetPage}`;

    currentPage = targetPage;
    onPageChange();
    console.log('[MHG Reader] Page jump via SMH/hash to:', targetPage);
  }

  // ─── 10. Page change handler ─────────────────────────────────

  function onPageChange() {
    if (currentPage === lastReportedPage) return;
    lastReportedPage = currentPage;
    updateProgress();
    updateProgressBar();
    updatePageDisplay();
    preloadImages();
  }

  function updateProgress() {
    const comicId = getComicId();
    const chapterId = getChapterId();
    if (!comicId || !chapterId) return;

    const totalPages = getTotalPages();
    const completed = currentPage >= totalPages;
    const chapterTitle = domData.chapterName || readerData?.cname || '';

    chrome.runtime.sendMessage({
      type: 'SAVE_PROGRESS',
      payload: {
        comicId,
        chapterId,
        chapterTitle,
        page: currentPage,
        totalPages,
        url: location.pathname,
        nextChapterId: readerData?.nextId?.toString() || null,
        completed
      }
    }).catch(() => {
      mhgSaveProgress({
        comicId, chapterId, chapterTitle,
        page: currentPage, totalPages,
        url: location.pathname,
        nextChapterId: readerData?.nextId?.toString() || null,
        completed
      });
    });

    chrome.runtime.sendMessage({
      type: 'UPDATE_STATS',
      payload: { pagesRead: 1, chapterCompleted: completed }
    }).catch(() => {
      mhgUpdateStats(1, completed);
    });
  }

  // ─── 11. Progress bar ────────────────────────────────────────

  let progressBarEl = null;

  function createProgressBar() {
    if (document.getElementById('mhg-progress-bar')) return;
    progressBarEl = document.createElement('div');
    progressBarEl.id = 'mhg-progress-bar';
    progressBarEl.style.width = '0%';
    document.body.appendChild(progressBarEl);
  }

  function updateProgressBar() {
    if (!progressBarEl) return;
    const totalPages = getTotalPages();
    if (!totalPages) return;
    const pct = Math.min((currentPage / totalPages) * 100, 100);
    progressBarEl.style.width = `${pct}%`;
  }

  // ─── 12. Subscribe button ────────────────────────────────────

  async function toggleSubscription() {
    const comicId = getComicId();
    if (!comicId) return;
    const title = domData.mangaName || readerData?.bname || '';

    try {
      if (isSubscribed) {
        await chrome.runtime.sendMessage({ type: 'UNSUBSCRIBE', payload: { comicId } });
        isSubscribed = false;
      } else {
        await chrome.runtime.sendMessage({ type: 'SUBSCRIBE', payload: { comicId, title } });
        isSubscribed = true;
      }
    } catch (err) {
      console.warn('[MHG Reader] Subscribe toggle error:', err);
      if (isSubscribed) {
        await mhgRemoveSubscription(comicId);
        isSubscribed = false;
      } else {
        await mhgAddSubscription({ comicId, title });
        isSubscribed = true;
      }
    }
    updateSubscribeButtonUI();
  }

  function updateSubscribeButtonUI(btn = subscribeBtn) {
    if (!btn) return;
    if (isSubscribed) {
      btn.textContent = '✓ 已訂閱';
      btn.classList.add('subscribed');
    } else {
      btn.textContent = '＋ 訂閱';
      btn.classList.remove('subscribed');
    }
  }

  // ─── 13. Image preloading ────────────────────────────────────

  function preloadImages() {
    if (!readerData?.files || !readerData?.path) return;
    const files = readerData.files;
    const basePath = readerData.path;
    const startIdx = currentPage;
    const endIdx = Math.min(startIdx + 3, files.length);
    for (let i = startIdx; i < endIdx; i++) {
      const img = new Image();
      img.src = `https://i.hamreus.com${basePath}${files[i]}`;
    }
  }

  // ─── 14. MutationObserver — watch for dynamic image loads ────

  function setupMutationObserver() {
    const existingImgs = document.querySelectorAll('#mangaBox img, .manga-box img, #manga img, #mangaFile');
    if (existingImgs.length > 0) {
      existingImgs.forEach(img => forceImageStyles(img));
      const container = getMangaContainer();
      if (container) forceContainerStyles(container);
      applyCurrentFitMode();
      hideLoading();
      detectCurrentPage(existingImgs[0]);
    }

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'attributes' && mutation.attributeName === 'src') {
          const img = mutation.target;
          if (img.tagName === 'IMG' && (img.closest('#mangaBox') || img.closest('.manga-box') || img.closest('#manga') || img.id === 'mangaFile')) {
            forceImageStyles(img);
            applyCurrentFitMode();
            hideLoading();
            detectCurrentPage(img);
          }
          continue;
        }

        if (mutation.type === 'attributes' && (mutation.attributeName === 'style' || mutation.attributeName === 'class')) {
          const target = mutation.target;
          if (target.tagName === 'IMG' && (target.closest('#mangaBox') || target.closest('.manga-box') || target.closest('#manga') || target.id === 'mangaFile')) {
            forceImageStyles(target);
          } else if (target.id === 'mangaBox' || target.classList.contains('manga-box') || target.id === 'manga') {
            forceContainerStyles(target);
          }
          continue;
        }

        for (const node of mutation.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          const imgs = node.tagName === 'IMG'
            ? [node]
            : Array.from(node.querySelectorAll?.('img') || []);
          const filteredImgs = imgs.filter(img => img.id === 'mangaFile' || img.closest('#mangaBox') || img.closest('.manga-box') || img.closest('#manga'));

          if (filteredImgs.length > 0) {
            filteredImgs.forEach(img => forceImageStyles(img));
            const container = getMangaContainer();
            if (container) forceContainerStyles(container);
            applyCurrentFitMode();
            hideLoading();
            detectCurrentPage(filteredImgs[0]);
          }
        }
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'style', 'class']
    });
  }

  /** Watch native page indicators for page changes (e.g. #pageNo on mobile, pageSelect on desktop) */
  function setupNativePageObserver() {
    // Watch the native page select dropdown (desktop: id="pageSelect")
    const pageSelect = document.querySelector('select#pageSelect');
    if (pageSelect) {
      pageSelect.addEventListener('change', () => {
        const page = parseInt(pageSelect.value);
        if (!isNaN(page) && page !== currentPage) {
          currentPage = page;
          onPageChange();
        }
      });
    }

    // Watch the desktop #page span that shows current page number
    const desktopPageEl = document.querySelector('#page');
    if (desktopPageEl) {
      const desktopPageObserver = new MutationObserver(() => {
        const page = parseInt(desktopPageEl.textContent);
        if (!isNaN(page) && page !== currentPage) {
          currentPage = page;
          onPageChange();
        }
      });
      desktopPageObserver.observe(desktopPageEl, { childList: true, characterData: true, subtree: true });
    }

    // Watch native page number element (mobile)
    const pageNoEl = document.querySelector('#pageNo');
    if (pageNoEl) {
      const pageNoObserver = new MutationObserver(() => {
        const page = parseInt(pageNoEl.textContent);
        if (!isNaN(page) && page !== currentPage) {
          currentPage = page;
          onPageChange();
        }
      });
      pageNoObserver.observe(pageNoEl, { childList: true, characterData: true, subtree: true });
    }

    // Watch the mobile page text (e.g. "5/190P")
    const mangaPage = document.querySelector('.manga-page');
    if (mangaPage) {
      const pageTextObserver = new MutationObserver(() => {
        const match = mangaPage.textContent.match(/(\d+)\/(\d+)/);
        if (match) {
          const page = parseInt(match[1]);
          if (!isNaN(page) && page !== currentPage) {
            currentPage = page;
            onPageChange();
          }
        }
      });
      pageTextObserver.observe(mangaPage, { childList: true, characterData: true, subtree: true });
    }
  }

  function detectCurrentPage(img) {
    if (!readerData?.files) return;

    const src = img.getAttribute('src') || '';
    const idx = readerData.files.findIndex(f => src.includes(f));
    if (idx >= 0) {
      const page = idx + 1;
      const hashMatch = location.hash.match(/#p=(\d+)/);
      const hashPage = hashMatch ? parseInt(hashMatch[1]) : 1;
      if (page === 1 && hashPage > 1 && currentPage === hashPage) {
        return;
      }
      if (page !== currentPage) {
        currentPage = page;
        onPageChange();
      }
    }
  }

  // ─── 15. Fit mode toggle ─────────────────────────────────────

  function cycleFitMode() {
    const container = getMangaContainer();
    if (!container) return;

    FIT_MODES.forEach(cls => {
      if (cls !== 'contain') container.classList.remove(cls);
    });

    fitModeIndex = (fitModeIndex + 1) % FIT_MODES.length;
    const mode = FIT_MODES[fitModeIndex];

    if (mode !== 'contain') container.classList.add(mode);

    if (fitBtn) {
      fitBtn.textContent = FIT_MODE_ICONS[fitModeIndex];
      fitBtn.setAttribute('data-tooltip', FIT_MODE_LABELS[fitModeIndex]);
    }
  }

  function applyCurrentFitMode() {
    const container = getMangaContainer();
    if (!container) return;
    const mode = FIT_MODES[fitModeIndex];
    FIT_MODES.forEach(cls => {
      if (cls !== 'contain') container.classList.remove(cls);
    });
    if (mode !== 'contain') container.classList.add(mode);
  }

  // ─── 16. Hash change listener ────────────────────────────────

  function setupHashChangeListener() {
    window.addEventListener('hashchange', () => {
      const match = location.hash.match(/#p=(\d+)/);
      if (match) {
        const page = parseInt(match[1]);
        if (!isNaN(page) && page !== currentPage) {
          currentPage = page;
          onPageChange();
        }
      }
    });
  }

  // ─── Bootstrap ────────────────────────────────────────────────

  function init() {
    console.log('[MHG Reader] Initializing reader enhancement...');

    // Step 1: Extract data from DOM (immediate, no dependencies)
    extractDataFromDOM();

    // Step 2: Listen for supplemental data from injected script
    listenForReaderData();

    // Step 3: Inject page-context script for preloading data
    injectPageScript();

    // Step 4: Set up hash change listener
    setupHashChangeListener();

    // Step 5: Create custom chrome bars (uses domData)
    createCustomChrome();

    // Step 6: Create hover zones
    createHoverZones();

    // Step 7: Create loading overlay
    createLoadingOverlay();

    // Step 8: Set up chapter transition intercept
    setupChapterTransitionIntercept();

    // Step 9: Initialize features (async — loads settings, subscription status)
    initFeatures();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
