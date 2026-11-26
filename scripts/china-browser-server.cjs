/* eslint-disable @typescript-eslint/no-require-imports -- Closed Node HTTPS harness. */
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const loadSource = require("./china-browser-source.cjs");
function certificate() {
  const pwsh =
    "C:\\Program Files\\WindowsApps\\OpenAI.CodexPrimaryRuntime.v26-1119-907-0_26.1119.907.0_x64__3k8sg7r9htsxt\\dependencies\\native\\powershell\\pwsh.exe";
  if (!fs.existsSync(pwsh)) throw new Error("EXISTING_POWERSHELL7_REQUIRED");
  const script =
    "$ErrorActionPreference='Stop'; $rsa=[Security.Cryptography.RSA]::Create(2048); $cert=$null; try { $req=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=127.0.0.1',$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1); $san=[Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new(); $san.AddIpAddress([Net.IPAddress]::Parse('127.0.0.1')); $req.CertificateExtensions.Add($san.Build()); $cert=$req.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-1),[DateTimeOffset]::UtcNow.AddHours(4)); $data=@{key=$rsa.ExportPkcs8PrivateKeyPem();cert=$cert.ExportCertificatePem()}; [Console]::Out.Write(($data|ConvertTo-Json -Compress)) } finally {if($cert){$cert.Dispose()};$rsa.Dispose()}";
  // Anonymous child pipes only: never a terminal, file, store or command-line key.
  const result = spawnSync(
    pwsh,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    {
      env: require("./china-browser-build.cjs").safeEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      timeout: 20000,
    },
  );
  if (result.status !== 0) throw new Error("EPHEMERAL_CERTIFICATE_FAILED");
  let parsed;
  try {
    parsed = JSON.parse(result.stdout.toString("utf8").replace(/^\uFEFF/, ""));
  } finally {
    result.stdout.fill(0);
  }
  const { key: privateKey, cert } = parsed;
  const x509 = new crypto.X509Certificate(cert);
  if (
    x509.checkIP("127.0.0.1") !== "127.0.0.1" ||
    !x509.checkPrivateKey(crypto.createPrivateKey(privateKey))
  )
    throw new Error("CERTIFICATE_BINDING_FAILED");
  return { key: privateKey, cert };
}
async function serve(stage) {
  const origin = "https://127.0.0.1:9443";
  let handler;
  const server = https.createServer(certificate(), (req, res) => {
    if (
      req.socket.remoteAddress !== "127.0.0.1" ||
      req.headers.host !== "127.0.0.1:9443"
    ) {
      res.writeHead(400);
      res.end();
      return;
    }
    // Derive forwarding metadata ONLY from this loopback TLS listener.
    for (const name of Object.keys(req.headers))
      if (name.startsWith("x-forwarded-") || name === "forwarded")
        delete req.headers[name];
    req.headers["x-forwarded-proto"] = "https";
    if (!handler) {
      res.writeHead(503);
      res.end();
      return;
    }
    Promise.resolve(handler(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(9443, "127.0.0.1", resolve);
  });
  if (server.address().address !== "127.0.0.1")
    throw new Error("LISTENER_SCOPE_REJECTED");
  let app;
  try {
    const next = require(path.join(stage, "node_modules/next"));
    app = next({
      dev: false,
      dir: stage,
      hostname: "127.0.0.1",
      port: 9443,
      httpServer: server,
    });
    await app.prepare();
    handler = app.getRequestHandler();
    return {
      origin,
      load: loadSource(stage),
      close: async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await app.close();
      },
    };
  } catch (error) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    throw error;
  }
}
function mockProvider(config, run) {
  const verifications = new Map(),
    proofs = new Map(),
    users = new Map(),
    tokens = new Map(),
    counts = { send: 0, verify: 0, signin: 0, signup: 0 };
  const response = (value, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  const secret = () => crypto.randomBytes(32).toString("base64url");
  async function transport(request) {
    const url = new URL(request.url);
    if (
      url.origin !== `https://${config.environmentId}.api.tcloudbasegateway.com`
    )
      throw new Error("MOCK_TARGET_REJECTED");
    const body = request.body ? JSON.parse(request.body) : {},
      fail = () => response({ error: "invalid_proof" }, 400);
    if (url.pathname === "/auth/v1/verification") {
      counts.send++;
      if (!/^[a-z0-9-]+@example\.invalid$/.test(body.email)) return fail();
      const id = secret();
      verifications.set(id, {
        email: body.email,
        expires: Date.now() + 600000,
      });
      return response({ verification_id: id, expires_in: 600 });
    }
    if (url.pathname === "/auth/v1/verification/verify") {
      counts.verify++;
      const record = verifications.get(body.verification_id);
      if (
        !record ||
        record.expires < Date.now() ||
        body.verification_code !== "123456"
      )
        return fail();
      verifications.delete(body.verification_id);
      const token = secret();
      proofs.set(token, record);
      return response({ verification_token: token, expires_in: 600 });
    }
    if (
      url.pathname === "/auth/v1/signup" ||
      url.pathname === "/auth/v1/signin"
    ) {
      const signup = url.pathname.endsWith("signup");
      counts[signup ? "signup" : "signin"]++;
      const proof = proofs.get(body.verification_token);
      if (!proof || proof.expires < Date.now()) return fail();
      proofs.delete(body.verification_token);
      let subject = users.get(proof.email);
      if (signup) {
        if (subject || body.email !== proof.email) return fail();
        subject = `fictional-browser-${run}-${secret()}`;
        users.set(proof.email, subject);
      } else if (!subject) return fail();
      const access = secret(),
        refresh = secret();
      tokens.set(access, subject);
      return response({
        token_type: "Bearer",
        access_token: access,
        refresh_token: refresh,
        expires_in: 3600,
        sub: subject,
      });
    }
    const subject = tokens.get(
      (request.headers.Authorization ?? "").replace(/^Bearer /, ""),
    );
    if (!subject) return fail();
    if (url.pathname === "/auth/v1/token/introspect")
      return response({
        token_type: "Bearer",
        client_id: config.clientId,
        sub: subject,
        scope: "user",
      });
    if (url.pathname === "/auth/v1/user/me")
      return response({
        sub: subject,
        status: "ACTIVE",
        internal_user_type: "generalUser",
      });
    throw new Error("UNEXPECTED_MOCK_OPERATION");
  }
  return { transport, counts };
}
module.exports = { serve, mockProvider };
