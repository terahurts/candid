import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { DEFAULT_SETTINGS, PACKAGE_ID, clean, normalizeWardrobe } from "./shared.js";
import { briefBlock, consentPrompt, decidePrompt, directorPrompt, outfitGuessPrompt, sceneSyncPrompt } from "./prompts.js";

const DOC_PREFIX = `${PACKAGE_ID}:`;
const MAX_FRAME_BYTES = 12 * 1024 * 1024;

const defaultSession = (chatId) => ({
  schemaVersion: 1,
  chatId,
  active: false,
  settings: { ...DEFAULT_SETTINGS },
  frames: { character: null, persona: null },
  brief: null,
  // Group support: per-character state keyed by character id. The legacy fields
  // above stay in step with the first character so the one-to-one UI is untouched.
  participants: {},
  personaBrief: null,
  personaFrame: null,
  inactiveRestore: null,
  groupModeRestore: null,
  selfieRestore: null,
  characterName: "",
  personaName: "",
  imageConnectionId: null,
  conversationConnectionId: null,
  pendingFrameRequest: false,
  pendingFrameAction: null,
  pendingCallRequest: null,
  stateRev: 0,
  briefMsgKey: null,
  sceneSyncedKey: null,
});

const stateRevOf = (session) => Number(session?.stateRev) || 0;

export async function activate(context) {
  const { api, dataDir } = context;
  const runtime = api.runtime;
  const docs = runtime.persistence.documents;
  const images = runtime.integrations.images;

  const docId = (chatId) => `${DOC_PREFIX}${chatId}`;

  async function getSession(chatId) {
    const row = await docs.getById(PACKAGE_ID, docId(chatId));
    if (!row) return defaultSession(chatId);
    const data = row.data || row;
    return { ...defaultSession(chatId), ...data, settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) } };
  }

  async function saveSession(chatId, session) {
    const id = docId(chatId);
    const payload = { ...session, chatId, schemaVersion: 1 };
    const now = new Date().toISOString();
    const row = await docs.getById(PACKAGE_ID, id);
    if (row) {
      await docs.update({
        id,
        packageId: PACKAGE_ID,
        expectedRevision: row.revision,
        name: id,
        description: "",
        data: payload,
        updatedAt: now,
      });
    } else {
      await docs.create({
        id,
        packageId: PACKAGE_ID,
        kind: PACKAGE_ID,
        name: id,
        description: "",
        data: payload,
        createdAt: now,
        updatedAt: now,
      });
    }
    return payload;
  }

  /** Delete frame files and session documents whose chat no longer exists. */
  async function sweepSessions() {
    const rows = await docs.list(PACKAGE_ID, PACKAGE_ID).catch(() => []);
    for (const row of rows) {
      const data = row.data || {};
      const chatId = data.chatId || String(row.id).slice(DOC_PREFIX.length);
      const chat = await runtime.persistence.getChat(chatId).catch(() => null);
      if (chat) {
        const frames = { ...(data.frames || {}) };
        let changed = false;
        for (const side of ["character", "persona"]) {
          const frame = frames[side];
          if (!frame?.filePath) continue;
          if (!existsSync(resolve(dataDir, "gallery", frame.filePath))) {
            frames[side] = null;
            changed = true;
          }
        }
        if (changed) await saveSession(chatId, { ...data, frames }).catch(() => {});
        continue;
      }
      for (const side of ["character", "persona"]) {
        const filePath = data.frames?.[side]?.filePath;
        if (!filePath) continue;
        try {
          images.remove(filePath);
        } catch {
          /* the gallery folder may already be gone with the chat */
        }
      }
      await docs.remove(PACKAGE_ID, row.id, row.revision).catch(() => {});
    }
  }

  const frameQueues = new Map();
  /** The two sides render in parallel, so their session read-modify-writes must not interleave. */
  function queueFrameSave(chatId, task) {
    const previous = frameQueues.get(chatId) || Promise.resolve();
    const run = previous.then(task, task);
    const settled = run.then(
      () => {},
      () => {},
    );
    frameQueues.set(chatId, settled);
    settled.then(() => {
      if (frameQueues.get(chatId) === settled) frameQueues.delete(chatId);
    });
    return run;
  }

  /** Capability chat records expose the user's side as `player` (persona or character). */
  function personaPlayer(chat) {
    if (chat?.personaId) return { library: "persona", id: chat.personaId };
    const player = chat?.player;
    if (player?.id) return { library: player.library === "character" ? "character" : "persona", id: player.id };
    if (chat?.personaCharacterId) return { library: "character", id: chat.personaCharacterId };
    return null;
  }

  async function chatPeople(chatId) {
    const chat = await runtime.persistence.getChat(chatId);
    const characterId = (chat?.characterIds || [])[0] || null;
    const player = personaPlayer(chat);
    const characters = characterId ? await runtime.resources.getCharacters([characterId]) : [];
    const character = characters.find((row) => row.id === characterId) || null;
    const persona = await personaRowFor(chat);
    return { chat, character, persona, characterId, personaId: player?.id || null };
  }

  /** The chat's persona is either a real persona card or a character played as one. */
  async function personaRowFor(chat) {
    const player = personaPlayer(chat);
    if (!player) return null;
    if (player.library === "character") {
      const rows = await runtime.resources.getCharacters([player.id]).catch(() => []);
      const row = rows.find((entry) => entry.id === player.id) || null;
      return row ? { ...row, __fromCharacter: true } : null;
    }
    const personas = await runtime.resources.listPersonas().catch(() => []);
    return personas.find((row) => row.id === player.id) || null;
  }

  function characterInfo(row) {
    const data = typeof row?.data === "string" ? JSON.parse(row.data) : row?.data || {};
    const ext = data.extensions || {};
    const name = data.name || row?.name || "Character";
    const strip = (text) => {
      const cleaned = String(text || "").replace(/\s+/g, " ").trim();
      if (!cleaned) return "";
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return cleaned.replace(new RegExp("^" + escaped + "\\s*:\\s*", "i"), "");
    };
    return {
      id: row?.id || null,
      name,
      baseAppearance: strip(ext.appearance),
      overrideAppearance: strip(ext.imageAppearance),
      overrideEnabled: ext.imageAppearanceEnabled === true,
      instructions: String(ext.conversationImageInstructions || "").replace(/\s+/g, " ").trim(),
      avatarPath: row?.avatarPath || null,
      sheetImageId: typeof ext.characterSheetImageId === "string" ? ext.characterSheetImageId : null,
      wardrobe: normalizeWardrobe(ext.wardrobe),
    };
  }

  function personaInfo(row) {
    if (row?.__fromCharacter) {
      const c = characterInfo(row);
      return {
        id: c.id,
        name: c.name,
        baseAppearance: c.baseAppearance,
        overrideAppearance: c.overrideAppearance,
        overrideEnabled: c.overrideEnabled,
        avatarPath: c.avatarPath,
        sheetImageId: c.sheetImageId,
        wardrobe: c.wardrobe,
        fromCharacter: true,
      };
    }
    // Capability API rows put the whole card under `data`, exactly as characters do,
    // so reading the flat fields silently yields an empty "You".
    const data = typeof row?.data === "string" ? JSON.parse(row.data) : row?.data || {};
    const name = String(data.name || row?.name || "You").trim();
    const strip = (value) => {
      const cleaned = String(value || "").replace(/\s+/g, " ").trim();
      if (!cleaned) return "";
      const prefix = name.toLowerCase() + ":";
      return cleaned.toLowerCase().startsWith(prefix) ? cleaned.slice(name.length + 1).trim() : cleaned;
    };
    return {
      id: row?.id || null,
      name,
      baseAppearance: strip(data.appearance || data.description || ""),
      overrideAppearance: strip(data.imageAppearance),
      overrideEnabled: data.imageAppearanceEnabled === true,
      avatarPath: row?.avatarPath || data.avatarPath || null,
      sheetImageId: typeof data.characterSheetImageId === "string" ? data.characterSheetImageId : null,
      wardrobe: normalizeWardrobe(data.wardrobe),
    };
  }

  async function wardrobeFor(ownerId, chatId) {
    if (!ownerId) return { items: [], active: null };
    const [items, active] = await Promise.all([
      runtime.wardrobe.list(ownerId).catch(() => []),
      runtime.wardrobe.active(ownerId, { chatId }).catch(() => null),
    ]);
    return { items: normalizeWardrobe({ items }), active };
  }

  const activeIdOfWardrobe = (wardrobe) => {
    const active = wardrobe?.active;
    if (!active) return "";
    if (typeof active === "string") return active;
    return String(active.outfit?.id || active.form?.id || active.id || "");
  };

  const activeTextOfWardrobe = (wardrobe) => {
    const id = activeIdOfWardrobe(wardrobe);
    return id ? wardrobe.items.find((item) => item.id === id)?.text || "" : "";
  };

  /** Current scene boxes for the pre-populate buttons: live chat outfits first, then the tracked scene. */
  async function scenePrefillFields(chatId, session, preferredCharacterId) {
    const { characterId, personaId } = await chatPeople(chatId);
    const targetId = typeof preferredCharacterId === "string" && preferredCharacterId ? preferredCharacterId : characterId;
    const [characterWardrobe, personaWardrobe] = await Promise.all([
      wardrobeFor(targetId, chatId),
      wardrobeFor(personaId, chatId),
    ]);
    const s = session?.settings || {};
    const targetState = preferredCharacterId ? session?.participants?.[targetId] : null;
    const cb = targetState
      ? storedCharacterBriefServer(targetState.brief)
      : session?.brief?.character || {};
    const pb = session?.personaBrief || session?.brief?.persona || {};
    return {
      character: {
        location: String(cb.room ?? (targetState ? "" : s.initialLocation ?? "")).trim(),
        outfit: activeTextOfWardrobe(characterWardrobe) || String(cb.outfit ?? (targetState ? "" : s.initialOutfit ?? "")).trim(),
        pose: String(cb.pose ?? (targetState ? "" : s.herPoseText ?? "")).trim(),
      },
      persona: {
        location: String(pb.room ?? s.yourLocation ?? "").trim(),
        outfit: activeTextOfWardrobe(personaWardrobe) || String(pb.outfit ?? s.yourOutfitText ?? "").trim(),
        pose: String(pb.pose ?? s.yourPoseText ?? "").trim(),
      },
    };
  }

  const storedCharacterBriefServer = (value) => {
    if (!value || typeof value !== "object") return {};
    return value.character && typeof value.character === "object" && !value.outfit && !value.room && !value.pose
      ? { ...value.character }
      : { ...value };
  };

  /** A new call starts from the chat's current outfit choices, not last call's tracked scene. */
  async function prepareCallStart(chatId, session) {
    const { characterId, personaId } = await chatPeople(chatId);
    const [characterWardrobe, personaWardrobe] = await Promise.all([
      wardrobeFor(characterId, chatId),
      wardrobeFor(personaId, chatId),
    ]);
    const settings = { ...(session.settings || {}) };
    const hadSceneAdjustment = settings.sceneAdjusted === true;
    const chat = await runtime.persistence.getChat(chatId).catch(() => null);
    const ids = Array.isArray(chat?.characterIds) ? chat.characterIds : [];
    const grouped = ids.length > 1;

    if (grouped) {
      const nextParticipants = { ...(session.participants || {}) };
      for (const id of ids) {
        const wardrobe = await wardrobeFor(id, chatId);
        const activeId = activeIdOfWardrobe(wardrobe);
        const activeText = activeTextOfWardrobe(wardrobe);
        const state = { ...(nextParticipants[id] || {}) };
        const brief = { ...storedCharacterBriefServer(state.brief) };
        if (!state.sceneEdited && activeText) brief.outfit = activeText;
        nextParticipants[id] = {
          ...state,
          brief,
          reuseKey: null,
          wardrobeSeenId: activeId || state.wardrobeSeenId || "",
          sceneEdited: false,
        };
      }
      const pActive = activeIdOfWardrobe(personaWardrobe);
      const pText = activeTextOfWardrobe(personaWardrobe);
      if (!hadSceneAdjustment && pText) settings.yourOutfitText = pText;
      if (pActive) settings.yourWardrobeSeenId = pActive;
      const basePersona = session.personaBrief || session.brief?.persona || null;
      const personaBrief = basePersona
        ? { ...basePersona, ...(!hadSceneAdjustment && pText ? { outfit: pText } : {}) }
        : null;
      if (hadSceneAdjustment) settings.sceneAdjusted = false;
      return {
        ...session,
        settings,
        participants: nextParticipants,
        personaBrief,
        brief: null,
        briefReuseKey: null,
        guessedOutfit: null,
        stateRev: stateRevOf(session) + 1,
      };
    }

    const syncOutfit = (wardrobe, seenKey, outfitKey) => {
      const activeId = activeIdOfWardrobe(wardrobe);
      const activeText = activeTextOfWardrobe(wardrobe);
      const seen = String(settings[seenKey] || "");
      if (settings.sceneAdjusted === true) {
        if (activeId) settings[seenKey] = activeId;
        return;
      }
      if (activeText) settings[outfitKey] = activeText;
      if (activeId) settings[seenKey] = activeId;
      else if (!seen) settings[seenKey] = "";
    };
    syncOutfit(characterWardrobe, "wardrobeSeenId", "initialOutfit");
    syncOutfit(personaWardrobe, "yourWardrobeSeenId", "yourOutfitText");
    if (hadSceneAdjustment) settings.sceneAdjusted = false;
    return {
      ...session,
      settings,
      brief: null,
      personaBrief: null,
      briefReuseKey: null,
      guessedOutfit: null,
      stateRev: stateRevOf(session) + 1,
    };
  }

  async function recentMessages(chatId) {
    const messages = await runtime.persistence.listMessages(chatId).catch(() => []);
    return messages
      .filter((message) => message.role === "user" || message.role === "assistant")
      .slice(-6)
      .map((message) => `${message.role === "user" ? "User" : "Character"}: ${String(message.agentContent || message.content || "").slice(0, 300)}`)
      .join("\n");
  }

  async function directorBrief(chatId, settings, character, persona, characterOutfit, personaOutfit, previous) {
    const chat = await runtime.persistence.getChat(chatId);
    const session = await getSession(chatId);
    const connectionId = session.conversationConnectionId || settings.conversationConnectionId || chat?.connectionId || null;
    if (!connectionId) return null;
    const model = await runtime.languageModels.resolveForRequest({ chatConnectionId: connectionId });
    const recent = await recentMessages(chatId);
    const completion = await model.chatComplete(
      directorPrompt({
        chatTitle: chat?.name,
        characterName: character?.name || "Character",
        characterAppearance: character?.baseAppearance || "",
        personaName: persona?.name || "User",
        personaAppearance: persona?.baseAppearance || "",
        characterOutfit,
        personaOutfit,
        personaNote: settings.personaBriefMode === "custom" ? settings.personaBriefNote : "",
        characterPose: settings.herPoseText || "",
        personaPose: settings.yourPoseText || "",
        initialLocation: settings.initialLocation || "",
        initialOutfit: settings.initialOutfit || "",
        previousOutfits: previous
          ? JSON.stringify({
              character: {
                room: previous.character?.room,
                outfit: previous.character?.outfit,
                pose: previous.character?.pose,
                expression: previous.character?.expression,
              },
              persona: {
                room: previous.persona?.room,
                outfit: previous.persona?.outfit,
                pose: previous.persona?.pose,
                expression: previous.persona?.expression,
              },
            })
          : "",
        recent,
      }),
      { temperature: 0.4, maxTokens: 600 },
    );
    const parsed = runtime.json.parseJsonish(completion.content || "");
    if (!parsed || typeof parsed !== "object") return null;
    const brief = {
      character: parsed.character || {},
      persona:
        settings.personaBriefMode === "custom" && settings.personaBriefNote
          ? { ...(parsed.persona || {}), note: settings.personaBriefNote }
          : parsed.persona || {},
      generatedAt: new Date().toISOString(),
    };
    return brief;
  }

  async function guessOutfit(chatId, side, settings, character, persona) {
    const session = await getSession(chatId);
    const chat = await runtime.persistence.getChat(chatId);
    const who = side === "user" ? persona?.name || "the user" : character?.name || "the character";
    const description =
      side === "user" ? persona?.baseAppearance || "" : character?.baseAppearance || "";
    const recent = await recentMessages(chatId);
    const chosen = side === "user" ? settings.yourOutfit : settings.herOutfit;
    const look = side === "user" ? settings.lookText || "" : "";
    const baseConnectionId =
      session.conversationConnectionId || settings.conversationConnectionId || chat?.connectionId || null;
    const connectionId = String(settings.outfitModel || session.settings?.outfitModel || "").trim() || baseConnectionId;
    if (!connectionId) return "";
    const key = JSON.stringify({ v: 4, model: connectionId, who, description, chosen, look, recent });
    const cache = session.guessedOutfit || {};
    if (cache[side]?.key === key && cache[side]?.text) return cache[side].text;
    const model = await runtime.languageModels.resolveForRequest({ chatConnectionId: connectionId });
    const completion = await model.chatComplete(outfitGuessPrompt(who, description, recent), {
      temperature: 0.5,
      maxTokens: 90,
    });
    const text = String(completion.content || "")
      .replace(/^["'\s]+|["'\s]+$/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 220);
    if (!text) return "";
    await saveSession(chatId, {
      ...session,
      guessedOutfit: { ...cache, [side]: { key, text } },
    });
    return text;
  }

  api.registerPrivilegedRoutes(
    (router) => {
      router.get("/context/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const { chat, character, persona, characterId, personaId } = await chatPeople(chatId);
        if (!chat) return reply.status(404).send({ error: "Chat not found" });
        const [characterWardrobe, personaWardrobe, session] = await Promise.all([
          wardrobeFor(characterId, chatId),
          wardrobeFor(personaId, chatId),
          getSession(chatId),
        ]);
        const chatMeta = (() => {
          if (!chat?.metadata) return {};
          if (typeof chat.metadata === "string") {
            try {
              return JSON.parse(chat.metadata);
            } catch {
              return {};
            }
          }
          return chat.metadata;
        })();
        return reply.send({
          chat: { id: chat.id, name: chat.name, connectionId: chat.connectionId || null },
          character: character ? characterInfo(character) : null,
          persona: persona ? personaInfo(persona) : null,
          wardrobe: { character: characterWardrobe, persona: personaWardrobe },
          session,
          activeAgentIds: Array.isArray(chatMeta.activeAgentIds) ? chatMeta.activeAgentIds : [],
          imageConnectionId: session.imageConnectionId || chatMeta.imageGenConnectionId || null,
          conversationConnectionId: session.conversationConnectionId || chat.connectionId || null,
        });
      });

      router.get("/pending/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const session = await getSession(chatId);
        const request = session.pendingCallRequest || null;
        // A call nobody answered in five minutes is stale, not pending.
        const fresh = request && Date.now() - Number(request.at || 0) < 5 * 60_000;
        // The banner names the caller, not the chat. A character row keeps its
        // card fields under `data`, so characterInfo is what reads the name.
        const { character } = await chatPeople(chatId).catch(() => ({ character: null }));
        return reply.send({
          callRequest: fresh ? request : null,
          name: (character ? characterInfo(character).name : "") || session.characterName || "Character",
        });
      });

      router.post("/call/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const session = await getSession(chatId);
        const action = String(req.body?.action || "");
        if (!["accept", "cancel", "ignore"].includes(action)) {
          return reply.status(400).send({ error: "action must be accept, cancel or ignore" });
        }
        await saveSession(chatId, { ...session, pendingCallRequest: null });
        return reply.send({ ok: true, action });
      });

      router.post("/guess-outfit/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const side = req.body?.side === "user" ? "user" : "character";
        const { character, persona } = await chatPeople(chatId);
        let targetCharacter = character ? characterInfo(character) : null;
        const requestedChar = typeof req.body?.characterId === "string" ? req.body.characterId : null;
        if (side === "character" && requestedChar) {
          const list = await participantRows(chatId);
          const found = list.find((p) => p.id === requestedChar);
          if (found?.info) targetCharacter = found.info;
        }
        const session = await getSession(chatId);
        const settings = { ...session.settings, ...(req.body?.settings || {}) };
        const text = await guessOutfit(
          chatId,
          side,
          settings,
          targetCharacter,
          persona ? personaInfo(persona) : null,
        ).catch(() => "");
        if (!text) return reply.status(502).send({ error: "No outfit could be chosen" });
        return reply.send({ text });
      });

      // One short turn that reads the character's actual reply and says whether they agreed.
      // The settings boxes are the visible state: editing one writes it into the brief
      // so the next frame and the tracker both start from the correction.
      router.post("/state/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const side = req.body?.side === "user" ? "persona" : "character";
        const session = await getSession(chatId);
        const characterId = typeof req.body?.characterId === "string" ? req.body.characterId : null;
        const ids = (await runtime.persistence.getChat(chatId).catch(() => null))?.characterIds || [];
        if (characterId && ids.length > 1 && ids.includes(characterId)) {
          // Group: the edit belongs to one character's brief, not the shared one.
          const state = { ...((session.participants || {})[characterId] || {}) };
          const brief = { ...(state.brief || {}) };
          if (typeof req.body?.outfit === "string") brief.outfit = req.body.outfit.trim();
          if (typeof req.body?.location === "string") brief.room = req.body.location.trim();
          if (typeof req.body?.pose === "string") brief.pose = req.body.pose.trim();
          const next = { ...session, stateRev: stateRevOf(session) + 1, participants: { ...(session.participants || {}), [characterId]: { ...state, brief, reuseKey: null, sceneEdited: true } } };
          if (characterId === ids[0] && next.brief) {
            next.brief = { ...next.brief, character: brief };
            next.briefReuseKey = null;
          }
          await saveSession(chatId, next);
          return reply.send({ brief: next.brief || null, participantBrief: brief });
        }
        if (!session.brief) return reply.send({ brief: null });
        const next = { ...session.brief, [side]: { ...(session.brief[side] || {}) } };
        const nextSettings = { ...(session.settings || {}) };
        const editedOutfit = typeof req.body?.outfit === "string" ? req.body.outfit.trim() : null;
        const editedLocation = typeof req.body?.location === "string" ? req.body.location.trim() : null;
        const editedPose = typeof req.body?.pose === "string" ? req.body.pose.trim() : null;
        if (editedOutfit !== null) next[side].outfit = editedOutfit;
        if (editedLocation !== null) next[side].room = editedLocation;
        // The boxes are the starting settings too; without this the next brief rewrite
        // read the call-start values back into the brief and wiped the edit.
        if (side === "character") {
          if (editedOutfit !== null) nextSettings.initialOutfit = editedOutfit;
          if (editedLocation !== null) nextSettings.initialLocation = editedLocation;
          if (editedPose !== null) nextSettings.herPoseText = editedPose;
        } else {
          if (editedOutfit !== null) nextSettings.yourOutfitText = editedOutfit;
          if (editedLocation !== null) nextSettings.yourLocation = editedLocation;
          if (editedPose !== null) nextSettings.yourPoseText = editedPose;
        }
        const patch = { ...session, stateRev: stateRevOf(session) + 1, brief: next, settings: nextSettings, briefReuseKey: null };
        if (side === "persona") {
          patch.personaBrief = { ...(next.persona || {}) };
          patch.participants = Object.fromEntries(
            Object.entries(session.participants || {}).map(([id, state]) => [id, { ...(state || {}), reuseKey: null }]),
          );
        }
        await saveSession(chatId, patch);
        return reply.send({ brief: next });
      });

      router.post("/decide/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const answer = clean(String(req.body?.answer || ""));
        if (!answer) return reply.send({ accept: false });
        const session = await getSession(chatId);
        const { character } = await chatPeople(chatId).catch(() => ({ character: null }));
        const who = character ? characterInfo(character).name : "the character";
        const chat = await runtime.persistence.getChat(chatId).catch(() => null);
        const connectionId =
          session.conversationConnectionId || session.settings?.conversationConnectionId || chat?.connectionId || null;
        if (!connectionId) return reply.send({ accept: true });
        try {
          const model = await runtime.languageModels.resolveForRequest({ chatConnectionId: connectionId });
          const completion = await model.chatComplete(decidePrompt(who, answer), { temperature: 0, maxTokens: 24 });
          const parsed = runtime.json.parseJsonish(String(completion.content || "")) || {};
          return reply.send({ accept: parsed.accept !== false });
        } catch {
          return reply.send({ accept: true });
        }
      });

      router.post("/consent/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const session = await getSession(chatId);
        // If the character asked for the call, the click IS the answer.
        const asked = session.pendingCallRequest;
        if (asked && Date.now() - Number(asked.at || 0) < 5 * 60_000) {
          await saveSession(chatId, { ...session, pendingCallRequest: null });
          return reply.send({ accept: true, note: "", skipped: true });
        }
        const { character, persona } = await chatPeople(chatId);
        const who = character ? characterInfo(character).name : "the character";
        const them = persona ? personaInfo(persona).name : "the user";
        const recent = await recentMessages(chatId);
        const chat = await runtime.persistence.getChat(chatId).catch(() => null);
        const connectionId =
          session.conversationConnectionId || session.settings?.conversationConnectionId || chat?.connectionId || null;
        if (!connectionId) return reply.send({ accept: true, note: "", skipped: true });
        try {
          const model = await runtime.languageModels.resolveForRequest({ chatConnectionId: connectionId });
          const completion = await model.chatComplete(consentPrompt(who, them, recent), {
            temperature: 0.7,
            maxTokens: 120,
          });
          const parsed = runtime.json.parseJsonish(String(completion.content || "")) || {};
          const accept = parsed.accept !== false;
          const note = clean(String(parsed.note || "")).slice(0, 160);
          return reply.send({ accept, note, skipped: false });
        } catch {
          // Never block a call on the decision.
          return reply.send({ accept: true, note: "", skipped: true });
        }
      });

      router.post("/active/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const session = await getSession(chatId);
        const next = { ...session, active: req.body?.active !== false };
        // Selfies are muted while a call is live; the chat's own toggle comes back on hang-up.
        const patchMeta = runtime.persistence.patchChatMetadata;
        if (next.active !== session.active && typeof patchMeta === "function") {
          const chat = await runtime.persistence.getChat(chatId).catch(() => null);
          const rawMeta = chat?.metadata;
          let meta = {};
          if (rawMeta) {
            if (typeof rawMeta === "string") {
              try {
                meta = JSON.parse(rawMeta);
              } catch {
                meta = {};
              }
            } else {
              meta = rawMeta;
            }
          }
          const toggles = meta.conversationCommandToggles && typeof meta.conversationCommandToggles === "object" ? meta.conversationCommandToggles : {};
          if (next.active) {
            if (toggles.selfie !== false) {
              next.selfieRestore = { existed: Object.prototype.hasOwnProperty.call(toggles, "selfie"), value: toggles.selfie };
              await patchMeta(chatId, { conversationCommandToggles: { ...toggles, selfie: false } }).catch(() => {
                next.selfieRestore = null;
              });
            }
          } else if (session.selfieRestore) {
            const restore = session.selfieRestore;
            const nextToggles = { ...toggles };
            if (restore.existed) nextToggles.selfie = restore.value;
            else delete nextToggles.selfie;
            await patchMeta(chatId, { conversationCommandToggles: nextToggles }).catch(() => {});
            next.selfieRestore = null;
          }
        }
        // A new call checks the chat's current outfit choices before drawing and
        // forgets last call's tracked scene, so changed wardrobes are picked up.
        if (next.active && !session.active) {
          Object.assign(next, await prepareCallStart(chatId, next));
        }
        // Hanging up ends the call and forgets how it looked: a new call is a new
        // scene, so old frames must not come back as if they were live.
        if (!next.active) {
          for (const side of ["character", "persona"]) {
            const old = session.frames?.[side]?.filePath;
            if (!old) continue;
            try {
              images.remove(old);
            } catch {
              /* already gone */
            }
          }
          next.frames = { character: null, persona: null };
          next.settings = { ...(next.settings || {}), sceneAdjusted: false };
          const all = [session.personaFrame, ...Object.values(session.participants || {}).map((s) => s?.frame)].filter(Boolean);
          for (const frame of all) {
            if (!frame?.filePath) continue;
            try {
              images.remove(frame.filePath);
            } catch {
              /* already gone */
            }
          }
          next.personaFrame = null;
          next.participants = Object.fromEntries(
            Object.entries(session.participants || {}).map(([id, state]) => [id, { ...(state || {}), frame: null, sceneEdited: false }]),
          );
          // Put the chat's reply mode back if the call switched it to individual.
          if (session.groupModeRestore && typeof runtime.persistence.patchChatMetadata === "function") {
            await runtime.persistence
              .patchChatMetadata(chatId, { groupChatMode: session.groupModeRestore })
              .catch(() => null);
            next.groupModeRestore = null;
          }
        }
        await saveSession(chatId, next);
        if (next.active !== session.active && typeof runtime.persistence.appendMessages === "function") {
          await runtime.persistence
            .appendMessages(chatId, [
              // narrator, not system: ME's roleplay view hides system rows, so a
              // system note would be in context but invisible in the transcript.
              { role: "narrator", characterId: null, content: next.active ? "[call start]" : "[call end]" },
            ])
            .catch(() => {});
        }
        return reply.send({
          active: next.active,
          frames: next.frames,
          settings: next.settings || null,
          brief: next.brief ?? null,
        });
      });

      router.post("/scene/prefill/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const session = await getSession(chatId);
        const characterId = typeof req.body?.characterId === "string" ? req.body.characterId : null;
        return reply.send({ fields: await scenePrefillFields(chatId, session, characterId) });
      });

      router.post("/brief/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const { character, persona, characterId, personaId } = await chatPeople(chatId);
        const session = await getSession(chatId);
        const settings = { ...session.settings, ...(req.body?.settings || {}) };
        const initialLocation = String(settings.initialLocation || "").trim();
        const initialOutfit = String(settings.initialOutfit || "").trim();
        const characterWardrobe = await wardrobeFor(characterId, chatId);
        const personaWardrobe = await wardrobeFor(personaId, chatId);
        // Picking an outfit in the chat's own wardrobe is an instruction: when the
        // active item changes after Candid has seen this chat, it becomes the state.
        // wardrobe.active is a record ({ outfit: {...}, form: null }), not an id.
        const activeOf = (wardrobe) => {
          const active = wardrobe.active;
          if (!active) return "";
          if (typeof active === "string") return active;
          return String(active.outfit?.id || active.form?.id || active.id || "");
        };
        const itemText = (wardrobe) => {
          const id = activeOf(wardrobe);
          return id ? wardrobe.items.find((item) => item.id === id)?.text || "" : "";
        };
        const activeChar = activeOf(characterWardrobe);
        const activePersona = activeOf(personaWardrobe);
        const seenChar = session.settings?.wardrobeSeenId;
        const seenPersona = session.settings?.yourWardrobeSeenId;
        const charPicked = Boolean(itemText(characterWardrobe) && activeChar && seenChar && activeChar !== seenChar);
        const personaPicked = Boolean(itemText(personaWardrobe) && activePersona && seenPersona && activePersona !== seenPersona);
        // The brief only needs rewriting when the chat or the look actually moved;
        // a repeat refresh reuses it so a new seed alone varies the frame.
        const recent = await recentMessages(chatId);
        const allMessages = await runtime.persistence.listMessages(chatId).catch(() => []);
        const firstScene = !allMessages.some((message) => message.role === "assistant");
        const reuseKey = JSON.stringify({
          recent,
          initialLocation,
          initialOutfit,
          framing: settings.framing || "",
          customFraming: settings.customFraming || "",
          herCamera: settings.herCamera || "",
          yourCamera: settings.yourCamera || "",
          herOutfit: settings.herOutfit || "",
          yourOutfit: settings.yourOutfit || "",
          yourLocation: settings.yourLocation || "",
          yourOutfitText: settings.yourOutfitText || "",
          herPoseText: settings.herPoseText || "",
          yourPoseText: settings.yourPoseText || "",
          wardrobeSeenId: settings.wardrobeSeenId || "",
          yourWardrobeSeenId: settings.yourWardrobeSeenId || "",
          lookText: settings.lookText || "",
          lookMode: settings.lookMode || "",
          herAppearance: settings.herAppearance || "",
          yourAppearance: settings.yourAppearance || "",
          personaBriefMode: settings.personaBriefMode || "",
          personaBriefNote: settings.personaBriefNote || "",
        });
        if (session.brief && session.briefReuseKey === reuseKey) {
          return reply.send({ brief: session.brief, cached: true });
        }
        // Candid's own picker is gone: the seed is what the chat itself has active,
        // and the boxes (settings) win once the user edits them. A fresh pick in the
        // chat's wardrobe outranks the box, because it is the newer instruction.
        const characterOutfit = charPicked
          ? itemText(characterWardrobe)
          : String(session.brief?.character?.outfit || "").trim() ||
            String(settings.initialOutfit || "").trim() ||
            itemText(characterWardrobe);
        const personaOutfit = personaPicked
          ? itemText(personaWardrobe)
          : String(session.brief?.persona?.outfit || "").trim() ||
            String(settings.yourOutfitText || "").trim() ||
            itemText(personaWardrobe);
        const brief = await directorBrief(
          chatId,
          settings,
          character ? characterInfo(character) : null,
          persona ? personaInfo(persona) : null,
          characterOutfit,
          personaOutfit,
          session.brief || null,
        ).catch(() => null);
        if (!brief) return reply.status(502).send({ error: "The director could not produce a brief" });
        // The chat's own wardrobe wins when it has an active item: the director
        // treats the supplied outfit as a hint and drifts off it otherwise.
        if (charPicked || (!seenChar && itemText(characterWardrobe))) {
          brief.character = { ...(brief.character || {}), outfit: itemText(characterWardrobe) };
        }
        if (personaPicked || (!seenPersona && itemText(personaWardrobe))) {
          brief.persona = { ...(brief.persona || {}), outfit: itemText(personaWardrobe) };
        }
        if (firstScene) {
          brief.character = { ...(brief.character || {}) };
          brief.persona = { ...(brief.persona || {}) };
          // A box edit made before the first reply is the newer state; only fall back
          // to the call-start settings when the brief has nothing for that field.
          const cur = session.brief || {};
          const cRoom = String(cur.character?.room || "").trim() || initialLocation;
          const cOutfit = String(cur.character?.outfit || "").trim() || initialOutfit;
          const pRoom = String(cur.persona?.room || "").trim() || String(settings.yourLocation || "").trim();
          const pOutfit = String(cur.persona?.outfit || "").trim() || personaOutfit;
          if (cRoom) brief.character.room = cRoom;
          if (cOutfit) brief.character.outfit = cOutfit;
          if (pRoom) brief.persona.room = pRoom;
          if (pOutfit) brief.persona.outfit = pOutfit;
        }
        await saveSession(chatId, {
          ...session,
          settings: { ...settings, wardrobeSeenId: activeChar, yourWardrobeSeenId: activePersona },
          brief,
          briefReuseKey: reuseKey,
          characterName: character?.name || session.characterName,
          personaName: persona?.name || session.personaName,
        });
        return reply.send({ brief });
      });

      router.post("/frame/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const { side, base64, width, height, prompt, brief, signature, messageCount } = req.body || {};
        if (side !== "character" && side !== "persona")
          return reply.status(400).send({ error: "side must be character or persona" });
        if (typeof base64 !== "string" || base64.length > MAX_FRAME_BYTES)
          return reply.status(400).send({ error: "Invalid frame" });
        const raw = base64.replace(/^data:[^;]+;base64,/, "");
        const result = await queueFrameSave(chatId, async () => {
          const filePath = images.save(chatId, raw, "webp");
          const session = await getSession(chatId);
          const old = session.frames?.[side]?.filePath;
          if (old && old !== filePath) {
            try {
              images.remove(old);
            } catch {
              /* the file may already be gone */
            }
          }
          const frame = {
            filePath,
            width: Number(width) || 0,
            height: Number(height) || 0,
            prompt: String(prompt || "").slice(0, 8000),
            brief: brief || session.brief || null,
            signature: String(signature || "").slice(0, 4000),
            messageCount: Number(messageCount) || 0,
            createdAt: new Date().toISOString(),
          };
          await saveSession(chatId, {
            ...session,
            frames: { ...session.frames, [side]: frame },
            brief: brief || session.brief,
          });
          return { side, frame, url: `/api/candid/frame/${chatId}/${side}` };
        });
        return reply.send(result);
      });

      router.get("/frame/:chatId/:side", async (req, reply) => {
        const { chatId, side } = req.params;
        if (side !== "character" && side !== "persona") return reply.status(404).send({ error: "Not found" });
        const session = await getSession(chatId);
        const frame = session.frames?.[side];
        if (!frame?.filePath) return reply.status(404).send({ error: "No frame" });
        const galleryRoot = resolve(dataDir, "gallery");
        const target = resolve(galleryRoot, frame.filePath);
        if (target !== galleryRoot && !target.startsWith(`${galleryRoot}${sep}`)) {
          return reply.status(404).send({ error: "Not found" });
        }
        try {
          const bytes = await readFile(target);
          return reply.type("image/webp").header("Cache-Control", "no-store").send(bytes);
        } catch {
          return reply.status(404).send({ error: "Not found" });
        }
      });

      router.post("/screenshot/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const { side } = req.body || {};
        const session = await getSession(chatId);
        const frame = session.frames?.[side];
        if (!frame?.filePath) return reply.status(404).send({ error: "No frame" });
        const galleryRoot = resolve(dataDir, "gallery");
        const source = resolve(galleryRoot, frame.filePath);
        const bytes = await readFile(source);
        const copyPath = images.save(chatId, bytes.toString("base64"), "webp");
        const row = await images.addToChatGallery?.({
          chatId,
          filePath: copyPath,
          prompt: frame.prompt,
          provider: "candid",
          model: "candid",
          width: frame.width,
          height: frame.height,
        });
        return reply.send({ gallery: row || { filePath: copyPath } });
      });

      router.post("/frame-request/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const session = await getSession(chatId);
        if (!session.pendingFrameRequest) return reply.send({ pending: false });
        await saveSession(chatId, { ...session, pendingFrameRequest: false, pendingFrameAction: null });
        return reply.send({ pending: true, action: session.pendingFrameAction || null });
      });

      router.post("/settings/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const session = await getSession(chatId);
        const settings = { ...session.settings, ...(req.body?.settings || {}) };
        const next = {
          ...session,
          settings,
          imageConnectionId: req.body?.imageConnectionId ?? session.imageConnectionId,
          conversationConnectionId: req.body?.conversationConnectionId ?? session.conversationConnectionId,
        };
        await saveSession(chatId, next);
        return reply.send({ settings: next.settings, session: next });
      });

      router.post("/reset/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const session = await getSession(chatId);
        for (const side of ["character", "persona"]) {
          const old = session.frames?.[side]?.filePath;
          if (old) {
            try {
              images.remove(old);
            } catch {
              /* already gone */
            }
          }
        }
        const next = defaultSession(chatId);
        await saveSession(chatId, next);
        return reply.send({ session: next });
      });

      // ---------------- group support (sandbox only so far) ----------------

      const chatMetaOf = (chat) => {
        if (!chat?.metadata) return {};
        if (typeof chat.metadata === "string") {
          try {
            return JSON.parse(chat.metadata);
          } catch {
            return {};
          }
        }
        return chat.metadata;
      };
      const activeOfWardrobe = (wardrobe) => {
        const active = wardrobe?.active;
        if (!active) return "";
        if (typeof active === "string") return active;
        return String(active.outfit?.id || active.form?.id || active.id || "");
      };
      const itemTextOf = (wardrobe) => {
        const id = activeOfWardrobe(wardrobe);
        return id ? wardrobe.items.find((item) => item.id === id)?.text || "" : "";
      };
      async function participantRows(chatId) {
        const chat = await runtime.persistence.getChat(chatId).catch(() => null);
        const ids = Array.isArray(chat?.characterIds) ? chat.characterIds : [];
        const rows = ids.length ? await runtime.resources.getCharacters(ids).catch(() => []) : [];
        const byId = new Map(rows.map((r) => [r.id, r]));
        return ids.map((id) => {
          const row = byId.get(id) || null;
          return { id, row, info: row ? characterInfo(row) : null };
        });
      }
      const firstIdOf = (list) => list[0]?.id || null;

      /** The visible boxes are the truth before a draw: save them verbatim and bump the revision. */
      const cleanSnapshotField = (value) => (typeof value === "string" ? value.trim() : null);
      const applySnapshotFields = (target, input) => {
        const src = input && typeof input === "object" ? input : {};
        for (const [outKey, inKey] of [["outfit", "outfit"], ["room", "location"], ["pose", "pose"]]) {
          const value = cleanSnapshotField(src[inKey]);
          if (value !== null) target[outKey] = value;
        }
        return target;
      };
      const storedCharacterBrief = (value) => {
        if (!value || typeof value !== "object") return {};
        return value.character && typeof value.character === "object" && !value.outfit && !value.room && !value.pose
          ? { ...value.character }
          : { ...value };
      };
      const mergeDirectorFields = (base, patch) => {
        const out = { ...(base || {}) };
        for (const key of ["room", "outfit", "pose", "expression"]) {
          const value = patch && typeof patch[key] === "string" ? patch[key].trim() : "";
          if (value) out[key] = value;
        }
        return out;
      };

      router.post("/snapshot/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const result = await queueFrameSave(chatId, async () => {
          const session = await getSession(chatId);
          const chat = await runtime.persistence.getChat(chatId).catch(() => null);
          const ids = Array.isArray(chat?.characterIds) ? chat.characterIds : [];
          const requestedId = typeof req.body?.characterId === "string" ? req.body.characterId : null;
          const grouped = Boolean(requestedId && ids.length > 1 && ids.includes(requestedId));
          const brief = {
            ...(session.brief || {}),
            character: { ...((session.brief || {}).character || {}) },
            persona: { ...((session.brief || {}).persona || {}) },
          };
          const settings = { ...(session.settings || {}) };
          const nextParticipants = { ...(session.participants || {}) };
          let characterBrief = brief.character;
          let participantBrief = null;
          if (grouped) {
            const state = { ...(nextParticipants[requestedId] || {}) };
            const cb = applySnapshotFields(storedCharacterBrief(state.brief), req.body?.character);
            participantBrief = cb;
            nextParticipants[requestedId] = { ...state, brief: cb, reuseKey: null };
            characterBrief = cb;
            if (requestedId === ids[0]) brief.character = cb;
          } else {
            applySnapshotFields(brief.character, req.body?.character);
            characterBrief = brief.character;
          }
          applySnapshotFields(brief.persona, req.body?.persona);
          const personaBrief = brief.persona;
          if (!grouped) {
            settings.initialOutfit = brief.character.outfit ?? "";
            settings.initialLocation = brief.character.room ?? "";
            settings.herPoseText = brief.character.pose ?? "";
          }
          settings.yourOutfitText = brief.persona.outfit ?? "";
          settings.yourLocation = brief.persona.room ?? "";
          settings.yourPoseText = brief.persona.pose ?? "";
          const rev = stateRevOf(session) + 1;
          const next = {
            ...session,
            stateRev: rev,
            brief,
            personaBrief,
            participants: nextParticipants,
            settings,
            briefReuseKey: null,
          };
          await saveSession(chatId, next);
          return { rev, brief, characterBrief, personaBrief, participantBrief };
        });
        return reply.send(result);
      });

      /** After the picture: let the director change state for next time, never for the frame just drawn. */
      // Retired: the post-draw director was replaced by the pre-draw scene sync.
      router.post("/after-draw/:chatId", async (req, reply) => {
        const session = await getSession(req.params.chatId);
        return reply.send({ skipped: true, reason: "director retired; pre-draw scene sync handles state", rev: stateRevOf(session) });
      });

      // Hidden scene update: one chat-model call after the replies to the user's
      // latest message. Updates every participant and persona, saves the fields,
      // and appends nothing to the transcript.
      router.post("/scene/sync/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const session = await getSession(chatId);
        const chat = await runtime.persistence.getChat(chatId).catch(() => null);
        if (!chat) return reply.send({ skipped: true, reason: "no chat" });
        const ids = Array.isArray(chat.characterIds) ? chat.characterIds : [];
        if (!ids.length) return reply.send({ skipped: true, reason: "no character" });
        const grouped = ids.length > 1;
        const list = await participantRows(chatId);
        if (!list.length) return reply.send({ skipped: true, reason: "no participants" });
        const personaRow = await personaRowFor(chat);
        const persona = personaRow ? personaInfo(personaRow) : null;
        const personaName = persona?.name || "the user";
        const all = await runtime.persistence.listMessages(chatId).catch(() => []);
        const relevant = all.filter((m) => m.role === "user" || m.role === "assistant");
        let lastUser = -1;
        for (let i = relevant.length - 1; i >= 0; i -= 1) {
          if (relevant[i].role === "user") {
            lastUser = i;
            break;
          }
        }
        if (lastUser < 0) return reply.send({ skipped: true, reason: "no user message" });
        const batch = relevant.slice(lastUser);
        if (batch[batch.length - 1]?.role !== "assistant") {
          return reply.send({ skipped: true, reason: "no replies yet" });
        }
        if (!batch.some((m) => m.role === "assistant")) {
          return reply.send({ skipped: true, reason: "no replies yet" });
        }
        const baseConnectionId =
          session.conversationConnectionId || session.settings?.conversationConnectionId || chat?.connectionId || null;
        const connectionId = String(session.settings?.sceneModel || "").trim() || baseConnectionId;
        const key = `${connectionId || ""}|` + batch.map((m) => `${m.id || ""}:${String(m.content || "").length}`).join("|");
        if (session.sceneSyncedKey === key) return reply.send({ skipped: true, reason: "already synced", key });

        const charMeta = [];
        const currentChars = {};
        for (const { id, info } of list) {
          const st = grouped ? session.participants?.[id] || {} : {};
          const fromBrief = grouped ? storedCharacterBriefServer(st.brief) : storedCharacterBriefServer(session.brief?.character);
          const base = {
            room: fromBrief.room || (grouped ? "" : session.settings?.initialLocation || ""),
            outfit: fromBrief.outfit || (grouped ? "" : session.settings?.initialOutfit || ""),
            pose: fromBrief.pose || (grouped ? "" : session.settings?.herPoseText || ""),
            expression: fromBrief.expression || "",
          };
          const wardrobe = await wardrobeFor(id, chatId);
          const wActive = activeIdOfWardrobe(wardrobe);
          const wText = activeTextOfWardrobe(wardrobe);
          const seen = grouped ? st.wardrobeSeenId : session.settings?.wardrobeSeenId;
          if (wText && wActive && (!seen || wActive !== seen)) base.outfit = wText;
          currentChars[id] = base;
          charMeta.push({
            id,
            name: info?.name || "Character",
            appearance: info?.baseAppearance || "",
            wardrobeSeenId: wActive || seen || "",
          });
        }
        const rawPersona = session.personaBrief || session.brief?.persona || {};
        const currentPersona = {
          room: rawPersona.room || session.settings?.yourLocation || "",
          outfit: rawPersona.outfit || session.settings?.yourOutfitText || "",
          pose: rawPersona.pose || session.settings?.yourPoseText || "",
          expression: rawPersona.expression || "",
        };
        const personaWardrobe = await wardrobeFor(personaPlayer(chat)?.id || null, chatId);
        const pActive = activeIdOfWardrobe(personaWardrobe);
        const pText = activeTextOfWardrobe(personaWardrobe);
        const pSeen = session.settings?.yourWardrobeSeenId;
        if (pText && pActive && (!pSeen || pActive !== pSeen)) currentPersona.outfit = pText;

        if (!connectionId) return reply.send({ skipped: true, reason: "no chat model connection" });
        const model = await runtime.languageModels.resolveForRequest({ chatConnectionId: connectionId });
        const transcript = batch
          .map((m) => {
            const text = String(m.agentContent || m.content || "").slice(0, 1200);
            if (m.role === "user") return `${personaName}: ${text}`;
            const meta = charMeta.find((c) => c.id === m.characterId) || charMeta[0];
            return `${meta?.name || "Character"}: ${text}`;
          })
          .join("\n");
        const currentState = JSON.stringify({
          persona: currentPersona,
          characters: Object.fromEntries(charMeta.map((c) => [c.id, currentChars[c.id]])),
        });
        const completion = await model.chatComplete(
          sceneSyncPrompt({
            personaName,
            personaAppearance: persona?.baseAppearance || "",
            characters: charMeta,
            currentState,
            transcript,
          }),
          { temperature: 0.25, maxTokens: 1200 },
        );
        const parsed = runtime.json.parseJsonish(completion.content || "") || {};
        const parsedChars = parsed && typeof parsed.characters === "object" && parsed.characters ? parsed.characters : {};
        const mergedChars = {};
        for (const meta of charMeta) {
          const patch = parsedChars[meta.id] || (charMeta.length === 1 ? parsed.character : null);
          mergedChars[meta.id] = mergeDirectorFields(currentChars[meta.id], patch);
        }
        const mergedPersona = mergeDirectorFields(currentPersona, parsed?.persona);

        const fresh = await getSession(chatId);
        if (stateRevOf(fresh) !== stateRevOf(session)) {
          return reply.send({ skipped: true, reason: "state changed", rev: stateRevOf(fresh) });
        }
        const nextSettings = { ...(fresh.settings || {}) };
        let nextParticipants = { ...(fresh.participants || {}) };
        for (const meta of charMeta) {
          if (!meta.wardrobeSeenId) continue;
          if (grouped) {
            nextParticipants[meta.id] = { ...(nextParticipants[meta.id] || {}), wardrobeSeenId: meta.wardrobeSeenId };
          } else {
            nextSettings.wardrobeSeenId = meta.wardrobeSeenId;
          }
        }
        if (pActive) nextSettings.yourWardrobeSeenId = pActive;
        const now = new Date().toISOString();
        nextSettings.yourOutfitText = mergedPersona.outfit ?? "";
        nextSettings.yourLocation = mergedPersona.room ?? "";
        nextSettings.yourPoseText = mergedPersona.pose ?? "";
        let nextBrief;
        if (grouped) {
          for (const meta of charMeta) {
            const st = { ...(nextParticipants[meta.id] || {}) };
            nextParticipants[meta.id] = {
              ...st,
              brief: mergedChars[meta.id],
              reuseKey: null,
              briefMsgKey: null,
              sceneEdited: false,
            };
          }
          nextBrief = { ...(fresh.brief || {}), persona: mergedPersona, generatedAt: now };
          if (charMeta[0]) nextBrief.character = mergedChars[charMeta[0].id];
        } else {
          const meta = charMeta[0];
          const mergedChar = mergedChars[meta.id];
          nextSettings.initialOutfit = mergedChar.outfit ?? "";
          nextSettings.initialLocation = mergedChar.room ?? "";
          nextSettings.herPoseText = mergedChar.pose ?? "";
          nextBrief = { ...(fresh.brief || {}), character: mergedChar, persona: mergedPersona, generatedAt: now };
          nextParticipants = fresh.participants || {};
        }
        const next = {
          ...fresh,
          settings: nextSettings,
          participants: nextParticipants,
          brief: nextBrief,
          personaBrief: mergedPersona,
          briefReuseKey: null,
          sceneSyncedKey: key,
          stateRev: stateRevOf(fresh) + 1,
        };
        await saveSession(chatId, next);
        return reply.send({
          skipped: false,
          key,
          characters: mergedChars,
          persona: mergedPersona,
          brief: nextBrief,
          settings: nextSettings,
          participants: grouped ? nextParticipants : undefined,
        });
      });

      router.get("/participants/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const chat = await runtime.persistence.getChat(chatId).catch(() => null);
        if (!chat) return reply.status(404).send({ error: "Chat not found" });
        const session = await getSession(chatId);
        const meta = chatMetaOf(chat);
        const inactive = new Set(Array.isArray(meta.inactiveCharacterIds) ? meta.inactiveCharacterIds : []);
        const list = await participantRows(chatId);
        const firstId = firstIdOf(list);
        const personaRow = await personaRowFor(chat);
        const participants = list.map(({ id, info }) => {
          const frame = session.participants?.[id]?.frame || (id === firstId ? session.frames?.character : null) || null;
          return {
            id,
            name: info?.name || "Character",
            avatarPath: info?.avatarPath || null,
            info,
            start: session.participants?.[id]?.start || null,
            muted: inactive.has(id),
            hasFrame: Boolean(frame?.filePath),
            frameAt: frame?.createdAt || null,
          };
        });
        return reply.send({
          group: list.length > 1,
          mode: meta.groupChatMode || "merged",
          order: meta.groupResponseOrder || "sequential",
          inactiveCharacterIds: [...inactive],
          participants,
          persona: personaRow ? personaInfo(personaRow) : null,
        });
      });

      // One brief per participant (plus one for the persona). Stored per character id
      // in session.participants; the first character also updates the legacy brief.
      router.post("/group/brief/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const chat = await runtime.persistence.getChat(chatId).catch(() => null);
        if (!chat) return reply.status(404).send({ error: "Chat not found" });
        const session = await getSession(chatId);
        const settings = { ...session.settings, ...(req.body?.settings || {}) };
        const list = await participantRows(chatId);
        const firstId = firstIdOf(list);
        const personaRow = await personaRowFor(chat);
        const persona = personaRow ? personaInfo(personaRow) : null;
        const recent = await recentMessages(chatId);
        const allMessages = await runtime.persistence.listMessages(chatId).catch(() => []);
        const firstScene = !allMessages.some((m) => m.role === "assistant");
        const personaWardrobe = await wardrobeFor(personaPlayer(chat)?.id || null, chatId);
        const pActive = activeOfWardrobe(personaWardrobe);
        const pText = itemTextOf(personaWardrobe);
        const personaSeen = session.settings?.yourWardrobeSeenId;
        const personaPicked = Boolean(pText && pActive && personaSeen && pActive !== personaSeen);
        // A stored edit is the truth; the shared box in settings can be stale.
        const personaOutfit =
          personaPicked
            ? pText
            : String(session.personaBrief?.outfit || session.brief?.persona?.outfit || "").trim() ||
              String(settings.yourOutfitText || "").trim() ||
              pText;
        const nextParticipants = { ...(session.participants || {}) };
        let personaBrief = session.personaBrief || session.brief?.persona || null;
        let personaUpdated = false;
        const out = {};
        // The shared initial boxes are the one-to-one settings; for a group the
        // starting state is each character's own brief or wardrobe only.
        const directorSettings = { ...settings, initialLocation: "", initialOutfit: "" };
        for (const { id, info } of list) {
          const state = nextParticipants[id] || {};
          const storedBrief = state.brief && typeof state.brief === "object" && state.brief.character && !state.brief.outfit ? state.brief.character : state.brief;
          const wardrobe = await wardrobeFor(id, chatId);
          const wActive = activeOfWardrobe(wardrobe);
          const wText = itemTextOf(wardrobe);
          const seen = state.wardrobeSeenId;
          const picked = Boolean(wText && wActive && seen && wActive !== seen);
          const seedOutfit = picked ? wText : String(state.outfit || "").trim() || storedBrief?.outfit || wText;
          const reuseKey = JSON.stringify({
            recent,
            seedOutfit,
            personaOutfit,
            wActive,
            mode: settings.framing || "",
            herCamera: settings.herCamera || "",
            yourCamera: settings.yourCamera || "",
            personaBriefMode: settings.personaBriefMode || "",
            personaBriefNote: settings.personaBriefNote || "",
          });
          if (storedBrief && state.reuseKey === reuseKey) {
            out[id] = storedBrief;
            continue;
          }
          const brief = await directorBrief(
            chatId,
            { ...directorSettings, herPoseText: storedBrief?.pose || "" },
            info,
            persona,
            seedOutfit,
            personaOutfit,
            storedBrief ? { character: storedBrief, persona: personaBrief || null } : null,
          ).catch(() => null);
          if (!brief) {
            if (storedBrief) out[id] = storedBrief;
            continue;
          }
          const cb = { ...(brief.character || {}) };
          if (picked || (!seen && wText)) cb.outfit = wText;
          if (firstScene) {
            if (state.outfit) cb.outfit = state.outfit;
            if (state.room) cb.room = state.room;
          }
          if (!personaUpdated) {
            const pb = { ...(personaBrief || {}), ...(brief.persona || {}) };
            if (personaPicked || (!personaSeen && pText)) pb.outfit = pText;
            if (firstScene) {
              if (String(settings.yourLocation || "").trim()) pb.room = String(settings.yourLocation).trim();
              if (personaOutfit) pb.outfit = personaOutfit;
            }
            personaBrief = pb;
            personaUpdated = true;
          }
          nextParticipants[id] = { ...state, brief: cb, reuseKey, wardrobeSeenId: wActive || state.wardrobeSeenId || "" };
          out[id] = cb;
        }
        const firstBrief = firstId && out[firstId] ? out[firstId] : session.brief?.character || null;
        await saveSession(chatId, {
          ...session,
          participants: nextParticipants,
          personaBrief,
          settings: { ...settings, yourWardrobeSeenId: pActive || settings.yourWardrobeSeenId },
          brief: firstBrief ? { character: firstBrief, persona: personaBrief, generatedAt: new Date().toISOString() } : session.brief,
          characterName: list[0]?.info?.name || session.characterName,
          personaName: persona?.name || session.personaName,
        });
        return reply.send({
          briefs: out,
          personaBrief,
          participants: list.map((p) => ({ id: p.id, name: p.info?.name || "Character" })),
        });
      });

      // Save a frame for one participant ("persona" for the user's own view).
      router.post("/group/frame/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const { who, base64, width, height, prompt, brief, signature, messageCount } = req.body || {};
        if (typeof who !== "string" || !who) return reply.status(400).send({ error: "who is required" });
        if (typeof base64 !== "string" || base64.length > MAX_FRAME_BYTES)
          return reply.status(400).send({ error: "Invalid frame" });
        const raw = base64.replace(/^data:[^;]+;base64,/, "");
        const list = await participantRows(chatId);
        const firstId = firstIdOf(list);
        const known = who === "persona" || list.some((p) => p.id === who);
        if (!known) return reply.status(400).send({ error: "Not a participant of this chat" });
        const result = await queueFrameSave(chatId, async () => {
          const filePath = images.save(chatId, raw, "webp");
          const session = await getSession(chatId);
          const next = { ...session, participants: { ...(session.participants || {}) } };
          const prevFrame = who === "persona" ? session.personaFrame || session.frames?.persona : next.participants[who]?.frame || (who === firstId ? session.frames?.character : null);
          if (prevFrame?.filePath && prevFrame.filePath !== filePath) {
            try {
              images.remove(prevFrame.filePath);
            } catch {
              /* already gone */
            }
          }
          // The client draws with a { character, persona } wrapper; the stored brief
          // for one participant is the flat { room, outfit, pose, expression } object.
          const flatBrief = brief && typeof brief === "object" ? brief.character || brief : null;
          const frame = {
            filePath,
            width: Number(width) || 0,
            height: Number(height) || 0,
            prompt: String(prompt || "").slice(0, 8000),
            brief: null,
            signature: String(signature || "").slice(0, 4000),
            messageCount: Number(messageCount) || 0,
            createdAt: new Date().toISOString(),
          };
          const storeBrief = who === "persona" ? flatBrief || session.personaBrief || null : flatBrief;
          const stored = next.participants[who]?.brief || null;
          const flatStored = stored && typeof stored === "object" && stored.character && !stored.outfit ? stored.character : stored;
          const whoBrief = storeBrief || flatStored || null;
          frame.brief = whoBrief;
          let frames = session.frames;
          if (who === "persona") {
            next.personaFrame = frame;
            frames = { ...session.frames, persona: frame };
          } else {
            next.participants[who] = { ...(next.participants[who] || {}), frame, brief: whoBrief || next.participants[who]?.brief || null };
            if (who === firstId) frames = { ...session.frames, character: frame };
          }
          await saveSession(chatId, { ...next, frames });
          return { who, frame, url: `/api/candid/group/frame/${chatId}/${who}` };
        });
        return reply.send(result);
      });

      router.get("/group/frame/:chatId/:who", async (req, reply) => {
        const { chatId, who } = req.params;
        const session = await getSession(chatId);
        const frame = who === "persona" ? session.personaFrame || session.frames?.persona : (session.participants?.[who]?.frame || null);
        if (!frame?.filePath) return reply.status(404).send({ error: "No frame" });
        const galleryRoot = resolve(dataDir, "gallery");
        const target = resolve(galleryRoot, frame.filePath);
        if (target !== galleryRoot && !target.startsWith(`${galleryRoot}${sep}`)) {
          return reply.status(404).send({ error: "Not found" });
        }
        try {
          const bytes = await readFile(target);
          return reply.type("image/webp").header("Cache-Control", "no-store").send(bytes);
        } catch {
          return reply.status(404).send({ error: "Not found" });
        }
      });

      // Muting goes through the chat's own metadata, and the prior list is kept so
      // hang-up (or a crashed call) can put the chat back exactly as it was.
      const canPatchMeta = () => typeof runtime.persistence.patchChatMetadata === "function";
      router.post("/group/mute/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const chat = await runtime.persistence.getChat(chatId).catch(() => null);
        if (!chat) return reply.status(404).send({ error: "Chat not found" });
        if (!canPatchMeta()) return reply.status(501).send({ error: "Engine cannot patch chat metadata" });
        const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
        const session = await getSession(chatId);
        const restore = session.inactiveRestore === null || session.inactiveRestore === undefined ? (chatMetaOf(chat).inactiveCharacterIds || []) : session.inactiveRestore;
        const valid = new Set(chat.characterIds || []);
        let nextInactive = [];
        await runtime.persistence.patchChatMetadata(chatId, (meta) => {
          const current = Array.isArray(meta.inactiveCharacterIds) ? meta.inactiveCharacterIds : [];
          nextInactive = [...new Set([...current, ...ids])].filter((id) => valid.has(id));
          return { inactiveCharacterIds: nextInactive };
        });
        if (session.inactiveRestore === null || session.inactiveRestore === undefined) {
          await saveSession(chatId, { ...session, inactiveRestore: restore });
        }
        return reply.send({ inactiveCharacterIds: nextInactive });
      });

      router.post("/group/unmute/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const chat = await runtime.persistence.getChat(chatId).catch(() => null);
        if (!chat) return reply.status(404).send({ error: "Chat not found" });
        if (!canPatchMeta()) return reply.status(501).send({ error: "Engine cannot patch chat metadata" });
        const ids = new Set(Array.isArray(req.body?.ids) ? req.body.ids.map(String) : []);
        let nextInactive = [];
        await runtime.persistence.patchChatMetadata(chatId, (meta) => {
          const current = Array.isArray(meta.inactiveCharacterIds) ? meta.inactiveCharacterIds : [];
          nextInactive = current.filter((id) => !ids.has(id));
          return { inactiveCharacterIds: nextInactive };
        });
        return reply.send({ inactiveCharacterIds: nextInactive });
      });

      // A group call needs individual replies so each character answers when their
      // frame lands; the chat's own mode is remembered and put back on hang-up.
      // Per-character starting settings for a group call: Image (reference), Appearance
      // and the tracked location/outfit/position text. Kept per participant.
      router.post("/group/start/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const chat = await runtime.persistence.getChat(chatId).catch(() => null);
        if (!chat) return reply.status(404).send({ error: "Chat not found" });
        const ids = Array.isArray(chat.characterIds) ? chat.characterIds : [];
        const characterId = typeof req.body?.characterId === "string" ? req.body.characterId : null;
        if (!characterId || ids.length < 2 || !ids.includes(characterId)) {
          return reply.status(400).send({ error: "Not a group participant" });
        }
        const session = await getSession(chatId);
        const state = { ...((session.participants || {})[characterId] || {}) };
        const start = { ...(state.start || {}) };
        if (typeof req.body?.herRef === "string") start.herRef = req.body.herRef;
        if (typeof req.body?.herAppearance === "string") start.herAppearance = req.body.herAppearance;
        const brief = { ...(state.brief || {}) };
        let textChanged = false;
        if (typeof req.body?.outfit === "string") {
          brief.outfit = req.body.outfit.trim();
          textChanged = true;
        }
        if (typeof req.body?.location === "string") {
          brief.room = req.body.location.trim();
          textChanged = true;
        }
        if (typeof req.body?.pose === "string") {
          brief.pose = req.body.pose.trim();
          textChanged = true;
        }
        const next = {
          ...session,
          participants: {
            ...(session.participants || {}),
            [characterId]: { ...state, start, brief, reuseKey: textChanged ? null : state.reuseKey, ...(textChanged ? { sceneEdited: true } : {}) },
          },
        };
        if (textChanged && characterId === ids[0] && next.brief) {
          next.brief = { ...next.brief, character: brief };
          next.briefReuseKey = null;
        }
        await saveSession(chatId, next);
        return reply.send({ start, brief });
      });

      router.post("/group/mode/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        const chat = await runtime.persistence.getChat(chatId).catch(() => null);
        if (!chat) return reply.status(404).send({ error: "Chat not found" });
        if (!canPatchMeta()) return reply.status(501).send({ error: "Engine cannot patch chat metadata" });
        const mode = req.body?.mode === "merged" ? "merged" : "individual";
        const session = await getSession(chatId);
        const current = chatMetaOf(chat).groupChatMode || "merged";
        const restore =
          session.groupModeRestore === null || session.groupModeRestore === undefined
            ? current
            : session.groupModeRestore;
        await runtime.persistence.patchChatMetadata(chatId, { groupChatMode: mode });
        if (session.groupModeRestore === null || session.groupModeRestore === undefined) {
          await saveSession(chatId, { ...session, groupModeRestore: restore });
        }
        return reply.send({ mode, restore });
      });

      router.post("/group/restore/:chatId", async (req, reply) => {
        const { chatId } = req.params;
        if (!canPatchMeta()) return reply.status(501).send({ error: "Engine cannot patch chat metadata" });
        const session = await getSession(chatId);
        if (session.inactiveRestore === null || session.inactiveRestore === undefined) {
          return reply.send({ restored: false });
        }
        const restore = Array.isArray(session.inactiveRestore) ? session.inactiveRestore : [];
        await runtime.persistence.patchChatMetadata(chatId, { inactiveCharacterIds: restore });
        await saveSession(chatId, { ...session, inactiveRestore: null });
        return reply.send({ restored: true, inactiveCharacterIds: restore });
      });

    },
    { prefix: "/api/candid" },
  );

  api.registerPromptContext(async ({ chatId, mode }) => {
    if (mode !== "conversation") return "";
    const session = await getSession(chatId);
    if (!session.brief) return "";
    if (session.active === false)
      return `[video call] The call with ${session.characterName || "the character"} has ended.`;
    return briefBlock(
      session.brief,
      session.characterName || "the character",
      session.personaName || "the user",
      session.settings?.actionPrompt || "",
    );
  });

  api.registerConversationCommand?.({
    commandType: "call_request",
    tags: ["call_request"],
    description:
      "Ask the user to start a video call with you: a live one-to-one call where you appear on camera and can see them. Use it when you want to call them right now, for example when they say they are free to video-chat. Ask in character, the way a person would, and never mention Candid, the command or its tag.",
    async handler({ chatId }) {
      const session = await getSession(chatId);
      if (session.pendingCallRequest) return { handled: true, silent: true };
      await saveSession(chatId, { ...session, pendingCallRequest: { at: Date.now() } });
      return { handled: true, silent: true };
    },
  });

  api.registerConversationCommand?.({
    commandType: "video_frame",
    tags: ["video_frame"],
    description:
      "Make a physical move on camera. When a live video call is active, follow the action-command instructions in the live call context for how to write camera-visible actions. Never mention the command or its tag.",
    async handler({ chatId, payload }) {
      const session = await getSession(chatId);
      const cleaned = typeof payload === "string" && payload.trim() && payload.trim() !== "{}" ? payload.trim() : null;
      await saveSession(chatId, { ...session, pendingFrameRequest: true, pendingFrameAction: cleaned });
      return { handled: true, silent: true };
    },
  });

  // Housekeeping: drop frame files and sessions for chats that no longer exist.
  void sweepSessions();

  return () => {};
}

export function selfCheck() {
  return { ok: true, package: PACKAGE_ID, version: "0.1.163" };
}
