import { runChinaWebRuntimePreflightCli } from "../src/server/china-runtime/preflight";

const exitCode = runChinaWebRuntimePreflightCli({
  argv: process.argv.slice(2),
  env: process.env,
});

process.exitCode = exitCode;
