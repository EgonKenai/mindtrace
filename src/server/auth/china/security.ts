import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export class ChinaAuthError extends Error {
  constructor(
    readonly code: "INVALID" | "UNAVAILABLE" | "RATE_LIMITED" | "CONFIGURATION",
  ) {
    super(code);
    this.name = "ChinaAuthError";
  }
}
export const sessionCookie = "__Host-mindtrace-cn-session";
export const preloginCookie = "__Host-mindtrace-cn-prelogin";
export function opaque(): string {
  return randomBytes(32).toString("base64url");
}
export function validOpaque(value: string): boolean {
  return (
    /^[A-Za-z0-9_-]{43}$/.test(value) &&
    Buffer.from(value, "base64url").toString("base64url") === value
  );
}
const MAX_FORWARDED_HEADER_LENGTH = 255;
const MAX_CF_VISITOR_LENGTH = 128;

function readSingleHeaderToken(
  request: Request,
  name: string,
): string | null | undefined {
  const raw = request.headers.get(name);
  if (raw === null) return undefined;
  if (
    raw.length === 0 ||
    raw.length > MAX_FORWARDED_HEADER_LENGTH ||
    /[\r\n\t\0,]/.test(raw)
  ) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === "127.0.0.1" ||
    normalized === "localhost" ||
    normalized === "[::1]" ||
    normalized === "::1"
  );
}

function isForwardedHttps(request: Request): boolean {
  const forwardedProto = readSingleHeaderToken(request, "x-forwarded-proto");
  if (forwardedProto !== undefined) {
    return forwardedProto !== null && forwardedProto.toLowerCase() === "https";
  }

  const cfVisitor = request.headers.get("cf-visitor");
  if (
    !cfVisitor ||
    cfVisitor.length > MAX_CF_VISITOR_LENGTH ||
    /[\r\n\0]/.test(cfVisitor)
  ) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(cfVisitor);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return false;
    }
    const entries = Object.entries(parsed);
    return (
      entries.length === 1 &&
      entries[0][0] === "scheme" &&
      typeof entries[0][1] === "string" &&
      entries[0][1].toLowerCase() === "https"
    );
  } catch {
    return false;
  }
}

function parseHttpsHostUrl(hostValue: string): URL | null {
  if (/[/?#@\\]/.test(hostValue) || hostValue.includes("://")) {
    return null;
  }
  try {
    const candidateUrl = new URL(`https://${hostValue}`);
    if (
      candidateUrl.protocol !== "https:" ||
      candidateUrl.username ||
      candidateUrl.password ||
      candidateUrl.pathname !== "/" ||
      candidateUrl.search !== "" ||
      candidateUrl.hash !== ""
    ) {
      return null;
    }
    return candidateUrl;
  } catch {
    return null;
  }
}

function matchesSameOriginBrowserProof(
  request: Request,
  expectedOrigin: string,
): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && fetchSite !== "same-origin") {
    return false;
  }
  const originHeader = request.headers.get("origin");
  if (originHeader !== null) {
    return originHeader === expectedOrigin;
  }
  if (fetchSite !== "same-origin") {
    return false;
  }
  const referer = request.headers.get("referer");
  if (referer === null) {
    return true;
  }
  try {
    return new URL(referer).origin === expectedOrigin;
  } catch {
    return false;
  }
}

export interface ChinaRequestOriginCheck {
  readonly matched: boolean;
  readonly resolvedOrigin: string | null;
  readonly rejectReason: string | null;
  readonly requestUrlOrigin: string | null;
  readonly requestUrlHost: string | null;
  readonly hasOriginHeader: boolean;
  readonly originHeaderMatches: boolean;
  readonly secFetchSite: "same-origin" | "other" | "absent";
  readonly hasXForwardedProto: boolean;
  readonly hasCfVisitor: boolean;
  readonly hasXForwardedHost: boolean;
  readonly hasHostHeader: boolean;
  readonly hostIsLoopback: boolean;
}

/**
 * Evaluates the effective request origin for China routes while failing closed,
 * returning both the resolved origin and a PII-free diagnostic summary.
 * Supports direct HTTPS requests as well as HTTP or loopback-HTTPS requests
 * forwarded behind a TLS-terminating reverse proxy (e.g. cloudflared/Nginx/SLB)
 * when forwarded HTTPS is explicitly attested (`x-forwarded-proto: https` or
 * Cloudflare `cf-visitor: {"scheme":"https"}`) and either:
 * 1. `x-forwarded-host` (or `host`) matches `expectedOrigin`, or
 * 2. Both request URL and forwarded/host target are local loopback
 *    (`127.0.0.1`/`localhost`/`[::1]`) and browser same-origin headers
 *    (`Origin` / `Sec-Fetch-Site`) match `expectedOrigin`.
 */
export function inspectChinaRequestOrigin(
  request: Request,
  expectedOrigin: string,
): ChinaRequestOriginCheck {
  const originHeader = request.headers.get("origin");
  const rawFetchSite = request.headers.get("sec-fetch-site");
  const secFetchSite: "same-origin" | "other" | "absent" =
    rawFetchSite === null
      ? "absent"
      : rawFetchSite === "same-origin"
        ? "same-origin"
        : "other";
  const baseDiagnostic = (requestUrl: URL | null, hostIsLoopback: boolean) => ({
    requestUrlOrigin: requestUrl ? requestUrl.origin : null,
    requestUrlHost: requestUrl ? requestUrl.host : null,
    hasOriginHeader: originHeader !== null,
    originHeaderMatches: originHeader === expectedOrigin,
    secFetchSite,
    hasXForwardedProto: request.headers.get("x-forwarded-proto") !== null,
    hasCfVisitor: request.headers.get("cf-visitor") !== null,
    hasXForwardedHost: request.headers.get("x-forwarded-host") !== null,
    hasHostHeader: request.headers.get("host") !== null,
    hostIsLoopback,
  });

  let expectedUrl: URL;
  let requestUrl: URL;
  try {
    expectedUrl = new URL(expectedOrigin);
    requestUrl = new URL(request.url);
  } catch {
    return {
      matched: false,
      resolvedOrigin: null,
      rejectReason: "invalid_url",
      ...baseDiagnostic(null, false),
    };
  }

  const requestIsLoopback = isLoopbackHostname(requestUrl.hostname);

  if (
    expectedUrl.protocol !== "https:" ||
    expectedUrl.origin !== expectedOrigin ||
    expectedUrl.username ||
    expectedUrl.password
  ) {
    return {
      matched: false,
      resolvedOrigin: null,
      rejectReason: "invalid_expected_origin",
      ...baseDiagnostic(requestUrl, requestIsLoopback),
    };
  }

  if (requestUrl.origin === expectedOrigin) {
    return {
      matched: true,
      resolvedOrigin: requestUrl.origin,
      rejectReason: null,
      ...baseDiagnostic(requestUrl, requestIsLoopback),
    };
  }

  if (requestUrl.protocol === "https:" && !requestIsLoopback) {
    return {
      matched: false,
      resolvedOrigin: null,
      rejectReason: "non_loopback_https_mismatch",
      ...baseDiagnostic(requestUrl, false),
    };
  }

  if (requestUrl.protocol !== "http:" && requestUrl.protocol !== "https:") {
    return {
      matched: false,
      resolvedOrigin: null,
      rejectReason: "unsupported_protocol",
      ...baseDiagnostic(requestUrl, requestIsLoopback),
    };
  }

  if (!isForwardedHttps(request)) {
    return {
      matched: false,
      resolvedOrigin: null,
      rejectReason: "missing_or_invalid_forwarded_https",
      ...baseDiagnostic(requestUrl, requestIsLoopback),
    };
  }

  const forwardedHost = readSingleHeaderToken(request, "x-forwarded-host");
  if (forwardedHost === null) {
    return {
      matched: false,
      resolvedOrigin: null,
      rejectReason: "invalid_x_forwarded_host",
      ...baseDiagnostic(requestUrl, requestIsLoopback),
    };
  }
  if (forwardedHost !== undefined) {
    const candidateUrl = parseHttpsHostUrl(forwardedHost);
    if (!candidateUrl) {
      return {
        matched: false,
        resolvedOrigin: null,
        rejectReason: "invalid_x_forwarded_host",
        ...baseDiagnostic(requestUrl, requestIsLoopback),
      };
    }
    if (candidateUrl.origin === expectedOrigin) {
      return {
        matched: true,
        resolvedOrigin: candidateUrl.origin,
        rejectReason: null,
        ...baseDiagnostic(requestUrl, false),
      };
    }
    const candidateIsLoopback = isLoopbackHostname(candidateUrl.hostname);
    if (requestIsLoopback && candidateIsLoopback) {
      if (matchesSameOriginBrowserProof(request, expectedOrigin)) {
        return {
          matched: true,
          resolvedOrigin: expectedOrigin,
          rejectReason: null,
          ...baseDiagnostic(requestUrl, true),
        };
      }
      return {
        matched: false,
        resolvedOrigin: null,
        rejectReason: "loopback_missing_same_origin_proof",
        ...baseDiagnostic(requestUrl, true),
      };
    }
    return {
      matched: false,
      resolvedOrigin: null,
      rejectReason: "x_forwarded_host_mismatch",
      ...baseDiagnostic(requestUrl, candidateIsLoopback),
    };
  }

  const hostHeader = readSingleHeaderToken(request, "host");
  if (hostHeader === null) {
    return {
      matched: false,
      resolvedOrigin: null,
      rejectReason: "invalid_host_header",
      ...baseDiagnostic(requestUrl, requestIsLoopback),
    };
  }
  const effectiveHost = hostHeader ?? requestUrl.host;
  const candidateUrl = parseHttpsHostUrl(effectiveHost);
  if (!candidateUrl) {
    return {
      matched: false,
      resolvedOrigin: null,
      rejectReason: "invalid_host_header",
      ...baseDiagnostic(requestUrl, requestIsLoopback),
    };
  }
  if (candidateUrl.origin === expectedOrigin) {
    return {
      matched: true,
      resolvedOrigin: candidateUrl.origin,
      rejectReason: null,
      ...baseDiagnostic(requestUrl, false),
    };
  }

  const candidateIsLoopback = isLoopbackHostname(candidateUrl.hostname);
  if (requestIsLoopback && candidateIsLoopback) {
    if (matchesSameOriginBrowserProof(request, expectedOrigin)) {
      return {
        matched: true,
        resolvedOrigin: expectedOrigin,
        rejectReason: null,
        ...baseDiagnostic(requestUrl, true),
      };
    }
    return {
      matched: false,
      resolvedOrigin: null,
      rejectReason: "loopback_missing_same_origin_proof",
      ...baseDiagnostic(requestUrl, true),
    };
  }

  return {
    matched: false,
    resolvedOrigin: null,
    rejectReason: "host_mismatch",
    ...baseDiagnostic(requestUrl, candidateIsLoopback),
  };
}

export function resolveChinaRequestOrigin(
  request: Request,
  expectedOrigin: string,
): string | null {
  return inspectChinaRequestOrigin(request, expectedOrigin).resolvedOrigin;
}

export function matchesChinaRequestOrigin(
  request: Request,
  expectedOrigin: string,
): boolean {
  return resolveChinaRequestOrigin(request, expectedOrigin) === expectedOrigin;
}

export class ChinaRequestSecurity {
  private readonly key: Buffer;
  readonly origin: string;
  constructor(
    origin: string,
    private readonly deployment: string,
    key: Uint8Array,
    private readonly now = () => Math.floor(Date.now() / 1000),
  ) {
    const url = new URL(origin);
    if (
      url.protocol !== "https:" ||
      url.origin !== origin ||
      url.username ||
      url.password ||
      key.length !== 32 ||
      !deployment
    )
      throw new ChinaAuthError("CONFIGURATION");
    this.origin = origin;
    this.key = Buffer.from(key);
  }
  digest(kind: string, value: string): string {
    return createHmac("sha256", this.key)
      .update(
        JSON.stringify([
          "mindtrace-cn-auth-v1",
          this.deployment,
          this.origin,
          kind,
          value,
        ]),
      )
      .digest("hex");
  }
  requireOrigin(request: Request): void {
    if (
      !matchesChinaRequestOrigin(request, this.origin) ||
      request.headers.get("origin") !== this.origin ||
      (request.headers.get("sec-fetch-site") !== null &&
        request.headers.get("sec-fetch-site") !== "same-origin")
    )
      throw new ChinaAuthError("INVALID");
  }
  csrf(handle: string, purpose: "prelogin" | "session"): string {
    if (!validOpaque(handle)) throw new ChinaAuthError("INVALID");
    const time = this.now();
    return `${time}.${this.digest("csrf", JSON.stringify([purpose, handle, time]))}`;
  }
  verify(
    request: Request,
    handle: string,
    purpose: "prelogin" | "session",
  ): void {
    this.requireOrigin(request);
    if (!validOpaque(handle)) throw new ChinaAuthError("INVALID");
    const token = request.headers.get("x-mindtrace-csrf") ?? "";
    const match = /^(\d{1,12})\.([a-f0-9]{64})$/.exec(token),
      now = this.now();
    if (!match || Number(match[1]) > now || now - Number(match[1]) > 600)
      throw new ChinaAuthError("INVALID");
    const expected = this.digest(
      "csrf",
      JSON.stringify([purpose, handle, Number(match[1])]),
    );
    if (
      !timingSafeEqual(
        Buffer.from(expected, "hex"),
        Buffer.from(match[2], "hex"),
      )
    )
      throw new ChinaAuthError("INVALID");
  }
}
export function cookie(
  request: Request,
  name: typeof sessionCookie | typeof preloginCookie,
): string {
  const raw = request.headers.get("cookie") ?? "";
  if (raw.length > 8192) throw new ChinaAuthError("INVALID");
  const values = raw
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.startsWith(`${name}=`))
    .map((s) => s.slice(name.length + 1));
  if (values.length !== 1 || !validOpaque(values[0]))
    throw new ChinaAuthError("INVALID");
  return values[0];
}
export function setCookie(
  name: typeof sessionCookie | typeof preloginCookie,
  value: string,
  age: number,
): string {
  if (
    (value && !validOpaque(value)) ||
    !Number.isInteger(age) ||
    age < 0 ||
    age > 604800
  )
    throw new ChinaAuthError("INVALID");
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;
}
