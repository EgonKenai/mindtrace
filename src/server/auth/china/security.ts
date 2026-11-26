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
      new URL(request.url).origin !== this.origin ||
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
