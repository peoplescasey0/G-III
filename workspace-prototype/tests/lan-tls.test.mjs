import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ANDROID_CA_STEPS,
  CA_DOWNLOAD_PATH,
  buildSubjectAltNames,
  certificatePaths,
  generateCertificates,
  hasCertificates,
  opensslAvailable,
  opensslPlan,
  tlsUrls,
} from "../lan-tls.mjs";

test("the certificate covers loopback, the LAN addresses and the mDNS name", () => {
  const sans = buildSubjectAltNames(["192.168.1.50", "10.0.0.7", "192.168.1.50", ""], "casey-pc");
  const parts = sans.split(",");
  assert.ok(parts.includes("DNS:localhost"));
  assert.ok(parts.includes("IP:127.0.0.1"));
  assert.ok(parts.includes("IP:192.168.1.50"));
  assert.ok(parts.includes("IP:10.0.0.7"));
  assert.ok(parts.includes("DNS:casey-pc"));
  assert.ok(parts.includes("DNS:casey-pc.local"));
  assert.equal(parts.filter((part) => part === "IP:192.168.1.50").length, 1, "no duplicate addresses");
  assert.ok(!sans.includes(",,"), "empty hosts are skipped");
});

test("an IPv6 address is a SAN IP and a dotted hostname is not expanded", () => {
  const parts = buildSubjectAltNames(["fe80::1", "nas.home.arpa"], "pc").split(",");
  assert.ok(parts.includes("IP:fe80::1"));
  assert.ok(parts.includes("DNS:nas.home.arpa"));
  assert.ok(!parts.includes("DNS:nas.home.arpa.local"), "a dotted hostname gets no .local alias");
  assert.ok(parts.includes("DNS:pc.local"), "a bare hostname also gets its mDNS name");
});

test("certificates count as present only when CA, leaf and key all exist", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "postcard-tls-"));
  try {
    const files = certificatePaths(directory);
    assert.equal(hasCertificates(directory), false);
    fs.writeFileSync(files.caCert, "ca");
    fs.writeFileSync(files.serverCert, "leaf");
    assert.equal(hasCertificates(directory), false, "missing server key must not count");
    fs.writeFileSync(files.serverKey, "key");
    assert.equal(hasCertificates(directory), true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("the openssl plan mints a CA, a CSR, then a CA-signed leaf with the SANs", () => {
  const plan = opensslPlan({ directory: "/tmp/tls", sans: "DNS:localhost,IP:192.168.1.50" });
  const [ca, csr, sign] = plan.commands;
  assert.equal(ca[0], "req");
  assert.ok(ca.includes("-x509"));
  assert.ok(ca.includes("-addext"));
  assert.ok(ca.includes("basicConstraints=critical,CA:TRUE"));
  assert.equal(csr[0], "req");
  assert.ok(csr.includes("-new") && !csr.includes("-x509"));
  assert.equal(sign[0], "x509");
  assert.ok(sign.includes("-CA"), "the leaf is signed by the CA");
  assert.ok(sign.includes("-CAcreateserial"));
  assert.ok(plan.extFileContents.includes("subjectAltName=DNS:localhost,IP:192.168.1.50"));
  assert.ok(plan.extFileContents.includes("extendedKeyUsage=serverAuth"));
});

test("generation writes the extension file and runs every openssl step in order", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "postcard-tls-gen-"));
  const calls = [];
  try {
    const result = generateCertificates({
      directory,
      hosts: ["192.168.1.50"],
      hostname: "casey-pc",
      run: (args) => calls.push(args[0]),
    });
    assert.deepEqual(calls, ["req", "req", "x509"]);
    assert.ok(result.sans.includes("IP:192.168.1.50"));
    assert.ok(fs.existsSync(path.join(directory, "server-ext.cnf")));
    assert.equal(fs.statSync(directory).mode & 0o777, 0o700, "the key directory stays private");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("the phone is pointed at the served CA and the HTTPS URL", () => {
  assert.equal(CA_DOWNLOAD_PATH, "/postcard-ca.crt");
  assert.ok(ANDROID_CA_STEPS.some((step) => step.includes("CA certificate")));
  assert.deepEqual(tlsUrls(5173, ["192.168.1.50"], "casey-pc"), [
    "https://192.168.1.50:5173",
    "https://casey-pc.local:5173",
  ]);
});

test("openssl availability is a boolean instead of a throw", () => {
  assert.equal(typeof opensslAvailable(() => "OpenSSL 3"), "boolean");
  assert.equal(
    opensslAvailable(() => {
      throw new Error("missing");
    }),
    false,
  );
  assert.ok(["boolean"].includes(typeof opensslAvailable()));
});
