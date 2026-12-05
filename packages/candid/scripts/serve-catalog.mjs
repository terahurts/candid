// Local https host for the Candid catalog and artifacts, for dev installs.
//
//   node scripts/serve-catalog.mjs <repoRoot> <certDir>
//
// Serves the repo read-only over https so the Engine's catalog fetch can use a
// normal https URL instead of a local file or an insecure http one. The Engine
// still refuses localhost for catalogs by default; the sandbox sets
// CATALOG_LOCAL_URLS_ENABLED=true to opt in. Nothing here is part of the
// shipped package.
import { createServer } from "node:https";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

const root = resolve(process.argv[2] || ".");
const certDir = resolve(process.argv[3] || ".");
const port = Number(process.env.CANDID_CATALOG_PORT || 8793);
const host = process.env.CANDID_CATALOG_HOST || "127.0.0.1";

const types = {
  ".json": "application/json",
  ".zip": "application/zip",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
};

const key = await readFile(resolve(certDir, "server-key.pem"));
const cert = await readFile(resolve(certDir, "server.pem"));

createServer({ key, cert }, async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url || "/", "https://local").pathname);
  const target = resolve(root, "." + pathname);
  if (target !== root && !target.startsWith(root + sep)) {
    response.writeHead(403, { "content-type": "text/plain" });
    response.end("forbidden");
    return;
  }
  try {
    const info = await stat(target);
    if (!info.isFile()) throw new Error("not a file");
    const bytes = await readFile(target);
    response.writeHead(200, {
      "content-type": types[extname(target).toLowerCase()] || "application/octet-stream",
      "content-length": bytes.length,
      "cache-control": "no-store",
    });
    response.end(bytes);
  } catch {
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  }
}).listen(port, host, () => {
  console.log(`Candid catalog: https://${host}:${port}/packages/candid/local-catalog/catalog.json`);
  console.log(`Root: ${root}`);
  console.log(`Cert: ${resolve(certDir, "server.pem")}`);
});
