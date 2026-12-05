# TODO

## Call view

- [x] Draw the character frame at its native resolution, with a drag grip that resizes the whole image element as a unit. Native unless the frame would not fit the call pane, then it starts fitted; the grip scales from 0.1x to 3x, so 1:1 is reachable. No crop or pan.

## Call settings

- [x] Add input boxes for the character's starting outfit and location, so the first frame is seeded from what the user writes rather than only from the card and the wardrobe.
- [x] Allow a custom refresh interval: an "after X replies" number, instead of only the fixed 2 / 3 / 5 choices.
- [x] Trigger a persona (user) frame regen from an inline instruction in `=equals=`. The marked text is used for that one render and the markers are removed; the inner text stays so the character can react to it. Only a whole message or a line that is just `=...=` counts.
