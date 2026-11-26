import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
registerHooks({
  resolve(specifier, context, nextResolve) {
    const base = specifier.startsWith("@/")
      ? path.join(root, "src", specifier.slice(2))
      : specifier.startsWith(".") && context.parentURL?.startsWith("file:")
        ? fileURLToPath(new URL(specifier, context.parentURL))
        : undefined;
    if (base && base.startsWith(root + path.sep)) {
      const resolved = [base, `${base}.ts`, path.join(base, "index.ts")].find(
        (p) => existsSync(p) && path.extname(p) === ".ts",
      );
      if (resolved)
        return { shortCircuit: true, url: pathToFileURL(resolved).href };
    }
    return nextResolve(specifier, context);
  },
});

async function hiddenInput(
  field: "email" | "code",
  signal: AbortSignal,
  cancelled: () => Error,
): Promise<string> {
  if (
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    !process.stdin.setRawMode
  )
    throw new Error("INTERACTIVE_TERMINAL_REQUIRED");
  process.stdout.write(
    field === "email"
      ? "Dedicated TEST mailbox (hidden): "
      : "Received TEST OTP (hidden): ",
  );
  return new Promise((resolve, reject) => {
    let value = "";
    const previousRaw = process.stdin.isRaw;
    const finish = (result?: string) => {
      process.stdin.off("data", data);
      signal.removeEventListener("abort", abort);
      process.stdin.setRawMode(previousRaw);
      process.stdin.pause();
      process.stdout.write("\n");
      if (result === undefined) reject(cancelled());
      else resolve(result);
      value = "";
    };
    const abort = () => finish();
    const data = (chunk: Buffer) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\u0003" || char === "\u0004") {
          finish();
          return;
        }
        if (char === "\r" || char === "\n") {
          finish(value);
          return;
        }
        if (char === "\b" || char === "\u007f") value = value.slice(0, -1);
        else if (/^[\x20-\x7e]$/.test(char)) value += char;
        else {
          finish();
          return;
        }
        if (value.length > 254) {
          finish();
          return;
        }
      }
    };
    signal.addEventListener("abort", abort, { once: true });
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", data);
    if (signal.aborted) abort();
  });
}

try {
  const runner = (await import(
    pathToFileURL(path.join(root, "scripts/cloudbase-auth-protocol-runner.ts"))
      .href
  )) as typeof import("./cloudbase-auth-protocol-runner");
  const emit = (
    event: import("./cloudbase-auth-protocol-runner").ProtocolEvent,
  ) => process.stdout.write(runner.formatEvent(event) + "\n");
  const args = process.argv.slice(2);
  if (args.length === 0 || (args.length === 1 && args[0] === "--offline")) {
    process.stdout.write(
      '[MindTrace CloudBase Auth Protocol] {"stage":"setup","mode":"offline","externalRequests":0}\n',
    );
    for (const operation of ["register", "login"] as const) {
      const result = await runner.runProtocol({
        ...runner.offlineFixture(),
        operation,
        emit,
      });
      if (!result.passed) {
        process.exitCode = 1;
        break;
      }
    }
  } else {
    const selected = runner.liveConfiguration(process.env, args);
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      throw new Error("INTERACTIVE_TERMINAL_REQUIRED");
    process.stdout.write(
      '[MindTrace CloudBase Auth Protocol] {"stage":"setup","mode":"live"}\n',
    );
    const { createCloudBaseFetchTransport } = (await import(
      pathToFileURL(
        path.join(
          root,
          "src/server/auth/providers/cloudbase-http-transport.ts",
        ),
      ).href
    )) as typeof import("../src/server/auth/providers/cloudbase-http-transport");
    const result = await runner.runProtocol({
      ...selected,
      transport: createCloudBaseFetchTransport(globalThis.fetch),
      input: (field, signal) =>
        hiddenInput(field, signal, runner.cancelledInput),
      emit,
    });
    process.exitCode = result.passed ? 0 : 1;
  }
} catch {
  process.stdout.write(
    '[MindTrace CloudBase Auth Protocol] {"stage":"setup","status":"failed","errorCategory":"configuration_or_authorization_rejected"}\n',
  );
  process.exitCode = 1;
}
