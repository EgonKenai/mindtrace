"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- Node --require preloads must be CommonJS. */

// Local packaging/test subprocesses only; never included in the deployed function.
function deny() {
  const error = new Error("OFFLINE_NETWORK_BLOCKED");
  error.code = "OFFLINE_NETWORK_BLOCKED";
  throw error;
}
for (const name of ["http", "https"]) {
  const transport = require(`node:${name}`);
  transport.request = deny;
  transport.get = deny;
}
const net = require("node:net");
net.connect = deny;
net.createConnection = deny;
net.Socket.prototype.connect = deny;
require("node:tls").connect = deny;
require("node:http2").connect = deny;
const dns = require("node:dns");
for (const name of ["lookup", "resolve", "resolve4", "resolve6"]) {
  dns[name] = deny;
  dns.promises[name] = deny;
}
globalThis.fetch = deny;
