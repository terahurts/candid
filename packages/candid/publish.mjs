import { fileURLToPath } from "node:url";

process.env.CANDID_CATALOG_ORIGIN ||= "https://raw.githubusercontent.com/terahurts/candid/main";
process.env.CANDID_ARTIFACT_DIR ||= fileURLToPath(new URL("../../artifacts/", import.meta.url));
process.env.CANDID_ARTIFACT_URL_PATH ||= "artifacts";
process.env.CANDID_CATALOG_OUT ||= fileURLToPath(new URL("../../catalog.json", import.meta.url));

await import("./build.mjs");
