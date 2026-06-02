(function() {
  const STATE = {
    sidebar: null,
    list: null,
    status: null,
    found: new Map(), // url -> {type, url, filename}
    scanning: false,
    scanQueued: false,
    lastUrl: location.href,
    lastStatusText: 'Ready',
  };

  function log(...args) {
    console.log('[IGDL]', ...args);
  }

  function filenameFromUrl(url) {
    try {
      const u = new URL(url);
      const segs = u.pathname.split('/').filter(Boolean);
      const last = segs[segs.length - 1] || 'image.jpg';
      return decodeURIComponent(last);
    } catch {
      // Fallback to a basic extraction
      const noQuery = url.split('?')[0].split('#')[0];
      const parts = noQuery.split('/');
      return decodeURIComponent(parts[parts.length - 1] || 'image.jpg');
    }
  }

  function filenameForDownload(media) {
    const fallback = media && media.type === 'video' ? `instagram-video-${Date.now()}.mp4` : `instagram-media-${Date.now()}.jpg`;
    if (hasStreamDownload(media)) {
      return streamFilenameForDownload(media);
    }
    if (media && media.filename) {
      return media.filename.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 180) || fallback;
    }
    const rawName = media && media.url ? filenameFromUrl(media.url) : fallback;
    const name = rawName.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 180) || fallback;
    if (media && media.type === 'video' && !/\.mp4$/i.test(name)) {
      return `${name.replace(/\.[a-z0-9]+$/i, '') || 'instagram-video'}.mp4`;
    }
    return name || fallback;
  }

  // Removed custom renaming functions — list shows Instagram's original filenames.

  function absoluteUrl(url) {
    try {
      return new URL(url, location.origin).toString();
    } catch {
      return url;
    }
  }

  function stripQueryHash(url) {
    try {
      const u = new URL(url);
      u.search = '';
      u.hash = '';
      return u.toString();
    } catch {
      return url.split('?')[0].split('#')[0];
    }
  }

  function normalizeUrlForMatch(url) {
    const abs = absoluteUrl(url || '');
    const clean = stripQueryHash(abs).toLowerCase();
    // Remove common IG size segments
    return clean.replace(/\/s(150|240|320|480|640|750)x\1\//g, '/');
  }

  function isLikelyIgImageUrl(url) {
    if (!url || !/^https?:\/\//i.test(url)) return false;
    try {
      const u = new URL(url);
      const text = `${u.hostname}${u.pathname}${u.search}`.toLowerCase();
      return /\.(?:jpe?g|png|webp)(?:[?#]|$)/i.test(`${u.pathname}${u.search}`) ||
        /(cdninstagram|fbcdn|instagram\.f|scontent)/i.test(text);
    } catch {
      return /\.(?:jpe?g|png|webp)(?:[?#]|$)/i.test(url);
    }
  }

  function igMediaIdentityForMatch(url) {
    try {
      const u = new URL(absoluteUrl(url || ''));
      const host = u.hostname.toLowerCase();
      if (!/(cdninstagram|fbcdn|instagram\.f|scontent)/i.test(host)) return '';
      const path = decodeURIComponent(u.pathname)
        .toLowerCase()
        .replace(/\/s\d+x\d+\//g, '/');
      const segments = path.split('/').filter(Boolean);
      const mediaSegment = segments.find(seg => /\.(?:jpe?g|png|webp|mp4)$/i.test(seg)) ||
        segments[segments.length - 1] ||
        '';
      return mediaSegment
        .replace(/\.(?:jpe?g|png|webp|mp4)$/i, '')
        .replace(/[^a-z0-9._-]/g, '');
    } catch {
      return '';
    }
  }

  function urlsMatchForFocus(a, b) {
    const aIdentity = igMediaIdentityForMatch(a);
    const bIdentity = igMediaIdentityForMatch(b);
    if (aIdentity && bIdentity && aIdentity === bIdentity) return true;

    const aNorm = normalizeUrlForMatch(a);
    const bNorm = normalizeUrlForMatch(b);
    if (aNorm && bNorm && aNorm === bNorm) return true;

    const aFile = filenameFromUrl(a || '').toLowerCase();
    const bFile = filenameFromUrl(b || '').toLowerCase();
    return Boolean(aFile && bFile && (aFile === bFile || aNorm.endsWith(bFile) || bNorm.endsWith(aFile)));
  }

  function isBlobUrl(url) {
    return /^blob:/i.test(url || '');
  }

  function isProbablyPartialVideoUrl(url) {
    if (!url || !/^https?:\/\//i.test(url)) return false;
    try {
      const u = new URL(url);
      const params = u.searchParams;
      return params.has('bytestart') ||
        params.has('byteend') ||
        params.has('range') ||
        /(?:^|[?&])bytestart=/i.test(url) ||
        /(?:^|[?&])byteend=/i.test(url) ||
        /\/bytestart[./_-]/i.test(u.pathname) ||
        /\/byteend[./_-]/i.test(u.pathname);
    } catch {
      return /(?:^|[?&])(?:bytestart|byteend|range)=/i.test(url);
    }
  }

  function isDirectDownloadableVideoUrl(url) {
    if (!/^https?:\/\//i.test(url || '')) return false;
    if (isProbablyPartialVideoUrl(url)) return false;
    return /\.mp4(?:[?#]|$)/i.test(url) || /\/mp4(?:[/?#]|$)/i.test(url);
  }

  function isHlsManifestUrl(url) {
    return /\.m3u8(?:[?#]|$)/i.test(url || '');
  }

  function isDashManifestUrl(url) {
    return /\.mpd(?:[?#]|$)/i.test(url || '');
  }

  function streamTypeFromUrl(url) {
    if (isHlsManifestUrl(url)) return 'hls';
    if (isDashManifestUrl(url)) return 'dash';
    return null;
  }

  function hasStreamDownload(media) {
    return Boolean(media && media.type === 'video' && media.stream && media.stream.manifestUrl);
  }

  function streamFilenameForDownload(media) {
    const stream = media && media.stream;
    const manifestUrl = stream && stream.manifestUrl ? stream.manifestUrl : media && media.url;
    const rawName = manifestUrl ? filenameFromUrl(manifestUrl) : `instagram-video-${Date.now()}`;
    const baseName = rawName
      .replace(/\.(?:m3u8|mpd|mp4|ts|m4s)$/i, '')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .slice(0, 160) || `instagram-video-${Date.now()}`;
    return `${baseName}.mp4`;
  }

  function addStreamCandidate(results, rawUrl, sourceElement) {
    if (!rawUrl) return false;
    const url = absoluteUrl(decodeJsonUrl(String(rawUrl).replace(/\\\\/g, '\\')));
    const streamType = streamTypeFromUrl(url);
    if (!streamType) return false;
    results.push({
      type: 'video',
      url,
      sourceElement,
      filename: streamFilenameForDownload({ type: 'video', url, stream: { type: streamType, manifestUrl: url } }),
      stream: {
        type: streamType,
        manifestUrl: url
      }
    });
    return true;
  }

  function canDownloadMedia(media) {
    if (!media || !media.url) return false;
    if (media.type === 'image') return /^(https?:|data:image\/)/i.test(media.url);
    if (hasStreamDownload(media)) return true;
    if (media.type === 'video') return isDirectDownloadableVideoUrl(media.url);
    return false;
  }

  function collectFromPerformance() {
    const results = [];
    try {
      const entries = performance.getEntriesByType('resource') || [];
      for (const e of entries) {
        const name = e.name || '';
        if (!name) continue;
        if (!/^https?:\/\//i.test(name)) continue;
        if (addStreamCandidate(results, name)) {
          continue;
        }
        // Look for typical video resources
        if ((name.includes('.mp4') || name.includes('/mp4/') || name.includes('video_url')) && isDirectDownloadableVideoUrl(name)) {
          results.push({ type: 'video', url: name });
          continue;
        }
        // Also include common image resources (useful on profile grids)
        if (/\.(?:jpe?g|png|webp)(?:\?|#|$)/i.test(name)) {
          results.push({ type: 'image', url: name });
        }
      }
    } catch (err) {
      // ignore
    }
    return results;
  }

  function debounce(fn, delay = 500) {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), delay);
    };
  }

  function isProfilePage() {
    try {
      const segs = location.pathname.split('/').filter(Boolean);
      // e.g., /username/ is profile; exclude known non-profile roots
      if (segs.length === 1) {
        const s0 = segs[0].toLowerCase();
        return !['p', 'reel', 'reels', 'explore', 'direct', 'accounts', 'stories'].includes(s0);
      }
    } catch {}
    return false;
  }

  function ensureSidebar() {
    if (STATE.sidebar) return STATE.sidebar;

    const container = document.createElement('div');
    container.id = 'igdl-sidebar';
    // Create the header with icon
    const header = document.createElement('div');
    header.className = 'igdl-header';
    
    const title = document.createElement('div');
    title.className = 'igdl-title';
    
    const icon = document.createElement('img');
    icon.className = 'igdl-title-icon';
    // Use the 128px icon for better quality when scaled down
    icon.src = chrome.runtime.getURL('icons/icon128.png');
    icon.alt = '';
    icon.style.width = '48px';
    icon.style.height = '48px';
    icon.style.objectFit = 'contain';
    
    const titleText = document.createTextNode('IG Downloader');
    
    title.appendChild(icon);
    title.appendChild(titleText);
    
    const actions = document.createElement('div');
    actions.className = 'igdl-actions';
    
    const collapseBtn = document.createElement('button');
    collapseBtn.id = 'igdl-collapse';
    collapseBtn.className = 'igdl-btn';
    collapseBtn.textContent = '⟨';
    
    actions.appendChild(collapseBtn);
    header.appendChild(title);
    header.appendChild(actions);
    
    container.appendChild(header);

    const status = document.createElement('div');
    status.className = 'igdl-status';
    status.id = 'igdl-status';
    status.textContent = 'Ready';

    const list = document.createElement('div');
    list.className = 'igdl-list';
    list.id = 'igdl-list';

    const footer = document.createElement('div');
    footer.className = 'igdl-footer';
    const footerText = document.createElement('span');
    footerText.textContent = 'Tip: Open a post/reel. Detected media will appear here.';
    footer.appendChild(footerText);

    container.appendChild(status);
    container.appendChild(list);
    container.appendChild(footer);
    document.documentElement.appendChild(container);

    container.querySelector('#igdl-collapse').addEventListener('click', () => {
      container.classList.toggle('collapsed');
    });
    
    // Note: Rescan and Folder UI removed per user request.

    STATE.sidebar = container;
    STATE.list = container.querySelector('#igdl-list');
    STATE.status = container.querySelector('#igdl-status');
    return container;
  }

  function toggleSidebar() {
    const el = ensureSidebar();
    el.classList.toggle('igdl-hidden');
  }

  function setStatus(text) {
    ensureSidebar();
    STATE.lastStatusText = text || '';
    STATE.status.textContent = STATE.lastStatusText;
  }

  function setList(items) {
    ensureSidebar();
    STATE.list.innerHTML = '';
    const mediaItems = Array.isArray(items) ? items.filter(it => it && it.url) : [];
    // Sort by URL for consistent ordering
    mediaItems.sort((a, b) => (a.url || '').localeCompare(b.url || ''));
    if (!mediaItems || mediaItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'igdl-empty';
      empty.textContent = 'No media detected.';
      STATE.list.appendChild(empty);
      return;
    }

    for (const m of mediaItems) {
      const row = document.createElement('div');
      row.className = 'igdl-item';
      const isVideo = m.type === 'video';
      const isStreamVideo = hasStreamDownload(m);
      const previewWrap = document.createElement('div');
      previewWrap.className = 'igdl-preview';

      const usesStillPreview = isVideo && m.sourceElement && !isDirectDownloadableVideoUrl(m.url);
      const isStillPreviewVideo = usesStillPreview && !isStreamVideo;
      const mediaEl = usesStillPreview
        ? document.createElement('img')
        : isVideo ? document.createElement('video') : document.createElement('img');
      mediaEl.className = 'igdl-media';
      mediaEl.width = 360;
      mediaEl.height = 360;
      if (usesStillPreview) {
        mediaEl.alt = 'video preview';
        mediaEl.title = 'Still preview from the Instagram video player';
      } else if (isVideo) {
        mediaEl.src = m.url;
        mediaEl.controls = true;
        mediaEl.muted = true;
        mediaEl.loop = true;
        mediaEl.playsInline = true;
        mediaEl.preload = 'metadata';
      } else {
        mediaEl.src = m.url;
        mediaEl.alt = 'preview';
      }
      previewWrap.appendChild(mediaEl);

      const infoRow = document.createElement('div');
      infoRow.className = 'igdl-row';

      const meta = document.createElement('div');
      meta.className = 'igdl-meta';

      const urlText = document.createElement('div');
      urlText.className = 'igdl-url';
      urlText.title = m.url;
      urlText.textContent = `${isStreamVideo ? 'Stream video' : isVideo ? 'Video' : 'Photo'}: ${truncate(m.url, 40)}`;
      meta.appendChild(urlText);

      const controls = document.createElement('div');
      controls.className = 'igdl-controls';

      const downloadBtn = document.createElement('button');
      downloadBtn.className = 'igdl-btn igdl-download';
      const downloadable = canDownloadMedia(m);
      downloadBtn.textContent = !downloadable ? 'Unavailable' : isStreamVideo ? 'Download video' : 'Download';
      downloadBtn.disabled = !downloadable;
      if (isStillPreviewVideo) {
        downloadBtn.title = 'Waiting for still preview capture.';
      } else if (isStreamVideo) {
        downloadBtn.title = 'Download the reconstructed video stream.';
      } else if (!downloadable) {
        downloadBtn.title = 'This video URL is not a complete downloadable MP4.';
      }
      controls.appendChild(downloadBtn);

      infoRow.appendChild(meta);
      infoRow.appendChild(controls);
      row.appendChild(previewWrap);
      row.appendChild(infoRow);
      // Tag the row with the full source URL for robust matching later
      row.dataset.url = m.url;
      const appendRow = () => {
        const dlBtn = row.querySelector('.igdl-download');
        if (dlBtn && !dlBtn.disabled) {
          dlBtn.addEventListener('click', () => doDownload(m));
        }
        const mediaEl = row.querySelector('.igdl-media');
        if (usesStillPreview && mediaEl && mediaEl.tagName === 'IMG') {
          const enablePreviewDownload = (previewUrl) => {
            m.previewUrl = previewUrl;
            mediaEl.src = previewUrl;
            if (isStillPreviewVideo) {
              dlBtn.disabled = false;
              dlBtn.textContent = 'Download';
              dlBtn.title = 'Download still preview picture.';
              dlBtn.addEventListener('click', () => doDownload({
                type: 'image',
                url: previewUrl,
                filename: `instagram-video-preview-${Date.now()}.jpg`
              }));
            }
          };
          if (m.previewUrl) {
            mediaEl.src = m.previewUrl;
            enablePreviewDownload(m.previewUrl);
          } else {
            captureVideoPreview(mediaEl, m.sourceElement, enablePreviewDownload);
          }
        }
        if (mediaEl && mediaEl.tagName === 'VIDEO') {
          // Try to autoplay silently; if blocked, it's still a visual poster frame
          mediaEl.addEventListener('canplay', () => {
            mediaEl.play().catch(() => {});
          }, { once: true });
        }
        // Preview click behavior reverted to no-op
        STATE.list.appendChild(row);
      };

      if (!isVideo) {
        // Filter out those < 360x360. If size unknown, probe before append.
        const knownW = m.width || 0;
        const knownH = m.height || 0;
        if (knownW && knownH) {
          if (knownW >= 360 && knownH >= 360) appendRow();
          // else: skip rendering
        } else {
          const testImg = new Image();
          testImg.crossOrigin = 'anonymous'; // not required for natural sizes but harmless
          testImg.onload = () => {
            if (testImg.naturalWidth >= 360 && testImg.naturalHeight >= 360) {
              appendRow();
            }
          };
          testImg.onerror = () => { /* skip on error */ };
          testImg.src = m.url;
        }
      } else {
        appendRow();
      }
    }
  }

  function truncate(s, n) {
    if (!s) return '';
    return s.length > n ? s.slice(0, n - 3) + '...' : s;
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  }

  function mediaInfoFromElement(element) {
    if (!element) return null;
    const media = element.tagName === 'IMG' || element.tagName === 'VIDEO'
      ? element
      : element.querySelector('img, video');
    if (!media) return null;
    if (media.closest('[aria-hidden="true"], [hidden]')) return null;

    if (media.tagName === 'IMG') {
      const url = absoluteUrl(pickLargestFromSrcSet(media) || media.currentSrc || media.src || '');
      if (!isLikelyIgImageUrl(url)) return null;
      if (media.naturalWidth > 0 && media.naturalWidth < 50) return null;
      return { element: media, url, isVideo: false };
    }

    if (media.tagName === 'VIDEO') {
      const source = media.src || media.currentSrc || media.querySelector('source')?.src || '';
      if (!source) return null;
      return { element: media, url: absoluteUrl(source), isVideo: true };
    }

    return null;
  }

  function captureVideoPreview(img, sourceVideo, onCapture) {
    if (!img || !sourceVideo) return;
    const canvas = document.createElement('canvas');
    canvas.width = 360;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let attempts = 0;
    const capture = () => {
      attempts += 1;
      if (!img.isConnected) {
        if (attempts < 60) requestAnimationFrame(capture);
        return;
      }
      if (!sourceVideo.isConnected) return;
      const sourceW = sourceVideo.videoWidth || sourceVideo.clientWidth || 0;
      const sourceH = sourceVideo.videoHeight || sourceVideo.clientHeight || 0;
      if (sourceW > 0 && sourceH > 0) {
        try {
          const scale = Math.max(canvas.width / sourceW, canvas.height / sourceH);
          const w = sourceW * scale;
          const h = sourceH * scale;
          const x = (canvas.width - w) / 2;
          const y = (canvas.height - h) / 2;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(sourceVideo, x, y, w, h);
          const previewUrl = canvas.toDataURL('image/jpeg', 0.82);
          img.src = previewUrl;
          if (onCapture) onCapture(previewUrl);
          return;
        } catch {
          // Some protected or cross-origin streams cannot be drawn to canvas.
        }
      }

      if (attempts < 60) {
        requestAnimationFrame(capture);
      } else if (sourceVideo.poster) {
        img.src = sourceVideo.poster;
        if (onCapture) onCapture(sourceVideo.poster);
      }
    };

    capture();
  }

  // Removed legacy safeFilenameFromUrl and unused helpers

  function collectFromMeta() {
    const results = [];
    const ogVideo = document.querySelector('meta[property="og:video"], meta[property="og:video:secure_url"], meta[property="og:video:url"]');
    const twitterStream = document.querySelector('meta[name="twitter:player:stream"], meta[property="twitter:player:stream"]');
    const ogImage = document.querySelector('meta[property="og:image"]');

    if (ogVideo && ogVideo.content) {
      const url = ogVideo.content;
      if (!addStreamCandidate(results, url) && isDirectDownloadableVideoUrl(url)) results.push({ type: 'video', url });
    }
    if (twitterStream && twitterStream.content) {
      const url = twitterStream.content;
      if (!addStreamCandidate(results, url) && isDirectDownloadableVideoUrl(url)) results.push({ type: 'video', url });
    }
    if (ogImage && ogImage.content) {
      const url = ogImage.content;
      results.push({ type: 'image', url });
    }
    return results;
  }

  function pickLargestFromSrcSet(img) {
    const srcset = img.getAttribute('srcset');
    if (!srcset) return img.currentSrc || img.src || null;
    const candidates = srcset.split(',').map(s => s.trim()).map(part => {
      const [u, w] = part.split(' ');
      const width = parseInt(w, 10) || 0;
      return { u, width };
    }).sort((a,b) => b.width - a.width);
    return candidates.length ? candidates[0].u : (img.currentSrc || img.src || null);
  }

  function upgradeIgImageUrl(url) {
    try {
      const u = new URL(url, location.origin);
      // Common thumbnail size segments to strip for higher resolution
      u.pathname = u.pathname
        .replace(/\/s150x150\//, '/')
        .replace(/\/s240x240\//, '/')
        .replace(/\/s320x320\//, '/')
        .replace(/\/s480x480\//, '/')
        .replace(/\/s640x640\//, '/')
        .replace(/\/s750x750\//, '/');
      return u.toString();
    } catch {
      return url;
    }
  }

  function collectFromDom() {
    const results = [];
    const addImageResult = (img, minSize = 200) => {
      const raw = pickLargestFromSrcSet(img) || img.currentSrc || img.src;
      if (!raw) return;
      const abs = absoluteUrl(raw);
      if (!isLikelyIgImageUrl(abs)) return;

      const naturalW = img.naturalWidth || 0;
      const naturalH = img.naturalHeight || 0;
      const rect = img.getBoundingClientRect();
      const displayW = rect.width || 0;
      const displayH = rect.height || 0;
      const knownW = naturalW || displayW;
      const knownH = naturalH || displayH;
      if (knownW && knownH && (knownW < minSize || knownH < minSize)) return;

      results.push({
        type: 'image',
        url: upgradeIgImageUrl(abs),
        width: naturalW || (displayW >= 360 ? Math.round(displayW) : undefined),
        height: naturalH || (displayH >= 360 ? Math.round(displayH) : undefined)
      });
    };

    // Videos: look broadly across the page and handle <source> children.
    // Blob URLs can be previewed in this page but cannot be downloaded by the background worker.
    document.querySelectorAll('video').forEach(v => {
      let url = v.src || v.currentSrc || '';
      if (!url) {
        const srcEl = v.querySelector('source[src]');
        if (srcEl) url = srcEl.getAttribute('src');
      }
      if (!url) return;
      if (!/^(https?:|blob:)/i.test(url)) return;
      results.push({ type: 'video', url, sourceElement: v });
    });

    // Carousel/detail dialogs can render the active image outside the post article.
    document.querySelectorAll('div[role="dialog"] img, div[aria-modal="true"] img, div[role="presentation"] img, div[data-visualcompletion*="media"] img').forEach(img => {
      addImageResult(img, 120);
    });

    if (/^\/(?:p|reel|tv)\//i.test(location.pathname)) {
      document.querySelectorAll('main img, img').forEach(img => {
        addImageResult(img, 120);
      });
    }

    // Images inside post articles (detail view)
    document.querySelectorAll('article img').forEach(img => {
      addImageResult(img, 200);
    });
    // Profile grid thumbnails (smaller), try to upgrade URL to higher-res
    document.querySelectorAll('a[href^="/p/"], a[href^="/reel/"], a[href^="/tv/"]').forEach(a => {
      const img = a.querySelector('img');
      if (!img) return;
      addImageResult(img, 120);
    });
    // On profile pages, many images are lazy and outside article; scan additional imgs
    if (isProfilePage()) {
      document.querySelectorAll('main img, img').forEach(img => {
        addImageResult(img, 120);
      });
      // Also scan for elements using CSS background-image
      document.querySelectorAll('main *').forEach(el => {
        const cs = getComputedStyle(el);
        const bg = cs && cs.backgroundImage || '';
        if (!bg || bg === 'none') return;
        const m = bg.match(/url\(["']?(https?:[^)"']+)["']?\)/i);
        if (m && m[1]) {
          const raw = absoluteUrl(m[1]);
          if (isLikelyIgImageUrl(raw)) {
            const hi = upgradeIgImageUrl(raw);
            results.push({ type: 'image', url: hi });
          }
        }
      });
      // Include preloaded images
      document.querySelectorAll('link[rel="preload"][as="image"][href]').forEach(link => {
        const href = link.getAttribute('href');
        const abs = href ? absoluteUrl(href) : '';
        if (abs && /^https?:\/\//i.test(abs)) {
          results.push({ type: 'image', url: abs });
        }
      });
    }
    return results;
  }

  function decodeJsonUrl(s) {
    try {
      return s.replace(/\\u0026/g, '&').replace(/\\\//g, '/');
    } catch {
      return s;
    }
  }

  function collectFromScripts() {
    const results = [];
    const scripts = Array.from(document.scripts || []);
    const reVideoUrl = /"video_url"\s*:\s*"(https?:\\\/\\\/[^"\\]+?\.mp4[^"\\]*)"/g;
    const reFallbackUrl = /"fallback_url"\s*:\s*"(https?:\\\/\\\/[^"\\]+?\.mp4[^"\\]*)"/g;
    const reDisplayUrl = /"display_url"\s*:\s*"(https?:\\\/\\\/[^"\\]+?\.(?:jpe?g|png|webp)[^"\\]*)"/g;
    const reThumbSrc = /"thumbnail_src"\s*:\s*"(https?:\\\/\\\/[^"\\]+?\.(?:jpe?g|png|webp)[^"\\]*)"/g;
    const reGenericImageUrl = /"(https?:\\\/\\\/[^"\\]+?\.(?:jpe?g|png|webp)[^"\\]*)"/g;
    const reStreamUrl = /"(https?:\\\/\\\/[^"\\]+?\.(?:m3u8|mpd)[^"\\]*)"/g;
    for (const s of scripts) {
      const text = s.textContent || '';
      if (!text) continue;
      let m;
      while ((m = reStreamUrl.exec(text)) !== null) {
        const raw = m[1];
        addStreamCandidate(results, raw);
      }
      while ((m = reVideoUrl.exec(text)) !== null) {
        const raw = m[1];
        const url = decodeJsonUrl(raw.replace(/\\\\/g, '\\'));
        if (isDirectDownloadableVideoUrl(url)) results.push({ type: 'video', url });
      }
      while ((m = reFallbackUrl.exec(text)) !== null) {
        const raw = m[1];
        const url = decodeJsonUrl(raw.replace(/\\\\/g, '\\'));
        if (isDirectDownloadableVideoUrl(url)) results.push({ type: 'video', url });
      }
      while ((m = reDisplayUrl.exec(text)) !== null) {
        const raw = m[1];
        const url = absoluteUrl(decodeJsonUrl(raw.replace(/\\\\/g, '\\')));
        results.push({ type: 'image', url });
      }
      while ((m = reThumbSrc.exec(text)) !== null) {
        const raw = m[1];
        const url = absoluteUrl(decodeJsonUrl(raw.replace(/\\\\/g, '\\')));
        results.push({ type: 'image', url });
      }
      // Generic catch-all for Instagram CDN images present in embedded JSON
      while ((m = reGenericImageUrl.exec(text)) !== null) {
        const raw = m[1];
        const url = absoluteUrl(decodeJsonUrl(raw.replace(/\\\\/g, '\\')));
        if (/\.(?:jpe?g|png|webp)/i.test(url) && /(cdninstagram|fbcdn|instagram\.f|scontent)/i.test(url)) {
          results.push({ type: 'image', url });
        }
      }
    }

    // Also check link rel=preload as=video
    document.querySelectorAll('link[rel="preload"][as="video"][href]').forEach(link => {
      const href = link.getAttribute('href');
      if (href && addStreamCandidate(results, href)) {
        return;
      }
      if (href && isDirectDownloadableVideoUrl(href)) {
        results.push({ type: 'video', url: href });
      }
    });
    return results;
  }

  function dedupe(items) {
    const seen = new Map();
    for (const m of items) {
      if (!m.url) continue;
      const fileName = filenameFromUrl(m.url).toLowerCase();
      if (!seen.has(fileName)) {
        seen.set(fileName, m);
      } else {
        // Keep the one with the higher resolution if possible
        const existing = seen.get(fileName);
        const existingRes = (existing.width || 0) * (existing.height || 0);
        const newRes = (m.width || 0) * (m.height || 0);
        if (newRes > existingRes) {
          seen.set(fileName, m);
        }
      }
    }
    return Array.from(seen.values());
  }

  function updateFound(items) {
    let changed = false;
    for (const m of items) {
      if (!STATE.found.has(m.url)) {
        if (!m.seenAt) m.seenAt = Date.now();
        STATE.found.set(m.url, m);
        changed = true;
      } else {
        const existing = STATE.found.get(m.url);
        if (m.sourceElement && existing.sourceElement !== m.sourceElement) {
          existing.sourceElement = m.sourceElement;
          changed = true;
        }
      }
    }
    if (changed) {
      setList(Array.from(STATE.found.values()));
    }
  }

  async function scan() {
    if (STATE.scanning) {
      STATE.scanQueued = true;
      return;
    }
    STATE.scanning = true;
    setStatus('Scanning...');
    try {
      const fromMeta = collectFromMeta();
      const fromDom = collectFromDom();
      const fromScripts = collectFromScripts();
      const fromPerf = collectFromPerformance();
      const items = dedupe([...fromMeta, ...fromDom, ...fromScripts, ...fromPerf]);
      updateFound(items);
      const photos = Array.from(STATE.found.values()).filter(m => m.type === 'image').length;
      const videos = Array.from(STATE.found.values()).filter(m => m.type === 'video').length;
      setStatus(`${photos} photo(s), ${videos} video(s)`);
      // Try to focus the currently viewed media in the sidebar
      setTimeout(focusCurrentPhotoInList, 150);
    } catch (e) {
      setStatus('Scan error. See console.');
      log('Scan error', e);
    } finally {
      STATE.scanning = false;
      if (STATE.scanQueued) {
        STATE.scanQueued = false;
        // Run the queued scan immediately
        scan();
      }
    }
  }

  const scanNow = debounce(scan, 200);

  function focusCurrentPhotoInList(retry = 0) {
    try {
      const dialogRoots = Array.from(document.querySelectorAll('div[role="dialog"], div[aria-modal="true"]'))
        .filter(root => isElementVisible(root));
      const roots = dialogRoots.length
        ? dialogRoots
        : Array.from(new Set([
            ...Array.from(document.querySelectorAll('article')),
            document.querySelector('main')
          ].filter(Boolean)));
      if (!roots.length) return;

      const selectors = [
        'div[role="dialog"] div[style*="transform"] img',
        'div[role="dialog"] div[style*="transform"] video',
        'div[role="presentation"] img',
        'div[role="presentation"] video',
        'div[style*="transform"] img',
        'div[style*="transform"] video',
        'div[style*="position: relative"] img',
        'div[data-visualcompletion*="media"] img',
        'div[data-visualcompletion*="media"] video',
        'a[href^="/p/"] img',
        'a[href^="/reel/"] img',
        'img',
        'video',
        'video[preload]',
        'li[role="tab"] img',
        'li[style*="transform"] img',
        'li[style*="position"] img'
      ];
      
      const mediaElements = [];
      const seenElements = new Set();
      roots.forEach(root => {
        for (const selector of selectors) {
          try {
            const elements = root.querySelectorAll(selector);
            elements.forEach(el => {
              if (!seenElements.has(el) && !el.closest('[role="tablist"]')) {
                seenElements.add(el);
                mediaElements.push(el);
              }
            });
          } catch (e) {
            console.warn('Error querying selector', selector, e);
          }
        }
      });
      
      if (!mediaElements.length) return;
      
      let best = null;
      let bestScore = -1;
      const viewport = { w: window.innerWidth, h: window.innerHeight };
      
      for (const element of mediaElements) {
        const media = mediaInfoFromElement(element);
        if (!media) continue;

        const rect = element.getBoundingClientRect();
        if (rect.width < 50 || rect.height < 50) continue;

        const r = media.element.getBoundingClientRect();
        const visibleWidth = Math.max(0, Math.min(r.right, viewport.w) - Math.max(r.left, 0));
        const visibleHeight = Math.max(0, Math.min(r.bottom, viewport.h) - Math.max(r.top, 0));
        const visibleArea = visibleWidth * visibleHeight;
        if (visibleArea === 0) continue;

        let score = visibleArea;
        
        const inViewport = r.top < viewport.h && r.bottom > 0 && 
                          r.left < viewport.w && r.right > 0;
        if (inViewport) score *= 1.5;

        if (dialogRoots.some(root => root.contains(media.element))) {
          score *= 2.5;
        }
        if (media.element.closest('div[role="dialog"], div[role="presentation"], div[aria-modal="true"]')) {
          score *= 1.3;
        }
        if (media.element.closest('div[data-visualcompletion*="media"], a[href^="/p/"], a[href^="/reel/"]')) {
          score *= 1.25;
        }
        if (media.isVideo) score *= 1.2;
        if (media.element.closest('div[style*="transform"]')) {
          score *= 1.4;
        }

        const centerX = viewport.w / 2;
        const centerY = viewport.h / 2;
        const elementCenterX = (r.left + r.right) / 2;
        const elementCenterY = (r.top + r.bottom) / 2;
        const distanceFromCenter = Math.sqrt(
          Math.pow(elementCenterX - centerX, 2) + 
          Math.pow(elementCenterY - centerY, 2)
        );
        const maxDistance = Math.sqrt(viewport.w * viewport.w + viewport.h * viewport.h);
        const centerScore = 1 + (1 - Math.min(1, distanceFromCenter / (maxDistance / 2)));
        score *= centerScore;
        
        if (score > bestScore) {
          bestScore = score;
          best = media;
        }
      }

      if (!best) {
        if (retry < 3) {
          setTimeout(() => focusCurrentPhotoInList(retry + 1), 200 * (retry + 1));
        }
        return;
      }
      
      const currentUrl = best.url;
      if (!currentUrl) return;
      const list = STATE.list || document.getElementById('igdl-list');
      if (!list) return;
      const items = Array.from(list.querySelectorAll('.igdl-item'));
      let matched = null;
      for (const item of items) {
        const rowUrl = item.dataset.url || (item.querySelector('.igdl-url')?.getAttribute('title') || '');
        if (!rowUrl) continue;
        if (urlsMatchForFocus(rowUrl, currentUrl)) {
          matched = item;
          break;
        }
      }
      if (matched) {
        items.forEach(item => { item.style.outline = ''; });
        matched.scrollIntoView({ behavior: 'smooth', block: 'center' });
        matched.style.outline = '2px solid #4caf50';
        setTimeout(() => { matched.style.outline = ''; }, 5000);
      }
    } catch {}
  }

  function doDownload(media) {
    if (media && (media.type === 'image' || media.type === 'video')) {
      if (hasStreamDownload(media)) {
        const fname = filenameForDownload(media);
        setStatus('Preparing stream download...');
        chrome.runtime.sendMessage({
          type: 'download-stream',
          stream: media.stream,
          filename: fname
        }, (resp) => {
          if (chrome.runtime.lastError) {
            setStatus(`Stream download error: ${chrome.runtime.lastError.message}`);
          } else if (resp && resp.ok) {
            setStatus('Assembling stream video...');
          } else if (resp && !resp.ok) {
            setStatus(`Stream download failed: ${resp.error}`);
          }
        });
        return;
      }
      if (!canDownloadMedia(media)) {
        setStatus('Download failed: unsupported media URL.');
        return;
      }
      const fname = filenameForDownload(media);
      chrome.runtime.sendMessage({
        type: 'download',
        mediaType: media.type,
        url: media.url,
        filename: fname
      }, (resp) => {
        if (chrome.runtime.lastError) {
          setStatus(`Download error: ${chrome.runtime.lastError.message}`);
        } else if (resp && resp.ok) {
          setStatus(`Downloading: ${fname}`);
        } else if (resp && !resp.ok) {
          setStatus(`Download failed: ${resp.error}`);
        } else {
          setStatus('Download initiated.');
        }
      });
    } else {
      setStatus('Download failed: unsupported media type.');
    }
  }

  function setupObservers() {
    const obs = new MutationObserver(scanNow);
    // Observe child additions and attribute changes (src, srcset, href) to catch lazy loads
    obs.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['src', 'srcset', 'href', 'style', 'aria-hidden', 'aria-selected']
    });

    const refocusAfterCarouselMove = () => {
      setTimeout(focusCurrentPhotoInList, 80);
      setTimeout(focusCurrentPhotoInList, 300);
      setTimeout(focusCurrentPhotoInList, 700);
    };

    document.addEventListener('click', (event) => {
      const target = event.target;
      if (!target || typeof target.closest !== 'function') return;
      if (target.closest('button, [role="button"], a[href^="/p/"], a[href^="/reel/"], div[role="dialog"], div[aria-modal="true"]')) {
        refocusAfterCarouselMove();
      }
    }, true);

    window.addEventListener('keydown', (event) => {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
        refocusAfterCarouselMove();
      }
    }, true);

    // React to SPA navigation
    const pushState = history.pushState;
    const replaceState = history.replaceState;
    function onUrlChange() {
      const current = location.href;
      if (current !== STATE.lastUrl) {
        STATE.lastUrl = current;
        // Clear existing items to avoid stale entries between posts
        STATE.found.clear();
        setList([]);
        setStatus('Navigated. Scanning...');
        scan();
      } else {
        scanNow();
      }
    }
    history.pushState = function() {
      pushState.apply(this, arguments);
      onUrlChange();
    };
    history.replaceState = function() {
      replaceState.apply(this, arguments);
      onUrlChange();
    };
    window.addEventListener('popstate', onUrlChange);

    // Fallback periodic URL watcher (handles non-history router changes)
    setInterval(() => {
      if (location.href !== STATE.lastUrl) {
        onUrlChange();
      }
    }, 1000);

    // Initial scans + react to scroll (lazy load)
    window.addEventListener('load', scanNow);
    window.addEventListener('scroll', scanNow, { passive: true });
    setTimeout(scanNow, 1500);
    setTimeout(scanNow, 4000);
  }

  setupObservers();
  scanNow();

  // Listen for toggle message from background action click
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'igdl-toggle') {
      toggleSidebar();
      sendResponse && sendResponse({ ok: true });
    } else if (msg && msg.type === 'stream-download-progress') {
      setStatus(msg.status || 'Assembling stream video...');
      sendResponse && sendResponse({ ok: true });
    }
  });
})();
