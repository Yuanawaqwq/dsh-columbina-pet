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

/** Windows 上无回送地址的请求会丢失。托盘和渲染器共用监听结果，等待期间不发送业务请求。 */
function createCallbackBridge(send, timers = globalThis) {
  let callbackUrl, listening;
  const client = createBridgeClient(request => send({ ...request, cb: callbackUrl }), timers);
  return {
    ...client,
    listen(server, onListening) {
      listening = new Promise(resolve => {
        // 端口迟到时先让等候中的请求失败。之后只受理新请求，不重放已经失败的写入。
        const timer = timers.setTimeout(() => resolve(false), 2000);
        const finish = ok => {
          timers.clearTimeout(timer);
          resolve(ok);
        };
        server.once('error', () => finish(false));
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          if (!addr?.port) return finish(false);
          callbackUrl = 'http://127.0.0.1:' + addr.port + '/respond';
          finish(true);
          onListening();
        });
      });
    },
    async request(method, url, body) {
      if (!callbackUrl && !(await listening)) throw new Error('bridge callback is not ready');
      return client.request(method, url, body);
    },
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

module.exports = { createBridgeClient, createCallbackBridge, handleBridgeRequest };
