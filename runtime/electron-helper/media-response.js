const { parseRangeHeader } = require('../../lib/shared/range.cjs');
const LARGE_MEDIA_BYTES = 8 * 1024 * 1024;
const LARGE_MEDIA_CHUNK_BYTES = 16 * 1024;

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
