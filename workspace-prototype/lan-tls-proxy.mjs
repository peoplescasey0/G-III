/**
 * HTTPS front door for LAN mode.
 *
 * Vite keeps speaking plain HTTP on 127.0.0.1, and this proxy terminates TLS in
 * front of it. That is deliberate: the plain HTTP port keeps working when a
 * phone's certificate install goes wrong, so there is always a way back to the
 * desk. The proxy forwards normal requests and WebSocket upgrades (the guest
 * display route and Vite's hot reload) untouched.
 */
import https from "node:https";
import http from "node:http";
import net from "node:net";

export const TLS_PORT_ENV = "POSTCARD_TLS_PORT";

/** HTTPS port: `POSTCARD_TLS_PORT`, or the HTTP port + 1. */
export function tlsPortFor(httpPort, env = process.env) {
  const configured = Number(env[TLS_PORT_ENV]);
  if (Number.isInteger(configured) && configured > 0 && configured < 65536) return configured;
  return Number(httpPort) + 1;
}

function upstreamHeaders(headers) {
  const copy = { ...headers };
  // The upstream is plain HTTP on loopback: keep the browser's Host so Vite's
  // allowlist and generated URLs still see the LAN name the phone used.
  delete copy["x-forwarded-proto"];
  copy["x-forwarded-proto"] = "https";
  return copy;
}

export function createLanTlsProxy({ cert, key, targetHost = "127.0.0.1", targetPort }) {
  const server = https.createServer({ cert, key }, (request, response) => {
    const upstream = http.request(
      {
        host: targetHost,
        port: targetPort,
        method: request.method,
        path: request.url,
        headers: upstreamHeaders(request.headers),
      },
      (upstreamResponse) => {
        response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
        upstreamResponse.pipe(response);
      },
    );
    upstream.on("error", () => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      response.end("The studio is not answering on its local HTTP port.\n");
    });
    request.pipe(upstream);
  });

  server.on("upgrade", (request, socket, head) => {
    const upstream = net.connect(Number(targetPort), targetHost, () => {
      const lines = [`${request.method} ${request.url} HTTP/1.1`];
      for (let index = 0; index < request.rawHeaders.length; index += 2) {
        lines.push(`${request.rawHeaders[index]}: ${request.rawHeaders[index + 1]}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head?.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });

  return server;
}
