const LARGE_MEDIA_BYTES = 8 * 1024 * 1024;
const LARGE_MEDIA_CHUNK_BYTES = 16 * 1024;

// Match the host HTTP single-range contract in lib/index.js.
function parseRangeHeader(header, size) {
  if (typeof header !== 'string') return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return undefined;
  let start;
  let end;
  if (!match[1]) {
    const length = Number(match[2]);
    if (!Number.isFinite(length) || length <= 0) return undefined;
    start = Math.max(0, size - length);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  if (start >= size || end < start) return { invalid: true };
  return { start, end: Math.min(end, size - 1) };
}

function responseBody(stream) {
  const chunks = stream[Symbol.asyncIterator]();
  let cancelled = false;
  // Readable.toWeb copies every Buffer in this runtime. Forward the file stream's
  // own chunks on demand and destroy it when Electron cancels the response body.
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await chunks.next();
      if (cancelled) return;
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel() {
      cancelled = true;
      stream.destroy();
    },
  }, { highWaterMark: 0 });
}

async function mediaResponse(file, requestHeaders, responseHeaders, { open, Response }) {
  const { 'content-type': contentType, ...headers } = responseHeaders;
  headers['cache-control'] = 'public, max-age=3600';
  let handle;
  let stream;
  try {
    handle = await open(file, 'r');
    const { size, mtimeMs } = await handle.stat();
    const etag = `"${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}"`;
    const range = parseRangeHeader(requestHeaders.get('range'), size);
    if (range?.invalid) {
      headers['accept-ranges'] = 'bytes';
      headers['content-range'] = `bytes */${size}`;
      headers['content-length'] = '0';
      return new Response(null, { status: 416, headers });
    }
    headers.etag = etag;
    if (!range && requestHeaders.get('if-none-match') === etag) {
      return new Response(null, { status: 304, headers });
    }
    if (contentType) headers['content-type'] = contentType;
    const length = range ? range.end - range.start + 1 : size;
    headers['accept-ranges'] = 'bytes';
    headers['content-length'] = String(length);
    if (range) headers['content-range'] = `bytes ${range.start}-${range.end}/${size}`;

    // Keep the default read size for normal animations. Smaller chunks cap the
    // measured main-process RSS growth while delivering large media responses.
    const options = length >= LARGE_MEDIA_BYTES ? { ...range, highWaterMark: LARGE_MEDIA_CHUNK_BYTES } : range;
    stream = handle.createReadStream(options);
    handle = undefined; // The stream owns the handle from this point.
    return new Response(responseBody(stream), { status: range ? 206 : 200, headers });
  } catch (error) {
    stream?.destroy();
    throw error;
  } finally {
    if (handle) await handle.close();
  }
}

module.exports = { mediaResponse };
