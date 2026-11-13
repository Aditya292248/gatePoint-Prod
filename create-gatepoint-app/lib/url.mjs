// Gateway URL validation. Agent tokens and OAuth codes travel to this URL, so it must be
// https; plain http is accepted only for a gateway on this machine.

export class GatewayUrlError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GatewayUrlError';
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isLoopbackHost(hostname) {
  const host = hostname.toLowerCase();
  return LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost');
}

/**
 * Parses a gateway URL such as `https://gatepoint.example.com` (a trailing `/mcp` is
 * accepted too) and returns the gateway base URL and its MCP endpoint, `<base>/mcp`.
 * Throws GatewayUrlError for anything that is not an https URL or a loopback http URL.
 */
export function normalizeGatewayUrl(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) {
    throw new GatewayUrlError('A gateway URL is required, for example https://gatepoint.example.com.');
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new GatewayUrlError(`Not a valid URL: ${raw}`);
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new GatewayUrlError(`The gateway URL must use https, not ${url.protocol.replace(/:$/u, '')}.`);
  }
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    throw new GatewayUrlError(
      `The gateway URL must use https (${url.host} is not localhost). Plain http is only allowed for localhost.`,
    );
  }
  if (url.username || url.password) {
    throw new GatewayUrlError('The gateway URL must not contain a username or password.');
  }
  if (url.search || url.hash) {
    throw new GatewayUrlError('The gateway URL must not contain a query string or fragment.');
  }

  const basePath = url.pathname.replace(/\/+$/u, '').replace(/\/mcp$/u, '');
  const baseUrl = `${url.origin}${basePath}`;
  return { baseUrl, mcpUrl: `${baseUrl}/mcp` };
}
