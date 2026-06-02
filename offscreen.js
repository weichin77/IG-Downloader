const objectUrls = new Map();
const MAX_SEGMENTS = 3000;

function sendProgress(jobId, status) {
  chrome.runtime.sendMessage({ type: 'stream-download-progress', jobId, status });
}

function sendError(jobId, error) {
  const message = error && error.message ? error.message : String(error || 'Unknown error.');
  chrome.runtime.sendMessage({ type: 'stream-download-error', jobId, error: message });
}

function resolveUrl(url, baseUrl) {
  return new URL(url, baseUrl).toString();
}

function filenameWithExtension(filename, extension) {
  const cleanExtension = extension || 'mp4';
  const base = String(filename || `stream-video-${Date.now()}.${cleanExtension}`)
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\.(m3u8|mpd|ts|mp4|m4s)$/i, '');
  return `${base || `stream-video-${Date.now()}`}.${cleanExtension}`;
}

async function fetchText(url) {
  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) {
    throw new Error(`Failed to fetch manifest (${response.status})`);
  }
  return response.text();
}

async function fetchBytes(part) {
  const headers = {};
  if (part.range) {
    headers.Range = `bytes=${part.range.start}-${part.range.end}`;
  }
  const response = await fetch(part.url, { credentials: 'include', headers });
  if (!response.ok && response.status !== 206) {
    throw new Error(`Failed to fetch segment (${response.status})`);
  }
  return response.arrayBuffer();
}

function parseAttributes(value) {
  const attrs = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
  let match;
  while ((match = re.exec(value || '')) !== null) {
    attrs[match[1].toUpperCase()] = String(match[2] || '').replace(/^"|"$/g, '');
  }
  return attrs;
}

function parseByteRange(value, previousEnd) {
  if (!value) return null;
  const [lengthText, offsetText] = String(value).split('@');
  const length = Number.parseInt(lengthText, 10);
  if (!Number.isFinite(length) || length <= 0) return null;
  const start = offsetText === undefined ? previousEnd + 1 : Number.parseInt(offsetText, 10);
  if (!Number.isFinite(start) || start < 0) return null;
  return { start, end: start + length - 1 };
}

async function loadHlsMediaPlaylist(manifestUrl, jobId, visited = new Set()) {
  if (visited.has(manifestUrl)) {
    throw new Error('HLS manifest loop detected.');
  }
  visited.add(manifestUrl);
  sendProgress(jobId, 'Fetching HLS manifest...');
  const text = await fetchText(manifestUrl);
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const variants = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue;
    const attrs = parseAttributes(line.slice(line.indexOf(':') + 1));
    const next = lines.slice(i + 1).find(candidate => candidate && !candidate.startsWith('#'));
    if (next) {
      variants.push({
        url: resolveUrl(next, manifestUrl),
        bandwidth: Number.parseInt(attrs.BANDWIDTH || '0', 10) || 0
      });
    }
  }
  if (variants.length) {
    variants.sort((a, b) => b.bandwidth - a.bandwidth);
    return loadHlsMediaPlaylist(variants[0].url, jobId, visited);
  }
  return { manifestUrl, text };
}

function parseHlsPlaylist(text, manifestUrl) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const parts = [];
  let pendingRange = null;
  let previousEnd = -1;
  let hasMap = false;
  let extension = 'mp4';
  let mimeType = 'video/mp4';

  for (const line of lines) {
    if (line.startsWith('#EXT-X-KEY')) {
      const attrs = parseAttributes(line.slice(line.indexOf(':') + 1));
      if (attrs.METHOD && attrs.METHOD.toUpperCase() !== 'NONE') {
        throw new Error('Encrypted HLS streams are not supported.');
      }
      continue;
    }
    if (line.startsWith('#EXT-X-MAP')) {
      const attrs = parseAttributes(line.slice(line.indexOf(':') + 1));
      if (!attrs.URI) throw new Error('HLS init map is missing a URI.');
      const range = parseByteRange(attrs.BYTERANGE, -1);
      if (range) previousEnd = range.end;
      parts.push({ url: resolveUrl(attrs.URI, manifestUrl), range });
      hasMap = true;
      extension = 'mp4';
      mimeType = 'video/mp4';
      continue;
    }
    if (line.startsWith('#EXT-X-BYTERANGE')) {
      pendingRange = parseByteRange(line.slice(line.indexOf(':') + 1), previousEnd);
      if (pendingRange) previousEnd = pendingRange.end;
      continue;
    }
    if (line.startsWith('#')) continue;
    const url = resolveUrl(line, manifestUrl);
    if (/\.ts(?:[?#]|$)/i.test(url) && !hasMap) {
      extension = 'ts';
      mimeType = 'video/mp2t';
    }
    parts.push({ url, range: pendingRange });
    pendingRange = null;
  }

  if (!parts.length) {
    throw new Error('No HLS segments found.');
  }
  if (parts.length > MAX_SEGMENTS) {
    throw new Error(`Refusing to fetch ${parts.length} segments.`);
  }
  return { parts, extension, mimeType };
}

function directChild(element, localName) {
  return Array.from(element.children || []).find(child => child.localName === localName) || null;
}

function directChildren(element, localName) {
  return Array.from(element.children || []).filter(child => child.localName === localName);
}

function nearestChild(element, localName) {
  let current = element;
  while (current) {
    const found = directChild(current, localName);
    if (found) return found;
    current = current.parentElement;
  }
  return null;
}

function inheritedAttr(element, localName, attrName) {
  let current = element;
  while (current) {
    const child = directChild(current, localName);
    if (child && child.hasAttribute(attrName)) return child.getAttribute(attrName);
    current = current.parentElement;
  }
  return null;
}

function parseIsoDuration(value) {
  const match = /^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/i.exec(value || '');
  if (!match) return 0;
  return (Number.parseFloat(match[1] || '0') * 3600) +
    (Number.parseFloat(match[2] || '0') * 60) +
    Number.parseFloat(match[3] || '0');
}

function replaceDashTemplate(template, representation, number, time) {
  const bandwidth = representation.getAttribute('bandwidth') || '';
  const id = representation.getAttribute('id') || '';
  return template
    .replace(/\$RepresentationID\$/g, id)
    .replace(/\$Bandwidth\$/g, bandwidth)
    .replace(/\$Time\$/g, String(time || 0))
    .replace(/\$Number(?:%0(\d+)d)?\$/g, (_, width) => {
      const text = String(number);
      return width ? text.padStart(Number.parseInt(width, 10), '0') : text;
    });
}

function dashBaseUrl(mpdUrl, representation) {
  const chain = [];
  let current = representation;
  while (current && current.nodeType === 1) {
    chain.unshift(current);
    current = current.parentElement;
  }
  return chain.reduce((base, node) => {
    const child = directChild(node, 'BaseURL');
    return child && child.textContent.trim() ? resolveUrl(child.textContent.trim(), base) : base;
  }, mpdUrl);
}

function buildDashTimeline(segmentTemplate, durationSeconds) {
  const timeline = directChild(segmentTemplate, 'SegmentTimeline');
  const timescale = Number.parseInt(segmentTemplate.getAttribute('timescale') || '1', 10) || 1;
  const duration = Number.parseInt(segmentTemplate.getAttribute('duration') || '0', 10) || 0;
  if (timeline) {
    const times = [];
    let currentTime = 0;
    for (const s of directChildren(timeline, 'S')) {
      const d = Number.parseInt(s.getAttribute('d') || '0', 10);
      if (!d) continue;
      const repeat = Number.parseInt(s.getAttribute('r') || '0', 10);
      if (s.hasAttribute('t')) currentTime = Number.parseInt(s.getAttribute('t'), 10);
      const count = repeat < 0 ? 1 : repeat + 1;
      for (let i = 0; i < count; i += 1) {
        times.push(currentTime);
        currentTime += d;
      }
    }
    return times;
  }
  if (!duration || !durationSeconds) return [];
  const count = Math.ceil((durationSeconds * timescale) / duration);
  return Array.from({ length: count }, (_, index) => index);
}

function parseDashManifest(text, manifestUrl) {
  const documentXml = new DOMParser().parseFromString(text, 'application/xml');
  if (documentXml.querySelector('parsererror')) {
    throw new Error('Invalid DASH manifest.');
  }
  if (documentXml.querySelector('ContentProtection')) {
    throw new Error('Protected DASH streams are not supported.');
  }

  const mpd = documentXml.documentElement;
  const durationSeconds = parseIsoDuration(mpd.getAttribute('mediaPresentationDuration') || '');
  const representations = Array.from(documentXml.querySelectorAll('Representation'))
    .filter(rep => {
      const set = rep.parentElement;
      const mime = rep.getAttribute('mimeType') || (set && set.getAttribute('mimeType')) || '';
      const contentType = (set && set.getAttribute('contentType')) || '';
      return /video/i.test(mime) || /video/i.test(contentType);
    })
    .sort((a, b) => (Number.parseInt(b.getAttribute('bandwidth') || '0', 10) || 0) -
      (Number.parseInt(a.getAttribute('bandwidth') || '0', 10) || 0));

  for (const rep of representations) {
    const base = dashBaseUrl(manifestUrl, rep);
    const segmentList = nearestChild(rep, 'SegmentList');
    if (segmentList) {
      const parts = [];
      const initialization = directChild(segmentList, 'Initialization');
      if (initialization && initialization.getAttribute('sourceURL')) {
        parts.push({ url: resolveUrl(initialization.getAttribute('sourceURL'), base) });
      }
      for (const segment of directChildren(segmentList, 'SegmentURL')) {
        const media = segment.getAttribute('media');
        if (media) parts.push({ url: resolveUrl(media, base) });
      }
      if (parts.length) return { parts, extension: 'mp4', mimeType: 'video/mp4' };
    }

    const segmentTemplate = nearestChild(rep, 'SegmentTemplate');
    if (segmentTemplate && segmentTemplate.getAttribute('media')) {
      const parts = [];
      const init = segmentTemplate.getAttribute('initialization');
      if (init) {
        parts.push({ url: resolveUrl(replaceDashTemplate(init, rep, 0, 0), base) });
      }
      const startNumber = Number.parseInt(segmentTemplate.getAttribute('startNumber') || '1', 10) || 1;
      const times = buildDashTimeline(segmentTemplate, durationSeconds);
      if (!times.length) continue;
      const mediaTemplate = segmentTemplate.getAttribute('media');
      times.forEach((time, index) => {
        parts.push({
          url: resolveUrl(replaceDashTemplate(mediaTemplate, rep, startNumber + index, time), base)
        });
      });
      if (parts.length > 1) return { parts, extension: 'mp4', mimeType: 'video/mp4' };
    }
  }

  throw new Error('Unsupported DASH manifest shape.');
}

async function fetchAllParts(parts, mimeType, jobId) {
  const buffers = [];
  for (let i = 0; i < parts.length; i += 1) {
    if (i === 0 || (i + 1) % 10 === 0 || i === parts.length - 1) {
      sendProgress(jobId, `Fetching segment ${i + 1}/${parts.length}...`);
    }
    buffers.push(await fetchBytes(parts[i]));
  }
  sendProgress(jobId, 'Assembling video file...');
  return new Blob(buffers, { type: mimeType });
}

async function assembleHls(stream, filename, jobId) {
  const loaded = await loadHlsMediaPlaylist(stream.manifestUrl, jobId);
  const parsed = parseHlsPlaylist(loaded.text, loaded.manifestUrl);
  const blob = await fetchAllParts(parsed.parts, parsed.mimeType, jobId);
  return {
    blob,
    filename: filenameWithExtension(filename, parsed.extension)
  };
}

async function assembleDash(stream, filename, jobId) {
  sendProgress(jobId, 'Fetching DASH manifest...');
  const text = await fetchText(stream.manifestUrl);
  const parsed = parseDashManifest(text, stream.manifestUrl);
  if (parsed.parts.length > MAX_SEGMENTS) {
    throw new Error(`Refusing to fetch ${parsed.parts.length} segments.`);
  }
  const blob = await fetchAllParts(parsed.parts, parsed.mimeType, jobId);
  return {
    blob,
    filename: filenameWithExtension(filename, parsed.extension)
  };
}

async function assembleStream(stream, filename, jobId) {
  if (!stream || !stream.manifestUrl) {
    throw new Error('Missing stream manifest URL.');
  }
  if (stream.type === 'hls') {
    return assembleHls(stream, filename, jobId);
  }
  if (stream.type === 'dash') {
    return assembleDash(stream, filename, jobId);
  }
  throw new Error(`Unsupported stream type: ${stream.type || 'unknown'}`);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === 'assemble-stream') {
    assembleStream(message.stream, message.filename, message.jobId)
      .then(({ blob, filename }) => {
        const objectUrl = URL.createObjectURL(blob);
        objectUrls.set(message.jobId, objectUrl);
        chrome.runtime.sendMessage({
          type: 'stream-download-ready',
          jobId: message.jobId,
          objectUrl,
          filename
        });
      })
      .catch(error => sendError(message.jobId, error));
    sendResponse({ ok: true });
    return true;
  }

  if (message && message.type === 'stream-download-cleanup') {
    const objectUrl = objectUrls.get(message.jobId) || message.objectUrl;
    if (objectUrl) {
      setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
    }
    objectUrls.delete(message.jobId);
    sendResponse({ ok: true });
    return false;
  }
});
