# Changelog

## 0.1.62

- Chat text: the words in a `=braced=` run stay in the message but render as a dimmed italic aside (brightness 0.6, inherited colour). The `=` is still stripped from what the model receives, and the run is still used as the one-shot frame instruction.

## 0.1.28

- Retention: frame files and session documents for deleted chats are swept on activation.
- Gallery: Candid stills are capped at the newest 12 per chat; older copies are deleted through the gallery API.
- The director brief is cached until the chat or the look changes.

## 0.1.18

- Save a still: camera button copies the current character frame into the chat gallery.
- The character can request a new frame with the `video_frame` command; the surface consumes the request after the reply and redraws her side.
- Swipe controls match Conversation mode: chevrons walk the swipes, the last chevron generates a new one, ArrowLeft/ArrowRight do the same, and edit/delete/regenerate use the same icons.
- Published as an install catalog from a public repository.

## 0.1.0

- Initial package source: manifest, agent, session document, prompt context, frame routes and the Candid surface scaffold.
- M1.0 is in progress. The surface, frame pipeline, wardrobe, references, appearance modes, refresh and reset are being ported from the tested personal-extension spike.
