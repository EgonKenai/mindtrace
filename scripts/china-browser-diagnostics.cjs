function launchFailure(error) {
  // Inspect in memory only. Never return message, stack, logs, paths or environment.
  const text = typeof error?.message === "string" ? error.message : "";
  const code = error?.code;
  const category =
    /user.?data|profile directory|mkdtemp|temporary directory/i.test(text) &&
    /EACCES|EPERM|ENOENT|access|permission|create/i.test(text)
      ? "browser_temp_directory_failed"
      : /executable.*(?:doesn.t exist|does not exist|not found|missing)|distribution.*not found|ENOENT/i.test(
            text,
          )
        ? "browser_executable_missing"
        : code === "EACCES" ||
            code === "EPERM" ||
            /access denied|permission denied|operation not permitted/i.test(
              text,
            )
          ? "browser_permission_denied"
          : error?.name === "TimeoutError" ||
              /timed out|timeout.*exceeded/i.test(text)
            ? "browser_launch_timeout"
            : /missing.*(?:dependencies|libraries)|error while loading shared libraries|\.dll.*(?:missing|not found)|side.by.side configuration/i.test(
                  text,
                )
              ? "browser_runtime_dependency_missing"
              : /process.*exit|browser.*closed|Target.*closed/i.test(text)
                ? "browser_process_exited"
                : "browser_launch_other";
  const found = text.match(/exitCode[=:]\s*(-?\d{1,3})(?:\D|$)/);
  const exit = Number.isInteger(error?.exitCode)
    ? error.exitCode
    : found
      ? Number(found[1])
      : null;
  return {
    stage: "chromium_start",
    errorCategory: category,
    exitCode: Number.isInteger(exit) && Math.abs(exit) <= 255 ? exit : null,
    launchAttempted: true,
    browserStarted: false,
  };
}
async function launch(chromium, record) {
  record({
    stage: "chromium_start",
    status: "start",
    launchAttempted: true,
    browserStarted: false,
    exitCode: null,
  });
  try {
    const browser = await chromium.launch({
      headless: true,
      channel: "chrome",
      timeout: 30000,
    });
    record({
      stage: "chromium_start",
      status: "success",
      launchAttempted: true,
      browserStarted: true,
      exitCode: null,
    });
    return browser;
  } catch (error) {
    record({ ...launchFailure(error), status: "failed" });
    throw new Error("BROWSER_START_FAILED");
  }
}
module.exports = { launch, launchFailure };
