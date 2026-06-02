// Background service worker for handling downloads
const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
const streamJobs = new Map();
let creatingOffscreenDocument = null;

function sanitizeDownloadFilename(filename) {
  const fallback = `instagram-media-${Date.now()}`;
  return String(filename || fallback)
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/^\.+/, '_')
    .slice(0, 180) || fallback;
}

function streamJobId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `stream-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isAllowedDownloadUrl(url) {
  return /^https?:\/\//i.test(url) || /^data:image\//i.test(url);
}

function isProbablyPartialVideoUrl(url) {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  try {
    const u = new URL(url);
    const params = u.searchParams;
    return params.has('bytestart') ||
      params.has('byteend') ||
      params.has('range') ||
      /\/bytestart[./_-]/i.test(u.pathname) ||
      /\/byteend[./_-]/i.test(u.pathname);
  } catch {
    return /(?:^|[?&])(?:bytestart|byteend|range)=/i.test(url);
  }
}

async function hasOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  if (chrome.runtime && typeof chrome.runtime.getContexts === 'function') {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl]
    });
    return contexts.length > 0;
  }
  if (!globalThis.clients || typeof clients.matchAll !== 'function') {
    return false;
  }
  const matchedClients = await clients.matchAll();
  return matchedClients.some(client => client.url === offscreenUrl);
}

async function ensureOffscreenDocument() {
  if (!chrome.offscreen || typeof chrome.offscreen.createDocument !== 'function') {
    throw new Error('Offscreen documents are not available in this Chrome version.');
  }
  if (await hasOffscreenDocument()) return;
  if (creatingOffscreenDocument) {
    await creatingOffscreenDocument;
    return;
  }
  creatingOffscreenDocument = chrome.offscreen.createDocument({
    url: OFFSCREEN_DOCUMENT_PATH,
    reasons: ['BLOBS'],
    justification: 'Assemble media stream segments into a downloadable video file.'
  });
  try {
    await creatingOffscreenDocument;
  } finally {
    creatingOffscreenDocument = null;
  }
}

function relayStreamStatus(jobId, status) {
  const job = streamJobs.get(jobId);
  if (!job || !job.tabId) return;
  chrome.tabs.sendMessage(job.tabId, {
    type: 'stream-download-progress',
    jobId,
    status
  }, () => {
    chrome.runtime.lastError;
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === 'stream-download-progress' && message.jobId) {
    relayStreamStatus(message.jobId, message.status || 'Assembling stream...');
    return false;
  }

  if (message && message.type === 'stream-download-error' && message.jobId) {
    relayStreamStatus(message.jobId, `Stream download failed: ${message.error || 'Unknown error.'}`);
    streamJobs.delete(message.jobId);
    return false;
  }

  if (message && message.type === 'stream-download-ready' && message.jobId && message.objectUrl) {
    const jobId = message.jobId;
    const filename = sanitizeDownloadFilename(message.filename || `instagram-video-${Date.now()}.mp4`);
    chrome.downloads.download({
      url: message.objectUrl,
      filename,
      saveAs: false
    }, (downloadId) => {
      const err = chrome.runtime.lastError;
      if (err) {
        relayStreamStatus(jobId, `Stream download failed: ${err.message}`);
      } else {
        relayStreamStatus(jobId, `Downloading: ${filename}`);
      }
      chrome.runtime.sendMessage({
        type: 'stream-download-cleanup',
        jobId,
        objectUrl: message.objectUrl
      });
      streamJobs.delete(jobId);
    });
    return false;
  }

  if (message && message.type === 'download-stream' && message.stream) {
    const jobId = streamJobId();
    streamJobs.set(jobId, {
      tabId: sender && sender.tab && sender.tab.id
    });
    ensureOffscreenDocument()
      .then(() => {
        relayStreamStatus(jobId, 'Preparing stream download...');
        chrome.runtime.sendMessage({
          type: 'assemble-stream',
          jobId,
          stream: message.stream,
          filename: sanitizeDownloadFilename(message.filename)
        }, () => {
          const err = chrome.runtime.lastError;
          if (err) {
            relayStreamStatus(jobId, `Stream download failed: ${err.message}`);
            streamJobs.delete(jobId);
          }
        });
        sendResponse({ ok: true, jobId });
      })
      .catch((err) => {
        streamJobs.delete(jobId);
        sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
      });
    return true;
  }

  // Handle download requests
  if (message && message.type === 'download' && message.url) {
    if (!isAllowedDownloadUrl(message.url)) {
      sendResponse({ ok: false, error: 'Unsupported download URL.' });
      return false;
    }
    if (message.mediaType === 'video' && isProbablyPartialVideoUrl(message.url)) {
      sendResponse({ ok: false, error: 'This video URL is only a partial stream segment.' });
      return false;
    }

    const base = sanitizeDownloadFilename(message.filename);
    try {
      // Start downloading directly to the default download folder
      chrome.downloads.download({
        url: message.url,
        filename: base,
        saveAs: false  // Skip the save dialog
      }, (downloadId) => {
        if (chrome.runtime.lastError) {
          console.error('Download error:', chrome.runtime.lastError.message);
          sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          sendResponse({ ok: true, downloadId, filename: base });
        }
      });
    } catch (e) {
      console.error('Unexpected download error:', e);
      sendResponse({ ok: false, error: String(e) });
    }
    return true;
  }
});

// Clicking the toolbar icon: toggle sidebar on the active Instagram tab
chrome.action.onClicked.addListener(async (tab) => {
  try {
    if (!tab || !tab.id) return;
    const url = tab.url || '';
    const isIg = /https?:\/\/(www\.)?instagram\.com\//.test(url) || /https?:\/\/m\.instagram\.com\//.test(url);
    if (!isIg) {
      // If not on Instagram, open it in a new tab
      await chrome.tabs.create({ url: 'https://www.instagram.com/' });
      return;
    }
    // Send a toggle request to the content script
    chrome.tabs.sendMessage(tab.id, { type: 'igdl-toggle' }, (resp) => {
      // Ignore errors if content script not ready yet
      const err = chrome.runtime.lastError;
      if (err) {
        // No-op: content script may not be injected yet; user can refresh the page
        console.debug('IGDL toggle message error (likely not injected yet):', err.message);
      }
    });
  } catch (e) {
    console.error('IGDL action click failed:', e);
  }
});
