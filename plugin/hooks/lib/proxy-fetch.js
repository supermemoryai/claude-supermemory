// Cloud sessions (Claude Code on the web, and the threads of Claude Code
// projects) reach the internet only through the HTTP proxy named in
// HTTPS_PROXY. Node's built-in fetch ignores that variable, so without this
// every request from a cloud session fails as "fetch failed" before it leaves
// the VM. In a cloud session, getFetch() returns a fetch that opens a CONNECT
// tunnel through the proxy; everywhere else it returns the built-in fetch.
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const { Readable } = require('node:stream');

function bypassesProxy(hostname, noProxy) {
  if (!noProxy) return false;
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return noProxy
    .split(',')
    .map((entry) =>
      entry
        .trim()
        .toLowerCase()
        .replace(/:\d+$/, ''),
    )
    .filter(Boolean)
    .some((entry) => {
      if (entry === '*') return true;
      const domain = entry.replace(/^\*?\./, '');
      return host === domain || host.endsWith(`.${domain}`);
    });
}

function proxyFor(target, env = process.env) {
  if (env.CLAUDE_CODE_REMOTE !== 'true') return null;
  const url = target instanceof URL ? target : new URL(String(target));
  if (url.protocol !== 'https:') return null;
  const raw = env.HTTPS_PROXY || env.https_proxy;
  if (!raw) return null;
  if (bypassesProxy(url.hostname, env.NO_PROXY || env.no_proxy)) return null;
  try {
    const proxy = new URL(raw);
    return proxy.protocol === 'http:' ? proxy : null;
  } catch {
    return null;
  }
}

class TunnelAgent extends https.Agent {
  constructor(proxy, tlsOptions = {}) {
    super({ keepAlive: false });
    this.proxy = proxy;
    this.tlsOptions = tlsOptions;
  }

  createConnection(options, callback) {
    const authority = `${options.host}:${options.port}`;
    const headers = { Host: authority };
    if (this.proxy.username) {
      const user = decodeURIComponent(this.proxy.username);
      const pass = decodeURIComponent(this.proxy.password);
      headers['Proxy-Authorization'] =
        `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
    }
    const connect = http.request({
      host: this.proxy.hostname,
      port: this.proxy.port || 80,
      method: 'CONNECT',
      path: authority,
      headers,
      agent: false,
    });
    connect.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        callback(
          Object.assign(
            new Error(
              `Proxy refused to open a tunnel to ${authority}: ${res.statusCode}`,
            ),
            { code: 'ERR_PROXY_TUNNEL' },
          ),
        );
        return;
      }
      const secure = tls.connect({
        ...this.tlsOptions,
        socket,
        servername: options.servername || options.host,
      });
      callback(null, secure);
    });
    connect.once('error', callback);
    connect.end();
  }
}

function proxiedFetch(proxy, tlsOptions) {
  return async function fetchThroughProxy(input, init) {
    const request = new Request(input, init);
    const body = request.body
      ? Buffer.from(await request.arrayBuffer())
      : undefined;
    const headers = {};
    request.headers.forEach((value, name) => {
      headers[name] = value;
    });
    headers['accept-encoding'] = 'identity';
    if (body) headers['content-length'] = String(body.length);

    return new Promise((resolve, reject) => {
      const req = https.request(request.url, {
        method: request.method,
        headers,
        agent: new TunnelAgent(proxy, tlsOptions),
        signal: request.signal,
      });
      req.once('response', (res) => {
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) {
            for (const v of value) responseHeaders.append(name, v);
          } else if (value !== undefined) {
            responseHeaders.set(name, value);
          }
        }
        const status = res.statusCode;
        const empty =
          request.method === 'HEAD' || [204, 205, 304].includes(status);
        if (empty) res.resume();
        resolve(
          new Response(empty ? null : Readable.toWeb(res), {
            status,
            statusText: res.statusMessage,
            headers: responseHeaders,
          }),
        );
      });
      req.once('error', (err) => {
        if (err?.name === 'AbortError' && request.signal.reason) {
          reject(request.signal.reason);
          return;
        }
        reject(err);
      });
      req.end(body);
    });
  };
}

function getFetch(target, env = process.env, tlsOptions) {
  const proxy = target ? proxyFor(target, env) : null;
  return proxy ? proxiedFetch(proxy, tlsOptions) : globalThis.fetch;
}

// For clients that are handed one fetch for every URL (the Supermemory SDK).
function cloudAwareFetch(input, init) {
  const url = input instanceof Request ? input.url : String(input);
  return getFetch(url)(input, init);
}

module.exports = { bypassesProxy, proxyFor, getFetch, cloudAwareFetch };
