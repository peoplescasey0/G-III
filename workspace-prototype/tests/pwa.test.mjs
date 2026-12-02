import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

async function load() {
  const source = await readFile(new URL("../src/pwa.ts", import.meta.url), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript,${encodeURIComponent(js)}`);
}

const { installTargetFor, installInstructions, canRegisterServiceWorker, isIosInstallable, isAndroidBrowser } =
  await load();

const iphone =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const android =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";
const desktop =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const ipadDesktopUa =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";

const base = { standalone: false, hasPrompt: false, secureContext: false, maxTouchPoints: 0, userAgent: desktop };

test("an installed phone is not offered installation again", () => {
  assert.equal(installTargetFor({ ...base, standalone: true, userAgent: iphone, maxTouchPoints: 5 }), "installed");
  assert.equal(installInstructions("installed"), null);
});

test("iPhone and iPad are sent to the share sheet, never to a prompt", () => {
  assert.equal(installTargetFor({ ...base, userAgent: iphone, maxTouchPoints: 5 }), "ios");
  assert.match(installInstructions("ios"), /Add to Home Screen/);
  assert.equal(isIosInstallable(ipadDesktopUa, 5), true);
  assert.equal(isIosInstallable(desktop, 0), false);
});

test("a LAN HTTP address explains why Android cannot install yet", () => {
  assert.equal(isAndroidBrowser(android), true);
  assert.equal(
    installTargetFor({ ...base, userAgent: android, maxTouchPoints: 5, secureContext: false }),
    "android-needs-https",
  );
  assert.match(installInstructions("android-needs-https"), /HTTPS/);
  assert.equal(
    installTargetFor({ ...base, userAgent: android, maxTouchPoints: 5, secureContext: true }),
    "android",
  );
});

test("a captured beforeinstallprompt wins on every platform", () => {
  for (const userAgent of [iphone, android, desktop]) {
    assert.equal(installTargetFor({ ...base, userAgent, hasPrompt: true, maxTouchPoints: 5 }), "android");
  }
  assert.match(installInstructions("desktop"), /address bar/);
});

test("service workers only register in production secure contexts", () => {
  assert.equal(canRegisterServiceWorker({ hasServiceWorker: true, secureContext: true, production: true }), true);
  assert.equal(canRegisterServiceWorker({ hasServiceWorker: true, secureContext: false, production: true }), false);
  assert.equal(canRegisterServiceWorker({ hasServiceWorker: true, secureContext: true, production: false }), false);
  assert.equal(canRegisterServiceWorker({ hasServiceWorker: false, secureContext: true, production: true }), false);
});

test("the manifest carries the installable essentials and the worker never caches the guest API", async () => {
  const manifest = JSON.parse(await readFile(new URL("../public/manifest.webmanifest", import.meta.url), "utf8"));
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/");
  const sizes = manifest.icons.map((icon) => icon.sizes);
  assert.ok(sizes.includes("192x192"), "needs a 192px icon");
  assert.ok(sizes.includes("512x512"), "needs a 512px icon");
  assert.ok(manifest.icons.some((icon) => icon.purpose === "maskable"));

  const worker = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
  assert.match(worker, /url\.pathname\.startsWith\("\/api\/"\)/, "guest API must bypass the cache");
  assert.match(worker, /request\.mode === "navigate"/, "navigations fall back to the cached shell");
});
