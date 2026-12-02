import assert from "node:assert/strict";
import test from "node:test";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { createLanTlsProxy, tlsPortFor } from "../lan-tls-proxy.mjs";
import { generateCertificates, opensslAvailable } from "../lan-tls.mjs";

test("the HTTPS port defaults to the HTTP port plus one and honours the override", () => {
  assert.equal(tlsPortFor(5173, {}), 5174);
  assert.equal(tlsPortFor("8080", {}), 8081);
  assert.equal(tlsPortFor(5173, { POSTCARD_TLS_PORT: "9443" }), 9443);
  assert.equal(tlsPortFor(5173, { POSTCARD_TLS_PORT: "not-a-port" }), 5174);
  assert.equal(tlsPortFor(5173, { POSTCARD_TLS_PORT: "70000" }), 5174);
});

async function listen(server, port = 0) {
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return server.address().port;
}

/** Close a server without waiting on sockets the test already destroyed. */
async function close(server) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

function trackSockets(server, sockets) {
  const track = (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  };
  server.on("connection", track);
  server.on("secureConnection", track);
}

test("HTTPS requests are forwarded to the plain HTTP studio, upgrades included", { skip: !opensslAvailable(), timeout: 15000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "postcard-proxy-"));
  const seen = [];
  const upstream = http.createServer((request, response) => {
    seen.push({ url: request.url, forwarded: request.headers["x-forwarded-proto"], host: request.headers.host });
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("studio");
  });
  upstream.on("upgrade", (request, socket) => {
    seen.push({ upgrade: request.url });
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
  });
  const sockets = new Set();
  trackSockets(upstream, sockets);
  const upstreamPort = await listen(upstream);
  const { caCert, serverCert, serverKey } = generateCertificates({ directory, hosts: ["127.0.0.1"], hostname: "test" });
  const proxy = createLanTlsProxy({
    cert: fs.readFileSync(serverCert),
    key: fs.readFileSync(serverKey),
    targetPort: upstreamPort,
  });
  trackSockets(proxy, sockets);
  const proxyPort = await listen(proxy);
  try {
    const ca = fs.readFileSync(caCert);
    const status = await new Promise((resolve, reject) => {
      const request = https.request(
        { host: "127.0.0.1", port: proxyPort, path: "/api/guest/status", ca, servername: "localhost" },
        (response) => {
          let body = "";
          response.on("data", (chunk) => (body += chunk));
          response.on("end", () => resolve({ code: response.statusCode, body }));
        },
      );
      request.on("error", reject);
      request.end();
    });
    assert.equal(status.code, 200);
    assert.equal(status.body, "studio");
    assert.equal(seen.at(-1).url, "/api/guest/status");
    assert.equal(seen.at(-1).forwarded, "https", "the studio is told the browser used HTTPS");
    assert.match(seen.at(-1).host, /^127\.0\.0\.1:\d+$/, "the LAN Host header is preserved");

    const upgrade = await new Promise((resolve, reject) => {
      const socket = tls.connect({ host: "127.0.0.1", port: proxyPort, ca, servername: "localhost", rejectUnauthorized: false });
      let reply = "";
      socket.on("connect", () => {
        socket.write(
          "GET /api/guest/display/linux HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
        );
      });
      socket.on("data", (chunk) => {
        reply += chunk.toString("latin1");
        if (reply.includes("\r\n\r\n")) {
          socket.destroy();
          resolve(reply);
        }
      });
      socket.on("error", reject);
      setTimeout(() => reject(new Error("no upgrade reply")), 3000).unref();
    });
    assert.match(upgrade, /^HTTP\/1\.1 101/);
    assert.equal(seen.at(-1).upgrade, "/api/guest/display/linux");

    const fingerprint = new crypto.X509Certificate(ca).fingerprint256;
    assert.match(fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  } finally {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    await close(proxy);
    await close(upstream);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
