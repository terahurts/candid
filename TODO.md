# TODO

## Group calls (on hold)

Status: on hold from 07/12/2026. Nothing below is scheduled; the notes stay so the questions are not re-argued from scratch.

- [ ] Decide whether to support group chats at all. If yes: at most five participants including the user; each extra participant drops every character frame to 1/5 resolution, with an option to keep one participant at full size (Zoom/Teams style); frames refresh on that participant's turn rather than all at once.
- [ ] Test render speed at 1/5 of the main frame resolution, and look for a faster path than five sequential ComfyUI renders (smaller latent, fewer steps, a single batched job, or a lower-quality preview pass).
- [ ] Should group chat be its own surface, separate from the one-to-one call, rather than another mode inside the same window?
- [ ] Group layout: one large focused frame, up to four smaller character frames, plus the user's own view. Each small frame carries a button that swaps it into the focused slot.
- [ ] Redraws for the extra characters run slower than the focused one: focused draws count per extra draw, or extra frames redraw only on a manual tap. Configurable, with a sane default.

## Group decisions (locked 16/12/2026)

- `individual` mode only; a `merged` chat asks once before switching for the call and restores the old mode on hang-up.
- Join: placeholder -> render full frame -> unmute -> trigger first reply, per character as each frame lands, active character first.
- One render size: every character frame at full size, extras CSS-scaled; clicking a panel promotes it with no re-render.
- Trigger lives on ME's reply bar for now (no overlay button, no @ picker).
- Sandbox-only development; live stays on the one-to-one build until the group work is signed off.

## Group build progress (sandbox only)

- [x] Slice 1, server (0.1.130): participants route, per-participant briefs (director per character, cached), group frame save/serve, mute/unmute/restore through chat metadata with the previous list remembered. Legacy 1:1 fields stay mirrored to the first character.
- [x] Slice 2, client layout (0.1.131): group strip of CSS-scaled tiles for the non-active characters, active participant large, click a tile to focus (no re-render), placeholders "<name> is joining…", per-participant draw on the active character, transcript names from message.characterId. Verified in the Scooby Gang chat: tile switch works, drawing Velma saved her frame and lit her tile.
- [x] Slice 3 (0.1.132): join sequence on Start - mute the rest, draw each at full size in order, unmute + trigger a reply as each frame lands (verified Scooby Gang: Daphne -> Velma -> Shaggy -> Scooby, placeholders until drawn, status 'Everyone has joined.'), restore mutes and clear frames on hang-up. Fix 0.1.133: /active false now drops every participant frame and its file, not just the legacy pair.
- [x] Slice 4 (0.1.134+): reply-bar trigger reuses ME's own trigger button (shows in any multi-character chat); a 5 s watcher spots new assistant messages and redraws only the speakers from message.characterId. Verified: triggering Shaggy from ME's reply bar redrew Shaggy's tile only (frame time 17:00:47 -> 17:02:53), Daphne and Scooby untouched.
- [x] Slice 5 (0.1.134-0.1.136): state boxes follow the active participant (outfit/room/pose); edits POST /api/candid/state with characterId and stay on that character's brief. Fixed 0.1.135 (frame save no longer overwrote a brief with the prompt wrapper) and 0.1.136 (group briefs no longer inherit the shared one-to-one initial outfit/location; readForm stops saving group boxes into the shared settings).

## Group test findings (sandbox, Scooby Gang chat zsLeZWJ-QWVHD-aACwIZO)

Test characters added to sandbox: Velma, Fred, Shaggy, Scooby-Doo (Daphne existed); group chat with Daphne, Velma, Shaggy, Scooby + Fred persona.

- Mute works: `inactiveCharacterIds` = 3 of 4, normal user message -> only the active character replied.
- Muted characters cannot be forced: `forCharacterId` on a muted character was ignored and the reply came from the active character instead. Candid must unmute BEFORE triggering a reply. Unmuted `forCharacterId` replies as that character (verified Velma, Shaggy).
- `individual` + `sequential`: one assistant message per character in `characterIds` order, each with its own `characterId`. Good for per-speaker frames.
- `individual` + `manual`: a plain user message is saved with NO replies; `forCharacterId` produces exactly one reply from that character.
- `@name` with `mentionedCharacterNames` in manual mode: the mentioned character replied first, then all others followed. Needs a decision before using @ as a single-character trigger.
- `merged` mode: one assistant message for the whole group with speaker-tagged text inside it; `characterId` is the first character (Daphne) not the speaker. Cannot identify who spoke from the row.
- Metadata must be written via PATCH /api/chats/:id/metadata (PATCH /:id with {metadata} replaced the whole blob and dropped the group keys).

## Chat awareness

- [ ] Make the character aware, through context, of the `=braces=` markers and what they do, so she can write a view change in a reply and have that frame redraw on demand.
- [ ] Character redraws must be switchable off by the user: a draw request on every reply will annoy before long. The toggle belongs on the main screen, not buried in settings.
- [ ] With that toggle off, the `=braced=` text stays in the message and is still rendered italic at 70%, the way a view-change note reads, but nothing is drawn.

## Idle redraw

- [ ] Redraw after X minutes of inactivity in an open call, configurable, off by default. Pairs with the existing refresh-on-reply behaviour.
  - A turn means one character message. Only the character who just spoke is redrawn, which is also what makes the active-speaker full-size view work.

## Agent surface

- [ ] Candid still does not appear in Chat Settings. Conversation mode's Agents section is bespoke (commands, illustrator, calls, long-term memory, custom agents) and renders no generic agent list, so listing Candid there is an Engine change: render a card for each installed agent package that has a chat-settings contribution, with an on/off toggle. The call settings now carry that toggle, so deactivation works (0.1.41).
- [x] Decided: Candid's settings belong in chat settings alongside the other agents. Blocked on the same Engine change above; the call settings sheet stays as the in-call surface.

## References

- [ ] When a triggered lorebook entry carries an image, send that image as a reference for the frame render.

## Concurrency

- [x] Keep chat usable while a frame is rendering: sending never waits on the image and the composer stays enabled (a reply arrived 4s into a 32s persona render).
- [ ] The only coupling left: the status line is shared, so a frame note overwrites the reply note, and the refresh buttons disable during a draw.

## Decided against

- Render progress and cancel: dropped. It only works through ComfyUI's job API, so it would be broken for anyone generating images another way.

## Explicit content

- [x] Frames follow the chat's content level (0.1.63): both generated prompts say to match the chat exactly, never dress the figure beyond the scene, never soften the pose and never censor, and the director describes the scene at the chat's own level. Generated negatives drop any `nsfw`, `nude`, `nudity` or `explicit` token a style might introduce. A stored prompt override is the user's own edit and is left alone.

## Layout

- [x] The chat panel can sit on the left or right (0.1.56), chosen per chat in the call settings. The phone layout stays stacked regardless.
- [x] The chat pane's width drags on the divider between the chat and the video (0.1.64), clamped between 280px and the pane minus 320px, remembered per chat, double click resets. The phone layout keeps its stacked panes and hides the divider.
- [x] Both images drag to set where they sit (0.1.61): her frame and your PiP move freely, clamped inside the video pane, and the spot is remembered per chat. The PiP paints over her frame, the resize grip still works, and a double click puts either back to its default. The drag is native-image-disabled and survives the layout pass (0.1.60, 0.1.61).

## Candid chrome

- [x] Candid's main screen buttons sit in the centre of the header (0.1.88), measured against the overlay: actions centre 560, overlay centre 560. On a phone they fall back to the right so the title keeps its room.
- [x] The header Peek button is gone (0.1.88). The modal is kept because ME's per-reply eye in the transcript still opens it, and the server route stays for diagnosis.

## Call view

- [x] Draw the character frame at its native resolution, with a drag grip that resizes the whole image element as a unit. Native unless the frame would not fit the call pane, then it starts fitted; the grip scales from 0.1x to 3x, so 1:1 is reachable. No crop or pan.
- [x] Replies remaining to the next frame (0.1.91) sit beside the status line: "Next frame in 3 replies", "Next frame on her next reply" when one is already due, "Manual refresh only" when the interval is off. It resets when a draw happens.
- [x] The resize grip rides the frame's outside bottom-right corner (0.1.89), staying within the video pane however far the frame is dragged.
- [x] Hang up: a red end-call button in the header closes the call, keeps the agent on the chat and says "Call ended."
- [x] Hang up ends the call in the prompt context (0.1.86): the session carries an `active` flag, hang up sets it false, and the context line becomes "The call with <name> has ended." instead of claiming a live call. Verified on the sandbox by reading the assembled prompt through `dryRun` with `returnPrompt`: on call, ended, and back on call all read correctly. ME's own peek (`current: true`) does not include package prompt contexts, so use dryRun to inspect it.
- [x] Starting a call announces it: the live block opens with "You are on a one-to-one video call with <name>." Fixed in 0.1.92 that reopening a call after hanging up did NOT announce it: the overlay opened without the setup sheet, so nothing set `active` back to true. `open()` now marks the call live. Only the red hang-up ends a call (0.1.97): the x button drops back to the chat with the call still live, and the launcher's single button shows a green camera when no call is live and a white play icon when one is, opening or resuming it. Verified end to end through `dryRun`: hang up reads "has ended", reopening reads "You are on a one-to-one video call". Still to decide: whether the notes should also appear as messages in the transcript.
- [ ] Let the character decide whether to take an incoming call. On the call button, ask her first (one short text-model turn with the recent messages, JSON `{accept, note}`), show her line as a banner, and only open the call and draw frames on yes. Declining costs no renders. Falls back to accepting if the model fails, and sits behind a call setting, default off, so click-to-call stays instant for anyone who does not want the pause.
- [x] Reply status: three typing dots in the transcript and "She is writing..." in the status line while a reply streams.
- [x] The chat input resizes vertically by a grip above it, 44px to half the pane, and the height is remembered per chat.

## Controls

- [x] The per-side controls live beside their frames (0.1.74): her camera, framing, custom note, Her and Prompt in a left rail; your camera, framing, custom note, You and Prompt in a right rail. Both write straight to the chat settings and redraw that side on change (custom framing debounces 0.7s). The settings sheet keeps what is not about the current picture, the foot bar keeps Refresh both, Cancel and the status line, and on a phone the rails collapse behind a Cameras button in the foot.
- [x] Peek prompt in Candid's chat pane (0.1.65): a Peek button in the chat head reads `POST /api/generate/dryRun` with `returnPrompt`, shows every assembled message with its role, names the injected parts with their depth, highlights those ranges in the text, and names the model. Read-only, no side effects.
  - The test chat injects no labelled depth parts today (no authors note, no lorebook at depth), so the highlight path is verified with a synthetic part rather than live data.

## Wardrobe state

- [x] One source of truth (0.1.110): Candid's Her/Your outfit pickers are gone. The brief is the wardrobe state for both sides, seeded at the first call from the chat's own active wardrobe outfit, and the settings boxes show it.
- [x] Settings carry the state fields: Her location, Her outfit, Your location, Your outfit, plus "Extra details" (the old Your look, still added to the persona's appearance).
- [x] The same four fields also sit on the call screen under a Wardrobe button (0.1.113), so drift can be corrected without opening settings. Both copies are kept in step: editing either updates its twin, the brief and the next frame.
- [x] Tracking rides on the existing director brief rather than a second model call: the prompt now says the room and outfit fields are the current state, carried over unless the messages describe a change, and applied as a minimal edit when they do.
- [x] A hand edit in a state box becomes the new state (POST /candid/state), not a pin: the tracker continues from it, and only the fields that actually changed are sent, so an untouched box cannot blank the state (0.1.111).
- [x] Removed the last route by which a stored wardrobe item could win (0.1.117): "auto" used to mean "the character's first wardrobe item", so removing the picker quietly re-dressed her in the card's classic outfit over the tracked state. Auto now yields no text and the brief decides.
- [x] The prompt inspector reads the same source as the draw (0.1.118): it used to skip the brief and show the text model's guess, so it reported an outfit the picture was not using.
- [x] Picking an outfit in the chat's own wardrobe now becomes the state (0.1.119-0.1.122). wardrobe.active is a record ({outfit:{id}, form:null}), not an id string, so the seed silently matched nothing; and the director treats a supplied outfit as a hint, so the active item is now written straight into the brief.
- [ ] Watch this in use: the mentally cheap case ("she takes the jacket off") depends on the director editing one field, so drift is possible. The boxes are the correction path.

## Call boundaries and framing

- [x] OK in the settings sheet saves and returns to the chat (0.1.124-0.1.127): it used to leave the call view open, and was hidden before a first draw, so "save without starting a call" was impossible.
- [x] The call boundary shows in the transcript (0.1.125-0.1.127): a `[call start]` / `[call end]` row, written as a narrator message so ME's roleplay view actually renders it (system rows are filtered out) and the model reads it as system text. Needed the chat-write permission.
- [x] The `=braces=` command now explains itself in the Commands block (0.1.124), including "your own action only".
- [x] Custom framing that names the waist is treated as below the chest (0.1.124): the matcher used to miss "close-up of waist", so the prompt kept asking for the head and the negative did not exclude it.
- [x] Position boxes for both sides (0.1.124), in the settings sheet and the wardrobe popup, kept in step: the text goes to the prompt as a `Position:` line and to the director as where each side is.

## Prompt reuse

- [x] "New prompt each draw" checkbox per camera (0.1.128): checked discards the stored prompt for that side before the draw and rebuilds it from the current settings; unchecked reuses the stored prompt. Verified both ways (override dropped when checked, kept when not).

## Call settings

- [x] Phone cameras split into propped upright and propped sideways for both sides (0.1.75). A sideways phone renders landscape at 1280x720 like the laptop, an upright one stays portrait.
- [x] Outfits are written by the text model, not the image model (0.1.85): `outfitGuessPrompt` answers with clothing only, the answer is cached per side against the look, wardrobe and recent messages, the director keeps both sides' clothes and room from the previous brief, and "Choose an outfit..." only survives as a last resort if the text model fails.
- [x] One camera per shot (0.1.75): every frame prompt names the one camera in use and rules out the others. A propped phone is not held and both hands are free; a laptop webcam means no laptop, screen or monitor is in shot; a handheld phone means no laptop and the phone itself is out of shot.

- [x] Add input boxes for the character's starting outfit and location, so the first frame is seeded from what the user writes rather than only from the card and the wardrobe.
- [x] Allow a custom refresh interval: an "after X replies" number, instead of only the fixed 2 / 3 / 5 choices.
- [x] Trigger a persona (user) frame regen from an inline instruction in `=equals=`. Any `=...=` in the message counts and sends one persona render. The markers stay in the chat text exactly as typed, rendered italic at 70% brightness, and are stored with the message so they survive a reload (0.1.62).
- [x] Custom size is real: Width and Height fields appear when Custom is chosen, clamped to 256-2048.
- [x] The persona renders at the same size classes as the character: 720, 1080 or custom, chosen from their own framing (verified 1152x1536 for bust at 1080).
- [ ] (Low priority, may not be needed) Let the camera button save the persona frame too, not only the character's.
- [x] The user side has the same cameras (laptop, phone propped, phone handheld) and its own framing control, and both feed the persona prompt and its size.
- [x] Inspect and edit the image prompt before a draw (0.1.50): her prompt and negative and yours, with Save, Save and redraw, and Reset to generated. Edits are stored per chat.
- [x] Two ways to confirm: OK saves without a render ("Settings saved."), Apply and redraw saves and draws.
- [x] "Remember for this chat" is wired: off means the look applies to that call only and the next call starts from defaults, while the frame scale and input height stay.

## Open questions

- [x] Characters can ask for a call (0.1.52). It is a registered conversation command, so she asks by invoking it rather than writing a tag. An incoming-call box offers:
  - Accept: the call opens.
  - Cancel: the request is dropped quietly and nothing is written to the chat.
  - Ignore: a user-side note ("[Missed call] Candid call at HH:MM; you did not answer.") is written to the chat so she can see it and comment.
  - A request older than five minutes stops showing the box.

## Wording

- [ ] (Low priority) Replace "her", "she" and "she is calling" style copy with the character's name, or neutral wording, across the whole project: launcher titles, call banner, status lines, prompt text, docs. Candid is not tied to one gender of character, and the copy reads as if it were.

## Bugs

- [x] One reference per frame (0.1.109): sheet or avatar, never both, and the previous frame is only used when the card reference is off. Verified: status reads "(1 reference)" on both sides.
- [x] The prompt leads with the chosen style (0.1.109): the fixed "Photorealistic still…" opener is gone and ME's profile text is the first sentence. Verified: both prompts open "Style: Anime illustration with clean character design…".
- [x] Auto-refresh fires (0.1.109): the gap is measured against the frame actually on screen (stored messageCount, not a session counter), checked after every reply and on reload. Verified at refreshEvery=1: a reply flipped the countdown to due and both frames redrew without a manual click.
- [x] Both draws are named in one line (0.1.109): "Drawing Fred Jones (1 reference) and Daphne Blake (1 reference)…", then "Frames updated." Verified.
- [x] A saved prompt override stops applying once the settings it was written against change (0.1.109): overrides carry a settings signature, and an override with no signature or a stale one is ignored, so the prompt rebuilds. The inspector shows the same rule.

- [x] The user frame did not update after a reply containing `=instructions=` alongside other text. Fixed in 0.1.41: any `=...=` counts wherever it sits in the message, and the persona redraws. Since 0.1.62 the markers are kept in the text instead of stripped.

- [x] Editing a message spans the chat pane (0.1.90): measured 351 of 361 px of usable width, 97%.

## Verification

- [x] Verified: swiping to another reply and switching the active swipe both regenerate the brief while a repeat call is cached, so `recentMessages` reads the swipe being viewed.
