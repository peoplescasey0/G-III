#!/usr/bin/env node
/**
 * One-command LAN mode: `npm run dev:lan`.
 *
 * Binds the dev server to 0.0.0.0, lets Vite accept the PC's LAN hostnames, and
 * prints the exact URLs to open on a phone. Guest VNC, QMP and swtpm stay on
 * 127.0.0.1; only the web UI and guest API are reachable from the LAN.
 *
 * `--https` (or `npm run dev:lan:https`, or POSTCARD_LAN_TLS=1) adds an HTTPS
 * front door on `PORT + 1` signed by a local CA, because Android Chrome only
 * installs a PWA from HTTPS. The plain HTTP port keeps serving the same studio,
 * so a phone with a half-installed certificate still has a way back — and the
 * CA itself is downloadable over that plain HTTP port.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LAN_PORT, LAN_ACCESS_ENV, lanAddresses, lanHostAllowlist, lanUrls } from "./lan-access.mjs";
import { createLanTlsProxy, tlsPortFor } from "./lan-tls-proxy.mjs";
import {
  ANDROID_CA_STEPS,
  CA_DOWNLOAD_PATH,
  IOS_CA_STEPS,
  certificateFingerprint,
  certificatePaths,
  generateCertificates,
  hasCertificates,
  opensslAvailable,
  tlsDirectory,
  tlsUrls,
} from "./lan-tls.mjs";

const workspaceDir = path.dirname(fileURLToPath(import.meta.url));
process.chdir(workspaceDir);

const port = Number(process.env.PORT || DEFAULT_LAN_PORT);
const addresses = lanAddresses();
const useHttps = process.argv.includes("--https") || process.env.POSTCARD_LAN_TLS === "1";
const httpUrls = lanUrls(port, addresses);

process.env[LAN_ACCESS_ENV] = "1";
process.env.__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS = lanHostAllowlist(addresses).join(",");

/** Mint (or reuse) the local CA and server certificate, and describe it. */
function prepareCertificates() {
  const directory = tlsDirectory(workspaceDir);
  const files = certificatePaths(directory);
  const minted = !hasCertificates(directory);
  if (minted) {
    if (!opensslAvailable()) {
      console.error("\n  openssl was not found, so the LAN certificate cannot be minted.");
      console.error("  Install OpenSSL, or run `npm run dev:lan` without --https.\n");
      process.exit(1);
    }
    const result = generateCertificates({ directory, hosts: addresses });
    console.log(`  minted a local CA and server certificate for ${result.sans}`);
    console.log("  (kept in workspace-prototype/.postcard-tls/, which git ignores)");
    console.log(`  CA SHA-256 fingerprint: ${certificateFingerprint(files.caCert)}`);
  }
  // Served over plain HTTP too, so the CA is still reachable if TLS is broken.
  process.env.POSTCARD_TLS_CA = files.caCert;
  return files;
}

console.log(useHttps ? "Post Card OS · LAN mode (trusted HTTPS)" : "Post Card OS · LAN mode");
console.log("  web UI + guest API: this local network only");
console.log("  guest VNC, QMP and swtpm: 127.0.0.1 only, never on the LAN");

const tlsPort = useHttps ? tlsPortFor(port) : null;
const files = useHttps ? prepareCertificates() : null;
const tlsUrlList = useHttps ? tlsUrls(tlsPort, addresses) : [];

if (addresses.length === 0) {
  console.log("  no private LAN address found — connect Wi-Fi or Ethernet, then rerun");
} else if (useHttps) {
  for (const url of tlsUrlList) console.log(`  installable over HTTPS: ${url}`);
  for (const url of httpUrls) console.log(`  plain HTTP fallback (no install): ${url}`);
  console.log(`  install the CA once — download it over HTTP: ${httpUrls[0]}${CA_DOWNLOAD_PATH}`);
  console.log("  android:", ANDROID_CA_STEPS.map((step, index) => `${index + 1}) ${step}`).join("  "));
  console.log("  iphone:", IOS_CA_STEPS.map((step, index) => `${index + 1}) ${step}`).join("  "));
  console.log("  if the certificate install goes wrong: open the plain HTTP URL, delete the CA on the phone, retry");
} else {
  for (const url of httpUrls) console.log(`  open on your phone: ${url}`);
  console.log("  android install needs HTTPS: rerun with --https (npm run dev:lan:https)");
}

console.log(`  firewall: allow TCP ${port}${useHttps ? ` and ${tlsPort}` : ""} on this PC (Windows prompt or: sudo ufw allow ${port}/tcp)`);
console.log("  Ctrl+C stops the studio\n");

const child = spawn(
  process.execPath,
  [
    path.join(workspaceDir, "node_modules", "vite", "bin", "vite.js"),
    "--host",
    "0.0.0.0",
    "--port",
    String(port),
    "--strictPort",
  ],
  { cwd: workspaceDir, stdio: "inherit", env: process.env },
);

let proxy = null;
if (files) {
  proxy = createLanTlsProxy({
    cert: fs.readFileSync(files.serverCert),
    key: fs.readFileSync(files.serverKey),
    targetPort: port,
  });
  proxy.on("error", (error) => {
    console.error(`  HTTPS front door failed on port ${tlsPort}: ${error.message}`);
    console.error("  the plain HTTP URL above still works.");
  });
  proxy.listen(tlsPort, "0.0.0.0", () => {
    console.log(`  HTTPS front door ready on port ${tlsPort} → 127.0.0.1:${port}\n`);
  });
}

function shutdown() {
  proxy?.close();
  child.kill("SIGTERM");
}

child.on("exit", (code) => {
  proxy?.close();
  process.exit(code ?? 0);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, shutdown);
}
