# TODO

## Group calls

- [ ] Decide whether to support group chats at all. If yes: at most five participants including the user; each extra participant drops every character frame to 1/5 resolution, with an option to keep one participant at full size (Zoom/Teams style); frames refresh on that participant's turn rather than all at once.
  - A turn means one character message. Only the character who just spoke is redrawn, which is also what makes the active-speaker full-size view work.

## References

- [ ] When a triggered lorebook entry carries an image, send that image as a reference for the frame render.

## Concurrency

- [ ] Keep chat usable while a frame is rendering: sending must never wait on the image, and the composer stays enabled. This already holds (a reply arrived 4s into a 32s persona render); the only coupling left is the shared status line and the refresh buttons being disabled during that draw.

## Low priority

- [ ] Show render progress and a cancel for a running frame, from ComfyUI's job API. REST (`/api/jobs`, `/queue`) gives status, timings and a preview; step progress only comes over the `/ws` websocket. The package cannot reach the connection today, so this needs either the Engine surfacing job progress or a permission plus the connection URL.

## Layout

- [ ] Let the user choose the chat panel on the left or right in desktop mode.

## Call view

- [x] Draw the character frame at its native resolution, with a drag grip that resizes the whole image element as a unit. Native unless the frame would not fit the call pane, then it starts fitted; the grip scales from 0.1x to 3x, so 1:1 is reachable. No crop or pan.

## Call settings

- [x] Add input boxes for the character's starting outfit and location, so the first frame is seeded from what the user writes rather than only from the card and the wardrobe.
- [x] Allow a custom refresh interval: an "after X replies" number, instead of only the fixed 2 / 3 / 5 choices.
- [x] Trigger a persona (user) frame regen from an inline instruction in `=equals=`. The marked text is used for that one render and the markers are removed; the inner text stays so the character can react to it. Only a whole message or a line that is just `=...=` counts.
- [ ] Make the Custom size real: the Size dropdown offers Custom but there are no width and height inputs and `readForm` never reads `customWidth`/`customHeight`, so it silently falls back to 768x1024. Add the two fields or drop the option.
- [ ] Let the persona frame render above its fixed 512x640, matching the character frame's size choices.
- [ ] Let the camera button save the persona frame too, not only the character's.

## Verification

- [ ] Check that swiping to another reply invalidates the cached brief and redraws the frame to match the swipe being viewed. If `recentMessages` reads the first swipe rather than the active one, fix it.
