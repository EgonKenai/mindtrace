import { runChinaDeletionWorkerCli } from "../src/server/china-runtime/deletion-worker-host";

const controller = new AbortController();

const handleSignal = () => {
  controller.abort();
};

process.once("SIGINT", handleSignal);
process.once("SIGTERM", handleSignal);

const exitCode = await runChinaDeletionWorkerCli({
  argv: process.argv.slice(2),
  env: process.env,
  signal: controller.signal,
});

process.exitCode = exitCode;
