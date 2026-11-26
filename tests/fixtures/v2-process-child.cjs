/* Offline subprocess fixture. Never opens network connections or reads credentials. */
switch (process.argv[2]) {
  case "diagnostic-failure":
    process.stdout.write(
      JSON.stringify({
        stage: "connection_open",
        status: "failed",
        failureStage: "connection_open",
        lastSuccessfulStage: "payload_validation",
        errorCategory: "authentication_failed",
        sqlState: "28P01",
        password: "DO_NOT_PERSIST",
        hostMatch: false,
        systemIdentifierChecked: false,
      }),
    );
    process.exitCode = 1;
    break;
  case "blocked-input":
    setTimeout(() => process.exit(0), 2000);
    break;
  case "slow-exit":
    setTimeout(() => process.exit(0), 2000);
    break;
  default:
    process.stdout.write("OFFLINE_OK");
}
