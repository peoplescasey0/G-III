/**
 * Trusted HTTPS for LAN mode.
 *
 * Android Chrome only installs a PWA from HTTPS with a certificate the phone
 * trusts, so `npm run dev:lan --https` mints a small local certificate
 * authority and a server certificate for this PC's LAN addresses. Install the
 * CA once on the phone (the dev server serves it at /postcard-ca.crt) and the
 * studio's manifest, icons and service worker all count as secure.
 *
 * Nothing here touches the network: the key material lives in
 * `workspace-prototype/.postcard-tls/`, which is git-ignored, and QEMU's VNC,
 * QMP and swtpm ports stay on 127.0.0.1 whatever the web UI does.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const TLS_DIR_NAME = ".postcard-tls";
export const CA_CERT_NAME = "postcard-ca.crt";
export const CA_KEY_NAME = "postcard-ca.key";
export const SERVER_CERT_NAME = "postcard-server.crt";
export const SERVER_KEY_NAME = "postcard-server.key";
export const CA_DOWNLOAD_PATH = "/postcard-ca.crt";

export function tlsDirectory(root) {
  return path.join(root, TLS_DIR_NAME);
}

export function certificatePaths(directory) {
  return {
    directory,
    caCert: path.join(directory, CA_CERT_NAME),
    caKey: path.join(directory, CA_KEY_NAME),
    serverCert: path.join(directory, SERVER_CERT_NAME),
    serverKey: path.join(directory, SERVER_KEY_NAME),
  };
}

/**
 * Subject alternative names for the certificate: every private address of this
 * PC plus its hostname and mDNS name, so `https://192.168.1.5:5173` and
 * `https://casey-pc.local:5173` both validate once the CA is installed.
 */
export function buildSubjectAltNames(hosts, hostname = os.hostname()) {
  const entries = new Set(["DNS:localhost", "IP:127.0.0.1", "IP:::1"]);
  const cleanHostname = String(hostname || "").trim();
  if (cleanHostname) {
    entries.add(`DNS:${cleanHostname}`);
    if (!cleanHostname.includes(".")) entries.add(`DNS:${cleanHostname}.local`);
  }
  for (const host of hosts ?? []) {
    const value = String(host || "").trim();
    if (!value) continue;
    entries.add(/^\d+\.\d+\.\d+\.\d+$/.test(value) || value.includes(":") ? `IP:${value}` : `DNS:${value}`);
  }
  return [...entries].join(",");
}

export function hasCertificates(directory, exists = (file) => fs.existsSync(file)) {
  const files = certificatePaths(directory);
  return [files.caCert, files.serverCert, files.serverKey].every((file) => exists(file));
}

function extensionFile(sans) {
  return [
    "basicConstraints=CA:FALSE",
    "keyUsage=critical,digitalSignature,keyEncipherment",
    "extendedKeyUsage=serverAuth",
    `subjectAltName=${sans}`,
    "",
  ].join("\n");
}

/**
 * The openssl invocations, split out so tests can assert the shape without
 * running openssl: a self-signed CA, a server key + CSR, then a CA-signed leaf
 * carrying the LAN SANs.
 */
export function opensslPlan({ directory, sans }) {
  const files = certificatePaths(directory);
  const extFile = path.join(directory, "server-ext.cnf");
  return {
    files,
    extFile,
    commands: [
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-sha256",
        "-days",
        "825",
        "-nodes",
        "-keyout",
        files.caKey,
        "-out",
        files.caCert,
        "-subj",
        "/CN=Post Card LAN CA",
        "-addext",
        "basicConstraints=critical,CA:TRUE",
        "-addext",
        "keyUsage=critical,keyCertSign,cRLSign",
      ],
      [
        "req",
        "-new",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        files.serverKey,
        "-out",
        path.join(directory, "postcard-server.csr"),
        "-subj",
        "/CN=Post Card Studio",
      ],
      [
        "x509",
        "-req",
        "-in",
        path.join(directory, "postcard-server.csr"),
        "-CA",
        files.caCert,
        "-CAkey",
        files.caKey,
        "-CAcreateserial",
        "-out",
        files.serverCert,
        "-days",
        "825",
        "-sha256",
        "-extfile",
        extFile,
      ],
    ],
    extFileContents: extensionFile(sans),
  };
}

export function generateCertificates({
  directory,
  hosts,
  hostname = os.hostname(),
  run = (args) => execFileSync("openssl", args, { stdio: "pipe" }),
} = {}) {
  const sans = buildSubjectAltNames(hosts, hostname);
  const plan = opensslPlan({ directory, sans });
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  fs.writeFileSync(plan.extFile, plan.extFileContents, { mode: 0o600 });
  for (const args of plan.commands) run(args);
  return { ...plan.files, sans };
}

/** SHA-256 fingerprint of a PEM certificate, in the form phones display. */
export function certificateFingerprint(pemFile, read = (file) => fs.readFileSync(file)) {
  const certificate = new crypto.X509Certificate(read(pemFile));
  return certificate.fingerprint256;
}

export function opensslAvailable(check = () => execFileSync("openssl", ["version"], { stdio: "pipe" })) {
  try {
    check();
    return true;
  } catch {
    return false;
  }
}

/** Phone-side steps, printed by LAN mode and shown in the profile menu. */
export const ANDROID_CA_STEPS = [
  "On the phone open the CA link printed above (or download postcard-ca.crt)",
  "Android: Settings → Security → More security settings → Encryption & credentials → Install a certificate → CA certificate → choose the file",
  "Reload https://<LAN-IP>:<port> in Chrome, then Menu → Install app",
];

export const IOS_CA_STEPS = [
  "Download the CA, then Settings → General → VPN & Device Management → install the profile",
  "Settings → General → About → Certificate Trust Settings → enable full trust for Post Card LAN CA",
];

export function tlsUrls(port, addresses, hostname = os.hostname()) {
  const hosts = [...addresses];
  if (hostname) hosts.push(hostname.includes(".") ? hostname : `${hostname}.local`);
  return hosts.map((host) => `https://${host}:${port}`);
}
