/* eslint-disable @typescript-eslint/no-require-imports -- Test-process TCP boundary guard. */
const net = require("node:net");
function permitted(input) {
  const args = Array.isArray(input[0]) ? input[0] : input;
  const a = args[0];
  let host, port;
  if (a && typeof a === "object") {
    if (a.path || a.socketPath) return false;
    host = a.host ?? "localhost";
    port = Number(a.port);
  } else {
    port = Number(a);
    host = typeof args[1] === "string" ? args[1] : "localhost";
  }
  const target = require("./postgres-test-targets.cjs").selected(process.env);
  return host === "127.0.0.1" && [9443, target.port].includes(port);
}
function install() {
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    if (!permitted(args)) {
      const e = new Error("CLOSED_TEST_OUTBOUND_REJECTED");
      e.code = "CLOSED_TEST_OUTBOUND_REJECTED";
      throw e;
    }
    return connect.apply(this, args);
  };
  return () => {
    net.Socket.prototype.connect = connect;
  };
}
module.exports = { permitted, install };
