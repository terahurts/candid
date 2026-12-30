import { DEFAULT_ACTION_PROMPT, appearanceText, clean, isBelowWaist, personaLook } from "./shared.js";

export const cameraPhrase = (camera) => {
  if (camera === "phone-propped-v")
    return "seen at chest height from a short distance away, the picture upright and still";
  if (camera === "phone-propped-h")
    return "seen at chest height from a short distance away, the picture landscape and wider, still";
  if (camera === "phone-handheld")
    return "seen at arm's length, close, slightly unsteady";
  return "seen at eye level from across the desk";
};

export const framingPhrase = (framing, custom, camera) => {
  if (framing === "face")
    return "Close-up of the face and shoulders, the head fills the frame, the full head and hair visible.";
  if (framing === "bust")
    return "Bust shot, chest up, the full head and hair visible with headroom above the hair.";
  if (framing === "waist")
    return "Medium-shot waist and hips framing, with the head and shoulders at the top and the upper thighs at the bottom; the body is the subject, not the face.";
  if (framing === "full")
    return "Full body shot, head to toe, the whole figure visible, standing or sitting, with the room around them.";
  if (framing === "custom") {
    const note = clean(custom) || "a medium shot";
    if (isBelowWaist(note))
      return `The camera is aimed below the chest: ${note}. The head and face are out of frame; the torso, hips and legs fill the frame, with the body as the subject.`;
    return `Framing: ${note}.`;
  }
  return camera && camera.startsWith("phone")
    ? "Bust shot, chest up, the full head and hair visible with headroom above the hair."
    : "Medium shot from the waist up, the full head and hair visible with headroom above the hair.";
};

const sizeForSide = (settings, framing, customFraming, camera) => {
  if (settings.size === "custom") {
    const width = Math.min(2048, Math.max(256, Number(settings.customWidth) || 768));
    const height = Math.min(2048, Math.max(256, Number(settings.customHeight) || 1024));
    return { width, height };
  }
  const tenEighty = settings.size === "1080";
  if (framing === "custom" && isBelowWaist(customFraming))
    return tenEighty ? { width: 1152, height: 1536 } : { width: 832, height: 1216 };
  if (framing === "full") return tenEighty ? { width: 1152, height: 2048 } : { width: 768, height: 1536 };
  if (framing === "face" || framing === "bust") return tenEighty ? { width: 1152, height: 1536 } : { width: 768, height: 1024 };
  if (framing === "waist") return tenEighty ? { width: 1152, height: 1536 } : { width: 832, height: 1216 };
  if (camera === "laptop" || camera === "phone-propped-h")
    return tenEighty ? { width: 1920, height: 1080 } : { width: 1280, height: 720 };
  return tenEighty ? { width: 1080, height: 1920 } : { width: 768, height: 1344 };
};

export const sizeForCharacter = (settings) =>
  sizeForSide(settings, settings.framing, settings.customFraming, settings.herCamera);

/** The user's own camera gets the character's size classes, but the aspect ratio
 *  comes from the Your Camera dropdown: laptop/sideways phone landscape, upright
 *  phone/handheld portrait. Framing shapes the prompt, never the canvas shape. */
export const sizeForPersona = (settings) => {
  if (settings.size === "custom") {
    const width = Math.min(2048, Math.max(256, Number(settings.customWidth) || 768));
    const height = Math.min(2048, Math.max(256, Number(settings.customHeight) || 1024));
    return { width, height };
  }
  const tenEighty = settings.size === "1080";
  const landscape = settings.yourCamera === "laptop" || settings.yourCamera === "phone-propped-h";
  if (landscape) return tenEighty ? { width: 1920, height: 1080 } : { width: 1280, height: 720 };
  return tenEighty ? { width: 1080, height: 1920 } : { width: 768, height: 1344 };
};

export const negativeForCharacter = (settings) => {
  if (settings.framing === "full")
    return "text, watermark, logo, UI, collage, split screen, extra people, deformed hands, plastic skin, close-up, medium shot, waist-up, upper body only, phone UI, status bar, badge, camera frame, camera, phone, laptop, monitor, screen, tripod, hand holding camera, selfie stick";
  if (settings.framing === "custom" && isBelowWaist(settings.customFraming))
    return "text, watermark, logo, UI, collage, split screen, extra people, deformed hands, plastic skin, face, head, portrait, close-up, upper body only, phone UI, status bar, badge, camera frame, camera, phone, laptop, monitor, screen, tripod, hand holding camera, selfie stick";
  return "text, watermark, logo, UI, collage, split screen, extra people, deformed hands, plastic skin, cropped head, phone UI, status bar, badge, camera frame, camera, phone, laptop, monitor, screen, tripod, hand holding camera, selfie stick";
};

// The chat sets the content level. Candid mirrors it and never sanitises.
const contentRule =
  "Match the chat exactly. If the scene is intimate or explicit, render it that way. Never dress the figure beyond what the scene says, never soften the pose, never censor.";

/** A style may change the look, never the content level: no censorship tokens survive. */
export const contentSafeNegatives = (text) =>
  String(text || "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part && !/^(nsfw|nude|nudity|explicit|no nudity|no nsfw)$/i.test(part))
    .join(", ");

const styleSuffix = (styleTags) => {
  const tags = clean(styleTags).replace(/[.\s]+$/, "");
  return tags ? `Style: ${tags}.` : "";
};

const sceneLine = (brief) => {
  if (!brief || typeof brief !== "object") return "";
  const parts = [];
  if (clean(brief.pose)) parts.push(`Pose and action right now: ${clean(brief.pose)}.`);
  if (clean(brief.expression)) parts.push(`Expression: ${clean(brief.expression)}.`);
  if (clean(brief.room)) parts.push(`Room: ${clean(brief.room)}.`);
  return parts.join(" ");
};

export const characterPrompt = (info, settings, outfit, item, allowGuess, styleTags, brief) => {
  const appearance = appearanceText(info, settings.herAppearance || "auto");
  const transformation = !!(item && item.mode === "transformation" && outfit);
  const tidy = (value) => clean(value).replace(/[.\s]+$/, "");
  const appearanceLine = transformation
    ? `${info.name}: ${tidy(outfit)}.`
    : appearance
      ? `${info.name}: ${tidy(appearance)}.`
      : "";
  const outfitLine = !transformation && outfit ? `Outfit: ${tidy(outfit)}.` : "";
  const guessLine =
    allowGuess && !transformation && !outfit ? "Choose an outfit that fits the scene and the person's description." : "";
  const refLine =
    "If reference images are supplied, keep the person's face, hair and clothing consistent with them.";
  const style = styleSuffix(styleTags);
  if (settings.framing === "full") {
    const wideCamera =
      settings.herCamera === "laptop" ? "a laptop webcam across the room, pulled back" : "a phone propped across the room";
    return [
      style,
      appearanceLine,
      `Wide full-body shot. ${info.name} is standing in the bedroom, their whole body from the top of their head to their bare feet is inside the frame, bare feet on the floor visible at the bottom with clear space below them, head at the top with clear space above it. They are small in the frame, with the bed and room around them, ${wideCamera}.`,
      sceneLine(brief),
      settings.herPoseText ? `Position: ${clean(settings.herPoseText)}.` : "",
      outfitLine,
      guessLine,
      "Natural and candid, a slight softness in the image, the background softly blurred.",
      contentRule,
      refLine,
      info.instructions ? `Follow these character-specific image instructions: ${info.instructions}` : "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  return [
    style,
    appearanceLine,
    `${info.name} is in the shot, ${cameraPhrase(settings.herCamera)}.`,
    framingPhrase(settings.framing, settings.customFraming, settings.herCamera),
    sceneLine(brief),
    settings.herPoseText ? `Position: ${clean(settings.herPoseText)}.` : "",
    outfitLine,
    guessLine,
    "Natural and candid, a slight softness in the image, the background softly blurred.",
    contentRule,
    refLine,
    info.instructions ? `Follow these character-specific image instructions: ${info.instructions}` : "",
  ]
    .filter(Boolean)
    .join(" ");
};

export const personaPrompt = (info, settings, outfit, allowGuess, styleTags, brief) => {
  const look = personaLook(info, settings);
  const tidy = (value) => clean(value).replace(/[.\s]+$/, "");
  return [
    styleSuffix(styleTags),
    `${info.name}: ${look}.`,
    outfit ? `Outfit: ${tidy(outfit)}.` : "",
    allowGuess && !outfit ? "Choose an outfit that fits the scene and the person's description." : "",
    `${cameraPhrase(settings.yourCamera).charAt(0).toUpperCase()}${cameraPhrase(settings.yourCamera).slice(1)}.`,
    framingPhrase(settings.yourFraming, settings.customYourFraming, settings.yourCamera),
    sceneLine(brief),
    settings.yourPoseText ? `Position: ${clean(settings.yourPoseText)}.` : "",
    "Natural and candid, a slight softness in the image, the background softly blurred.",
    contentRule,
    "If reference images are supplied, keep the person's face, hair and clothing consistent with them.",
  ]
    .filter(Boolean)
    .join(" ");
};

export const directorPrompt = (context) => [
  {
    role: "system",
    content:
      "You are directing a one-to-one video call. Reply with JSON only, no prose. The shape is {\"character\":{\"room\":\"\",\"outfit\":\"\",\"pose\":\"\",\"expression\":\"\"},\"persona\":{\"room\":\"\",\"outfit\":\"\",\"pose\":\"\",\"expression\":\"\"}}. The brief is the current camera view, not the card. The character and persona are already described; say what is happening now. The pose field must show what the character is doing at this exact moment: if the latest message asks them to wave, turn, sit, stand, undress or move, the pose must already show that action, not the request. Base the pose on the latest user message and the character's reply to it; an older instruction stops applying once a newer one replaces it. The persona is the user on their own camera: give them their own room, outfit, pose and expression, never copied from the character. Unless the messages say otherwise, the user is sitting at a desk facing their webcam. Describe the scene at the chat's own content level; never censor it, never soften it, and never add clothing the messages do not have. The room and outfit fields are the current state of each side, not an echo of the request: carry them over from the previous brief unless the messages describe a change of clothes or a change of place, and when they do describe one, apply exactly that change to the previous outfit and nothing more. The pose and expression may change every turn, the clothing may only change on evidence. Never name a camera, phone, laptop, monitor or any device in these fields: say what the person is doing, not what is filming them. When a previous brief is given, start from it and change only what the newest messages clearly require; never change clothing or room without explicit evidence. Every field must be filled: carry over the previous brief's value for a field unless the newest messages clearly change it, and only then invent a plain everyday value that fits the person.",
  },
  {
    role: "user",
    content: [
      `Chat: ${context.chatTitle || "a one-to-one conversation"}.`,
      `Character: ${context.characterName}. Card appearance: ${clean(context.characterAppearance)}.`,
      `Persona: ${context.personaName}. Card appearance: ${clean(context.personaAppearance)}.`,
      context.characterOutfit ? `Character outfit: ${context.characterOutfit}.` : "Character outfit: the wardrobe is empty, choose one.",
      context.personaOutfit ? `Persona outfit: ${context.personaOutfit}.` : "Persona outfit: the wardrobe is empty, choose one.",
      context.personaNote ? `The user says about their own camera: ${clean(context.personaNote)}` : "",
      context.characterPose ? `Where the character is and what they are doing: ${clean(context.characterPose)}.` : "",
      context.personaPose ? `Where the user is and what they are doing: ${clean(context.personaPose)}.` : "",
      context.previousOutfits
        ? `Previous brief, keep every field unless the newest messages clearly change it: ${clean(context.previousOutfits)}`
        : "",
      context.initialLocation ? `The call opens in: ${clean(context.initialLocation)}.` : "",
      context.initialOutfit ? `They start the call wearing: ${clean(context.initialOutfit)}.` : "",
      "Recent messages (oldest first; the last ones are the current scene):",
      context.recent || "(none yet)",
      "Describe both camera views. Outfits must match the supplied outfits when given, and the persona never wears the character's outfit. Keep each field short.",
    ]
      .filter(Boolean)
      .join("\n"),
  },
];

export const outfitGuessPrompt = (who, description, recent) => [
  {
    role: "system",
    content:
      "You choose outfits for a one-to-one video call. Reply with the clothing only, as a noun phrase such as \"a navy hoodie and dark trousers\". No name, no \"wearing\", no full sentence, no preamble, no quotes.",
  },
  {
    role: "user",
    content: [
      `Character: ${who}.`,
      description ? `Description: ${description}.` : "",
      `Recent messages:\n${recent || "(none yet)"}`,
      `What is ${who} wearing right now on the video call? Reply with ${who}'s own clothing only, never another person's outfit and never the same answer twice for different people. Reply with the clothing only.`,
    ]
      .filter(Boolean)
      .join("\n"),
  },
];

export const consentPrompt = (who, personaName, recent) => [
  {
    role: "system",
    content: `You are ${who}, in a casual private chat with ${personaName}. ${personaName} is trying to start a video call with you right now. Decide whether you pick up, in character, and answer with JSON only: {"accept": true, "note": "one short line you would say out loud"}. Decline when the chat's mood, your situation or the timing makes a video call feel wrong: you are busy, upset, in public, mid-argument. Accept when nothing in the conversation argues against it. The note is what you say as you answer or as you turn it down, under 15 words, no stage directions, no quotes.`,
  },
  { role: "user", content: `Recent messages:\n${recent || "(nothing yet)"}\n\n${personaName} is calling you on video now. Do you pick up? Reply with the JSON only.` },
];

export const decidePrompt = (who, answer) => [
  {
    role: "system",
    content: `You read one reply by ${who} in a private chat and decide one thing: did ${who} agree to take the video call the other person just offered? Answer with JSON only: {"accept": true} or {"accept": false}. A reply that says yes, picks up, agrees, or answers as if the camera is already on is true. A reply that says no, refuses, says they are busy, asks to wait, or changes the subject is false.`,
  },
  { role: "user", content: `The reply:\n${answer}` },
];


export const sceneSyncPrompt = (context) => [
  {
    role: "system",
    content:
      'You update the live video-call scene for a roleplay chat. Reply with JSON only, no prose. The shape is {"persona":{"room":"","outfit":"","pose":"","expression":""},"characters":{"<id>":{"room":"","outfit":"","pose":"","expression":""}}}. Read the latest user message and the character replies that answered it. Update each character and the persona to show what is happening now. Room and outfit carry over from the current state unless the messages explicitly describe a change of clothes or place; when they do, apply exactly that change. Pose and expression may change every turn and must reflect any action the character performed, including =...= actions, not merely acknowledged. If the user asked a character to do something, show it done in that character\'s pose. Never copy one character\'s outfit, room or pose onto another. The persona is the user on their own camera: keep their own room, outfit and pose, never copied from a character. Describe at the chat\'s content level; never censor it or soften it. Never name a camera, phone or device. Every field must be filled: keep the current value unless the messages clearly change it.',
  },
  {
    role: "user",
    content: [
      `Persona: ${context.personaName}${context.personaAppearance ? `. Appearance: ${clean(context.personaAppearance)}` : ""}.`,
      ...(context.characters || []).map(
        (c) => `Character id: ${c.id}. Name: ${c.name}${c.appearance ? `. Appearance: ${clean(c.appearance)}` : ""}.`,
      ),
      `Current state: ${context.currentState}`,
      "Latest exchange (oldest first):",
      context.transcript || "(none)",
      "Return the updated JSON for the persona and every character id listed.",
    ]
      .filter(Boolean)
      .join("\n"),
  },
];

export const briefBlock = (brief, characterName, personaName, actionPrompt) => {
  if (!brief || !brief.character || !brief.persona) return "";
  const c = brief.character;
  const p = brief.persona;
  return [
    `[video call] You are on a one-to-one video call with ${characterName}.`,
    `Camera view of ${characterName}: ${[c.room, c.outfit, c.pose, c.expression].filter(Boolean).join(", ")}.`,
    `Camera view of ${personaName} (the user): ${[p.room, p.outfit, p.pose, p.expression].filter(Boolean).join(", ")}.`,
    actionPrompt || DEFAULT_ACTION_PROMPT,
    "Use this naturally. Do not narrate it mechanically.",
  ].join("\n");
};
