# Candid

A one-to-one video call surface for Marinara Engine Conversation mode. The character and your persona appear as generated webcam stills in a separate video pane, with the transcript and composer in their own pane. Candid is not Calls: there is no timer, no microphone and no real camera. The frames are generated stills, refreshed on demand, on a reply cadence, or when the character asks.

Candid is built for the user's own chats and follows each chat's explicitness. It does not add a content switch.

## Install and activate

Candid is a capability package. Install it from a local catalog, then enable the Candid agent in Chat Settings, Agents. The Candid button appears in the Conversation view when the agent is active.

## What it does

- Separate video and chat panes. Desktop is side by side; mobile stacks video above chat.
- Her camera: laptop, phone propped or phone handheld. Your camera: laptop or phone.
- Framing: face, bust, waist, full body and a custom note. Custom notes below the waist get a no-face prompt and negative.
- Render size: 720p class by default, 1080p and custom.
- Outfits come from the character and persona wardrobes. Auto uses the default or first item; each item can be picked by name; No outfit uses the card as written. With no wardrobe, the chat model guesses one line from the card description and recent messages.
- Sheet-first references with avatar fallback, per-side sheet, avatar or off.
- Appearance modes: Auto, Override, Base and Off, for both sides.
- Previous-frame reference for continuity, cleared when the settings change.
- The two-way brief: the character knows what both cameras show, including your room, outfit, pose and expression.
- Refresh both, Her and You. Reset scene clears the frames, previous-frame references and call settings and reopens the setup; the chat stays.
- Edit, delete and swipe in the Candid chat pane.
- WebP frames, one current frame per side. Screenshot saves to the chat gallery. Optional stream export.
- Prompt preview before the first render.

## Package source

- `docs/spec.md`: the approved M1 design.
- `manifest.json`, `agents.json`: the package and agent definitions.
- `src/shared.js`: settings, canvas table, wardrobe and appearance helpers, brief block.
- `src/prompts.js`: the image prompt builders and the director prompt.
- `src/server.js`: activation, routes, storage, prompt context and the frame command.
- `src/client.js`: the surface, setup, frames and chat.
- `build.mjs`: local WebP/manifest/ZIP build and a local catalog.

## Content

Candid is NSFW-capable. The content follows the chat's explicitness. Negative prompts name technical defects and UI artifacts only. The cast are fictional adults, and the package never edits a card.
