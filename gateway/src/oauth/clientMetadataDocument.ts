// Fetching OAuth Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document):
// the client_id is an https URL, and the document at that URL describes the client.
//
// The URL comes from an unauthenticated caller, so the fetch is locked down against SSRF:
// - https only;
// - every address the host resolves to must be public (no loopback, private, link-local,
//   CGNAT, multicast or reserved ranges, IPv4 or IPv6), and the socket connects to the
//   address that was checked, so a DNS answer cannot change between check and connect;
// - redirects are not followed (a 3xx is a failure);
// - 5 seconds for the whole exchange and 64 KiB for the body.
// OAUTH_CIMD_DEV_ALLOW_HOSTS lifts the https and public-address rules for exact host:port
// pairs, for tests and local development (refused in production by config.ts).
import { lookup as dnsLookup, type LookupAddress } from "dns";
import http from "http";
import https from "https";
import { BlockList, isIP, type LookupFunction } from "net";

export const CLIENT_METADATA_MAX_BYTES = 64 * 1024;
export const CLIENT_METADATA_TIMEOUT_MS = 5_000;

export type ClientMetadataFetchFailure =
  | "not_https"
  | "private_address"
  | "dns_failed"
  | "timeout"
  | "redirect"
  | "http_status"
  | "too_large"
  | "invalid_json"
  | "network_error";

export class ClientMetadataFetchError extends Error {
  constructor(
    public readonly reason: ClientMetadataFetchFailure,
    message: string,
  ) {
    super(message);
    this.name = "ClientMetadataFetchError";
  }
}

const NON_PUBLIC = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 96], // unspecified, loopback and IPv4-compatible
  ["64:ff9b::", 96], // NAT64 can reach internal IPv4 addresses
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23], // IETF protocol assignments, Teredo included
  ["2001:db8::", 32],
  ["2002::", 16], // 6to4 embeds an IPv4 address
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, "ipv6");
}

/** True for a publicly routable unicast address. IPv4-mapped IPv6 is judged as its IPv4 address. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  // BlockList applies the IPv4 rules to IPv4-mapped IPv6 addresses (::ffff:10.0.0.1) too.
  return !NON_PUBLIC.check(address, family === 4 ? "ipv4" : "ipv6");
}

export interface FetchedClientMetadata {
  document: unknown;
  /** max-age from Cache-Control (0 for no-store/no-cache), if the response sent one. */
  maxAgeSeconds?: number;
}

function cacheMaxAge(header: string | undefined): number | undefined {
  if (!header) return undefined;
  if (/\bno-(store|cache)\b/i.test(header)) return 0;
  const match = /\bmax-age=(\d+)/i.exec(header);
  return match ? Number(match[1]) : undefined;
}

/** A dns.lookup that refuses (with private_address) when any resolved address is not public. */
function publicOnlyLookup(): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { all: true, verbatim: true, family: options.family }, (error, addresses) => {
      if (error) {
        callback(new ClientMetadataFetchError("dns_failed", `Could not resolve ${hostname}.`), "", 0);
        return;
      }
      const list = addresses as LookupAddress[];
      if (list.length === 0 || list.some((entry) => !isPublicAddress(entry.address))) {
        callback(
          new ClientMetadataFetchError("private_address", `${hostname} resolves to a non-public address.`),
          "",
          0,
        );
        return;
      }
      if (options.all) {
        (callback as unknown as (err: null, addresses: LookupAddress[]) => void)(null, list);
      } else {
        callback(null, list[0].address, list[0].family);
      }
    });
  };
}

/**
 * GETs the metadata document at `url` under the rules above and parses it as JSON. Throws
 * ClientMetadataFetchError; never follows a redirect.
 */
export function fetchClientMetadataDocument(
  url: URL,
  options: { devAllowHosts: readonly string[] },
): Promise<FetchedClientMetadata> {
  const devAllowed = options.devAllowHosts.includes(url.host.toLowerCase());

  if (url.protocol !== "https:" && !(devAllowed && url.protocol === "http:")) {
    return Promise.reject(new ClientMetadataFetchError("not_https", "The client_id URL must use https."));
  }
  // Sockets skip the lookup for an IP literal, so check it here.
  const literal = url.hostname.replace(/^\[|\]$/g, "");
  if (!devAllowed && isIP(literal) !== 0 && !isPublicAddress(literal)) {
    return Promise.reject(
      new ClientMetadataFetchError("private_address", "The client_id URL points at a non-public address."),
    );
  }

  return new Promise<FetchedClientMetadata>((resolve, reject) => {
    let settled = false;
    const fail = (error: ClientMetadataFetchError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      request.destroy();
      reject(error);
    };

    const client = url.protocol === "https:" ? https : http;
    const request = client.get(
      url,
      {
        agent: false,
        lookup: devAllowed ? undefined : publicOnlyLookup(),
        headers: { Accept: "application/json", "User-Agent": "Gatepoint-OAuth" },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          response.resume();
          fail(new ClientMetadataFetchError("redirect", "The client_id URL redirected; redirects are not followed."));
          return;
        }
        if (status !== 200) {
          response.resume();
          fail(new ClientMetadataFetchError("http_status", `The client_id URL answered HTTP ${status}.`));
          return;
        }
        const declared = Number(response.headers["content-length"]);
        if (Number.isFinite(declared) && declared > CLIENT_METADATA_MAX_BYTES) {
          fail(tooLarge());
          return;
        }

        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > CLIENT_METADATA_MAX_BYTES) {
            fail(tooLarge());
            return;
          }
          chunks.push(chunk);
        });
        response.on("error", () =>
          fail(new ClientMetadataFetchError("network_error", "Reading the metadata document failed.")),
        );
        response.on("end", () => {
          if (settled) return;
          let document: unknown;
          try {
            document = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            fail(new ClientMetadataFetchError("invalid_json", "The metadata document is not valid JSON."));
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve({ document, maxAgeSeconds: cacheMaxAge(response.headers["cache-control"]) });
        });
      },
    );

    request.on("error", (error) =>
      fail(
        error instanceof ClientMetadataFetchError
          ? error
          : new ClientMetadataFetchError("network_error", "Could not fetch the metadata document."),
      ),
    );
    const timer = setTimeout(
      () => fail(new ClientMetadataFetchError("timeout", "Fetching the metadata document timed out.")),
      CLIENT_METADATA_TIMEOUT_MS,
    );
  });
}

function tooLarge() {
  return new ClientMetadataFetchError(
    "too_large",
    `The metadata document is larger than ${CLIENT_METADATA_MAX_BYTES / 1024} KiB.`,
  );
}
