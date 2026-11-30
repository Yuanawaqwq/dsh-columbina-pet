const { open: openFile } = require('node:fs/promises');
const { mediaResponse } = require('./media-response.js');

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

module.exports = { handleBridgeRequest };
