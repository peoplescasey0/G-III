/**
 * Install rules for the phone build of the studio.
 *
 * The studio is a PWA shell around a PC: the phone installs the desk, while
 * QEMU, VNC and the guest API stay on the host machine. Browsers only offer
 * installation from a secure context (HTTPS or localhost), which matters for
 * `npm run dev:lan` because `http://192.168.x.x` is not one.
 */
export const PWA_MANIFEST_PATH = "/manifest.webmanifest";
export const PWA_SERVICE_WORKER_PATH = "/sw.js";

export type InstallTarget = "installed" | "ios" | "android-needs-https" | "android" | "desktop";

export type InstallFacts = {
  /** `window.matchMedia("(display-mode: standalone)").matches` or iOS's navigator.standalone. */
  standalone: boolean;
  /** True once the browser fired `beforeinstallprompt` and we can ask it directly. */
  hasPrompt: boolean;
  /** `window.isSecureContext`. */
  secureContext: boolean;
  /** `navigator.maxTouchPoints`, used to tell phones from desktops. */
  maxTouchPoints: number;
  userAgent: string;
};

/** iPhone and iPad Safari install through Share → Add to Home Screen, with no prompt event. */
export function isIosInstallable(userAgent: string, maxTouchPoints: number): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return true;
  // iPadOS 13+ reports a desktop Safari UA; touch points give it away.
  return /Macintosh/i.test(userAgent) && maxTouchPoints > 1;
}

export function isAndroidBrowser(userAgent: string): boolean {
  return /Android/i.test(userAgent);
}

/**
 * What the install entry in the profile menu should do: prompt the browser,
 * explain the iOS share sheet, or explain that Android needs a trusted HTTPS
 * origin before Chrome will offer installation.
 */
export function installTargetFor(facts: InstallFacts): InstallTarget {
  if (facts.standalone) return "installed";
  if (facts.hasPrompt) return "android";
  if (isIosInstallable(facts.userAgent, facts.maxTouchPoints)) return "ios";
  if (isAndroidBrowser(facts.userAgent) && !facts.secureContext) return "android-needs-https";
  if (isAndroidBrowser(facts.userAgent)) return "android";
  return "desktop";
}

export function installInstructions(target: InstallTarget): string | null {
  switch (target) {
    case "installed":
      return null;
    case "ios":
      return "On this iPhone or iPad: tap Share, then “Add to Home Screen”. It opens full screen and still drives the guests on your PC.";
    case "android-needs-https":
      return "Android only installs from a trusted HTTPS origin, and this LAN address is plain HTTP. On the PC run `npm run dev:lan:https`, install the CA it prints once on this phone, then open the https URL.";
    case "android":
      return "Look for “Install app” in the browser menu — Post Card opens on its own, and the guests keep running on your PC.";
    case "desktop":
      return "In Chrome or Edge, use the install icon in the address bar to keep Post Card in its own window.";
  }
}

/** Service workers need a secure context and a production build; dev keeps HMR clean. */
export function canRegisterServiceWorker(env: {
  hasServiceWorker: boolean;
  secureContext: boolean;
  production: boolean;
}): boolean {
  return env.hasServiceWorker && env.secureContext && env.production;
}
