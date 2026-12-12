import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runEsbuild } from "../../scripts/esbuild-host-plugins.mjs";
import { createDeterministicZip } from "../../scripts/deterministic-zip.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const engineRoot = resolve(process.env.MARINARA_ENGINE_ROOT || "C:/Users/terah/Marinara-Engine");
const version = "0.1.110";
const catalogPort = Number(process.env.CANDID_CATALOG_PORT || 8787);
const catalogOrigin = process.env.CANDID_CATALOG_ORIGIN || `http://127.0.0.1:${catalogPort}`;
const artifactDir = resolve(process.env.CANDID_ARTIFACT_DIR || join(here, "artifacts"));
const artifactUrlPath = process.env.CANDID_ARTIFACT_URL_PATH || "packages/candid/artifacts";
const catalogOut = resolve(process.env.CANDID_CATALOG_OUT || join(here, "local-catalog", "catalog.json"));

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

await mkdir(artifactDir, { recursive: true });
await mkdir(dirname(catalogOut), { recursive: true });

await runEsbuild({
  absWorkingDir: engineRoot,
  entryPoints: [join(here, "src/server.js")],
  outfile: join(here, "server.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  legalComments: "none",
});

await runEsbuild({
  absWorkingDir: engineRoot,
  entryPoints: [join(here, "src/client.js")],
  outfile: join(here, "client.js"),
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  legalComments: "none",
});

const manifestPath = join(here, "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const fileEntries = [];
for (const name of ["agents.json", "server.mjs", "client.js"]) {
  const buffer = await readFile(join(here, name));
  fileEntries.push({ path: name, sha256: sha256(buffer), bytes: buffer.length });
}
manifest.files = fileEntries;
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

const zipEntries = [
  ["manifest.json", await readFile(join(here, "manifest.json"))],
  ["agents.json", await readFile(join(here, "agents.json"))],
  ["server.mjs", await readFile(join(here, "server.mjs"))],
  ["client.js", await readFile(join(here, "client.js"))],
];
const zip = createDeterministicZip(zipEntries.map(([name, data]) => ({ name, data })));
const artifactName = `candid-${version}.zip`;
const artifactPath = join(artifactDir, artifactName);
await writeFile(artifactPath, zip);

const entry = {
  manifest,
  category: "misc",
  artifact: {
    url: `${catalogOrigin}/${artifactUrlPath}/${artifactName}`,
    sha256: sha256(zip),
    bytes: zip.length,
  },
};
const catalog = { schemaVersion: 1, generatedAt: new Date().toISOString(), packages: [entry] };
await writeFile(catalogOut, JSON.stringify(catalog, null, 2) + "\n");

console.log(JSON.stringify({ version, artifact: artifactPath, bytes: zip.length, sha256: sha256(zip), catalog: catalogOut, files: fileEntries }, null, 2));
