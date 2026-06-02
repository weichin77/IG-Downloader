# Full Blob Video Stream Reconstruction Plan

## Goal

Add full-video downloads for blob-backed videos when the page exposes enough reconstructable stream data. The extension should not try to download the `blob:` URL itself. Instead, it should discover the real media stream, fetch every required part, assemble the bytes in extension context, and save the completed file.

## Scope

Implemented scope:

- Detect direct MP4 URLs as before.
- Detect HLS manifests with `.m3u8` URLs from metadata, scripts, preload links, and performance resources.
- Detect DASH manifests with `.mpd` URLs from metadata, scripts, preload links, and performance resources.
- Reconstruct unencrypted HLS media playlists.
- Reconstruct common unencrypted DASH `SegmentList` and `SegmentTemplate` streams.
- Support HLS `#EXT-X-MAP` initialization segments and byte ranges.
- Show progress in the sidebar while the stream is assembled.
- Save the assembled file through Chrome downloads.

Out of scope for this pass:

- DRM-protected or encrypted streams.
- Decrypting `#EXT-X-KEY` HLS streams.
- Widevine or platform DRM.
- Guessing missing segments when the page exposes only a partial playback buffer.
- Separate audio/video renditions that require muxing.
- Guaranteed MP4 remuxing for MPEG-TS HLS. TS playlists are saved as `.ts`; fMP4/DASH streams are saved as `.mp4`.

## Architecture

1. `content.js` scans the page for media as it does today, plus reconstructable stream manifests.
2. Stream candidates are rendered as downloadable video rows in the sidebar.
3. A stream download click sends `{ type: "download-stream", stream, filename }` to `background.js`.
4. `background.js` ensures an MV3 offscreen document exists and starts a stream assembly job.
5. `offscreen.js` fetches manifests and segments with `credentials: "include"`, assembles a Blob, creates an object URL, and reports it back.
6. `background.js` starts `chrome.downloads.download` with the object URL and relays progress/errors back to the content script.
7. `offscreen.js` revokes object URLs after the download is handed off.

## Stream Discovery

The scanner treats the following as reconstructable stream candidates:

- URLs ending in `.m3u8`.
- URLs ending in `.mpd`.
- Preloaded video resources that point to either manifest type.
- Escaped manifest URLs inside inline script data.
- Manifest URLs present in `performance.getEntriesByType("resource")`.

Direct partial MP4 URLs with `bytestart`, `byteend`, or `range` remain blocked as direct downloads. They are not treated as full videos unless a manifest exposes the complete ordered segment list.

## Failure Behavior

The UI reports a clear error when:

- The stream is encrypted.
- The manifest format is unsupported.
- Required segment URLs are missing.
- Fetching a manifest or segment fails.
- Chrome rejects the final download.

If stream reconstruction fails, the existing still-preview behavior remains available for blob videos where canvas capture succeeds.

## Verification

After changes:

```bash
node --check content.js
node --check background.js
node --check offscreen.js
```

Manual verification:

1. Load the unpacked extension in Chrome.
2. Open an Instagram video that exposes a direct MP4 and confirm normal video download still works.
3. Open a blob-backed video that exposes an HLS or DASH manifest and confirm the stream row downloads a complete file.
4. Confirm encrypted or partial-only streams fail with a readable sidebar status.
