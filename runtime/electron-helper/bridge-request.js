const { open: openFile } = require('node:fs/promises');
const { mediaResponse } = require('./media-response.js');

/** 主进程只按请求编号结算一次。回调、投递失败通知和超时可能交错到达。 */
function createBridgeClient(send, timers = globalThis) {
  let seq = 0;
  const pending = new Map();
  function finish(id, response, error) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    timers.clearTimeout(entry.timer);
    if (error) entry.reject(error);
    else entry.resolve(response);
  }
  function request(method, url, body) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = timers.setTimeout(() => finish(id, null, new Error('bridge request timeout')), 45000);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer });
      try {
        send({ id, method, url, body });
      } catch (error) {
        finish(id, null, error);
      }
    });
  }
  return {
    request,
    respond: response => finish(response?.id, response),
    failed: id => finish(id, null, new Error('bridge response delivery failed')),
  };
}

/** Forward a renderer request and respond to assets using the renderer's headers. */
async function handleBridgeRequest(request, {
  bridgeRequest, open = openFile, Response = globalThis.Response, logger = console,
}) {
  const url = new URL(request.url);
  const method = request.method || 'GET';
  const body = method === 'POST' || method === 'PUT' ? await request.text() : undefined;
  const resp = await bridgeRequest(method, url.pathname + url.search, body);
  // The renderer is a file:// origin and fetches this custom scheme across origins.
  const headers = { 'access-control-allow-origin': '*' };
  if (resp.contentType) headers['content-type'] = resp.contentType;
  if (resp.file) {
    try {
      return await mediaResponse(resp.file, request.headers, headers, { open, Response });
    } catch (error) {
      logger.error('[dsh-pet-desktop-helper] bridge file read failed:', resp.file, error);
      return new Response('dsh-pet: asset read failed', { status: 500, headers });
    }
  }
  return new Response(resp.body ?? '', { status: resp.status || 200, headers });
}

module.exports = { createBridgeClient, handleBridgeRequest };
