# Candid

Candid is a Marinara Engine agent that gives a chat a private "video call": a
live generated still of the character, a small picture-in-picture of your
persona, and a separate chat pane beside the call window.

This repository is both the source and the install catalog. The Engine points at

```
https://raw.githubusercontent.com/terahurts/candid/main/catalog.json
```

and installs the artifact it names from `artifacts/`.

## Install

In Marinara Engine, set the agent catalog URL to the address above (the setting
lives under Settings → Agents → Catalog URL, or the `MARINARA_AGENT_CATALOG_URL`
environment variable), then install Candid from the catalog and enable it on a
chat.

## Layout

```
catalog.json                 generated catalog document (safe to read, do not hand-edit)
artifacts/candid-<v>.zip     generated install artifact
packages/candid/src/         package source: shared helpers, prompts, server, client
packages/candid/manifest.json, agents.json
packages/candid/build.mjs    build: bundles, hashes, zip, catalog
packages/candid/publish.mjs  build for this repository (GitHub catalog origin)
scripts/                     vendored build helpers from Marinara-Agents
```

## Build

Building needs a Marinara Engine checkout for its esbuild host plugins:

```sh
MARINARA_ENGINE_ROOT=/path/to/Marinara-Engine node packages/candid/publish.mjs
```

That writes `artifacts/candid-<version>.zip` and rewrites `catalog.json` with the
new version, hash and raw URL. Then refresh the merged catalog:

```sh
node scripts/build-merged-catalog.mjs
```

`merged-catalog.json` is the official Agents catalog plus the Candid entry, so an
install can point at one URL and still see everything else. Re-run it when the
official catalog changes. Commit the artifact, `catalog.json` and
`merged-catalog.json` together.

The merged catalog lives at

```
https://raw.githubusercontent.com/terahurts/candid/main/merged-catalog.json
```

and is what the Engine's `MARINARA_AGENT_CATALOG_URL` should point at.

## Installing into a running Engine

A package install only needs a restart, but the Engine's own launcher also
auto-updates from `staging` on every start, which turns a package-only restart
into a multi-minute install and build. Use the no-update restart:

```sh
bash C:/Users/terah/Apps/cmd-wrapper/restart-no-update.sh
```

It sets `AUTO_UPDATE_ENABLED=false` for that one launch and puts the line back
afterwards, so a plain `launcherctl restart marinara` still updates the Engine.

## Testing the client

Animation frames are throttled in a background browser tab, so anything driven
by the per-frame layout loop (`_onViewport`) can look correct in a harness tab
while being broken in a real foreground tab. Test drags, resizes and positions
in a foreground tab, or call `host._onViewport()` during the gesture to force a
layout pass.

## Notes

- Candid draws stills with the chat's image connection, one at a time.
- It never changes the active wardrobe; it only reads the look that is selected.
- The call is per chat and can be switched off in Chat Settings.
