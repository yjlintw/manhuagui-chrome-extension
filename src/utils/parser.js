/**
 * parser.js — HTML parsing utilities for manhuagui pages
 *
 * Used by the background service worker to parse fetched HTML
 * for update checking. Content scripts use DOM directly instead.
 */

const MHGParser = {

  /**
   * Parse a comic detail page HTML string.
   * @param {string} html — raw HTML from fetching /comic/XXXXX/
   * @returns {{ title, coverUrl, author, status, latestChapter, totalChapters }}
   */
  parseComicDetail(html) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    const title = doc.querySelector('.book-title h1, h1')?.textContent?.trim() || '';
    const coverImg = doc.querySelector('.book-detail img, .book-cover img, .hcover img');
    const coverUrl = coverImg?.getAttribute('src') || '';
    const authorEl = doc.querySelector('a[href*="/author/"]');
    const author = authorEl?.textContent?.trim() || '';

    // Status: look for 連載中 or 已完結
    const statusText = doc.body?.textContent || '';
    let status = 'ongoing';
    if (statusText.includes('已完結') || statusText.includes('完结')) {
      status = 'completed';
    }

    // Chapter list from __VIEWSTATE (LZString compressed)
    let chapters = [];
    const viewStateEl = doc.querySelector('#__VIEWSTATE');
    if (viewStateEl && viewStateEl.value && typeof LZString !== 'undefined') {
      try {
        const decompressed = LZString.decompressFromBase64(viewStateEl.value);
        if (decompressed) {
          chapters = MHGParser.parseChapterListHtml(decompressed);
        }
      } catch (e) {
        console.warn('[MHG Parser] Failed to decompress __VIEWSTATE:', e);
      }
    }

    // Fallback: try parsing visible chapter links
    if (chapters.length === 0) {
      const chapterLinks = doc.querySelectorAll('.chapter-list a[href*="/comic/"], .chapter a[href*="/comic/"]');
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

    const latestChapter = chapters.length > 0 ? chapters[0] : null;

    return {
      title,
      coverUrl,
      author,
      status,
      latestChapter,
      totalChapters: chapters.length,
      chapters
    };
  },

  /**
   * Parse decompressed chapter list HTML fragment.
   * @param {string} html — decompressed from __VIEWSTATE
   * @returns {Array<{ id, title, url }>}
   */
  parseChapterListHtml(html) {
    const chapters = [];
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div>${html}</div>`, 'text/html');
    const links = doc.querySelectorAll('a[href*="/comic/"]');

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

    return chapters;
  },

  /**
   * Extract the latest chapter from a parsed chapter list.
   * Chapters are assumed to be in reverse order (newest first) on mobile.
   * @param {Array} chapters
   * @returns {{ id, title, url } | null}
   */
  getLatestChapter(chapters) {
    return chapters.length > 0 ? chapters[0] : null;
  }
};

// Make available in different contexts
if (typeof globalThis !== 'undefined') {
  globalThis.MHGParser = MHGParser;
}
