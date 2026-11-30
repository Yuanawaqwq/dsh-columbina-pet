const { open } = require('node:fs/promises');
const { Readable } = require('node:stream');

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

async function mediaResponse(file, contentType, requestHeaders) {
  const headers = {
    'access-control-allow-origin': '*',
    'cache-control': 'public, max-age=3600',
  };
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
    headers['accept-ranges'] = 'bytes';
    headers['content-length'] = String(range ? range.end - range.start + 1 : size);
    if (range) headers['content-range'] = `bytes ${range.start}-${range.end}/${size}`;

    stream = handle.createReadStream(range);
    handle = undefined; // The stream owns the handle from this point.
    // The scheme request's signal may stay live after a renderer abort. Web body
    // cancellation reaches this adapter, which destroys the Node stream.
    const body = Readable.toWeb(stream, { strategy: { highWaterMark: 0 } });
    return new Response(body, { status: range ? 206 : 200, headers });
  } catch (error) {
    stream?.destroy();
    throw error;
  } finally {
    if (handle) await handle.close();
  }
}

module.exports = { mediaResponse };
