/**
 * injected.js — Runs in the PAGE context (not content script isolated world)
 * Extracts reader data from various sources and posts it to the content script.
 *
 * Data sources (tried in order):
 *   1. SMH.imgData — may be an object (after init) or function
 *   2. SinMH.imgData — alternate global
 *   3. cInfo — minimal global with bid/cid/len/prevId/nextId (desktop)
 *   4. SMH internal state — try reading after reader init
 */
(function () {
  'use strict';

  let sent = false;

  function sendData(data) {
    if (sent) return;
    if (!data || !data.bid) return;

    sent = true;
    window.postMessage({
      type: 'MHG_READER_DATA',
      payload: {
        bid: data.bid,
        bname: data.bname || null,
        cid: data.cid,
        cname: data.cname || null,
        files: data.files || null,
        path: data.path || null,
        len: data.len,
        nextId: data.nextId,
        prevId: data.prevId,
        sl: data.sl || null,
        finished: data.finished || null
      }
    }, '*');
  }

  function extractAndSend() {
    // 1. Try SMH.imgData as object (some versions store it directly)
    if (typeof SMH !== 'undefined') {
      if (SMH.imgData && typeof SMH.imgData === 'object') {
        sendData(SMH.imgData);
        return;
      }
      // Also check if SMH has a stored data reference
      if (SMH.data && typeof SMH.data === 'object' && SMH.data.bid) {
        sendData(SMH.data);
        return;
      }
    }

    // 2. Try SinMH.imgData
    if (typeof SinMH !== 'undefined') {
      if (SinMH.imgData && typeof SinMH.imgData === 'object') {
        sendData(SinMH.imgData);
        return;
      }
    }

    // 3. Try cInfo global (desktop — has bid/cid/len/prevId/nextId)
    if (typeof cInfo !== 'undefined' && cInfo && cInfo.bid) {
      sendData(cInfo);
      return;
    }

    // 4. Try window.__reader_data or similar injection points
    if (window.__mhg_reader_data) {
      sendData(window.__mhg_reader_data);
      return;
    }
  }

  // --- Monkey-patch approach: intercept SMH.imgData / SMH.reader calls ---
  // If SMH exists and imgData/reader are functions, wrap them to capture data
  function tryMonkeyPatch() {
    if (typeof SMH === 'undefined') return;

    // Patch SMH.imgData (desktop)
    if (typeof SMH.imgData === 'function' && !SMH.__mhg_patched_imgData) {
      const orig = SMH.imgData;
      SMH.__mhg_patched_imgData = true;
      SMH.imgData = function () {
        const result = orig.apply(this, arguments);
        // After imgData is called, cInfo should now be set
        setTimeout(() => {
          if (typeof cInfo !== 'undefined' && cInfo && cInfo.bid) {
            sendData(cInfo);
          }
        }, 50);
        return result;
      };
    }

    // Patch SMH.reader (mobile)
    if (typeof SMH.reader === 'function' && !SMH.__mhg_patched_reader) {
      const orig = SMH.reader;
      SMH.__mhg_patched_reader = true;
      SMH.reader = function () {
        const result = orig.apply(this, arguments);
        // After reader is called, try to extract data
        setTimeout(() => {
          if (typeof cInfo !== 'undefined' && cInfo && cInfo.bid) {
            sendData(cInfo);
          }
          // Also try SinMH after init
          if (typeof SinMH !== 'undefined' && SinMH.imgData && typeof SinMH.imgData === 'object') {
            sendData(SinMH.imgData);
          }
        }, 50);
        return result;
      };
    }
  }

  // Try monkey-patching immediately (before page scripts call SMH methods)
  try { tryMonkeyPatch(); } catch (e) { /* ignore */ }

  // Also try extracting immediately
  try { extractAndSend(); } catch (e) { /* ignore */ }

  // Retry periodically
  let attempts = 0;
  const maxAttempts = 30;
  const interval = setInterval(() => {
    attempts++;
    try {
      extractAndSend();
    } catch (e) { /* ignore */ }
    if (sent || attempts >= maxAttempts) clearInterval(interval);
  }, 200);
  // --- Listen for commands from content script ---
  // The content script can't inject inline scripts due to CSP,
  // so it sends postMessage commands to this page-context script.
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;

    if (event.data?.type === 'MHG_JUMP_TO_PAGE') {
      const page = event.data.page;
      try {
        if (typeof SMH !== 'undefined') {
          // Desktop: SMH.utils.goPage(N)
          if (SMH.utils && typeof SMH.utils.goPage === 'function') {
            SMH.utils.goPage(page);
            return;
          }
          // Mobile: SMH.selectBookPage(N)
          if (typeof SMH.selectBookPage === 'function') {
            SMH.selectBookPage(page);
            return;
          }
        }
      } catch (e) {
        console.warn('[MHG injected] page jump failed:', e);
      }
    }
  });
})();
