import "server-only";
import { ChinaAuthError } from "./security";

export async function readChinaAuthJson(request: Request): Promise<unknown> {
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    throw new ChinaAuthError("INVALID");
  const reader = request.body?.getReader();
  if (!reader) throw new ChinaAuthError("INVALID");
  let timer: ReturnType<typeof setTimeout> | undefined,
    onAbort: (() => void) | undefined;
  try {
    const interrupted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new ChinaAuthError("INVALID"));
      request.signal.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(onAbort, 5000);
      if (request.signal.aborted) onAbort();
    });
    const read = async () => {
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > 2048) throw new ChinaAuthError("INVALID");
        chunks.push(chunk.value);
      }
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
      );
    };
    return await Promise.race([read(), interrupted]);
  } catch {
    throw new ChinaAuthError("INVALID");
  } finally {
    clearTimeout(timer);
    if (onAbort) request.signal.removeEventListener("abort", onAbort);
    void reader
      .cancel()
      .catch(() => {})
      .finally(() => {
        try {
          reader.releaseLock();
        } catch {
          /* Pending read cancellation is best-effort. */
        }
      });
  }
}
