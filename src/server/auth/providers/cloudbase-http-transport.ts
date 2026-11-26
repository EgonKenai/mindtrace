import "server-only";

import { AuthProviderError } from "./contracts";

export interface CloudBaseHttpRequest {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal: AbortSignal;
}
export type CloudBaseHttpTransport = (
  request: CloudBaseHttpRequest,
) => Promise<Response>;

// No default global fetch or import-time request: trusted composition must opt in.
export function createCloudBaseFetchTransport(
  fetcher: typeof globalThis.fetch,
): CloudBaseHttpTransport {
  return (request) =>
    fetcher(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      signal: request.signal,
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
}

export async function readCloudBaseJson(
  response: Response,
  signal: AbortSignal,
): Promise<unknown> {
  if (
    !/^application\/json(?:\s*;|$)/i.test(
      response.headers.get("content-type") ?? "",
    ) ||
    !response.body
  )
    throw new AuthProviderError("AUTH_PROVIDER_UNAVAILABLE");
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32768) {
        void reader.cancel().catch(() => undefined);
        throw new AuthProviderError("AUTH_PROVIDER_UNAVAILABLE");
      }
      chunks.push(value);
    }
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    ) as unknown;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}
