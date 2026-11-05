export const DEFAULT_CORS_ORIGINS = ["http://localhost:5173"];

/**
 * Parses CORS_ORIGINS (comma-separated origins). Unset means the local web-ui
 * default; set-but-empty is a configuration mistake and throws. A wildcard is
 * rejected when credentials are allowed, because browsers refuse that pairing
 * and the cors package would otherwise reflect any origin.
 */
export function parseCorsOrigins(raw: string | undefined, options: { credentials: boolean }): string[] {
  if (raw === undefined) {
    return [...DEFAULT_CORS_ORIGINS];
  }

  const origins = raw
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);

  if (origins.length === 0) {
    throw new Error(
      "CORS_ORIGINS is set but contains no origins; unset it to use the default or list at least one origin.",
    );
  }

  return origins.map((origin) => {
    if (origin === "*") {
      if (options.credentials) {
        throw new Error(
          "CORS_ORIGINS must not contain '*' because credentials are enabled; list explicit origins instead.",
        );
      }
      return origin;
    }

    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`CORS_ORIGINS entry '${origin}' is not a valid origin (expected e.g. https://app.example.com).`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`CORS_ORIGINS entry '${origin}' must use http or https.`);
    }
    if (parsed.pathname !== "/" || parsed.search || parsed.hash || parsed.username || parsed.password) {
      throw new Error(
        `CORS_ORIGINS entry '${origin}' must be an origin only (scheme, host and optional port), without a path, query or credentials.`,
      );
    }
    // Browsers send the serialized origin (lowercase host, default port omitted), so match that form.
    return parsed.origin;
  });
}

/**
 * Parses TRUST_PROXY into a value for app.set('trust proxy', ...). Default is
 * off; a number is a hop count; anything else (e.g. "loopback" or a list of
 * subnets) is passed through to Express unchanged.
 */
export function parseTrustProxy(raw: string | undefined): boolean | number | string {
  const value = raw?.trim();
  if (!value || value.toLowerCase() === "false" || value === "0") {
    return false;
  }
  if (value.toLowerCase() === "true") {
    return true;
  }
  if (/^\d+$/.test(value)) {
    return Number(value);
  }
  return value;
}

export function parsePositiveInt(raw: string | undefined, name: string, fallback: number): number {
  const value = raw?.trim();
  if (!value) {
    return fallback;
  }
  if (!/^\d+$/.test(value) || Number(value) < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return Number(value);
}
