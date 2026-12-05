// Merge the official Marinara-Agents catalog with the Candid entry from this
// repo, so an install can point at one URL and still see everything else.
//
//   node scripts/build-merged-catalog.mjs
//
// Re-run this whenever the official catalog changes or Candid is rebuilt, and
// commit the result. The Engine fetches merged-catalog.json over https.
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const OFFICIAL_CATALOG =
  process.env.CANDID_OFFICIAL_CATALOG ||
  "https://raw.githubusercontent.com/Pasta-Devs/Marinara-Agents/main/catalog/catalog.json";

const response = await fetch(OFFICIAL_CATALOG);
if (!response.ok) throw new Error(`Official catalog returned HTTP ${response.status}`);
const official = await response.json();
if (!Array.isArray(official.packages)) throw new Error("Official catalog has no packages array");

const local = JSON.parse(await readFile(resolve(root, "catalog.json"), "utf8"));
const candid = (local.packages || []).find((entry) => (entry.manifest || {}).id === "candid");
if (!candid) throw new Error("catalog.json has no candid entry; run packages/candid/publish.mjs first");

const packages = official.packages.filter((entry) => (entry.manifest || {}).id !== "candid");
packages.push(candid);

const merged = {
  schemaVersion: official.schemaVersion ?? 1,
  generatedAt: new Date().toISOString(),
  packages,
};
const existing = await fetchIfExists(resolve(root, "merged-catalog.json"));
const unchanged =
  existing &&
  JSON.stringify(existing.packages) === JSON.stringify(packages) &&
  (existing.schemaVersion ?? 1) === (merged.schemaVersion ?? 1);

if (unchanged) {
  console.log(JSON.stringify({ merged: packages.length, changed: false, file: resolve(root, "merged-catalog.json") }, null, 2));
} else {
  await writeFile(resolve(root, "merged-catalog.json"), JSON.stringify(merged, null, 2) + "\n");
  console.log(
    JSON.stringify(
      {
        official: official.packages.length,
        merged: packages.length,
        candid: candid.manifest.version,
        changed: true,
        file: resolve(root, "merged-catalog.json"),
      },
      null,
      2,
    ),
  );
}

async function fetchIfExists(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}
