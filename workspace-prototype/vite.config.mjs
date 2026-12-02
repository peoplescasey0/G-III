import { defineConfig, loadEnv } from "vite";
import { createGuestApi } from "./guest-api.mjs";
import { isLanClientAllowed } from "./lan-access.mjs";
import { CA_DOWNLOAD_PATH } from "./lan-tls.mjs";
import { attachGuestDisplayProxy } from "./vnc-proxy.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const workspaceDirectory = path.dirname(fileURLToPath(import.meta.url));

/** Serves the CA certificate so a phone can install it from the same origin. */
function serveLanCertificate(middlewares) {
  const caPath = process.env.POSTCARD_TLS_CA;
  if (!caPath) return;
  middlewares.use((request, response, next) => {
    const url = (request.url || "").split("?")[0];
    if (url !== CA_DOWNLOAD_PATH) return next();
    response.setHeader("Content-Type", "application/x-x509-ca-cert");
    response.setHeader("Content-Disposition", 'attachment; filename="postcard-ca.crt"');
    fs.createReadStream(caPath).pipe(response);
  });
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, workspaceDirectory, ["POSTCARD_", "STRIPE_"]);
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }

  return {
    server: {
      watch: {
        ignored: ["**/*.ppm", "**/*.img", "**/*.qcow2", "**/*.log", "**/archive/**"],
      },
    },
    plugins: [
      {
        name: "post-card-guest-api",
        configureServer(server) {
          serveLanCertificate(server.middlewares);
          const api = createGuestApi();
          server.middlewares.use(api);
          attachGuestDisplayProxy(server.httpServer, api.displayPort, (address) =>
            isLanClientAllowed(address),
          );
        },
        configurePreviewServer(server) {
          serveLanCertificate(server.middlewares);
          const api = createGuestApi();
          server.middlewares.use(api);
          attachGuestDisplayProxy(server.httpServer, api.displayPort, (address) =>
            isLanClientAllowed(address),
          );
        },
      },
    ],
  };
});
