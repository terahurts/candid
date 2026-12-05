# TODO

## Call view

- [ ] Draw the character frame at its native resolution, with drag handles that resize the whole image element as a unit. This scales the image itself; it is not a crop or pan inside the call pane.

## Call settings

- [ ] Add input boxes for the character's starting outfit and location, so the first frame is seeded from what the user writes rather than only from the card and the wardrobe.
- [ ] Allow a custom refresh interval: an "after X replies" number, instead of only the fixed 2 / 3 / 5 choices.
- [ ] Trigger a persona (user) frame regen from an inline instruction in `=equals=`, for when "I'm doing x" is not picked up. Use the marked text for that one render, and keep it out of the message the character sees.
  - Open question: `=` appears in ordinary prose ("x = y"). Restrict it to a whole message or a line that starts with `=...=`, or require `==...==`, so normal text cannot fire a render.
