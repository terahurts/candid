export const PACKAGE_ID = "candid";

export const DEFAULT_ACTION_PROMPT =
  "On a call, any physical action you take on camera is written as =your action here= (single equals signs) in your reply. Plain prose actions are not drawn: put every action you want the camera to show inside =...=. If the user asks you to do something, do it in this reply and describe it inside =...=; never reply with only an acknowledgement, agreement or promise.";

export const DEFAULT_SETTINGS = {
  herCamera: "laptop",
  yourCamera: "laptop",
  yourFraming: "auto",
  customYourFraming: "",
  chatSide: "right",
  chatWidth: null,
  framePoint: null,
  pipPoint: null,
  pipScale: null,
  groupStripPoint: null,
  groupTileWidth: null,
  framing: "auto",
  customFraming: "",
  size: "720",
  customWidth: 768,
  customHeight: 1024,
  herRef: "sheet",
  yourRef: "sheet",
  herAppearance: "auto",
  yourAppearance: "auto",
  herOutfit: "auto",
  yourOutfit: "auto",
  initialLocation: "",
  initialOutfit: "",
  yourLocation: "",
  yourOutfitText: "",
  herPoseText: "",
  yourPoseText: "",
  herFreshPrompt: false,
  yourFreshPrompt: false,
  lookMode: "add",
  lookText: "",
  styleProfileId: "photorealistic",
  frameScale: null,
  refreshEvery: 0,
  useLastFrame: true,
  remember: true,
  askToAccept: false,
  inputHeight: 0,
  personaBriefMode: "auto",
  personaBriefNote: "",
  retention: "current",
  actionPrompt: "",
  sceneModel: "",
  outfitModel: "",
  sceneAdjusted: false,
};

export const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();

/** Collapse runs of spaces and tabs but keep the line breaks the model wrote. */
export const cleanLines = (value) =>
  String(value || "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

export const stripTags = (value) => cleanLines(value).replace(/\[[^\]]*\]/g, "").trim();

export const stripNamePrefix = (value, name) => {
  const text = cleanLines(value);
  if (!text || !name) return text;
  const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The model sometimes re-introduces "Name:" at the start of later lines.
  return text.replace(new RegExp("(^|\\n)\\s*" + escaped + "\\s*:\\s*", "gi"), "$1");
};

export const normalizeWardrobe = (raw) => {
  const items = raw && Array.isArray(raw.items) ? raw.items : [];
  return items
    .filter((item) => item && typeof item === "object" && clean(item.name))
    .map((item) => {
      const prose = clean(item.prose);
      const imageTags = clean(item.imageTags);
      return {
        id: String(item.id || item.name),
        name: clean(item.name),
        mode: item.mode === "transformation" ? "transformation" : "outfit",
        text: prose || (item.imageTagsEnabled === true ? imageTags : "") || clean(item.description) || clean(item.name),
        description: clean(item.description),
        default: item.default === true,
        images: Array.isArray(item.images) ? item.images : [],
      };
    });
};

export const appearanceText = (info, mode) => {
  const base = info.baseAppearance || "";
  const override = info.overrideAppearance || "";
  if (mode === "off") return "";
  if (mode === "base") return base;
  if (mode === "override") return override || base;
  return info.overrideEnabled && override ? override : base;
};

export const clothingState = (text) => {
  const t = String(text || "");
  if (/\b(shirtless|topless|nude|naked)\b|bare[- ]chested|no shirt|remove (the |his )?shirt|shirt off|take off/i.test(t))
    return "undressed";
  if (
    /\b(shirt|t-shirt|tee|hoodie|sweater|jumper|jacket|coat|dress|top|blouse|vest|shorts|trousers|jeans|pants|skirt|underwear|lingerie|bra|robe|towel)\b/i.test(
      t,
    )
  )
    return "dressed";
  return "unknown";
};

export const personaLook = (info, settings) => {
  const base = appearanceText(info, settings.yourAppearance || "auto");
  const additions = clean(settings.lookText);
  const tidyBase = base.replace(/[.\s]+$/, "");
  if (settings.lookMode === "replace") return additions || base || "a person in their late twenties";
  return [tidyBase, additions].filter(Boolean).join(", ") || "a person in their late twenties";
};

export const resolveOutfit = (info, settings, side) => {
  const items = info.wardrobe || [];
  const pick = (side === "char" ? settings.herOutfit : settings.yourOutfit) || "auto";
  if (pick === "none") return { text: "", item: null, allowGuess: false };
  if (pick !== "auto" && pick !== "") {
    const item = items.find((entry) => entry.id === pick);
    if (item) return { text: item.text, item, allowGuess: false };
  }
  // "auto" no longer means "first wardrobe item". The picker is gone and the
  // chat's active outfit seeds the starting state instead, so anything else here
  // would silently re-dress the character in a stored wardrobe item over the tracked state.
  return { text: "", item: null, allowGuess: true };
};

export const isBelowWaist = (note) => {
  const text = String(note || "");
  if (/waist[- ]?up|upper body|from the waist up|chest up|bust|shoulders? and (face|head)/i.test(text)) return false;
  return /below the waist|waist down|hips? down|from the hips|thighs?|legs?|feet|midriff|torso|chest down|waist|hips?|belly|stomach/i.test(
    text,
  );
};
