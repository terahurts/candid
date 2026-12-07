import { appearanceText, clean, isBelowWaist, personaLook } from "./shared.js";

export const cameraPhrase = (camera) => {
  if (camera === "phone-propped-v")
    return "a phone front camera propped upright on a nightstand or table, vertical portrait framing, closer framing, soft indoor light, the phone resting still";
  if (camera === "phone-propped-h")
    return "a phone front camera propped sideways on a nightstand or table, landscape framing, wider view of the room either side of the subject, soft indoor light, the phone resting still";
  if (camera === "phone-handheld")
    return "a phone front camera held at arm's length, vertical, selfie angle, slight handheld motion, closer face";
  return "a laptop webcam across the desk, eye level, stable, the room and desk visible";
};

/** One camera means one camera: the other devices are not in the shot. */
export const cameraTruth = (camera, name) => {
  if (camera === "laptop")
    return `The only camera is the laptop webcam. The laptop, its screen and any monitor are out of shot, and no phone or second camera is visible.`;
  if (camera === "phone-propped-v" || camera === "phone-propped-h")
    return `The only camera is ${name}'s phone, propped up and not held. Both hands are free, the phone itself is not in shot, and no laptop, monitor or second camera is visible.`;
  return `The only camera is ${name}'s phone, held in one hand at arm's length. The phone itself is not in shot, and no laptop, monitor or second camera is visible.`;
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

/** The user's own camera gets the same size classes, from their own framing. */
export const sizeForPersona = (settings) =>
  sizeForSide(settings, settings.yourFraming, settings.customYourFraming, settings.yourCamera);

export const negativeForCharacter = (settings) => {
  if (settings.framing === "full")
    return "text, watermark, logo, UI, collage, split screen, extra people, deformed hands, plastic skin, close-up, medium shot, waist-up, upper body only, phone UI, status bar, badge, camera frame";
  if (settings.framing === "custom" && isBelowWaist(settings.customFraming))
    return "text, watermark, logo, UI, collage, split screen, extra people, deformed hands, plastic skin, face, head, portrait, close-up, upper body only, phone UI, status bar, badge, camera frame";
  return "text, watermark, logo, UI, collage, split screen, extra people, deformed hands, plastic skin, cropped head, phone UI, status bar, badge, camera frame";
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
  const tags = clean(styleTags);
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
  const appearanceLine = transformation
    ? `${info.name}: ${outfit}.`
    : appearance
      ? `${info.name}: ${appearance}.`
      : "";
  const outfitLine = !transformation && outfit ? `Outfit: ${outfit}.` : "";
  const guessLine =
    allowGuess && !transformation && !outfit ? "Choose an outfit that fits the scene and the person's description." : "";
  const refLine =
    "If reference images are supplied, keep the person's face, hair and clothing consistent with them.";
  const style = styleSuffix(styleTags);
  if (settings.framing === "full") {
    const wideCamera =
      settings.herCamera === "laptop" ? "a laptop webcam across the room, pulled back" : "a phone propped across the room";
    return [
      "Photorealistic still from a one-to-one video call, camera pulled back.",
      appearanceLine,
      `Wide full-body shot. ${info.name} is standing in the bedroom, her whole body from the top of her hair to her bare feet is inside the frame, bare feet on the floor visible at the bottom with clear space below them, head at the top with clear space above it. She is small in the frame, with the bed and room around her, ${wideCamera}.`,
      sceneLine(brief),
      outfitLine,
      guessLine,
      style,
      "Natural skin texture, natural and candid, slight webcam softness, the background softly blurred. No text, no UI, no watermark, no collage, no extra people, no deformed hands.",
      cameraTruth(settings.herCamera, info.name),
      contentRule,
      refLine,
      info.instructions ? `Follow these character-specific image instructions: ${info.instructions}` : "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  return [
    "Photorealistic webcam still from a one-to-one video call.",
    appearanceLine,
    `${info.name} is at the camera, ${cameraPhrase(settings.herCamera)}.`,
    framingPhrase(settings.framing, settings.customFraming, settings.herCamera),
    sceneLine(brief),
    outfitLine,
    guessLine,
    style,
    "Natural skin texture, natural and candid, slight webcam softness, the background softly blurred. No text, no UI, no watermark, no collage, no extra people, no deformed hands.",
    cameraTruth(settings.herCamera, info.name),
    contentRule,
    refLine,
    info.instructions ? `Follow these character-specific image instructions: ${info.instructions}` : "",
  ]
    .filter(Boolean)
    .join(" ");
};

export const personaPrompt = (info, settings, outfit, allowGuess, styleTags, brief) => {
  const look = personaLook(info, settings);
  return [
    "Photorealistic webcam still from a one-to-one video call.",
    `${info.name}: ${look}.`,
    outfit ? `Outfit: ${outfit}.` : "",
    allowGuess && !outfit ? "Choose an outfit that fits the scene and the person's description." : "",
    styleSuffix(styleTags),
    `The camera is ${cameraPhrase(settings.yourCamera)}.`,
    framingPhrase(settings.yourFraming, settings.customYourFraming, settings.yourCamera),
    sceneLine(brief),
    "Natural skin texture, natural and candid, slight webcam softness, the background softly blurred. No text, no UI, no watermark, no collage, no extra people, no deformed hands.",
    cameraTruth(settings.yourCamera, info.name),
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
      "You are directing a one-to-one video call. Reply with JSON only, no prose. The shape is {\"character\":{\"room\":\"\",\"outfit\":\"\",\"pose\":\"\",\"expression\":\"\"},\"persona\":{\"room\":\"\",\"outfit\":\"\",\"pose\":\"\",\"expression\":\"\"}}. The brief is the current camera view, not the card. The character and persona are already described; say what is happening now. The pose field must show what the character is doing at this exact moment: if the latest message asks her to wave, turn, sit, stand, undress or move, the pose must already show that action, not the request. Base the pose on the latest user message and the character's reply to it; an older instruction stops applying once a newer one replaces it. The persona is the user on their own camera: give them their own room, outfit, pose and expression, never copied from the character. Unless the messages say otherwise, the user is sitting at a desk facing their webcam. Describe the scene at the chat's own content level; never censor it, never soften it, and never add clothing the messages do not have.",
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
      context.initialLocation ? `The call opens in: ${clean(context.initialLocation)}.` : "",
      context.initialOutfit ? `She starts the call wearing: ${clean(context.initialOutfit)}.` : "",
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
      "You choose outfits for a one-to-one video call. Reply with one short sentence describing what the person is wearing, and nothing else. No preamble, no quotes.",
  },
  {
    role: "user",
    content: [
      `Character: ${who}.`,
      description ? `Description: ${description}.` : "",
      `Recent messages:\n${recent || "(none yet)"}`,
      `What is ${who} wearing right now on the video call? Reply with one short sentence.`,
    ]
      .filter(Boolean)
      .join("\n"),
  },
];

export const briefBlock = (brief, characterName, personaName) => {
  if (!brief || !brief.character || !brief.persona) return "";
  const c = brief.character;
  const p = brief.persona;
  return [
    `[video call] You are on a one-to-one video call with ${characterName}.`,
    `Camera view of ${characterName}: ${[c.room, c.outfit, c.pose, c.expression].filter(Boolean).join(", ")}.`,
    `Camera view of ${personaName} (the user): ${[p.room, p.outfit, p.pose, p.expression].filter(Boolean).join(", ")}.`,
    "Use this naturally. Do not narrate it mechanically.",
  ].join("\n");
};
