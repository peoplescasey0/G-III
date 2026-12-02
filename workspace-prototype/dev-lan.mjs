#!/usr/bin/env node
/**
 * One-command LAN mode: `npm run dev:lan`.
 *
 * Binds the dev server to 0.0.0.0, lets Vite accept the PC's LAN hostnames, and
 * prints the exact URL to open on a phone. Guest VNC, QMP and swtpm stay on
 * 127.0.0.1; only the web UI and guest API are reachable from the LAN.
 *
 * Pass `--https` (or `npm run dev:lan:https`, or POSTCARD_LAN_TLS=1) to mint and
 * use a local certificate authority for this PC's LAN addresses. Android Chrome
 * only installs a PWA from HTTPS, so the phone trusts that CA once and the
 * studio becomes installable; the CA download is served on the same origin.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LAN_PORT, LAN_ACCESS_ENV, lanAddresses, lanHostAllowlist, lanUrls } from "./lan-access.mjs";
import {
  ANDROID_CA_STEPS,
  CA_DOWNLOAD_PATH,
  IOS_CA_STEPS,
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

process.env[LAN_ACCESS_ENV] = "1";
process.env.__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS = lanHostAllowlist(addresses).join(",");

console.log(useHttps ? "Post Card OS · LAN mode (trusted HTTPS)" : "Post Card OS · LAN mode");
console.log("  web UI + guest API: this local network only");
console.log("  guest VNC, QMP and swtpm: 127.0.0.1 only, never on the LAN");

if (useHttps) {
  const directory = tlsDirectory(workspaceDir);
  const files = certificatePaths(directory);
  if (!hasCertificates(directory)) {
    if (!opensslAvailable()) {
      console.error("\n  openssl was not found, so the LAN certificate cannot be minted.");
      console.error("  Install OpenSSL, or run `npm run dev:lan` without --https.\n");
      process.exit(1);
    }
    const minted = generateCertificates({ directory, hosts: addresses });
    console.log(`  minted a local CA and server certificate for ${minted.sans}`);
    console.log("  (kept in workspace-prototype/.postcard-tls/, which git ignores)");
  }
  process.env.POSTCARD_TLS_CERT = files.serverCert;
  process.env.POSTCARD_TLS_KEY = files.serverKey;
  process.env.POSTCARD_TLS_CA = files.caCert;

  const secureUrls = tlsUrls(port, addresses);
  if (secureUrls.length === 0) {
    console.log("  no private LAN address found — connect Wi-Fi or Ethernet, then rerun");
  } else {
    for (const url of secureUrls) console.log(`  open on your phone: ${url}`);
    console.log(`  install the CA on the phone once: ${secureUrls[0]}${CA_DOWNLOAD_PATH}`);
    console.log("  android:", ANDROID_CA_STEPS.map((step, index) => `${index + 1}) ${step}`).join("  "));
    console.log("  iphone:", IOS_CA_STEPS.map((step, index) => `${index + 1}) ${step}`).join("  "));
  }
} else if (urlsOrNone().length === 0) {
  console.log("  no private LAN address found — connect Wi-Fi or Ethernet, then rerun");
} else {
  for (const url of urlsOrNone()) console.log(`  open on your phone: ${url}`);
  console.log("  android install needs HTTPS: rerun with --https (npm run dev:lan:https)");
}

function urlsOrNone() {
  return lanUrls(port, addresses);
}

console.log(`  firewall: allow TCP ${port} on this PC (Windows prompt or: sudo ufw allow ${port}/tcp)`);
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

child.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    child.kill(signal);
  });
}
