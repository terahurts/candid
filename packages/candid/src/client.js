import {
  DEFAULT_ACTION_PROMPT,
  DEFAULT_SETTINGS,
  appearanceText,
  personaLook,
  resolveOutfit,
  stripNamePrefix,
  stripTags,
} from "./shared.js";
import { characterPrompt, contentSafeNegatives, negativeForCharacter, personaPrompt, sizeForCharacter, sizeForPersona } from "./prompts.js";

const HOST = globalThis.__MARINARA_HOST__;
const CSRF = { "x-marinara-csrf": "1" };

async function api(path, init = {}) {
  const method = (init.method || "GET").toUpperCase();
  const headers = { ...(init.headers || {}) };
  if (method !== "GET" && method !== "HEAD") Object.assign(headers, CSRF);
  if (typeof init.body === "string" && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const res = await fetch(path, { credentials: "include", ...init, method, headers });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      detail = body.error || body.message || detail;
    } catch {
      /* ignore */
    }
    throw new Error(`${res.status} ${detail}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

const $ = (id, root) => root.querySelector("#" + id);
const esc = (value) => String(value || "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

const normWords = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

class CandidElement extends HTMLElement {
  static PERSONA_NEGATIVE =
    "text, watermark, logo, UI, collage, split screen, extra people, deformed hands, plastic skin, cropped head, phone UI, status bar, badge, camera frame, camera, phone, laptop, monitor, screen, tripod, hand holding camera, selfie stick";

  set view(value) {
    this._view = value;
    if (this.isConnected) this.mountLauncher();
  }

  set capabilityProps(value) {
    this._props = value || {};
    if (this.isConnected) this.mountLauncher();
  }

  connectedCallback() {
    this.style.display = "block";
    this.mountLauncher();
  }

  disconnectedCallback() {
    // The Engine remounts this surface on chat updates; the launcher belongs to
    // this element, the call overlay is a singleton on the body and stays open.
    if (this._onKeyDown) {
      document.removeEventListener("keydown", this._onKeyDown);
      this._onKeyDown = null;
    }
    if (this._onViewport) {
      if (window.visualViewport) window.visualViewport.removeEventListener("resize", this._onViewport);
      window.removeEventListener("resize", this._onViewport);
      this._onViewport = null;
    }
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
    if (this._areaObserver) {
      this._areaObserver.disconnect();
      this._areaObserver = null;
    }
    this._viewBound = false;
    if (this._launcherPlace) {
      window.removeEventListener("resize", this._launcherPlace);
      this._launcherPlace = null;
    }
    if (this._callTimer) {
      window.clearInterval(this._callTimer);
      this._callTimer = null;
    }
    this.hideCallBanner();
    this._launcher?.remove();
    this._launcher = null;
  }

  launcherStoreKey() {
    return `candid:launcher:${this._props?.chatId || "chat"}`;
  }

  readLauncherPoint() {
    try {
      const raw = window.localStorage.getItem(this.launcherStoreKey());
      if (!raw) return null;
      const value = JSON.parse(raw);
      if (!Number.isFinite(value?.x) || !Number.isFinite(value?.y)) return null;
      return { x: value.x, y: value.y };
    } catch {
      return null;
    }
  }

  saveLauncherPoint() {
    if (!this._launcher) return;
    const rect = this._launcher.getBoundingClientRect();
    try {
      window.localStorage.setItem(
        this.launcherStoreKey(),
        JSON.stringify({ x: Math.round(rect.left), y: Math.round(rect.top) }),
      );
    } catch {
      /* storage full or disabled: the button still works, it just forgets */
    }
  }

  launcherArea() {
    const area = this.closest(".mari-chat-area") || document.querySelector(".mari-chat-area");
    if (area) {
      const rect = area.getBoundingClientRect();
      if (rect.width > 80 && rect.height > 80) return rect;
    }
    return {
      left: 0,
      top: 0,
      width: window.innerWidth,
      height: window.innerHeight,
      right: window.innerWidth,
      bottom: window.innerHeight,
    };
  }

  positionLauncher(x, y) {
    if (!this._launcher) return;
    const area = this.launcherArea();
    const size = this._launcher.offsetWidth || 34;
    const margin = 8;
    const left = Math.min(Math.max(x, area.left + margin), area.right - size - margin);
    const top = Math.min(Math.max(y, area.top + margin), area.bottom - size - margin);
    const style = this._launcher.style;
    style.left = `${Math.round(left)}px`;
    style.top = `${Math.round(top)}px`;
    style.right = "auto";
    style.bottom = "auto";
  }

  placeLauncher() {
    if (!this._launcher) return;
    const stored = this.readLauncherPoint();
    if (stored) {
      this.positionLauncher(stored.x, stored.y);
      return;
    }
    // Default: the slot beside the Engine's own Chat Settings bubble, 8px in
    // from the top right corner of the chat column and 34px square like it.
    const area = this.launcherArea();
    const gap = 6;
    this.positionLauncher(area.right - 8 - 34 - gap - 34, area.top + 8);
  }

  /** Drag any element around the video pane, clamped to it, and save where it
   *  was dropped. A double click hands it back to its default place. */
  makeDraggable(el, settingKey, reset) {
    if (!el) return;
    let drag = null;
    el.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || event.target?.closest?.(".pip-handle")) return;
      const rect = el.getBoundingClientRect();
      drag = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false };
      this._draggingEl = el;
      try {
        el.setPointerCapture(event.pointerId);
      } catch {
        /* synthetic pointer: dragging still works */
      }
      el.classList.add("dragging");
      event.preventDefault();
    });
    el.addEventListener("pointermove", (event) => {
      if (!drag) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (!drag.moved) return;
      event.preventDefault();
      const video = this._overlay?.querySelector(".video");
      if (!video) return;
      const pane = video.getBoundingClientRect();
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const left = Math.min(Math.max(drag.left + dx - pane.left, 0), Math.max(0, pane.width - w));
      const top = Math.min(Math.max(drag.top + dy - pane.top, 0), Math.max(0, pane.height - h));
      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
      el.style.right = "auto";
      el.style.bottom = "auto";
      el.style.transform = "none";
    });
    const finish = () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      this._draggingEl = null;
      el.classList.remove("dragging");
      if (!moved) return;
      this.state.settings[settingKey] = {
        x: Number.parseInt(el.style.left, 10) || 0,
        y: Number.parseInt(el.style.top, 10) || 0,
      };
      void this.saveSettings();
    };
    el.addEventListener("pointerup", finish);
    el.addEventListener("pointercancel", () => {
      drag = null;
      if (this._draggingEl === el) this._draggingEl = null;
      el.classList.remove("dragging");
    });
    el.addEventListener("dblclick", () => {
      this.state.settings[settingKey] = null;
      reset();
      void this.saveSettings();
    });
  }

  positionFrame() {
    const box = $("frame-box", this._overlay);
    if (box && this._draggingEl === box) return;
    const video = this._overlay?.querySelector(".video");
    if (!box || !video) return;
    const point = this.state.settings?.framePoint;
    if (!point) {
      box.style.left = "50%";
      box.style.top = "50%";
      box.style.transform = "translate(-50%, -50%)";
      this.positionHandle();
      return;
    }
    const pane = video.getBoundingClientRect();
    const x = Math.min(Math.max(Number(point.x) || 0, 0), Math.max(0, pane.width - box.offsetWidth));
    const y = Math.min(Math.max(Number(point.y) || 0, 0), Math.max(0, pane.height - box.offsetHeight));
    box.style.left = `${Math.round(x)}px`;
    box.style.top = `${Math.round(y)}px`;
    box.style.transform = "none";
    this.positionHandle();
  }

  /** Keep the resize grip on the frame's own outside corner, wherever the frame has been dragged. */
  positionHandle() {
    const box = $("frame-box", this._overlay);
    const handle = $("frame-handle", this._overlay);
    const video = this._overlay?.querySelector(".video");
    if (!box || !handle || !video) return;
    const pane = video.getBoundingClientRect();
    const rect = box.getBoundingClientRect();
    const size = handle.offsetWidth || 24;
    const x = Math.min(Math.max(rect.right - pane.left - size * 0.25, 0), Math.max(0, pane.width - size));
    const y = Math.min(Math.max(rect.bottom - pane.top - size * 0.25, 0), Math.max(0, pane.height - size));
    handle.style.left = `${Math.round(x)}px`;
    handle.style.top = `${Math.round(y)}px`;
  }

  positionPip() {
    const pip = this._overlay?.querySelector(".pip");
    if (pip && this._draggingEl === pip) return;
    const video = this._overlay?.querySelector(".video");
    if (!pip || !video) return;
    const point = this.state.settings?.pipPoint;
    if (!point) {
      pip.style.left = "";
      pip.style.top = "";
      pip.style.right = "";
      pip.style.bottom = "";
      return;
    }
    const pane = video.getBoundingClientRect();
    const x = Math.min(Math.max(Number(point.x) || 0, 0), Math.max(0, pane.width - pip.offsetWidth));
    const y = Math.min(Math.max(Number(point.y) || 0, 0), Math.max(0, pane.height - pip.offsetHeight));
    pip.style.left = `${Math.round(x)}px`;
    pip.style.top = `${Math.round(y)}px`;
    pip.style.right = "auto";
    pip.style.bottom = "auto";
    this.positionGroupStrip();
  }

  positionGroupStrip() {
    const strip = $("group-strip", this._overlay);
    const video = this._overlay?.querySelector(".video");
    if (!strip || !video) return;
    if (this._draggingEl === strip) return;
    const point = this.state.settings?.groupStripPoint;
    if (!point || !strip.classList.contains("show")) {
      if (!point) {
        strip.style.left = "";
        strip.style.top = "";
        strip.style.right = "";
        strip.style.bottom = "";
      }
      return;
    }
    const pane = video.getBoundingClientRect();
    const x = Math.min(Math.max(Number(point.x) || 0, 0), Math.max(0, pane.width - strip.offsetWidth));
    const y = Math.min(Math.max(Number(point.y) || 0, 0), Math.max(0, pane.height - strip.offsetHeight));
    strip.style.left = `${Math.round(x)}px`;
    strip.style.top = `${Math.round(y)}px`;
    strip.style.right = "auto";
    strip.style.bottom = "auto";
  }

  /** Drag the row of other participants anywhere in the video area; a click on a tile still focuses it. */
  makeGroupStripDraggable(el) {
    if (!el) return;
    let drag = null;
    el.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const rect = el.getBoundingClientRect();
      drag = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false, id: event.pointerId };
    });
    el.addEventListener("pointermove", (event) => {
      if (!drag) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) {
        drag.moved = true;
        this._draggingEl = el;
        el.classList.add("dragging");
        try {
          el.setPointerCapture(drag.id);
        } catch {
          /* synthetic pointer */
        }
      }
      if (!drag.moved) return;
      event.preventDefault();
      const video = this._overlay?.querySelector(".video");
      if (!video) return;
      const pane = video.getBoundingClientRect();
      const left = Math.min(Math.max(drag.left + dx - pane.left, 0), Math.max(0, pane.width - el.offsetWidth));
      const top = Math.min(Math.max(drag.top + dy - pane.top, 0), Math.max(0, pane.height - el.offsetHeight));
      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
      el.style.right = "auto";
      el.style.bottom = "auto";
    });
    const end = () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      this._draggingEl = null;
      el.classList.remove("dragging");
      if (!moved) return;
      this._stripDragged = true;
      setTimeout(() => {
        this._stripDragged = false;
      }, 50);
      this.state.settings.groupStripPoint = {
        x: Number.parseInt(el.style.left, 10) || 0,
        y: Number.parseInt(el.style.top, 10) || 0,
      };
      void this.saveSettings();
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  }

  renderTriggerMenu() {
    if (!this._overlay) return;
    const button = $("trigger-char", this._overlay);
    const menu = $("trigger-menu", this._overlay);
    if (!button || !menu) return;
    if (!this.isGroup()) {
      button.style.display = "none";
      menu.classList.remove("show");
      menu.innerHTML = "";
      return;
    }
    button.style.display = "";
    button.disabled = Boolean(this._joining);
    menu.innerHTML = "";
    const title = document.createElement("div");
    title.className = "trigger-title";
    title.textContent = "Ask who to reply";
    menu.appendChild(title);
    for (const p of this.state.group.participants) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = p.name + (p.muted ? " (muted)" : "");
      b.disabled = Boolean(p.muted) || Boolean(this._joining) || this.state.streaming;
      b.addEventListener("click", () => {
        menu.classList.remove("show");
        void this.triggerCharacter(p.id);
      });
      menu.appendChild(b);
    }
  }

  /** ME's own peek-prompt route: the saved request for a reply, or the current context. */
  async peekPrompt(messageId = null, current = false) {
    const panel = $("peek", this._overlay);
    const body = $("peek-body", this._overlay);
    const meta = $("peek-meta", this._overlay);
    panel.classList.add("show");
    body.textContent = "Reading the prompt...";
    meta.textContent = "";
    this._peekPlain = "";
    // The saved request carries what the reply really saw; the live build is the fallback.
    const targetId = messageId || (current ? null : this.lastAssistantId());
    try {
      const ask = (body) =>
        fetch(`/api/chats/${encodeURIComponent(this.state.chatId)}/peek-prompt`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-marinara-csrf": "1" },
          credentials: "include",
          body: JSON.stringify(body),
        });
      let res = await ask(targetId ? { messageId: targetId } : { current: true });
      let data = await res.json().catch(() => ({}));
      // A turn with no saved request is not an error: build the context instead, and say so.
      if (!res.ok && targetId) {
        res = await ask({ current: true });
        data = await res.json().catch(() => ({}));
        this._peekFallback = true;
      } else {
        this._peekFallback = false;
      }
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const messages = data?.messages || [];
      const info = data?.generationInfo || {};
      this._peekSections = this.buildPeekSections(messages);
      const total = this._peekSections.reduce((sum, section) => sum + section.tokens, 0);
      const bits = [
        [info.provider, info.model].filter(Boolean).join(" / "),
        `${this._peekSections.length} sections`,
        info.tokensPrompt ? `${Number(info.tokensPrompt).toLocaleString()} prompt tokens` : `~${total.toLocaleString()} tokens`,
      ];
      if (Number.isFinite(Number(info.temperature))) bits.push(`temp ${info.temperature}`);
      if (Number.isFinite(Number(info.maxTokens))) bits.push(`max ${info.maxTokens}`);
      if (info.showThoughts === true) bits.push("thinking on");
      if (info.reasoningEffort) bits.push(`reasoning ${info.reasoningEffort}`);
      if (info.verbosity) bits.push(`verbosity ${info.verbosity}`);
      meta.textContent = bits.filter(Boolean).join(" \u00b7 ");
      body.textContent = "";
      this._peekPlain = messages.map((m) => String(m.content ?? "")).join("\n\n");
      if (!this._peekSections.length) {
        body.textContent = "The Engine returned no prompt messages.";
        return;
      }
      const note = document.createElement("div");
      note.className = "peek-note";
      note.textContent = targetId && !this._peekFallback
        ? data?.source === "cached" || data?.exact === true
          ? "The request as it was sent for this reply. Saved before any summary or hiding that ran after it, so it can still hold messages left out now."
          : "No saved model request was available for this reply, so this is a live best-effort preview assembled without sending."
        : "The current context, built now from the chat as it is, without sending. Best effort: parts added only while a reply is written can be missing.";
      body.appendChild(note);
      const decisions = data?.decisions;
      if (decisions && Array.isArray(decisions.dropped) && decisions.dropped.length) {
        const warn = document.createElement("div");
        warn.className = "peek-note";
        warn.textContent = `Decision questions over the per-turn limit (counted as no): ${decisions.dropped.length}.`;
        body.appendChild(warn);
      }
      this._peekSections.forEach((section, index) => body.appendChild(this.peekSectionRow(section, index === 0)));
    } catch (error) {
      body.textContent = "Could not read the prompt: " + error.message;
    }
  }

  lastAssistantId() {
    const list = this.state.messages || [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i]?.role === "assistant" && list[i]?.id) return list[i].id;
    }
    return null;
  }

  /** Split assembled messages into labelled sections, the shape ME's Peek prompt uses. */
  buildPeekSections(messages) {
    const sections = [];
    const history = [];
    const push = (label, role, content) => {
      const text = String(content || "");
      if (!text.trim()) return;
      sections.push({ label, role, content: text, tokens: Math.ceil(text.length / 4) });
    };
    const flushHistory = () => {
      if (!history.length) return;
      const content = history.join("\n\n");
      sections.push({ label: "Chat history", role: "history", content, tokens: Math.ceil(content.length / 4) });
      history.length = 0;
    };
    for (const message of messages) {
      const content = String(message.content ?? "");
      const role = message.role || "system";
      if (role === "user" || role === "assistant") {
        const speaker = role === "user" ? this.state.context?.persona?.name || "You" : this.state.context?.character?.name || "Character";
        history.push(`${speaker}: ${content}`);
        continue;
      }
      flushHistory();
      const tagPattern = /<([A-Za-z_][A-Za-z0-9_]*)>([\s\S]*?)<\/\1>/g;
      let last = 0;
      let match;
      let found = false;
      while ((match = tagPattern.exec(content))) {
        found = true;
        const before = content.slice(last, match.index).trim();
        if (before) push(this.peekLabel(role), role, before);
        const inner = match[2] ?? "";
        push(this.peekLabel(match[1]), match[1], inner);
        last = tagPattern.lastIndex;
      }
      const rest = content.slice(last).trim();
      if (!found) push(this.peekLabel(role), role, content);
      else if (rest) push(this.peekLabel(role), role, rest);
    }
    flushHistory();
    return sections;
  }

  peekLabel(tag) {
    const raw = String(tag || "");
    const name = raw.toLowerCase();
    const names = {
      instructions: "Instructions",
      system_prompt: "System prompt",
      important_memories: "Important memories",
      memories: "Memories",
      persona: "Persona",
      characters: "Characters",
      character_info: "Character info",
      lore: "Lore",
      context: "Context",
      commands: "Commands",
      chat_history: "Chat history",
      last_message: "Last message",
      extension_preset: "Extension preset",
      system: "System",
      user: "User",
      assistant: "Assistant",
    };
    if (names[name]) return names[name];
    // A character's own block is wrapped in its name, which ME shows as written.
    return raw || "Section";
  }

  peekSectionRow(section, open) {
    const wrap = document.createElement("div");
    wrap.className = "peek-sec" + (open ? " open" : "");
    const head = document.createElement("button");
    head.type = "button";
    head.className = "peek-sec-head";
    const chev = document.createElement("span");
    chev.className = "chev";
    chev.textContent = "\u25b8";
    const label = document.createElement("span");
    label.textContent = section.label;
    const tag = document.createElement("span");
    tag.className = "tag";
    const role = String(section.role || "").toLowerCase();
    // Only name the wrapper when it says something the label does not.
    const labelWords = String(section.label || "").toLowerCase();
    tag.textContent = role && !labelWords.includes(role) && !role.includes(labelWords) ? role : "";
    const tokens = document.createElement("span");
    tokens.className = "tokens";
    tokens.textContent = `~${section.tokens.toLocaleString()} tokens`;
    head.append(chev, label, tag, tokens);
    const text = document.createElement("pre");
    text.className = "peek-sec-body";
    text.textContent = section.content;
    head.addEventListener("click", () => {
      wrap.classList.toggle("open");
      chev.textContent = wrap.classList.contains("open") ? "\u25be" : "\u25b8";
    });
    chev.textContent = open ? "\u25be" : "\u25b8";
    wrap.append(head, text);
    return wrap;
  }

  async copyPeek() {
    const text = this._peekPlain || "";
    try {
      await navigator.clipboard.writeText(text);
      this.setStatus("Prompt copied.");
      return;
    } catch {
      /* clipboard refused; fall back to a selection copy */
    }
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.top = "-1000px";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      this.setStatus(copied ? "Prompt copied." : "Could not copy the prompt.");
    } catch {
      this.setStatus("Could not copy the prompt.");
    }
  }

  closePeek() {
    $("peek", this._overlay)?.classList.remove("show");
  }

  /** The chat pane keeps whatever width the user dragged it to, per chat. */
  applyChatWidth() {
    const chat = this._overlay?.querySelector(".chat");
    const main = this._overlay?.querySelector(".main");
    if (!chat || !main) return;
    const width = Number(this.state.settings?.chatWidth);
    if (!width || window.innerWidth <= 820) {
      chat.style.flex = "";
      chat.style.width = "";
      return;
    }
    const max = Math.max(280, main.getBoundingClientRect().width - 320);
    const clamped = Math.max(280, Math.min(width, max));
    chat.style.flex = `0 0 ${Math.round(clamped)}px`;
    chat.style.width = `${Math.round(clamped)}px`;
  }

  startChatResize(event) {
    event.preventDefault();
    const chat = this._overlay?.querySelector(".chat");
    const main = this._overlay?.querySelector(".main");
    const split = $("split", this._overlay);
    if (!chat || !main) return;
    const mainRect = main.getBoundingClientRect();
    const leftSide = this.state.settings.chatSide === "left";
    split.classList.add("dragging");
    this._resizingChat = true;
    const widthFor = (clientX) => {
      const raw = leftSide ? clientX - mainRect.left : mainRect.right - clientX;
      return Math.round(Math.max(280, Math.min(raw, mainRect.width - 320)));
    };
    const move = (moveEvent) => {
      const width = widthFor(moveEvent.clientX);
      chat.style.flex = `0 0 ${width}px`;
      chat.style.width = `${width}px`;
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      split.classList.remove("dragging");
      this._resizingChat = false;
      const width = Number.parseInt(chat.style.width, 10);
      this.state.settings.chatWidth = Number.isFinite(width) ? width : null;
      void this.saveSettings();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  /** Puts the chat pane on the chosen side; the phone layout stays stacked. */
  applyChatSide() {
    if (!this._overlay) return;
    const side = $("chat-side", this._overlay)?.value || this.state?.settings?.chatSide || "right";
    this._overlay.dataset.chatSide = side === "left" ? "left" : "right";
  }

  /** A live call gets the white play icon; anything else gets the green camera. */
  callIsLive() {
    return !!this._callLive;
  }

  renderLauncherIcon() {
    const button = this._launcherButton;
    if (!button) return;
    if (this._launcherBusy) {
      button.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12M6 21h12M8 3v3a4 4 0 0 0 8 0V3M8 21v-3a4 4 0 0 1 8 0v3"/></svg>';
      button.style.color = "#fbbf24";
      button.title = "Waiting for their answer";
      button.setAttribute("aria-label", button.title);
      return;
    }
    const live = this.callIsLive();
    const icon = live
      ? '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d="M8 5.14v13.72a1 1 0 0 0 1.54.84l10.3-6.86a1 1 0 0 0 0-1.68L9.54 4.3A1 1 0 0 0 8 5.14Z"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 8-6 4 6 4V8Z"/><rect x="2" y="6" width="14" height="12" rx="2"/></svg>';
    button.innerHTML = icon;
    button.style.color = live ? "#f8fafc" : "#22c55e";
    button.title = live ? "Back to the open call" : "Start a Candid call";
    button.setAttribute("aria-label", button.title);
  }

  showLauncher(show) {
    if (!this._launcher) return;
    // The button lays its icon out with flex; clearing display would drop it
    // back to block and leave the icon in the corner.
    this._launcher.style.display = show ? "flex" : "none";
  }

  mountLauncher() {
    if (!this._props?.chatId) return;
    this._launcher?.remove();
    const button = document.createElement("button");
    button.id = "candid-launcher";
    button.type = "button";
    button.title = "Start a Candid call";
    button.setAttribute("aria-label", "Start a Candid call");
    button.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 8-6 4 6 4V8Z"/><rect x="2" y="6" width="14" height="12" rx="2"/></svg>';
    this._launcherButton = button;
    this.renderLauncherIcon();
    button.style.cssText = [
      "position:fixed",
      "left:0",
      "top:0",
      "z-index:70",
      "width:34px",
      "height:34px",
      "padding:0",
      "display:flex",
      "align-items:center",
      "justify-content:center",
      "border-radius:10px",
      "border:1px solid var(--border, rgba(255,255,255,.18))",
      "background:var(--card, #14141c)",
      "color:var(--foreground, #e2e8f0)",
      "cursor:grab",
      "touch-action:none",
      "box-shadow:0 6px 18px rgba(0,0,0,.28)",
      "transition:background .12s ease, color .12s ease",
    ].join(";");
    const icon = button.querySelector("svg");
    if (icon) icon.style.cssText = "width:16px;height:16px;display:block";
    button.addEventListener("mouseenter", () => {
      button.style.background = "var(--accent, rgba(255,255,255,.1))";
    });
    button.addEventListener("mouseleave", () => {
      button.style.background = "var(--card, #14141c)";
    });
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let originX = 0;
    let originY = 0;
    button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      dragging = true;
      moved = false;
      startX = event.clientX;
      startY = event.clientY;
      const rect = button.getBoundingClientRect();
      originX = rect.left;
      originY = rect.top;
      try {
        button.setPointerCapture(event.pointerId);
      } catch {
        /* synthetic or already-released pointer: dragging still works */
      }
      button.style.cursor = "grabbing";
    });
    button.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (!moved && Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      if (!moved) return;
      event.preventDefault();
      this.positionLauncher(originX + dx, originY + dy);
    });
    let suppressClick = false;
    button.addEventListener("pointerup", () => {
      if (!dragging) return;
      dragging = false;
      button.style.cursor = "grab";
      if (moved) {
        this.saveLauncherPoint();
        suppressClick = true;
      }
    });
    // A real click, from the mouse, the keyboard or a script: after a drag the
    // click that follows is swallowed.
    button.addEventListener("click", () => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      void this.launcherAction();
    });
    button.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.showLauncherMenu();
    });
    button.addEventListener("pointercancel", () => {
      dragging = false;
      button.style.cursor = "grab";
    });

    document.body.appendChild(button);
    this._launcher = button;
    this.placeLauncher();
    this.startCallPoll();
    if (!this._launcherPlace) {
      this._launcherPlace = () => this.placeLauncher();
      window.addEventListener("resize", this._launcherPlace);
    }
  }

  /** "Remember for this chat" off: every call starts from the defaults. */
  resetIfEphemeral() {
    if (this.state?.settings?.remember !== false) return;
    // The look is the chat's, but the window layout is the user's: keep the
    // frame scale and the input height across a one-call setting.
    const keep = {
      remember: false,
      inputHeight: this.state.settings.inputHeight,
      frameScale: this.state.settings.frameScale,
    };
    this.state.settings = { ...DEFAULT_SETTINGS, ...keep };
    this.fillForm();
  }

  applyInputHeight() {
    const input = $("input", this._overlay);
    if (!input) return;
    const height = Number(this.state?.settings?.inputHeight) || 0;
    input.style.height = height ? `${Math.round(height)}px` : "";
  }

  startCallPoll() {
    if (this._callTimer) return;
    const tick = async () => {
      if (!this._props?.chatId) return;
      if (this._overlay && this._overlay.style.display === "block") return;
      try {
        const res = await api(`/api/candid/pending/${encodeURIComponent(this._props.chatId)}`);
        if (res?.callRequest) this.showCallBanner(res.name || "Character");
        else this.hideCallBanner();
      } catch {
        /* offline: try again next tick */
      }
    };
    this._callTimer = window.setInterval(tick, 20000);
    void tick();
  }

  hideCallBanner() {
    this._callBanner?.remove();
    this._callBanner = null;
  }

  showCallBanner(name) {
    if (this._overlay && this._overlay.style.display === "block") return;
    if (this._callBanner) return;
    const card = document.createElement("div");
    card.id = "candid-call-banner";
    card.style.cssText = [
      "position:fixed",
      "right:16px",
      "top:58px",
      "z-index:71",
      "width:232px",
      "box-sizing:border-box",
      "border-radius:14px",
      "border:1px solid var(--border, rgba(255,255,255,.18))",
      "background:var(--card, #14141c)",
      "color:var(--foreground, #e2e8f0)",
      "box-shadow:0 12px 32px rgba(0,0,0,.42)",
      "padding:12px",
      "font:13px/1.4 system-ui, sans-serif",
    ].join(";");
    const head = document.createElement("div");
    head.style.cssText = "display:flex;align-items:center;gap:8px;margin-bottom:9px";
    head.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:16px;height:16px"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92Z"/></svg>';
    const label = document.createElement("strong");
    label.style.cssText = "flex:1;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
    label.textContent = `${name} is calling`;
    head.appendChild(label);
    card.appendChild(head);
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:6px";
    const make = (action, text, primary) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      b.dataset.action = action;
      b.style.cssText = [
        "flex:1",
        "padding:7px 8px",
        "border-radius:8px",
        "cursor:pointer",
        "font:600 12px system-ui, sans-serif",
        primary
          ? "border:none;background:var(--primary, #f472b6);color:#0b0b12"
          : "border:1px solid var(--border, rgba(255,255,255,.2));background:transparent;color:var(--foreground, #e2e8f0)",
      ].join(";");
      b.addEventListener("click", () => void this.answerCall(action));
      return b;
    };
    row.appendChild(make("accept", "Accept", true));
    row.appendChild(make("cancel", "Cancel", false));
    row.appendChild(make("ignore", "Ignore", false));
    card.appendChild(row);
    const hint = document.createElement("div");
    hint.style.cssText = "margin-top:8px;font-size:11px;color:var(--muted-foreground, #94a3b8);line-height:1.35";
    hint.textContent = "Cancel drops it quietly. Ignore leaves a missed-call note in the chat.";
    card.appendChild(hint);
    document.body.appendChild(card);
    this._callBanner = card;
  }

  async answerCall(action) {
    const chatId = this._props?.chatId;
    if (!chatId) return;
    this.hideCallBanner();
    try {
      if (action === "ignore") {
        const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        await api(`/api/chats/${encodeURIComponent(chatId)}/messages`, {
          method: "POST",
          body: JSON.stringify({ role: "user", content: `[Missed call] Candid call at ${stamp}; you did not answer.` }),
        });
      }
      await api(`/api/candid/call/${encodeURIComponent(chatId)}`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      if (action === "accept") await this.open();
    } catch (error) {
      console.warn("candid: could not answer the call", error);
    }
  }

  async open() {
    this.showLauncher(false);
    this.hideCallBanner();
    // Opening the call IS the start of a call: the context must say so, or a
    // second call reads as a continuation of the one that already ended.
    // No state access here: on a fresh mount the launcher can fire before the
    // instance has state, and an exception here stops the call opening at all.
    // Read whether the call was already joined BEFORE this open marks it active.
    const openChatId = this.state?.chatId || this._props?.chatId;
    if (openChatId) {
      try {
        const prior = await api(`/api/candid/context/${encodeURIComponent(openChatId)}`);
        // Read only: on a fresh mount this.state does not exist yet, and throwing
        // here used to leave the joined flag to be set from the now-active session.
        this._callJoined = !!prior?.session?.active;
        if (this.state && prior?.session) this.state.session = { ...(this.state.session || {}), ...prior.session };
      } catch {
        /* fall through to the build-time load */
      }
    }
    this._callLive = true;
    this.renderLauncherIcon();
    await this.setCallActive(true);
    if (this._overlay) {
      this._overlay.style.display = "block";
      this.resetIfEphemeral();
      this.fillForm();
      this.showTrackedState(this.state.session?.brief);
      this.applyInputHeight();
      this.positionFrame();
      this.positionPip();
      this.applyChatWidth();
      if (this._onViewport) this._onViewport();
      void this.reloadMessages().catch(() => null);
      if (this.isGroup()) void this.loadGroup().then(() => this.renderGroup()).catch(() => null);
      return;
    }
    await this.buildOverlay();
    this._overlay.style.display = "block";
    if (!this.state.setupOpen) return;
  }

  /**
   * Builds the overlay and loads the chat's session. Split out of open() because
   * the launcher menu needs it on a cold start, where there is no state yet, and
   * must not mark a call as started to get it.
   */
  async buildOverlay() {
    if (this._overlay) return;
    const stale = document.getElementById("candid-overlay");
    if (stale) stale.remove();
    this._overlay = document.createElement("div");
    this._overlay.id = "candid-overlay";
    this._overlay.innerHTML = `
      <style>
        #candid-overlay { position: absolute; inset: 0; z-index: 40; display: block; background: #08080c; color: #f8fafc; font-family: system-ui, sans-serif; }
        #candid-overlay .top { position: relative; height: 56px; display: flex; align-items: center; padding: 0 16px; padding-top: env(safe-area-inset-top); height: calc(56px + env(safe-area-inset-top)); background: #0b0b12; border-bottom: 1px solid rgba(255,255,255,.08); }
        #candid-overlay .who { display: flex; align-items: center; gap: 10px; font-weight: 700; margin-right: auto; position: relative; z-index: 1; }
        #candid-overlay .live { color: #fb7185; font-size: 11px; font-weight: 800; letter-spacing: .12em; }
        #candid-overlay .sub { color: #94a3b8; font-size: 12px; }
        #candid-overlay .actions { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); display: flex; gap: 8px; z-index: 2; }
        #candid-overlay .actions .icon svg { width: 15px; height: 15px; display: block; }
        #candid-overlay .icon { height: 36px; padding: 0 10px; border-radius: 10px; border: 1px solid rgba(255,255,255,.14); background: rgba(255,255,255,.04); color: #e2e8f0; cursor: pointer; }
        #candid-overlay .main { position: absolute; top: calc(56px + env(safe-area-inset-top)); left: 0; right: 0; bottom: 0; display: flex; min-height: 0; }
        #candid-overlay .video { position: relative; flex: 1; min-width: 0; background: #05050a; overflow: hidden; }
        @media (min-width: 821px) {
          #candid-overlay[data-chat-side="left"] .main { flex-direction: row-reverse; }
          #candid-overlay[data-chat-side="left"] .chat { border-left: 0; border-right: 1px solid rgba(255,255,255,.08); }
        }
        #candid-overlay .frame-box { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); z-index: 1; cursor: grab; touch-action: none; display: none; }
        #candid-overlay .frame-box.dragging { cursor: grabbing; }
        #candid-overlay .frame-box.ready { display: block; }
        #candid-overlay #char-img { width: 100%; height: 100%; object-fit: contain; opacity: 0; transition: opacity .35s; user-select: none; -webkit-user-drag: none; }
        #candid-overlay #char-img.ready { opacity: 1; }
        #candid-overlay .frame-handle { position: absolute; left: 12px; top: 12px; z-index: 6; width: 24px; height: 24px; border-radius: 7px; border: 1px solid rgba(255,255,255,.55); background: rgba(10,10,16,.7); color: #fff; cursor: nwse-resize; display: none; align-items: center; justify-content: center; touch-action: none; }
        #candid-overlay .frame-handle.show { display: flex; }
        #candid-overlay .frame-handle::after { content: "⤡"; font-size: 13px; line-height: 1; }
        #candid-overlay .empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: rgba(255,255,255,.55); }
        #candid-overlay .group-strip { position: absolute; left: 16px; bottom: 70px; z-index: 4; display: none; gap: 8px; cursor: grab; touch-action: none; user-select: none; }
        #candid-overlay .group-strip.show { display: flex; }
        #candid-overlay .group-strip.dragging { cursor: grabbing; }
        #candid-overlay .group-handle { position: absolute; top: -18px; left: 50%; transform: translateX(-50%); height: 16px; padding: 0 10px; display: flex; align-items: center; justify-content: center; border-radius: 8px 8px 0 0; background: rgba(12,12,18,.85); border: 1px solid rgba(255,255,255,.18); border-bottom: 0; color: rgba(255,255,255,.6); font-size: 10px; letter-spacing: 2px; cursor: grab; }
        #candid-overlay .group-strip.dragging .group-handle { cursor: grabbing; }
        #candid-overlay .group-tile { overflow: visible; }
        #candid-overlay .group-tile img { border-radius: 10px; }
        #candid-overlay .group-tile { user-select: none; -webkit-user-drag: none; }
        #candid-overlay .trigger-menu { position: absolute; right: 12px; bottom: 70px; z-index: 9; display: none; flex-direction: column; gap: 4px; padding: 6px; border-radius: 12px; background: rgba(12,12,18,.96); border: 1px solid rgba(255,255,255,.14); min-width: 180px; }
        #candid-overlay .trigger-menu.show { display: flex; }
        #candid-overlay .trigger-menu button { text-align: left; height: 34px; padding: 0 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,.12); background: rgba(20,20,28,.9); color: #fff; font-size: 12px; }
        #candid-overlay .trigger-menu button:hover { border-color: rgba(255,255,255,.4); }
        #candid-overlay .trigger-menu .trigger-title { font-size: 10px; letter-spacing: .08em; text-transform: uppercase; color: rgba(255,255,255,.5); padding: 2px 4px; }
        #candid-overlay .active-name { position: absolute; left: 0; right: 0; bottom: 0; padding: 6px 10px 5px; font-size: 13px; font-weight: 600; color: #fff; background: linear-gradient(to top, rgba(0,0,0,.7), transparent); display: none; pointer-events: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        #candid-overlay .group-tile { width: var(--tile-w, 104px); height: var(--tile-h, 138px); border-radius: 10px; overflow: hidden; border: 1px solid rgba(255,255,255,.18); background: #14141c; cursor: pointer; position: relative; padding: 0; }
        #candid-overlay .group-resize { position: absolute; right: 2px; bottom: 2px; width: 18px; height: 18px; display: flex; align-items: center; justify-content: center; border-radius: 6px; background: rgba(10,10,16,.78); border: 1px solid rgba(255,255,255,.28); color: rgba(255,255,255,.8); font-size: 11px; line-height: 1; cursor: nwse-resize; touch-action: none; user-select: none; z-index: 2; }
        #candid-overlay .group-resize:hover { background: rgba(40,40,56,.95); }
        #candid-overlay .group-tile:hover { border-color: rgba(255,255,255,.5); }
        #candid-overlay .group-tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
        #candid-overlay .group-tile .group-empty { display: flex; align-items: center; justify-content: center; height: 100%; padding: 6px; font-size: 10px; color: #94a3b8; text-align: center; box-sizing: border-box; }
        #candid-overlay .group-tile .group-redraw { position: absolute; top: 4px; right: 4px; width: 22px; height: 22px; padding: 0; border-radius: 6px; border: 1px solid rgba(255,255,255,.28); background: rgba(10,10,16,.72); color: #fff; font-size: 13px; line-height: 1; cursor: pointer; }
        #candid-overlay .group-tile .group-redraw:hover { background: rgba(40,40,56,.95); }
        #candid-overlay .group-tile .group-name { position: absolute; left: 0; right: 0; bottom: 0; padding: 2px 4px; font-size: 10px; background: rgba(0,0,0,.55); color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        #candid-overlay .pip { position: absolute; right: 16px; bottom: 70px; width: 160px; height: 200px; border-radius: 16px; overflow: hidden; border: 1px solid rgba(255,255,255,.22); background: #15151f; z-index: 3; cursor: grab; touch-action: none; user-select: none; }
        #candid-overlay .pip.dragging { cursor: grabbing; }
        #candid-overlay .pip img { width: 100%; height: 100%; object-fit: cover; display: none; user-select: none; -webkit-user-drag: none; }
        #candid-overlay .pip img.ready { display: block; }
        #candid-overlay .pip-handle { position: absolute; right: 3px; bottom: 3px; z-index: 4; width: 20px; height: 20px; border-radius: 6px; border: 1px solid rgba(255,255,255,.55); background: rgba(10,10,16,.7); color: #fff; cursor: nwse-resize; display: none; align-items: center; justify-content: center; touch-action: none; user-select: none; }
        #candid-overlay .pip.has-frame .pip-handle { display: flex; }
        #candid-overlay .pip-handle::after { content: "⤡"; font-size: 12px; line-height: 1; }
        #candid-overlay .rails { position: absolute; top: 10px; left: 10px; right: 10px; display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; z-index: 5; pointer-events: none; }
        #candid-overlay .rail { pointer-events: auto; display: flex; flex-direction: column; gap: 6px; width: 158px; padding: 8px; border-radius: 12px; background: rgba(12,12,18,.82); border: 1px solid rgba(255,255,255,.1); backdrop-filter: blur(6px); font-size: 11px; color: #cbd5e1; }
        #candid-overlay .rail-title { font-size: 10px; letter-spacing: .08em; text-transform: uppercase; color: #fb7185; }
        #candid-overlay .rail select, #candid-overlay .rail input { width: 100%; box-sizing: border-box; height: 26px; padding: 0 6px; border-radius: 7px; border: 1px solid rgba(255,255,255,.16); background: rgba(14,14,20,.9); color: #fff; font: 11px/1.2 system-ui, sans-serif; }
        #candid-overlay .rail .field { margin: 0; gap: 3px; font-size: 10px; }
        #candid-overlay .rail .check { display: flex; align-items: center; gap: 6px; font-size: 10px; color: #cbd5e1; cursor: pointer; }
        #candid-overlay .rail .check input { width: 13px; height: 13px; accent-color: #38bdf8; cursor: pointer; }
        #candid-overlay .rail-row { display: flex; gap: 6px; }
        #candid-overlay .rail-row button { flex: 1; height: 26px; padding: 0 6px; border-radius: 7px; border: 1px solid rgba(255,255,255,.18); background: rgba(14,14,20,.9); color: #fff; font-size: 11px; cursor: pointer; }
        #candid-overlay .rail-row button:hover { background: rgba(255,255,255,.12); }
        #candid-overlay .foot { position: absolute; left: 0; right: 0; bottom: 0; z-index: 4; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 14px; background: linear-gradient(to top, rgba(0,0,0,.85), transparent); font-size: 12px; }
        #candid-overlay #rails-toggle { display: none; }
        #candid-overlay .wardrobe-panel { position: absolute; left: 10px; bottom: 52px; z-index: 7; width: 236px; display: none; flex-direction: column; gap: 6px; padding: 10px; border-radius: 12px; background: rgba(12,12,18,.94); border: 1px solid rgba(255,255,255,.12); backdrop-filter: blur(6px); font-size: 11px; color: #cbd5e1; }
        #candid-overlay .wardrobe-panel.show { display: flex; }
        #candid-overlay .wardrobe-panel label { display: block; }
        #candid-overlay .wardrobe-panel span { display: block; margin-bottom: 3px; color: #94a3b8; }
        #candid-overlay .wardrobe-panel input { width: 100%; box-sizing: border-box; height: 26px; padding: 0 7px; border-radius: 7px; border: 1px solid rgba(255,255,255,.18); background: #14141c; color: #fff; font: 11px/1.2 system-ui, sans-serif; }
        #candid-overlay .foot button, #candid-overlay .foot select { height: 30px; padding: 0 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,.18); background: rgba(14,14,20,.8); color: #fff; }
        #candid-overlay .split { flex: 0 0 9px; position: relative; cursor: col-resize; touch-action: none; z-index: 6; display: none; }
        #candid-overlay .split::after { content: ""; position: absolute; top: 0; bottom: 0; left: 4px; width: 1px; background: rgba(255,255,255,.07); }
        #candid-overlay .split:hover::after, #candid-overlay .split.dragging::after { background: rgba(255,255,255,.22); }
        @media (min-width: 821px) { #candid-overlay .split { display: block; } }
        #candid-overlay .chat { width: 390px; flex: 0 0 390px; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: #0f0f16; border-left: 1px solid rgba(255,255,255,.08); }
        #candid-overlay .peek { position: fixed; inset: 0; display: none; align-items: center; justify-content: center; background: rgba(0,0,0,.72); z-index: 45; padding: 18px; }
        #candid-overlay .peek.show { display: flex; }
        #candid-overlay .peek-card { width: min(760px, 100%); max-height: 100%; display: flex; flex-direction: column; background: #0e0e15; border: 1px solid rgba(255,255,255,.12); border-radius: 16px; overflow: hidden; box-shadow: 0 24px 60px rgba(0,0,0,.6); }
        #candid-overlay .peek-top { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-bottom: 1px solid rgba(255,255,255,.08); }
        #candid-overlay .peek-top strong { font-size: 14px; color: #fff; }
        #candid-overlay .peek-top .meta { font-size: 11px; color: rgba(255,255,255,.55); }
        #candid-overlay .peek-top .grow { flex: 1; }
        #candid-overlay .peek-actions { display: flex; gap: 6px; }
        #candid-overlay .peek-actions button, #candid-overlay .peek-close { border: 1px solid rgba(255,255,255,.14); background: rgba(255,255,255,.04); color: rgba(255,255,255,.85); border-radius: 8px; padding: 5px 10px; font-size: 12px; cursor: pointer; }
        #candid-overlay .peek-actions button:hover, #candid-overlay .peek-close:hover { background: rgba(255,255,255,.1); }
        #candid-overlay .peek-body { flex: 1; overflow: auto; padding: 10px 12px 14px; display: flex; flex-direction: column; gap: 6px; }
        #candid-overlay .peek-note { font-size: 11px; color: rgba(255,255,255,.5); padding: 0 4px 6px; }
        #candid-overlay .peek-sec { border: 1px solid rgba(255,255,255,.08); border-radius: 10px; background: #111119; overflow: hidden; }
        #candid-overlay .peek-sec-head { width: 100%; display: flex; align-items: center; gap: 8px; background: none; border: 0; color: rgba(255,255,255,.85); padding: 9px 11px; font-size: 12px; cursor: pointer; text-align: left; }
        #candid-overlay .peek-sec-head:hover { background: rgba(255,255,255,.04); }
        #candid-overlay .peek-sec-head > span:not(.chev):not(.tokens):not(.tag) { text-transform: uppercase; letter-spacing: .04em; }
        #candid-overlay .peek-sec-head .tag { color: rgba(255,255,255,.5); font-size: 10px; letter-spacing: .06em; text-transform: uppercase; }
        #candid-overlay .peek-sec-head .tokens { margin-left: auto; color: rgba(255,255,255,.45); font-size: 11px; }
        #candid-overlay .peek-sec-head .chev { color: rgba(255,255,255,.4); font-size: 10px; }
        #candid-overlay .peek-sec-body { display: none; margin: 0; padding: 0 11px 11px; white-space: pre-wrap; word-break: break-word; font-family: inherit; font-size: 12px; line-height: 1.5; color: rgba(255,255,255,.82); max-height: 44vh; overflow: auto; }
        #candid-overlay .peek-sec.open .peek-sec-body { display: block; }
        #candid-overlay .peek-mark { background: rgba(244,63,94,.16); border-bottom: 1px dashed rgba(244,63,94,.55); border-radius: 3px; }
        #candid-overlay .chat-head { display: flex; justify-content: space-between; padding: 12px 14px; border-bottom: 1px solid rgba(255,255,255,.06); }
        #candid-overlay .transcript { flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 10px; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.18) transparent; }
        #candid-overlay .transcript::-webkit-scrollbar { width: 5px; }
        #candid-overlay .transcript::-webkit-scrollbar-thumb { background: rgba(255,255,255,.18); border-radius: 5px; }
        #candid-overlay .transcript::-webkit-scrollbar-track { background: transparent; }
        #candid-overlay .msg { align-self: flex-start; max-width: 88%; padding: 9px 12px; border-radius: 14px; background: rgba(255,255,255,.06); font-size: 14px; line-height: 1.4; white-space: pre-wrap; }
        #candid-overlay .msg.user { align-self: flex-end; background: rgba(99,102,241,.32); }
        #candid-overlay .msg .name { display: block; font-size: 10px; font-weight: 800; letter-spacing: .08em; color: rgba(255,255,255,.55); margin-bottom: 3px; text-transform: uppercase; }
        #candid-overlay .msg .msg-time { display: block; font-size: 9px; color: rgba(255,255,255,.32); margin: -2px 0 3px; letter-spacing: .02em; }
        #candid-overlay .msg .body { display: block; }
        #candid-overlay .msg .body .act { font-style: italic; filter: brightness(70%); }
        #candid-overlay .msg-actions { display: flex; align-items: center; gap: 6px; margin-top: 6px; opacity: .4; transition: opacity .15s; }
        #candid-overlay .msg:hover .msg-actions { opacity: 1; }
        #candid-overlay .msg-actions button { height: 22px; padding: 0 8px; border-radius: 7px; border: 1px solid rgba(255,255,255,.16); background: rgba(0,0,0,.25); color: #cbd5e1; font: 600 10px/1 system-ui, sans-serif; cursor: pointer; }
        #candid-overlay .msg-actions button:hover { background: rgba(255,255,255,.12); }
        #candid-overlay .msg-actions button:disabled { opacity: .35; cursor: default; }
        #candid-overlay .msg-actions .icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 24px; padding: 0; }
        #candid-overlay .msg-actions .icon-btn svg { width: 14px; height: 14px; }
        #candid-overlay .swipe-label { font-size: 10px; color: rgba(255,255,255,.6); }
        #candid-overlay .msg.editing { max-width: 100%; width: 100%; padding-left: 0; padding-right: 0; }
        #candid-overlay .msg-edit { width: 100%; min-height: 56px; margin-top: 4px; border-radius: 10px; border: 1px solid rgba(255,255,255,.2); background: #14141c; color: #fff; padding: 8px; font: 13px/1.4 system-ui, sans-serif; resize: vertical; }
        #candid-overlay .composer { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px; border-top: 1px solid rgba(255,255,255,.08); background: #0b0b12; }
        #candid-overlay .composer .grip { flex: 0 0 100%; height: 10px; margin: -4px 0 -2px; cursor: ns-resize; touch-action: none; display: flex; align-items: center; justify-content: center; }
        #candid-overlay .composer .grip::after { content: ""; width: 40px; height: 3px; border-radius: 2px; background: rgba(255,255,255,.25); }
        #candid-overlay .composer .grip:hover::after { background: rgba(255,255,255,.45); }
        #candid-overlay .typing { display: flex; gap: 4px; align-items: center; padding: 8px 10px; }
        #candid-overlay .typing span { width: 6px; height: 6px; border-radius: 50%; background: #94a3b8; animation: candid-typing 1.2s infinite ease-in-out; }
        #candid-overlay .typing span:nth-child(2) { animation-delay: .15s; }
        #candid-overlay .typing span:nth-child(3) { animation-delay: .3s; }
        @keyframes candid-typing { 0%, 80%, 100% { opacity: .25; transform: translateY(0); } 40% { opacity: 1; transform: translateY(-3px); } }
        #candid-overlay .icon.danger { border-color: rgba(248,113,113,.45); color: #fca5a5; }
        #candid-overlay .composer textarea { flex: 1; min-height: 44px; max-height: 320px; resize: none; border-radius: 12px; border: 1px solid rgba(255,255,255,.16); background: #14141c; color: #fff; padding: 11px 12px; font: 14px/1.4 system-ui, sans-serif; }
        #candid-overlay .send { height: 44px; padding: 0 16px; border: 0; border-radius: 12px; background: #f43f5e; color: #fff; font-weight: 700; }
        #candid-overlay .trigger { height: 44px; padding: 0 12px; border: 1px solid rgba(255,255,255,.2); border-radius: 12px; background: #14141c; color: #fff; font-size: 13px; }
        #candid-overlay .trigger:hover { border-color: rgba(255,255,255,.45); }
        #candid-overlay .stop { height: 44px; padding: 0 14px; border: 0; border-radius: 12px; background: #334155; color: #fff; font-weight: 700; }
        #candid-overlay .confirm { position: absolute; inset: 0; z-index: 40; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(0,0,0,.62); }
        #candid-overlay .confirm-card { width: min(420px, 100%); background: #14141c; border: 1px solid rgba(255,255,255,.12); border-radius: 16px; padding: 18px; box-shadow: 0 24px 60px rgba(0,0,0,.5); }
        #candid-overlay .confirm-card h2 { margin: 0 0 6px; font-size: 16px; }
        #candid-overlay .confirm-card p { margin: 0 0 16px; color: #94a3b8; font-size: 13px; line-height: 1.45; }
        #candid-overlay .confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
        #candid-overlay .danger { padding: 9px 14px; border: 0; border-radius: 10px; background: #b91c1c; color: #fff; font-weight: 700; cursor: pointer; }
        #candid-overlay .setup { position: absolute; inset: 0; z-index: 20; display: none; align-items: center; justify-content: center; padding: 18px; background: rgba(0,0,0,.72); overflow-y: auto; }
        #candid-overlay .setup.show { display: flex; }
        #candid-overlay .setup-card { position: relative; width: min(780px, 100%); max-height: 92vh; overflow-y: auto; background: #14141c; border: 1px solid rgba(255,255,255,.1); border-radius: 20px; padding: 22px; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.18) transparent; }
        #candid-overlay .setup-card::-webkit-scrollbar { width: 5px; }
        #candid-overlay .setup-card::-webkit-scrollbar-thumb { background: rgba(255,255,255,.18); border-radius: 5px; }
        #candid-overlay .setup-card::-webkit-scrollbar-track { background: transparent; }
        #candid-overlay .setup-close { position: absolute; top: 12px; right: 12px; height: 34px; width: 34px; border-radius: 10px; border: 1px solid rgba(255,255,255,.14); background: rgba(255,255,255,.05); color: #e2e8f0; font-size: 18px; line-height: 1; cursor: pointer; }
        #candid-overlay .setup-close:hover { background: rgba(255,255,255,.12); }
        #candid-overlay .setup-card h2 { margin: 0 0 4px; font-size: 20px; }
        #candid-overlay .setup-sub { margin: 0 0 18px; color: #94a3b8; font-size: 13px; }
        #candid-overlay .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
        #candid-overlay .col h3 { margin: 0 0 10px; font-size: 11px; letter-spacing: .1em; text-transform: uppercase; color: #fb7185; }
        #candid-overlay .field { display: flex; flex-direction: column; gap: 5px; margin-bottom: 11px; font-size: 12px; color: #cbd5e1; }
        #candid-overlay .field select, #candid-overlay .field input, #candid-overlay .field textarea { width: 100%; box-sizing: border-box; background: #0b0b12; color: #f8fafc; border: 1px solid rgba(255,255,255,.14); border-radius: 9px; padding: 8px 9px; font: 13px/1.35 system-ui, sans-serif; }
        #candid-overlay .hint { font-size: 11px; line-height: 1.35; color: #94a3b8; margin: 4px 0 0; }
        #candid-overlay .check { display: flex; gap: 7px; align-items: center; font-size: 12px; color: #cbd5e1; margin: 8px 0; }
        #candid-overlay .setup-actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-top: 18px; padding-top: 14px; border-top: 1px solid rgba(255,255,255,.08); }
        #candid-overlay .setup-buttons { display: flex; gap: 8px; }
        #candid-overlay .primary { padding: 10px 16px; border: 0; border-radius: 10px; background: #f43f5e; color: #fff; font-weight: 700; cursor: pointer; }
        #candid-overlay .ghost { padding: 9px 14px; border: 1px solid rgba(255,255,255,.16); border-radius: 10px; background: transparent; color: #e2e8f0; cursor: pointer; }
        #candid-overlay .preview { position: fixed; inset: 0; z-index: 30; background: rgba(0,0,0,.8); display: none; align-items: center; justify-content: center; padding: 20px; }
        #candid-overlay .preview.show { display: flex; }
        #candid-overlay .preview-card { width: min(900px, 100%); max-height: 88vh; overflow-y: auto; background: #14141c; border: 1px solid rgba(255,255,255,.12); border-radius: 16px; padding: 18px; }
        #candid-overlay .preview-card pre { white-space: pre-wrap; font: 12px/1.5 ui-monospace, monospace; color: #cbd5e1; }
        #candid-overlay .preview-card textarea, #candid-overlay .preview-card input[type="text"] { width: 100%; box-sizing: border-box; border-radius: 10px; border: 1px solid rgba(255,255,255,.14); background: #0b0b12; color: #e2e8f0; padding: 9px 10px; font: 12px/1.5 ui-monospace, monospace; resize: vertical; }
        #candid-overlay .preview-card textarea { min-height: 96px; }
        #candid-overlay .preview-card .prompt-label { display: block; margin: 12px 0 0; color: #94a3b8; font: 600 11px/1.4 system-ui, sans-serif; letter-spacing: .04em; text-transform: uppercase; }
        #candid-overlay .preview-actions { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; margin-top: 14px; }
        @media (max-width: 820px) {
          #candid-overlay .top { padding: 0 10px; padding-top: env(safe-area-inset-top); gap: 8px; }
          #candid-overlay .who { min-width: 0; gap: 8px; }
          #candid-overlay #title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          #candid-overlay .who .sub { display: none; }
          #candid-overlay .actions { position: static; transform: none; margin-left: auto; gap: 6px; }
          #candid-overlay .icon { height: 40px; padding: 0 9px; }
          #candid-overlay .main { flex-direction: column; }
          #candid-overlay .video { flex: 0 0 40%; min-height: 180px; }
          #candid-overlay .chat { width: 100%; flex: 1 1 0; min-height: 0; border-left: 0; border-top: 1px solid rgba(255,255,255,.08); }
          #candid-overlay .pip { width: 80px; height: 100px; right: 10px; bottom: 78px; border-radius: 12px; }
          #candid-overlay .group-strip { bottom: 78px; left: 10px; }
          #candid-overlay #rails-toggle { display: inline-flex; align-items: center; justify-content: center; }
          #candid-overlay .rails { position: absolute; top: 6px; left: 6px; right: 6px; display: none; flex-direction: column; gap: 6px; }
          #candid-overlay .rails.show { display: flex; }
          #candid-overlay .rail { width: auto; flex-direction: row; flex-wrap: wrap; align-items: center; }
          #candid-overlay .rail-title { display: none; }
          #candid-overlay .rail select, #candid-overlay .rail input { width: auto; flex: 1 1 120px; }
          #candid-overlay .rail .field { flex: 1 1 100%; }
          #candid-overlay .rail-row { flex: 1 1 100%; }
          #candid-overlay .foot { gap: 6px; padding: 8px 10px 10px; font-size: 11px; }
          #candid-overlay .foot button, #candid-overlay .foot select { height: 34px; padding: 0 9px; }
          #candid-overlay #status { flex: 1 1 100%; min-height: 14px; }
          #candid-overlay .transcript { padding: 10px; }
          #candid-overlay .msg { max-width: 92%; }
          #candid-overlay .msg-actions { opacity: .7; }
          #candid-overlay .msg-actions .icon-btn { width: 28px; height: 26px; }
          #candid-overlay .composer { padding: 8px 10px calc(8px + env(safe-area-inset-bottom)); }
          #candid-overlay .composer textarea { font-size: 16px; }
          #candid-overlay .setup { padding: 0; align-items: stretch; }
          #candid-overlay .setup-card { width: 100%; max-height: 100dvh; border-radius: 0; border: 0; padding: 16px 14px 0; }
          #candid-overlay .grid { grid-template-columns: 1fr; gap: 14px; }
          #candid-overlay .field select, #candid-overlay .field input, #candid-overlay .field textarea { font-size: 16px; }
          #candid-overlay .setup-actions { position: sticky; bottom: 0; display: grid; grid-template-columns: repeat(3, 1fr); align-items: stretch; gap: 8px; margin: 14px -14px 0; padding: 10px 14px calc(10px + env(safe-area-inset-bottom)); background: #14141c; border-top: 1px solid rgba(255,255,255,.1); }
          #candid-overlay .setup-actions .setup-buttons { display: contents; }
          #candid-overlay #defaults { order: 1; }
          #candid-overlay #preview { order: 2; }
          #candid-overlay #setup-cancel { order: 3; }
          #candid-overlay #start { order: 4; grid-column: 1 / -1; }
          #candid-overlay .setup-actions button { width: 100%; min-height: 44px; font-size: 12px; }
          #candid-overlay #start { font-size: 14px; }
          #candid-overlay .confirm-actions { flex-direction: column-reverse; }
          #candid-overlay .confirm-actions button { width: 100%; min-height: 44px; }
          #candid-overlay .preview { padding: 0; }
          #candid-overlay .preview-card { width: 100%; max-height: 100dvh; border-radius: 0; }
        }
        @media (max-height: 480px) and (orientation: landscape) {
          #candid-overlay .pip { width: 96px; height: 120px; bottom: 56px; }
          #candid-overlay .group-strip { bottom: 56px; }
        }
        @media (max-width: 820px) and (orientation: landscape) {
          #candid-overlay .main { flex-direction: row; }
          #candid-overlay .video { flex: 1 1 auto; min-height: 0; }
          #candid-overlay .chat { width: 46vw; flex: 0 0 46vw; min-height: 0; border-top: 0; border-left: 1px solid rgba(255,255,255,.08); }
          #candid-overlay .pip { width: 74px; height: 92px; bottom: 54px; }
          #candid-overlay .group-strip { bottom: 54px; }
        }
      </style>
      <div class="top">
        <div class="who"><span class="live">&#9679; LIVE</span><span id="title">Candid</span><span class="sub" id="subtitle"></span></div>
        <div class="actions"><button class="icon" id="screenshot" title="Save their frame to the gallery" aria-label="Save their frame to the gallery"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"></path><circle cx="12" cy="13" r="3"></circle></svg></button><button class="icon" id="settings">Settings</button><button class="icon" id="reset">Reset</button><button class="icon danger" id="hangup" title="Hang up" aria-label="Hang up"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"></path><line x1="2" x2="22" y1="2" y2="22"></line></svg></button><button class="icon" id="close">&#215;</button></div>
      </div>
      <div class="main">
        <section class="video">
          <div class="frame-box" id="frame-box"><img id="char-img" alt="" /><div class="active-name" id="active-name"></div></div>
          <div class="frame-handle" id="frame-handle" title="Drag to resize their frame. Double-click to reset."></div>
          <div class="empty" id="char-empty">Connecting camera...</div>
          <div class="pip" id="pip"><img id="user-img" alt="" /><div class="empty" id="user-empty">You</div><div class="pip-handle" id="pip-handle" title="Drag to resize your image. Double-click to reset."></div></div>
          <div class="group-strip" id="group-strip"></div>
          <div class="rails">
            <div class="rail" id="rail-char">
              <div class="rail-title">Their camera</div>
              <select id="her-camera"><option value="laptop">Laptop webcam</option><option value="phone-propped-v">Phone, propped upright</option><option value="phone-propped-h">Phone, propped sideways</option><option value="phone-handheld">Phone, handheld</option></select>
              <select id="framing"><option value="auto">Auto framing</option><option value="face">Face</option><option value="bust">Bust</option><option value="waist">Waist</option><option value="full">Full body</option><option value="custom">Custom</option></select>
              <label class="field" id="custom-wrap" style="display:none"><input id="custom-framing" maxlength="300" placeholder="e.g. below the waist" /></label>
              <label class="check" title="Clear their prompt and build a new one before every draw"><input type="checkbox" id="her-fresh" /> New prompt each draw</label>
              <div class="rail-row"><button id="refresh-char" title="Refresh their frame">Them</button><button id="prompt-open" title="Edit their image prompt">Prompt</button></div>
            </div>
            <div class="rail" id="rail-you">
              <div class="rail-title">Your camera</div>
              <select id="your-camera"><option value="laptop">Laptop webcam</option><option value="phone-propped-v">Phone, propped upright</option><option value="phone-propped-h">Phone, propped sideways</option><option value="phone-handheld">Phone, handheld</option></select>
              <select id="your-framing"><option value="auto">Auto framing</option><option value="face">Face</option><option value="bust">Bust</option><option value="waist">Waist</option><option value="full">Full body</option><option value="custom">Custom</option></select>
              <label class="field" id="custom-your-wrap" style="display:none"><input id="custom-your-framing" maxlength="300" placeholder="e.g. face and shoulders" /></label>
              <label class="check" title="Clear your prompt and build a new one before every draw"><input type="checkbox" id="your-fresh" /> New prompt each draw</label>
              <div class="rail-row"><button id="refresh-user" title="Refresh your frame">You</button><button id="prompt-user-open" title="Edit your image prompt">Prompt</button></div>
            </div>
          </div>
          <div class="wardrobe-panel" id="wardrobe-panel">
            <label><span>Their location</span><input data-state="initial-location" maxlength="200" placeholder="e.g. a bright hotel room in Lisbon" /></label>
            <label><span>Their outfit</span><input data-state="initial-outfit" maxlength="300" placeholder="Seeded from the chat's wardrobe, then tracked" /></label>
            <label><span>Your location</span><input data-state="your-location" maxlength="200" placeholder="e.g. a dark study with the monitor glowing" /></label>
            <label><span>Your outfit</span><input data-state="your-outfit-text" maxlength="300" placeholder="Seeded from the chat's wardrobe, then tracked" /></label>
            <label><span>Their position</span><input data-state="her-pose" maxlength="200" placeholder="e.g. sitting on the edge of the bed" /></label>
            <label><span>Your position</span><input data-state="your-pose" maxlength="200" placeholder="e.g. sitting at the desk" /></label>
            <button type="button" class="ghost" id="wardrobe-populate" title="Fill these boxes from the current scene and the chat's outfits so you can adjust them">Populate fields</button>
            <button type="button" class="ghost" id="wardrobe-clear" title="Clear every location, outfit and position box for both sides">Clear text fields</button>
          </div>
          <div class="foot">
            <button id="refresh">Refresh both</button>
            <button id="refresh-cancel" title="Cancel the current refresh" style="display:none">Cancel</button>
            <button id="rails-toggle" title="Show the camera and framing controls">Cameras</button>
            <button id="wardrobe-toggle" title="Show the scene settings: locations, outfits and positions">Scene Settings</button>
            <span class="sub" id="cadence"></span>
            <span id="status">Ready.</span>
          </div>
        </section>
        <div class="split" id="split" title="Drag to resize the chat. Double-click to reset."></div>
        <aside class="chat">
          <div class="chat-head"><span id="chat-name">Candid</span><span class="sub" id="chat-status"></span></div>
          <div class="peek" id="peek">
            <div class="peek-card">
              <div class="peek-top"><strong>Assembled prompt</strong><span class="meta" id="peek-meta"></span><span class="grow"></span>
                <div class="peek-actions"><button id="peek-sent" title="The request as it was sent for the last reply">Sent request</button><button id="peek-current" title="Build the context now, without sending">Current context</button><button id="peek-copy" title="Copy the whole prompt as plain text, including closed sections">Copy</button></div>
                <button id="peek-close" class="peek-close">Close</button>
              </div>
              <div class="peek-body" id="peek-body"></div>
            </div>
          </div>
          <div class="transcript" id="transcript"></div>
          <div class="composer"><div class="grip" id="input-grip" title="Drag up or down to resize the message box"></div><textarea id="input" rows="1" placeholder="Say something..."></textarea><button class="stop" id="stop" style="display:none">Stop</button><button class="trigger" id="trigger-char" style="display:none" title="Ask one character to reply" aria-label="Trigger a character reply">Ask</button><button class="send" id="send">Send</button></div><div class="trigger-menu" id="trigger-menu"></div>
        </aside>
      </div>
      <div class="setup" id="setup">
        <div class="setup-card">
          <button class="setup-close" id="setup-close" type="button" aria-label="Close settings">×</button>
          <h2 id="setup-title">Start a Candid call</h2>
          <p class="setup-sub">Camera, framing, outfit and your look. Stored for this chat, never written to a card.</p>
          <div class="grid">
            <section class="col">
              <h3>Character side</h3>
              <label class="field" id="setup-char-wrap" style="display:none">Character
                <select id="setup-char"></select>
              </label>
              <label class="field">Character image
                <select id="her-ref"><option value="sheet">Character sheet (avatar fallback)</option><option value="avatar">Avatar</option><option value="off">Off</option></select>
              </label>
              <label class="field">Appearance
                <select id="her-appearance"><option value="auto">Auto (override, else appearance)</option><option value="override">Override</option><option value="base">Appearance</option><option value="off">Off</option></select>
              </label>
              <label class="field">Their location
                <input id="initial-location" data-state="initial-location" maxlength="200" placeholder="e.g. a bright hotel room in Lisbon" />
              </label>
              <label class="field">Their outfit
                <input id="initial-outfit" data-state="initial-outfit" maxlength="300" placeholder="Seeded from the chat's wardrobe, then tracked" />
              </label>
              <label class="field">Their position
                <input id="her-pose" data-state="her-pose" maxlength="200" placeholder="e.g. sitting on the edge of the bed" />
              </label>
              <label class="field">Chat panel
                <select id="chat-side"><option value="right">Right</option><option value="left">Left</option></select>
              </label>
            </section>
            <section class="col">
              <h3>Your side</h3>
              <label class="field">Your image
                <select id="your-ref"><option value="sheet">Sheet (avatar fallback)</option><option value="avatar">Avatar</option><option value="off">Off</option></select>
              </label>
              <label class="field">Appearance
                <select id="your-appearance"><option value="auto">Auto (override, else appearance)</option><option value="override">Override</option><option value="base">Appearance</option><option value="off">Off</option></select>
              </label>
              <label class="field">Your location
                <input id="your-location" data-state="your-location" maxlength="200" placeholder="e.g. a dark study with the monitor glowing" />
              </label>
              <label class="field">Your outfit
                <input id="your-outfit-text" data-state="your-outfit-text" maxlength="300" placeholder="Seeded from the chat's wardrobe, then tracked" />
              </label>
              <label class="field">Your position
                <input id="your-pose" data-state="your-pose" maxlength="200" placeholder="e.g. sitting at the desk" />
              </label>
              <label class="field">Extra details
                <textarea id="look" maxlength="1200" placeholder="Optional extras: glasses, a cast, dyed hair."></textarea>
              </label>
              <p class="hint">Extra details are added to your appearance. Clothing is tracked separately, above.</p>
              <label class="check"><input type="checkbox" id="last-frame" checked /> Use previous frames as references</label>
            </section>
            <section class="col">
              <h3>Render</h3>
              <label class="field">Chat connection
                <select id="chat-connection"><option value="">Chat default</option></select>
              </label>
              <label class="field">Image connection
                <select id="image-connection"><option value="">Chat default</option></select>
              </label>
              <label class="field">Scene sync model
                <select id="scene-model"><option value="">Chat model (default)</option></select>
              </label>
              <label class="field">Outfit guess model
                <select id="outfit-model"><option value="">Chat model (default)</option></select>
              </label>
              <p class="hint">Scene sync updates the scene fields before each image prompt. Outfit guess picks clothing when a side has no wardrobe item. Both use the chat's selected model unless set here.</p>
              <label class="field">Size
                <select id="size"><option value="720">720p class</option><option value="1080">1080p class</option><option value="custom">Custom</option></select>
              </label>
              <div id="custom-size" style="display:none;gap:8px">
                <label class="field">Width <input id="custom-width" type="number" min="256" max="2048" step="16" /></label>
                <label class="field">Height <input id="custom-height" type="number" min="256" max="2048" step="16" /></label>
              </div>
              <label class="field">Refresh after replies
                <input id="refresh-every" type="number" min="0" max="50" step="1" value="0" />
              </label>
              <p class="hint">0 refreshes only when you ask. Any other number refreshes after that many replies.</p>
              <div class="field">
                <span>Action command prompt</span>
                <button type="button" class="ghost" id="action-prompt-open" title="Edit the instruction for =...= actions">Edit prompt...</button>
              </div>
              <p class="hint">Used on live calls for =...= actions. Keep the =...= markers so redraws are triggered.</p>
              <label class="field">Image style
                <select id="style-profile"><option value="photorealistic">Photorealistic</option></select>
              </label>
              <label class="check"><input type="checkbox" id="remember" checked /> Remember for this chat</label>
              <label class="check"><input type="checkbox" id="ask-accept" /> Let them decide whether to take your calls</label>
              <p class="hint">They answer before the call opens, and a decline costs no renders. Skipped when they asked for the call themselves.</p>
              <label class="check"><input type="checkbox" id="agent-on" checked /> Candid on this chat</label>
              <p class="hint">Turn this off to remove Candid from the chat's agents. The call closes and the launcher hides; add it again from the Agents panel.</p>
              <p class="hint">Auto uses the wardrobe default, then the first item. No outfit uses the card as written.</p>
            </section>
          </div>
          <div class="setup-actions">
            <button class="ghost" id="scene-populate-settings" title="Fill the location, outfit and position boxes from the current scene and the chat's outfits">Populate fields</button>
            <button class="ghost" id="clear-fields" title="Clear every location, outfit and position box for both sides">Clear text fields</button>
            <button class="ghost" id="defaults">Use defaults</button>
            <div class="setup-buttons"><button class="ghost" id="preview">Preview prompts</button><button class="ghost" id="setup-cancel">Cancel</button><button class="ghost" id="apply" style="display:none">OK</button><button class="primary" id="start">Start call</button></div>
          </div>
        </div>
      </div>
      <div class="preview" id="preview-panel"><div class="preview-card">
        <h2>Image prompt</h2>
        <label class="prompt-label">Their prompt</label>
        <textarea id="prompt-char" rows="7"></textarea>
        <label class="prompt-label">Their negative</label>
        <input id="prompt-char-neg" type="text" />
        <label class="prompt-label">Your prompt</label>
        <textarea id="prompt-user" rows="5"></textarea>
        <label class="prompt-label">Your negative</label>
        <input id="prompt-user-neg" type="text" />
        <p class="hint" id="prompt-meta"></p>
        <p class="hint">Edits are saved for this chat and used by the next draws. Reset goes back to the generated prompt.</p>
        <div class="preview-actions">
          <button class="ghost" id="preview-clear">Clear all</button>
          <button class="ghost" id="preview-reset">Reset to generated</button>
          <button class="ghost" id="preview-close">Close</button>
          <button class="ghost" id="preview-save">Save only</button>
          <button class="primary" id="preview-draw">Save and redraw</button>
        </div>
      </div></div>
      <div class="preview" id="action-prompt-panel">
        <div class="preview-card">
          <h2>Action command prompt</h2>
          <p class="hint">This is added to the character's live-call context. Keep the =...= markers: the redraw trigger recognises =...= actions.</p>
          <textarea id="action-prompt-text" rows="10"></textarea>
          <div class="preview-actions">
            <button class="ghost" id="action-prompt-reset">Reset to default</button>
            <button class="ghost" id="action-prompt-cancel">Cancel</button>
            <button class="primary" id="action-prompt-save">Save</button>
          </div>
        </div>
      </div>
    `;
    // Inside the chat column's stacking context, so ME's own windows (chat
    // settings, panels) draw above the call instead of behind it.
    (this.closest(".mari-chat-area") || this).appendChild(this._overlay);

    this.state = {
      chatId: this._props.chatId,
      context: null,
      session: null,
      settings: { ...DEFAULT_SETTINGS },
      messages: [],
      streaming: false,
      busy: false,
      frames: { character: null, persona: null },
      charSrc: null,
      userSrc: null,
      setupOpen: true,
      previewOpen: false,
      lastAssistantCount: 0,
      group: null,
      activeId: null,
      participantFrames: {},
      groupBriefs: {},
      groupStart: {},
    };

    this.bind();
    await this.load();
    // A quiet build (launcher menu) must not put the call on screen; open() shows it.
    this._overlay.style.display = "none";
  }

  async load() {
    const { chatId } = this.state;
    try {
      const data = await api(`/api/candid/context/${encodeURIComponent(chatId)}`);
      this.state.context = data;
      this.state.session = data.session;
      const savedSettings = data.session.settings || {};
      // "Remember for this chat" off means the look was for that call only.
      const normalizeCamera = (value) => (value === "phone-propped" ? "phone-propped-v" : value);
      this.state.settings = (
        savedSettings.remember === false
          ? { ...DEFAULT_SETTINGS, remember: false }
          : { ...DEFAULT_SETTINGS, ...savedSettings }
      );
      this.state.settings.herCamera = normalizeCamera(this.state.settings.herCamera);
      this.state.settings.yourCamera = normalizeCamera(this.state.settings.yourCamera);
      this.applyInputHeight();
      this.positionFrame();
      this.positionPip();
      this.applyChatWidth();
      await this.loadStyleProfiles();
      this.state.frames = data.session.frames || { character: null, persona: null };
      this.state.lastAssistantCount = data.session.lastFrameAssistantCount || 0;
      if (this._callJoined === undefined) this._callJoined = !!data.session.active;
      await this.loadGroup();
      const chatName = this.isGroup() ? data.chat?.name || "Candid" : data.character?.name || data.chat?.name || "Candid";
      $("title", this._overlay).textContent = chatName;
      $("chat-name", this._overlay).textContent = chatName;
      $("chat-status", this._overlay).textContent = data.chat?.connectionId ? "" : "";
      $("subtitle", this._overlay).textContent = this.cameraLabel(this.state.settings.herCamera);
      this.populateOutfits();
      await this.loadConnections();
      this.fillForm();
      const messages = await api(`/api/chats/${encodeURIComponent(chatId)}/messages`).catch(() => []);
      this.state.messages = Array.isArray(messages) ? messages : messages.items || [];
      this.renderMessages();
      this.scanActionMessages(true);
      this.setFrames();
      void this.checkFrameRequest();
      if (!data.session?.setupDone) this.state.setupOpen = !this.state.frames.character;
      this.showSetup(this.state.setupOpen);
      this.showTrackedState(this.state.session?.brief);
      this.setStatus(data.imageConnectionId ? "Ready." : "No image model set for this chat.");
      this._callLive = !!data.session?.active;
      this.renderLauncherIcon();
    } catch (error) {
      this.setStatus("Load failed: " + error.message);
    }
  }

  cameraLabel(camera) {
    if (camera === "phone-propped-v") return "phone, propped upright";
    if (camera === "phone-propped-h") return "phone, propped sideways";
    if (camera === "phone-handheld") return "phone, handheld";
    return "laptop webcam";
  }

  bind() {
    // Only the red hang-up ends a call. Closing drops back to the chat with the
    // call still live, so the character's context keeps the camera on.
    $("close", this._overlay).addEventListener("click", () => {
      this._overlay.style.display = "none";
      this.showLauncher(true);
      // Pull anything new into the overlay and push what the overlay wrote back
      // into ME's message cache so both views show the same conversation.
      void this.reloadMessages().catch(() => null);
      HOST?.queryClient?.invalidateQueries?.({ queryKey: ["chats", "messages", this.state.chatId] });
    });
    $("settings", this._overlay).addEventListener("click", () => {
      this.fillForm();
      this.showSetup(true);
    });
    $("setup-close", this._overlay).addEventListener("click", () => this.closeSetup());
    $("setup-cancel", this._overlay).addEventListener("click", () => this.closeSetup());
    this._onKeyDown = (event) => {
      if (event.key === "Escape" && this.state.setupOpen) {
        event.preventDefault();
        this.closeSetup();
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (!this._overlay || this._overlay.style.display === "none") return;
      if (this.state.setupOpen || this.state.streaming) return;
      const target = event.target;
      if (
        target &&
        (target.tagName === "TEXTAREA" ||
          target.tagName === "INPUT" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      )
        return;
      const transcript = $("transcript", this._overlay);
      const messages = [...transcript.querySelectorAll(".msg")];
      const last = messages[messages.length - 1];
      if (!last || !last.classList.contains("assistant")) return;
      const id = last.dataset.id;
      if (!id) return;
      const count = Number(last.dataset.swipeCount || 1);
      const active = Number(last.dataset.swipeIndex || 0);
      if (event.key === "ArrowLeft") {
        if (active <= 0) return;
        event.preventDefault();
        this.setSwipe(id, active - 1);
        return;
      }
      if (active < count - 1) {
        event.preventDefault();
        this.setSwipe(id, active + 1);
        return;
      }
      // Holding the key must not queue a pile of regenerations.
      if (event.repeat) return;
      event.preventDefault();
      this.swipeMessage(id);
    };
    document.addEventListener("keydown", this._onKeyDown);
    // The overlay is a fixed element; follow the visual viewport so a phone
    // keyboard does not push the composer out of reach.
    // Follow the chat column, not the viewport, so ME's side panels push the
    // call aside instead of being drawn underneath it.
    this._onViewport = () => {
      if (!this._overlay || this._overlay.style.display === "none") return;
      const area = this.closest(".mari-chat-area") || document.querySelector(".mari-chat-area");
      const rect = area
        ? area.getBoundingClientRect()
        : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
      if (!rect.width || !rect.height) return;
      const vv = window.visualViewport;
      const keyboard = Boolean(vv && vv.height < window.innerHeight - 80);
      const top = Math.round(rect.top);
      const style = this._overlay.style;
      const block = this._overlay.offsetParent;
      const origin = block ? block.getBoundingClientRect() : { left: 0, top: 0 };
      style.left = `${Math.round(rect.left - origin.left)}px`;
      style.top = `${Math.round(top - origin.top)}px`;
      style.width = `${Math.round(rect.width)}px`;
      style.height = `${keyboard ? Math.max(240, Math.round(vv.height - top)) : Math.round(rect.height)}px`;
      style.right = "auto";
      style.bottom = "auto";
      const key = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
      if (key !== this._paneKey) {
        this._paneKey = key;
        if (!Number(this.state?.settings?.frameScale)) this.applyFrameSize();
        else this.positionFrame();
      }
      this.positionPip();
      if (!this._resizingChat) this.applyChatWidth();
    };
    const tick = () => {
      this._raf = requestAnimationFrame(tick);
    // A hidden tab throttles animation frames, so the size must not depend on
    // them alone: size once here, and again whenever the chat column changes.
    if (!this._viewBound) {
      this._viewBound = true;
      window.addEventListener("resize", this._onViewport);
      if (window.visualViewport) window.visualViewport.addEventListener("resize", this._onViewport);
      if (typeof ResizeObserver !== "undefined") {
        const area = this.closest(".mari-chat-area");
        if (area) {
          this._areaObserver = new ResizeObserver(() => this._onViewport());
          this._areaObserver.observe(area);
        }
      }
    }
    this._onViewport();
      this._onViewport();
    };
    this._raf = requestAnimationFrame(tick);
    // A hidden tab throttles animation frames, so the size must not depend on
    // them alone: size once here, and again whenever the chat column changes.
    if (!this._viewBound) {
      this._viewBound = true;
      window.addEventListener("resize", this._onViewport);
      if (window.visualViewport) window.visualViewport.addEventListener("resize", this._onViewport);
      if (typeof ResizeObserver !== "undefined") {
        const area = this.closest(".mari-chat-area");
        if (area) {
          this._areaObserver = new ResizeObserver(() => this._onViewport());
          this._areaObserver.observe(area);
        }
      }
    }
    this._onViewport();
    $("agent-on", this._overlay).addEventListener("change", (event) => this.setAgentEnabled(event.target.checked));
    $("reset", this._overlay).addEventListener("click", () => this.reset());
    $("screenshot", this._overlay).addEventListener("click", () => this.screenshot());
    this.makeDraggable($("frame-box", this._overlay), "framePoint", () => this.positionFrame());
    const pip = this._overlay.querySelector(".pip");
    this.makeDraggable(pip, "pipPoint", () => this.positionPip());
    const strip = $("group-strip", this._overlay);
    this.makeGroupStripDraggable(strip);
    $("trigger-char", this._overlay)?.addEventListener("click", () => {
      const menu = $("trigger-menu", this._overlay);
      if (!menu) return;
      menu.classList.toggle("show");
    });
    pip?.addEventListener("dragstart", (event) => event.preventDefault());
    pip?.querySelectorAll("img").forEach((img) => {
      img.draggable = false;
    });
    $("frame-handle", this._overlay).addEventListener("pointerdown", (event) => this.startFrameResize(event));
    $("pip-handle", this._overlay).addEventListener("pointerdown", (event) => this.startPipResize(event));
    $("pip-handle", this._overlay).addEventListener("dblclick", (event) => {
      event.stopPropagation();
      this.state.settings.pipScale = null;
      this.applyPipSize();
      void this.savePipScale();
    });
    $("frame-handle", this._overlay).addEventListener("dblclick", () => {
      this.state.settings.frameScale = null;
      this.applyFrameSize();
      void this.saveFrameScale();
    });
    $("refresh", this._overlay).addEventListener("click", () => {
      if (this.isGroup()) this.refreshGroupAll();
      else this.refresh("both");
    });
    $("refresh-char", this._overlay).addEventListener("click", () => this.refresh("char"));
    $("refresh-user", this._overlay).addEventListener("click", () => this.refresh("user"));
    $("refresh-cancel", this._overlay).addEventListener("click", () => this.cancel());
    // Character side: everything about their camera lives beside their frame.
    $("her-camera", this._overlay).addEventListener("change", async (event) => {
      this.state.settings = { ...this.state.settings, herCamera: event.target.value };
      $("subtitle", this._overlay).textContent = this.cameraLabel(this.state.settings.herCamera);
      await this.saveSettings();
      this.refresh("char");
    });
    $("framing", this._overlay).addEventListener("change", async (event) => {
      const value = event.target.value;
      $("custom-wrap", this._overlay).style.display = value === "custom" ? "" : "none";
      this.state.settings = { ...this.state.settings, framing: value };
      await this.saveSettings();
      if (value !== "custom") this.refresh("char");
    });
    let framingTimer = null;
    for (const [id, key] of [["her-fresh", "herFreshPrompt"], ["your-fresh", "yourFreshPrompt"]]) {
      $(id, this._overlay).addEventListener("change", () => {
        this.state.settings = { ...this.state.settings, [key]: !!$(id, this._overlay).checked };
        this.setStatus($(id, this._overlay).checked ? "A new prompt is built for every draw on that side." : "That side reuses its prompt.");
        void this.saveSettings();
      });
    }
    for (const el of this._overlay.querySelectorAll("[data-state]")) {
      const key = el.dataset.state;
      const side = key.startsWith("your-") ? "user" : "character";
      const isPose = key.endsWith("-pose");
      // Typing marks the field as owned by the user; it stays that way until the
      // edit has been stored, so a redraw in the meantime cannot overwrite it.
      el.addEventListener("input", () => {
        el.dataset.dirty = "1";
        this.state.settings = { ...this.state.settings, sceneAdjusted: true };
      });
      el.addEventListener("change", () => {
        for (const twin of this._overlay.querySelectorAll(`[data-state="${key}"]`)) {
          if (twin !== el) {
            twin.value = el.value;
            twin.dataset.dirty = "1";
          }
        }
        this.state.settings = { ...this.state.settings, sceneAdjusted: true };
        if (isPose && !this.isGroup()) void this.saveSettings();
        else {
          void this.saveSettings();
          void this.pushTrackedState(side);
        }
      });
    }
    $("custom-framing", this._overlay).addEventListener("input", () => {
      clearTimeout(framingTimer);
      framingTimer = setTimeout(async () => {
        this.state.settings = { ...this.state.settings, customFraming: $("custom-framing", this._overlay).value.trim() };
        await this.saveSettings();
        this.refresh("char");
      }, 700);
    });
    // Your side mirrors it beside your own frame.
    $("your-camera", this._overlay).addEventListener("change", async (event) => {
      this.state.settings = { ...this.state.settings, yourCamera: event.target.value };
      await this.saveSettings();
      this.refresh("user");
    });
    $("your-framing", this._overlay).addEventListener("change", async (event) => {
      const value = event.target.value;
      $("custom-your-wrap", this._overlay).style.display = value === "custom" ? "" : "none";
      this.state.settings = { ...this.state.settings, yourFraming: value };
      await this.saveSettings();
      if (value !== "custom") this.refresh("user");
    });
    let yourFramingTimer = null;
    $("custom-your-framing", this._overlay).addEventListener("input", () => {
      clearTimeout(yourFramingTimer);
      yourFramingTimer = setTimeout(async () => {
        this.state.settings = {
          ...this.state.settings,
          customYourFraming: $("custom-your-framing", this._overlay).value.trim(),
        };
        await this.saveSettings();
        this.refresh("user");
      }, 700);
    });
    $("prompt-user-open", this._overlay).addEventListener("click", async () => {
      await this.preview();
      $("prompt-user", this._overlay)?.focus();
    });
    $("action-prompt-open", this._overlay)?.addEventListener("click", () => {
      const box = $("action-prompt-text", this._overlay);
      box.value = this.state.settings?.actionPrompt || DEFAULT_ACTION_PROMPT;
      $("action-prompt-panel", this._overlay).classList.add("show");
      box.focus();
    });
    $("action-prompt-reset", this._overlay)?.addEventListener("click", () => {
      $("action-prompt-text", this._overlay).value = DEFAULT_ACTION_PROMPT;
    });
    $("action-prompt-cancel", this._overlay)?.addEventListener("click", () => {
      $("action-prompt-panel", this._overlay).classList.remove("show");
    });
    $("action-prompt-save", this._overlay)?.addEventListener("click", async () => {
      const value = $("action-prompt-text", this._overlay).value.trim();
      this.state.settings = { ...this.state.settings, actionPrompt: value === DEFAULT_ACTION_PROMPT ? "" : value };
      await this.saveSettings();
      $("action-prompt-panel", this._overlay).classList.remove("show");
      this.setStatus("Action prompt saved.");
    });
    $("wardrobe-toggle", this._overlay).addEventListener("click", () => {
      $("wardrobe-panel", this._overlay).classList.toggle("show");
    });
    $("rails-toggle", this._overlay).addEventListener("click", () => {
      this._overlay.querySelector(".rails")?.classList.toggle("show");
    });
    $("send", this._overlay).addEventListener("click", () => this.send());
    $("stop", this._overlay).addEventListener("click", () => this.abortGeneration());
    $("input", this._overlay).addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        this.send();
      }
    });
    $("chat-side", this._overlay).addEventListener("change", () => this.applyChatSide());
    $("split", this._overlay).addEventListener("pointerdown", (event) => this.startChatResize(event));
    $("split", this._overlay).addEventListener("dblclick", () => {
      this.state.settings.chatWidth = null;
      this.applyChatWidth();
      void this.saveSettings();
    });

    $("setup-char", this._overlay)?.addEventListener("change", (event) => {
      this.setGroupActive(event.target.value);
    });
    for (const [id, key] of [["her-ref", "herRef"], ["her-appearance", "herAppearance"]]) {
      $(id, this._overlay)?.addEventListener("change", async (event) => {
        if (!this.isGroup()) return;
        const id2 = this.state.activeId;
        if (!id2) return;
        this.state.groupStart = { ...(this.state.groupStart || {}), [id2]: { ...(this.state.groupStart?.[id2] || {}), [key]: event.target.value } };
        await api(`/api/candid/group/start/${encodeURIComponent(this.state.chatId)}`, {
          method: "POST",
          body: JSON.stringify({ characterId: id2, [key]: event.target.value }),
        }).catch(() => null);
      });
    }
    $("clear-fields", this._overlay)?.addEventListener("click", () => void this.clearAllTextFields());
    $("wardrobe-clear", this._overlay)?.addEventListener("click", () => void this.clearAllTextFields());
    $("wardrobe-populate", this._overlay)?.addEventListener("click", () => void this.populateSceneFields());
    $("scene-populate-settings", this._overlay)?.addEventListener("click", () => void this.populateSceneFields());
    $("defaults", this._overlay).addEventListener("click", () => {
      this.state.settings = { ...DEFAULT_SETTINGS };
      this.fillForm();
    });
    $("preview", this._overlay).addEventListener("click", () => this.preview());
    $("peek-close", this._overlay)?.addEventListener("click", () => this.closePeek());
    $("peek-copy", this._overlay)?.addEventListener("click", () => this.copyPeek());
    $("peek-sent", this._overlay)?.addEventListener("click", () => this.peekPrompt(this.lastAssistantId() || null, false));
    $("peek-current", this._overlay)?.addEventListener("click", () => this.peekPrompt(null, true));
    $("prompt-open", this._overlay).addEventListener("click", () => this.preview());
    $("preview-save", this._overlay).addEventListener("click", () => this.savePromptOverrides(false));
    $("preview-draw", this._overlay).addEventListener("click", () => this.savePromptOverrides(true));
    $("preview-reset", this._overlay).addEventListener("click", () => this.resetPromptOverrides());
    $("preview-clear", this._overlay).addEventListener("click", () => this.clearPromptBoxes());
    $("preview-close", this._overlay).addEventListener("click", () => {
      $("preview-panel", this._overlay).classList.remove("show");
    });
    $("start", this._overlay).addEventListener("click", async () => {
      await this.readForm();
      this.state.setupOpen = false;
      this.showSetup(false);
      await this.saveSettings();
      await this.setCallActive(true);
      if (this.isGroup()) {
        // Opening the overlay marks the call active; only _callJoined (set by a
        // completed join, or found active when the overlay loaded) means the
        // participants are actually in the call.
        if (this._callJoined) this.refreshGroupAll();
        else this.joinGroupCall();
      } else {
        this.refresh("both");
      }
    });
    // OK saves without spending a render.
    $("apply", this._overlay).addEventListener("click", async () => {
      await this.readForm();
      this.state.setupOpen = false;
      this.showSetup(false);
      await this.saveSettings();
      // During a live call OK goes back to the call window. On a cold start it
      // saves without starting a call and drops back to the ME chat.
      if (this._callLive || this.state.session?.active) {
        this.setStatus("Settings saved.");
        return;
      }
      this._overlay.style.display = "none";
      this.showLauncher(true);
      this.setStatus("Settings saved.");
    });
    $("hangup", this._overlay).addEventListener("click", async () => {
      this._joinAbort = true;
      this._callJoined = false;
      this.stopGroupWatch();
      $("trigger-menu", this._overlay)?.classList.remove("show");
      if (this.isGroup()) {
        await api(`/api/candid/group/restore/${encodeURIComponent(this.state.chatId)}`, {
          method: "POST",
          body: JSON.stringify({}),
        }).catch(() => null);
        this.state.participantFrames = {};
        this.state.groupBriefs = {};
        for (const p of this.state.group?.participants || []) p.muted = false;
        if (this._overlay) this.renderGroup();
      }
      this._overlay.style.display = "none";
      this.showLauncher(true);
      this.setStatus("Call ended.");
      this._callLive = false;
      this.renderLauncherIcon();
      await this.setCallActive(false);
      try {
        await this.reloadMessages();
      } catch {
        /* the note shows on the next open either way */
      }
      // The server drops the frame files; the view drops them too, so the next
      // call starts from an empty camera and draws again.
      this.state.frames = { character: null, persona: null };
      this.state.setupOpen = true;
      for (const id of ["char-img", "user-img"]) {
        const img = $(id, this._overlay);
        if (!img) continue;
        img.removeAttribute("src");
        img.classList.remove("ready");
      }
      $("char-empty", this._overlay).style.display = "";
      $("user-empty", this._overlay).style.display = "";
      $("frame-box", this._overlay)?.classList.remove("ready");
      $("frame-handle", this._overlay)?.classList.remove("show");
    });
    $("size", this._overlay).addEventListener("change", () => {
      $("custom-size", this._overlay).style.display =
        $("size", this._overlay).value === "custom" ? "flex" : "none";
    });
    const grip = $("input-grip", this._overlay);
    const inputBox = $("input", this._overlay);
    if (grip && inputBox) {
      let drag = null;
      grip.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        drag = { y: event.clientY, height: inputBox.offsetHeight };
        try {
          grip.setPointerCapture(event.pointerId);
        } catch {
          /* synthetic pointer: dragging still works */
        }
        event.preventDefault();
      });
      grip.addEventListener("pointermove", (event) => {
        if (!drag) return;
        const paneHeight = this._overlay.querySelector(".main")?.getBoundingClientRect().height || 600;
        const max = Math.max(80, Math.min(320, Math.round(paneHeight * 0.5)));
        const height = Math.min(Math.max(44, drag.height + (drag.y - event.clientY)), max);
        inputBox.style.height = `${Math.round(height)}px`;
        drag.height = height;
        drag.y = event.clientY;
      });
      const endDrag = () => {
        if (!drag) return;
        drag = null;
        this.state.settings.inputHeight = Math.round(inputBox.offsetHeight);
        void this.saveSettings();
      };
      grip.addEventListener("pointerup", endDrag);
      grip.addEventListener("pointercancel", endDrag);
    }
  }

  showSetup(open) {
    this.state.setupOpen = open;
    if (open) this.renderSetupCharPicker();
    $("setup", this._overlay).classList.toggle("show", open);
    $("setup-title", this._overlay).textContent = this.state.frames.character ? "Call settings" : "Start a Candid call";
    $("start", this._overlay).textContent = this.state.frames.character ? "Apply and redraw" : "Start call";
    // OK is always offered: save and go back to the chat, even before a call exists.
    $("apply", this._overlay).style.display = "";
  }

  closeSetup() {
    this.showSetup(false);
    this.fillForm();
  }

  setStatus(text) {
    $("status", this._overlay).textContent = text;
    this.renderCadence();
  }

  /** Both frames draw at once, so one shared line has to name both of them. */
  drawStatus(side, name) {
    this._drawing = { ...(this._drawing || {}), [side]: name || null };
    const names = Object.values(this._drawing).filter(Boolean);
    if (names.length === 2) this.setStatus(`Drawing ${names[0]} and ${names[1]}...`);
    else if (names.length === 1) this.setStatus(`Drawing ${names[0]}...`);
  }

  doneDrawing(side, text) {
    this._drawing = { ...(this._drawing || {}), [side]: null };
    if (!Object.values(this._drawing).filter(Boolean).length) this.setStatus(text);
  }

  /** Frames refresh on replies, so the only honest countdown is replies remaining. */
  cadenceText() {
    const every = Number(this.state.settings?.refreshEvery) || 0;
    if (every <= 0) return "Manual refresh only";
    const left = every - this.cadenceGap();
    if (left <= 0) return "Next frame on their next reply";
    return `Next frame in ${left} repl${left === 1 ? "y" : "ies"}`;
  }

  renderCadence() {
    const el = $("cadence", this._overlay);
    if (el) el.textContent = this.cadenceText();
  }

  fillForm() {
    const s = this.state.settings;
    $("her-camera", this._overlay).value = s.herCamera;
    $("your-camera", this._overlay).value = s.yourCamera;
    $("her-ref", this._overlay).value = s.herRef;
    $("your-ref", this._overlay).value = s.yourRef;
    $("her-appearance", this._overlay).value = s.herAppearance;
    $("your-appearance", this._overlay).value = s.yourAppearance;
    $("your-framing", this._overlay).value = s.yourFraming || "auto";
    $("chat-side", this._overlay).value = s.chatSide || "right";
    this.applyChatSide();
    $("custom-your-framing", this._overlay).value = s.customYourFraming || "";
    $("custom-your-wrap", this._overlay).style.display = s.yourFraming === "custom" ? "" : "none";
    $("framing", this._overlay).value = s.framing;
    $("custom-framing", this._overlay).value = s.customFraming || "";
    $("custom-wrap", this._overlay).style.display = s.framing === "custom" ? "" : "none";
    $("look", this._overlay).value = s.lookText || "";
    if (this.isGroup()) {
      const id = this.state.activeId;
      const raw = this.state.session?.participants?.[id]?.brief || null;
      const st = this.state.groupBriefs?.[id] || (raw?.character && !raw.outfit ? raw.character : raw) || {};
      for (const el of this._overlay.querySelectorAll('[data-state="initial-location"]')) el.value = st.room || "";
      for (const el of this._overlay.querySelectorAll('[data-state="initial-outfit"]')) el.value = st.outfit || "";
      for (const el of this._overlay.querySelectorAll('[data-state="her-pose"]')) el.value = st.pose || "";
    } else {
      $("initial-location", this._overlay).value = s.initialLocation || "";
      $("initial-outfit", this._overlay).value = s.initialOutfit || "";
    }
    $("your-location", this._overlay).value = s.yourLocation || "";
    $("your-outfit-text", this._overlay).value = s.yourOutfitText || "";
    $("her-fresh", this._overlay).checked = !!s.herFreshPrompt;
    $("your-fresh", this._overlay).checked = !!s.yourFreshPrompt;
    if (!this.isGroup()) $("her-pose", this._overlay).value = s.herPoseText || "";
    $("your-pose", this._overlay).value = s.yourPoseText || "";
    $("size", this._overlay).value = s.size;
    $("refresh-every", this._overlay).value = String(s.refreshEvery || 0);
    $("style-profile", this._overlay).value = s.styleProfileId || "photorealistic";
    $("image-connection", this._overlay).value = this.state.session?.imageConnectionId || "";
    $("chat-connection", this._overlay).value = this.state.session?.conversationConnectionId || "";
    if ($("scene-model", this._overlay)) $("scene-model", this._overlay).value = s.sceneModel || "";
    if ($("outfit-model", this._overlay)) $("outfit-model", this._overlay).value = s.outfitModel || "";
    $("last-frame", this._overlay).checked = s.useLastFrame !== false;
    $("remember", this._overlay).checked = s.remember !== false;
    $("ask-accept", this._overlay).checked = !!s.askToAccept;
    this.showTrackedState(this.state.session?.brief);
    $("custom-width", this._overlay).value = String(s.customWidth || 768);
    $("custom-height", this._overlay).value = String(s.customHeight || 1024);
    $("custom-size", this._overlay).style.display = s.size === "custom" ? "flex" : "none";
    const inputBox = $("input", this._overlay);
    if (inputBox) inputBox.style.height = s.inputHeight ? `${Math.round(s.inputHeight)}px` : "";
    $("agent-on", this._overlay).checked = (this.state.context?.activeAgentIds || []).includes("candid");
    this.populateOutfits();
  }

  populateOutfits() {
    const fill = (select, items, selected) => {
      select.innerHTML = "";
      const add = (value, label) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        select.appendChild(option);
      };
      add("auto", items.length ? "Auto (wardrobe)" : "Auto (model guess)");
      add("none", "No outfit (card as written)");
      for (const item of items) add(item.id, item.name + (item.default ? " (default)" : ""));
      select.value = selected || "auto";
      if (!select.value) select.value = "auto";
    };
  }

  async setAgentEnabled(enabled) {
    const chatId = this.state.chatId;
    const current = Array.isArray(this.state.context?.activeAgentIds) ? this.state.context.activeAgentIds : [];
    const next = enabled
      ? Array.from(new Set([...current, "candid"]))
      : current.filter((id) => id !== "candid");
    try {
      await api(`/api/chats/${encodeURIComponent(chatId)}/metadata`, {
        method: "PATCH",
        body: JSON.stringify({ activeAgentIds: next }),
      });
      if (this.state.context) this.state.context.activeAgentIds = next;
      if (!enabled) {
        this.setStatus("Candid removed from this chat.");
        if (this._launcher) this._launcher.style.display = "none";
        this.showSetup(false);
        if (this._overlay) this._overlay.style.display = "none";
      }
    } catch (error) {
      this.setStatus("Could not update the agent list: " + error.message);
      $("agent-on", this._overlay).checked = !enabled;
    }
  }

  async readForm() {
    const s = this.state.settings;
    const next = {
      ...s,
      herCamera: $("her-camera", this._overlay).value,
      yourCamera: $("your-camera", this._overlay).value,
      yourFraming: $("your-framing", this._overlay).value,
      chatSide: $("chat-side", this._overlay).value,
      customYourFraming: $("custom-your-framing", this._overlay).value.trim(),
      herRef: this.isGroup() ? s.herRef : $("her-ref", this._overlay).value,
      yourRef: $("your-ref", this._overlay).value,
      herAppearance: this.isGroup() ? s.herAppearance : $("her-appearance", this._overlay).value,
      yourAppearance: $("your-appearance", this._overlay).value,
      herOutfit: "auto",
      yourOutfit: "auto",
      framing: $("framing", this._overlay).value,
      customFraming: $("custom-framing", this._overlay).value.trim(),
      lookText: $("look", this._overlay).value.trim(),
      // In a group the boxes show the focused character's own state; they are
      // saved per character and must not leak into the shared one-to-one settings.
      initialLocation: this.isGroup() ? s.initialLocation || "" : $("initial-location", this._overlay).value.trim(),
      initialOutfit: this.isGroup() ? s.initialOutfit || "" : $("initial-outfit", this._overlay).value.trim(),
      yourLocation: $("your-location", this._overlay).value.trim(),
      yourOutfitText: $("your-outfit-text", this._overlay).value.trim(),
      herFreshPrompt: !!$("her-fresh", this._overlay).checked,
      yourFreshPrompt: !!$("your-fresh", this._overlay).checked,
      herPoseText: $("her-pose", this._overlay).value.trim(),
      yourPoseText: $("your-pose", this._overlay).value.trim(),
      size: $("size", this._overlay).value,
      refreshEvery: Math.min(
        50,
        Math.max(0, Number.parseInt($("refresh-every", this._overlay).value, 10) || 0),
      ),
      styleProfileId: $("style-profile", this._overlay).value,
      sceneModel: $("scene-model", this._overlay)?.value || "",
      outfitModel: $("outfit-model", this._overlay)?.value || "",
      useLastFrame: $("last-frame", this._overlay).checked,
      remember: $("remember", this._overlay).checked,
      askToAccept: $("ask-accept", this._overlay).checked,
      actionPrompt: s.actionPrompt || "",
      customWidth: Math.min(
        2048,
        Math.max(256, Number.parseInt($("custom-width", this._overlay).value, 10) || 768),
      ),
      customHeight: Math.min(
        2048,
        Math.max(256, Number.parseInt($("custom-height", this._overlay).value, 10) || 1024),
      ),
    };
    this.state.settings = next;
    $("subtitle", this._overlay).textContent = this.cameraLabel(next.herCamera);
    return next;
  }

  async loadConnections() {
    const rows = await api("/api/connections").catch(() => []);
    const list = Array.isArray(rows) ? rows : rows.connections || rows.items || [];
    const image = list.filter((c) => c.provider === "image_generation");
    const chat = list.filter((c) => c.provider !== "image_generation");
    const fill = (id, items, selected) => {
      const select = $(id, this._overlay);
      select.innerHTML = '<option value="">Chat default</option>';
      for (const item of items) {
        const option = document.createElement("option");
        option.value = item.id;
        option.textContent = item.name || item.model || item.id;
        select.appendChild(option);
      }
      select.value = selected || "";
    };
    fill("image-connection", image, this.state.session?.imageConnectionId);
    fill("chat-connection", chat, this.state.session?.conversationConnectionId);
    fill("scene-model", chat, this.state.settings?.sceneModel);
    fill("outfit-model", chat, this.state.settings?.outfitModel);
    this.state.connections = { image, chat };
  }

  async saveSettings() {
    const body = {
      settings: this.state.settings,
      imageConnectionId: $("image-connection", this._overlay).value || null,
      conversationConnectionId: $("chat-connection", this._overlay).value || null,
    };
    const res = await api(`/api/candid/settings/${encodeURIComponent(this.state.chatId)}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    this.state.session = res.session;
    const context = await api(`/api/candid/context/${encodeURIComponent(this.state.chatId)}`).catch(() => null);
    if (context) {
      this.state.context = context;
      this.setStatus(context.imageConnectionId ? "Ready." : "No image model set for this chat.");
    }
    return res;
  }

  async reset() {
    const ok = await this.confirmDialog({
      title: "Reset this call?",
      message: "Frames and call settings for this chat are cleared. The messages stay.",
      confirmLabel: "Reset",
      danger: true,
    });
    if (!ok) return;
    await api(`/api/candid/reset/${encodeURIComponent(this.state.chatId)}`, { method: "POST", body: "{}" });
    this.state.settings = { ...DEFAULT_SETTINGS };
    this.state.frames = { character: null, persona: null };
    this.state.charSrc = null;
    this.state.userSrc = null;
    $("char-img", this._overlay).removeAttribute("src");
    $("user-img", this._overlay).removeAttribute("src");
    $("char-img", this._overlay).classList.remove("ready");
    $("user-img", this._overlay).classList.remove("ready");
    $("char-empty", this._overlay).style.display = "";
    $("user-empty", this._overlay).style.display = "";
    this.fillForm();
    this.showSetup(true);
    this.setStatus("Scene reset.");
  }

  /** Draw the frame at its native pixels unless it would not fit, then fit. */
  applyFrameSize() {
    const img = $("char-img", this._overlay);
    const box = $("frame-box", this._overlay);
    if (!img || !box || !img.naturalWidth) return;
    const video = this._overlay.querySelector(".video");
    const rect = video.getBoundingClientRect();
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    let scale = Number(this.state.settings.frameScale);
    if (!Number.isFinite(scale) || scale <= 0) {
      scale = Math.min(1, rect.width / natW, (rect.height - 90) / natH);
    }
    scale = Math.max(0.1, Math.min(3, scale));
    this._frameScale = scale;
    box.style.width = `${Math.round(natW * scale)}px`;
    box.style.height = `${Math.round(natH * scale)}px`;
    this.positionFrame();
    this.applyPipSize();
  }

  /** Your image is drawn at half the character frame's scale by default; the grip changes it. */
  applyPipSize() {
    const pip = this._overlay?.querySelector(".pip");
    const img = $("user-img", this._overlay);
    if (!pip || !img) return;
    if (!img.naturalWidth || !img.naturalHeight) {
      pip.classList.remove("has-frame");
      pip.style.width = "";
      pip.style.height = "";
      return;
    }
    const video = this._overlay.querySelector(".video");
    const pane = video ? video.getBoundingClientRect() : { width: 0, height: 0 };
    let base = this._frameScale;
    if (!Number.isFinite(base) || base <= 0) {
      base = Math.min(1, (pane.width * 0.5 || 640) / img.naturalWidth, (pane.height * 0.5 || 640) / img.naturalHeight);
    }
    const factor = Number(this.state.settings?.pipScale);
    const scale = (Number.isFinite(factor) && factor > 0 ? factor : 0.5) * base;
    const width = Math.max(48, Math.round(img.naturalWidth * scale));
    const height = Math.max(48, Math.round(img.naturalHeight * scale));
    pip.classList.add("has-frame");
    pip.style.width = `${width}px`;
    pip.style.height = `${height}px`;
    this.positionPip();
  }

  startPipResize(event) {
    event.preventDefault();
    event.stopPropagation();
    const img = $("user-img", this._overlay);
    if (!img?.naturalWidth) return;
    const startX = event.clientX;
    const startFactor = Number(this.state.settings.pipScale) > 0 ? Number(this.state.settings.pipScale) : 0.5;
    const base = this._frameScale > 0 ? this._frameScale : 1;
    const denom = Math.max(1, img.naturalWidth * base);
    const move = (moveEvent) => {
      const factor = Math.max(0.15, Math.min(2, startFactor + (moveEvent.clientX - startX) / denom));
      this.state.settings.pipScale = Number(factor.toFixed(3));
      this.applyPipSize();
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      void this.savePipScale();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  async savePipScale() {
    try {
      await api(`/api/candid/settings/${encodeURIComponent(this.state.chatId)}`, {
        method: "POST",
        body: JSON.stringify({ settings: { pipScale: this.state.settings.pipScale } }),
      });
    } catch {
      /* the size still applies for this session */
    }
  }

  startFrameResize(event) {
    event.preventDefault();
    const img = $("char-img", this._overlay);
    if (!img?.naturalWidth) return;
    const startX = event.clientX;
    const startScale = this._frameScale || 1;
    const natW = img.naturalWidth;
    const move = (moveEvent) => {
      const scale = Math.max(0.1, Math.min(3, startScale + (moveEvent.clientX - startX) / natW));
      this.state.settings.frameScale = Number(scale.toFixed(3));
      this.applyFrameSize();
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      void this.saveFrameScale();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  async saveFrameScale() {
    try {
      await api(`/api/candid/settings/${encodeURIComponent(this.state.chatId)}`, {
        method: "POST",
        body: JSON.stringify({ settings: { frameScale: this.state.settings.frameScale } }),
      });
    } catch {
      /* the size still applies for this session */
    }
  }

  setFrames() {
    const { character, persona } = this.state.frames || {};
    if (this.isGroup()) {
      this.renderGroup();
    } else if (character?.filePath) {
      const img = $("char-img", this._overlay);
      const box = $("frame-box", this._overlay);
      const ready = () => {
        box.classList.add("ready");
        this.applyFrameSize();
        $("frame-handle", this._overlay).classList.add("show");
      };
      img.onload = ready;
      img.src = `/api/candid/frame/${encodeURIComponent(this.state.chatId)}/character?t=${encodeURIComponent(character.createdAt || "")}`;
      img.classList.add("ready");
      $("char-empty", this._overlay).style.display = "none";
      if (img.complete && img.naturalWidth) ready();
    }
    if (persona?.filePath) {
      const img = $("user-img", this._overlay);
      img.onload = () => this.applyPipSize();
      img.src = `/api/candid/frame/${encodeURIComponent(this.state.chatId)}/persona?t=${encodeURIComponent(persona.createdAt || "")}`;
      img.classList.add("ready");
      $("user-empty", this._overlay).style.display = "none";
      if (img.complete && img.naturalWidth) this.applyPipSize();
    } else {
      const pip = this._overlay?.querySelector(".pip");
      if (pip) {
        pip.classList.remove("has-frame");
        pip.style.width = "";
        pip.style.height = "";
      }
    }
  }

  renderMessages() {
    const transcript = $("transcript", this._overlay);
    transcript.innerHTML = "";
    const recent = this.state.messages.filter((m) => m.role === "user" || m.role === "assistant").slice(-60);
    const lastAssistant = [...recent].reverse().find((m) => m.role === "assistant");
    for (const message of recent) {
      const bubble = document.createElement("div");
      bubble.className = "msg " + (message.role === "user" ? "user" : "assistant");
      bubble.dataset.id = message.id;
      bubble.dataset.swipeCount = String(Math.max(1, Number(message.swipeCount || 1)));
      bubble.dataset.swipeIndex = String(Number(message.activeSwipeIndex || 0));
      const name = document.createElement("span");
      name.className = "name";
      const speaker = message.role === "assistant" && message.characterId ? this.participant(message.characterId) : null;
      name.textContent =
        message.role === "user"
          ? this.state.context?.persona?.name || "You"
          : speaker?.name || this.state.context?.character?.name || "Character";
      let time = null;
      const stamp = message.createdAt || message.created_at || message.timestamp || message.at || null;
      if (stamp) {
        const when = new Date(stamp);
        if (!Number.isNaN(when.getTime())) {
          time = document.createElement("span");
          time.className = "msg-time";
          time.textContent = when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        }
      }
      const text = document.createElement("span");
      text.className = "body";
      const body = stripTags(message.content);
      const shown = (
        message.role === "assistant"
          ? stripNamePrefix(body, speaker?.name || this.state.context?.character?.name)
          : body
      ).slice(0, 5000);
      this.fillWithActions(text, shown);
      bubble.append(name, ...(time ? [time] : []), text);
      bubble.appendChild(this.messageActions(message, message.id === lastAssistant?.id, bubble));
      transcript.appendChild(bubble);
    }
    transcript.scrollTop = transcript.scrollHeight;
  }

  /** `=like this=` stays in the text, italic and dimmed: it is the stage direction. */
  fillWithActions(el, text) {
    const pattern = /=([^=\n]{1,400})=/g;
    let last = 0;
    let match;
    while ((match = pattern.exec(text))) {
      if (match.index > last) el.appendChild(document.createTextNode(text.slice(last, match.index)));
      const act = document.createElement("span");
      act.className = "act";
      act.textContent = match[0];
      el.appendChild(act);
      last = match.index + match[0].length;
    }
    if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
  }

  messageActions(message, isLastAssistant, bubble) {
    const actions = document.createElement("div");
    actions.className = "msg-actions";
    const iconPaths = {
      "chevron-left": ["m15 18-6-6 6-6"],
      "chevron-right": ["m9 18 6-6-6-6"],
      "refresh-cw": [
        "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8",
        "M21 3v5h-5",
        "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16",
        "M8 16H3v5",
      ],
      pencil: [
        "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z",
        "m15 5 4 4",
      ],
      eye: [
        "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0",
        "M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
      ],
      "trash-2": [
        "M10 11v6",
        "M14 11v6",
        "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6",
        "M3 6h18",
        "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
      ],
    };
    const icon = (name) => {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "2");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      svg.setAttribute("aria-hidden", "true");
      for (const d of iconPaths[name] || []) {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", d);
        svg.appendChild(path);
      }
      return svg;
    };
    const makeIcon = (name, title, handler) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "icon-btn";
      button.title = title;
      button.setAttribute("aria-label", title);
      button.appendChild(icon(name));
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        handler();
      });
      return button;
    };
    const isAssistant = message.role === "assistant";
    const count = Math.max(1, Number(message.swipeCount || 1));
    const active = Number(message.activeSwipeIndex || 0);
    // Same control as Conversation mode: the right chevron walks the swipes and
    // generates a new one once you are on the last.
    if (isAssistant && (count > 1 || isLastAssistant)) {
      const previous = makeIcon("chevron-left", "Previous swipe", () => this.setSwipe(message.id, active - 1));
      previous.disabled = active <= 0;
      const next = makeIcon(
        "chevron-right",
        active < count - 1 ? "Next swipe" : "Generate a new swipe",
        () => {
          if (active < count - 1) this.setSwipe(message.id, active + 1);
          else if (isLastAssistant) this.swipeMessage(message.id);
        },
      );
      next.disabled = active >= count - 1 && !isLastAssistant;
      const label = document.createElement("span");
      label.className = "swipe-label";
      label.textContent = `${active + 1}/${count}`;
      actions.append(previous, label, next);
    }
    if (isAssistant && isLastAssistant) {
      actions.append(makeIcon("refresh-cw", "Regenerate reply", () => this.swipeMessage(message.id)));
    }
    // ME puts the peek control under each character reply; here it opens the same prompt as sent.
    if (isAssistant) {
      actions.append(makeIcon("eye", "Peek at the prompt behind this reply", () => this.peekPrompt(message.id)));
    }
    actions.append(makeIcon("pencil", "Edit message", () => this.beginEdit(bubble, message)));
    actions.append(makeIcon("trash-2", "Delete message", () => this.deleteMessage(message.id)));
    return actions;
  }

  beginEdit(bubble, message) {
    if (bubble.querySelector("textarea")) return;
    const body = bubble.querySelector(".body");
    if (!body) return;
    bubble.classList.add("editing");
    const area = document.createElement("textarea");
    area.className = "msg-edit";
    area.value = message.content || "";
    area.rows = Math.min(8, Math.max(2, Math.ceil(String(message.content || "").length / 70)));
    const actions = document.createElement("div");
    actions.className = "msg-actions";
    const save = document.createElement("button");
    save.textContent = "Save";
    save.title = "Save the edited message";
    const cancel = document.createElement("button");
    cancel.textContent = "Cancel";
    cancel.title = "Discard the edit";
    actions.append(save, cancel);
    body.replaceWith(area);
    const existing = bubble.querySelector(".msg-actions");
    if (existing) existing.replaceWith(actions);
    else bubble.appendChild(actions);
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
    cancel.addEventListener("click", () => this.renderMessages());
    save.addEventListener("click", async () => {
      const content = area.value.trim();
      if (!content) return;
      save.disabled = true;
      this.setStatus("Saving message...");
      try {
        await api(`/api/chats/${encodeURIComponent(this.state.chatId)}/messages/${encodeURIComponent(message.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ content }),
        });
        await this.reloadMessages();
        this.setStatus("Message updated.");
      } catch (error) {
        this.setStatus("Edit failed: " + error.message);
        save.disabled = false;
      }
    });
  }

  confirmDialog({ title, message, confirmLabel = "Confirm", danger = false }) {
    return new Promise((resolve) => {
      const wrap = document.createElement("div");
      wrap.className = "confirm";
      wrap.innerHTML = `
        <div class="confirm-card" role="dialog" aria-modal="true">
          <h2></h2>
          <p></p>
          <div class="confirm-actions">
            <button type="button" class="ghost" data-cancel>Cancel</button>
            <button type="button" class="${danger ? "danger" : "primary"}" data-confirm></button>
          </div>
        </div>`;
      wrap.querySelector("h2").textContent = title;
      wrap.querySelector("p").textContent = message;
      wrap.querySelector("[data-confirm]").textContent = confirmLabel;
      const close = (value) => {
        document.removeEventListener("keydown", onKey, true);
        wrap.remove();
        resolve(value);
      };
      const onKey = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close(false);
        } else if (event.key === "Enter") {
          event.preventDefault();
          close(true);
        }
      };
      wrap.querySelector("[data-cancel]").addEventListener("click", () => close(false));
      wrap.querySelector("[data-confirm]").addEventListener("click", () => close(true));
      wrap.addEventListener("click", (event) => {
        if (event.target === wrap) close(false);
      });
      document.addEventListener("keydown", onKey, true);
      this._overlay.appendChild(wrap);
      wrap.querySelector("[data-confirm]").focus();
    });
  }

  async deleteMessage(id) {
    const ok = await this.confirmDialog({
      title: "Delete this message?",
      message: "It will be removed from the chat. This cannot be undone.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    this.setStatus("Deleting message...");
    await api(`/api/chats/${encodeURIComponent(this.state.chatId)}/messages/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    await this.reloadMessages();
    this.setStatus("Message deleted.");
  }

  async setSwipe(id, index) {
    this.setStatus("Switching swipe...");
    await api(`/api/chats/${encodeURIComponent(this.state.chatId)}/messages/${encodeURIComponent(id)}/active-swipe`, {
      method: "PUT",
      body: JSON.stringify({ index }),
    });
    await this.reloadMessages();
    this.setStatus("Swipe " + (index + 1) + ".");
  }

  async swipeMessage(id) {
    if (this.state.streaming) return;
    this.state.streaming = true;
    this.showStreaming(true);
    this.setStatus("Writing another reply...");
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-marinara-csrf": "1" },
        credentials: "include",
        body: JSON.stringify({
          chatId: this.state.chatId,
          regenerateMessageId: id,
          streaming: true,
          skipPresenceDelay: true,
        }),
      });
      if (res.status === 409) {
        await this.recoverReply();
        return;
      }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const read = await reader.read();
        if (read.done) break;
        buffer += decoder.decode(read.value, { stream: true });
        let split;
        while ((split = buffer.indexOf("\n\n")) >= 0) {
          const chunk = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          for (const line of chunk.split("\n")) {
            if (!line.startsWith("data: ")) continue;
            const raw = line.slice(6).trim();
            if (!raw || raw === "[DONE]") continue;
            let event;
            try {
              event = JSON.parse(raw);
            } catch {
              continue;
            }
            if (event.type === "token" && event.data) this.setStatus("Receiving reply...");
          }
        }
      }
      await this.reloadMessages();
      this.setStatus("New swipe ready.");
    } catch (error) {
      this.setStatus("Swipe failed: " + error.message);
    } finally {
      this.state.streaming = false;
      this.showStreaming(false);
    }
  }

  /** Any `=...=` in a message: `=action=` on a character reply asks for a new frame. */
  extractActions(text) {
    const found = [];
    for (const match of String(text || "").matchAll(/=([^=\n]{1,400})/g)) {
      const value = match[1].trim();
      if (value) found.push(value);
    }
    return found;
  }

  /** Notice a new `=action=` in an assistant reply and draw her doing it.
   *  Returns true when a draw was scheduled. Only moves forward through the
   *  transcript: a stale reload that still ends at the previous action must not
   *  ask for that old frame again. */
  scanActionMessages(initial = false) {
    if (!this.state?.chatId) return false;
    const messages = Array.isArray(this.state.messages) ? this.state.messages : [];
    let latest = null;
    let latestIndex = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.role === "assistant" && this.extractActions(m.content).length) {
        latest = m;
        latestIndex = i;
        break;
      }
    }
    if (initial) {
      this._lastActionMessageId = latest?.id || null;
      this._lastActionIndex = latestIndex;
      return false;
    }
    if (!latest) return false;
    if (this._lastActionIndex === undefined) {
      this._lastActionMessageId = latest.id;
      this._lastActionIndex = latestIndex;
      return false;
    }
    if (latest.id === this._lastActionMessageId || latestIndex <= this._lastActionIndex) return false;
    this._lastActionMessageId = latest.id;
    this._lastActionIndex = latestIndex;
    const action = this.extractActions(latest.content).join("; ");
    const characterId = this.isGroup() ? latest.characterId || this.state.activeId : null;
    void this.applyActionAndDraw(action, characterId);
    return true;
  }

  async applyActionAndDraw(action, characterId) {
    if (!action || this.state.busy || this.state.streaming || this._joining) {
      if (action) this._pendingAction = { action, characterId };
      return;
    }
    const chatId = this.state.chatId;
    const active = !this.isGroup() || !characterId || characterId === this.state.activeId;
    const poseEl = this._overlay?.querySelector('[data-state="her-pose"]');
    if (active && poseEl) {
      poseEl.value = action;
      poseEl.dataset.dirty = "1";
    }
    if (this.isGroup() && characterId) {
      const cur = this.state.groupBriefs?.[characterId] || {};
      this.state.groupBriefs = { ...(this.state.groupBriefs || {}), [characterId]: { ...cur, pose: action } };
    } else if (this.state.session?.brief?.character) {
      this.state.session.brief = {
        ...this.state.session.brief,
        character: { ...this.state.session.brief.character, pose: action },
      };
    }
    this.setStatus("They are moving...");
    try {
      await api(`/api/candid/state/${encodeURIComponent(chatId)}`, {
        method: "POST",
        body: JSON.stringify({ side: "character", characterId: this.isGroup() ? characterId : undefined, pose: action }),
      });
    } catch {
      /* the snapshot will still carry the pose box */
    }
    try {
      if (this.isGroup()) await this.redrawParticipant(characterId || this.state.activeId);
      else await this.refresh("char");
    } catch {
      /* the next refresh picks the pose up */
    }
  }

  consumePendingAction() {
    const pending = this._pendingAction;
    if (!pending || this.state.busy || this.state.streaming || this._joining) return;
    this._pendingAction = null;
    void this.applyActionAndDraw(pending.action, pending.characterId);
  }

  /** Any `=...=` in the message is an instruction for one persona render. */
  parseInstruction(text) {
    const found = [];
    const kept = String(text || "").replace(/=([^=\n]{1,400})=/g, (_, inner) => {
      const trimmed = String(inner).trim();
      if (trimmed) found.push(trimmed);
      return trimmed;
    });
    return { text: kept.replace(/[ \t]{2,}/g, " ").trim(), instruction: found.join("; ") };
  }

  async quickUserFrame(instruction) {
    if (!this.state.context?.imageConnectionId) return;
    try {
      await this.renderUser(this.state.session?.brief || null, instruction);
      this.setStatus("Your frame updated.");
    } catch (error) {
      this.setStatus("Your frame failed: " + error.message);
    }
  }

  async retryReply() {
    if (this.state.streaming) return;
    this.state.streaming = true;
    this.showStreaming(true);
    this.setStatus("Asking for a reply...");
    try {
      const body = { chatId: this.state.chatId, streaming: true, skipPresenceDelay: true };
      if (this.state.session?.conversationConnectionId) body.connectionId = this.state.session.conversationConnectionId;
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-marinara-csrf": "1" },
        credentials: "include",
        body: JSON.stringify(body),
      });
      if (res.status === 409) {
        await this.recoverReply();
        return;
      }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      while (true) {
        const read = await reader.read();
        if (read.done) break;
      }
      await this.reloadMessages();
      this.setStatus("Sent.");
    } catch (error) {
      this.setStatus("Retry failed: " + error.message);
    } finally {
      this.state.streaming = false;
      this.showStreaming(false);
    }
  }

  async send() {
    const input = $("input", this._overlay);
    const text = input.value.trim();
    if (!text) {
      const last = this.state.messages[this.state.messages.length - 1];
      if (last?.role === "user") await this.retryReply();
      return;
    }
    if (this.state.streaming) return;
    const parsed = this.parseInstruction(text);
    // Sent exactly as typed, braces and all, so the stage direction stays in the log.
    const outgoing = text;
    input.value = "";
    this.state.streaming = true;
    this.showStreaming(true);
    this.state.messages.push({ id: `local-${Date.now()}`, role: "user", content: outgoing });
    this.renderMessages();
    try {
      const body = {
        chatId: this.state.chatId,
        userMessage: outgoing,
        streaming: true,
        // A live call means the character is present, so skip the "busy at work" presence delay.
        skipPresenceDelay: true,
      };
      // The chat picker overrides the chat's own connection for replies.
      if (this.state.session?.conversationConnectionId) body.connectionId = this.state.session.conversationConnectionId;
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-marinara-csrf": "1" },
        credentials: "include",
        body: JSON.stringify(body),
      });
      if (res.status === 409) {
        // The Engine already has a turn running for this chat; wait for its saved reply.
        await this.recoverReply();
        this.state.streaming = false;
        this.showStreaming(false);
        return;
      }
      if (!res.ok || !res.body) {
        const raw = await res.text().catch(() => "");
        let detail = "";
        try {
          detail = JSON.parse(raw).error || "";
        } catch {
          detail = raw.slice(0, 160);
        }
        throw new Error(`HTTP ${res.status}${detail ? ": " + detail : ""}`);
      }
      if (parsed.instruction) void this.quickUserFrame(parsed.instruction);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let reply = "";
      while (true) {
        const read = await reader.read();
        if (read.done) break;
        buffer += decoder.decode(read.value, { stream: true });
        let split;
        while ((split = buffer.indexOf("\n\n")) >= 0) {
          const chunk = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          for (const line of chunk.split("\n")) {
            if (!line.startsWith("data: ")) continue;
            const raw = line.slice(6).trim();
            if (!raw || raw === "[DONE]") continue;
            let event;
            try {
              event = JSON.parse(raw);
            } catch {
              continue;
            }
            if (event.type === "token" && event.data) {
              reply += event.data;
              this.setStatus("Receiving reply...");
            } else if (event.type === "delayed") {
              const seconds = Math.max(1, Math.round((event.data?.delayMs || 0) / 1000));
              this.setStatus(`They are on their way... ${seconds}s`);
            } else if (event.type === "error") {
              this.setStatus("Error: " + String(event.data || "").slice(0, 180));
            }
          }
        }
      }
      this.state.streaming = false;
      this.showStreaming(false);
      const clean = reply
        .replace(/\[[a-z][a-z0-9_-]*:\{[^\r\n]*?\}\]/gi, "")
        .replace(/\[video_frame\]/gi, "")
        .replace(/[ \t]+\n/g, "\n")
        .trim();
      this.state.messages.push({ id: `local-reply-${Date.now()}`, role: "assistant", content: clean });
      this.renderMessages();
      await this.reloadMessages();
      void this.ensureSceneSynced();
      this.setStatus("Sent.");
      if (this.state.settings.refreshEvery > 0) this.maybeCadence();
    } catch (error) {
      this.state.streaming = false;
      this.showStreaming(false);
      this.setStatus("Send failed: " + error.message);
    }
  }

  showStreaming(on) {
    const stop = $("stop", this._overlay);
    const send = $("send", this._overlay);
    if (stop) stop.style.display = on ? "" : "none";
    if (send) send.disabled = on;
    const transcript = $("transcript", this._overlay);
    let typing = $("typing", this._overlay);
    if (on) {
      if (!typing && transcript) {
        typing = document.createElement("div");
        typing.id = "typing";
        typing.className = "typing";
        typing.innerHTML = "<span></span><span></span><span></span>";
        transcript.appendChild(typing);
        transcript.scrollTop = transcript.scrollHeight;
      }
      this.setStatus("They are writing...");
    } else if (typing) {
      typing.remove();
    }
  }

  /** The Engine keeps a turn running after a stream drops; wait for the saved reply instead of resending. */
  async recoverReply() {
    this.setStatus("They are still replying. Waiting...");
    for (let attempt = 0; attempt < 160; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (!this.state.streaming) return;
      const status = await api(`/api/generate/status/${encodeURIComponent(this.state.chatId)}`).catch(() => null);
      if (status && status.active === false) {
        await this.reloadMessages();
        this.setStatus("Reply recovered.");
        return;
      }
    }
    this.setStatus("Still replying. Press Stop to cancel.");
  }

  async abortGeneration() {
    this.setStatus("Stopping...");
    await api("/api/generate/abort", {
      method: "POST",
      body: JSON.stringify({ chatId: this.state.chatId }),
    }).catch(() => null);
    this.state.streaming = false;
    this.showStreaming(false);
    await this.reloadMessages();
    this.setStatus("Stopped.");
  }

  async reloadMessages() {
    const messages = await api(`/api/chats/${encodeURIComponent(this.state.chatId)}/messages`).catch(() => []);
    this.state.messages = Array.isArray(messages) ? messages : messages.items || [];
    this.renderMessages();
    HOST?.queryClient?.invalidateQueries?.({ queryKey: ["chats", "messages", this.state.chatId] });
    const actionScheduled = this.scanActionMessages();
    this.renderCadence();
    void this.maybeCadence();
    // An =action= reply is the instruction for this draw. Clear any pending
    // conversation-command request so the same reply cannot draw a second time.
    if (actionScheduled) {
      void api(`/api/candid/frame-request/${encodeURIComponent(this.state.chatId)}`, {
        method: "POST",
        body: "{}",
      }).catch(() => null);
    } else {
      void this.checkFrameRequest();
    }
  }

  async checkFrameRequest() {
    if (!this.state.chatId || this.state.busy || this.state.streaming) return;
    try {
      const result = await api(`/api/candid/frame-request/${encodeURIComponent(this.state.chatId)}`, {
        method: "POST",
        body: "{}",
      });
      if (!result?.pending) return;
      this.setStatus("They asked for a new frame...");
      if (!this.state.setupOpen && result.action) {
        let action = String(result.action).trim();
        if (action.startsWith("{")) {
          try {
            const parsed = JSON.parse(action);
            action = String(parsed.action || parsed.pose || parsed.description || "").trim();
          } catch {
            /* use the raw payload as the action */
          }
        }
        await this.applyActionAndDraw(action, null);
      } else if (!this.state.setupOpen) {
        await this.refresh("char");
      }
    } catch {
      /* the call keeps working if the check fails */
    }
  }

  async screenshot() {
    if (!this.state.chatId) return;
    this.setStatus("Saving their frame...");
    try {
      await api(`/api/candid/screenshot/${encodeURIComponent(this.state.chatId)}`, {
        method: "POST",
        body: JSON.stringify({ side: "character" }),
      });
      await this.trimScreenshots(12);
      this.setStatus("Saved to the gallery.");
    } catch (error) {
      this.setStatus("Could not save the frame: " + error.message);
    }
  }

  /** Keep the newest Candid stills and delete older copies through the gallery API. */
  async trimScreenshots(keep = 12) {
    try {
      const rows = await api(`/api/gallery/${encodeURIComponent(this.state.chatId)}`);
      const list = Array.isArray(rows) ? rows : rows.images || rows.items || [];
      const mine = list
        .filter((row) => row.provider === "candid")
        .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
      for (const row of mine.slice(keep)) {
        await api(`/api/gallery/${encodeURIComponent(row.id)}?chatId=${encodeURIComponent(this.state.chatId)}`, {
          method: "DELETE",
        });
      }
    } catch {
      /* retention is best-effort; the still is already saved */
    }
  }

  /** Replies since the frame on screen was drawn. Survives reloads, unlike a session counter. */
  cadenceGap() {
    const count = this.state.messages.filter((m) => m.role === "assistant").length;
    const frames = this.state.frames || {};
    const drawn = Math.max(
      Number(frames.character?.messageCount) || 0,
      Number(frames.persona?.messageCount) || 0,
      Number(this.state.lastAssistantCount) || 0,
    );
    return Math.max(0, count - drawn);
  }

  maybeCadence() {
    const every = Number(this.state.settings.refreshEvery) || 0;
    if (every <= 0 || this._cadenceBusy) return this.renderCadence();
    if (this.cadenceGap() >= every) {
      this._cadenceBusy = true;
      this.renderCadence();
      if (this.isGroup()) {
        void Promise.resolve(this.redrawSpeakers([this.state.activeId])).finally(() => {
          this._cadenceBusy = false;
          this.renderCadence();
        });
        return this.renderCadence();
      }
      void Promise.resolve(this.refresh("both")).finally(() => {
        this._cadenceBusy = false;
        this.renderCadence();
      });
    }
    this.renderCadence();
  }

  personaSettingsSignature() {
    const s = this.state.settings;
    return JSON.stringify({
      camera: s.yourCamera,
      ref: s.yourRef,
      appearance: s.yourAppearance,
      outfit: s.yourOutfit,
      look: normWords(s.lookText),
      lookMode: s.lookMode,
      herPoseText: normWords(s.herPoseText),
      yourPoseText: normWords(s.yourPoseText),
      style: s.styleProfileId,
    });
  }

  personaNeedsRedraw() {
    const frame = this.state.frames.persona;
    if (!frame?.filePath) return true;
    if (frame.signature !== this.personaSettingsSignature()) return true;
    // A new message is the only thing that can give your camera something new to show.
    return Number(frame.messageCount || 0) !== this.state.messages.length;
  }

  /** Apply and redraw on a group call that is already live: every character and
   *  the user get a fresh frame; nobody is muted, unmuted or asked to reply. */
  async refreshGroupAll() {
    if (!this.isGroup() || this.state.busy || this._joining) return;
    const data = this.state.context;
    if (!data?.imageConnectionId) {
      this.setStatus("No image model set for this chat.");
      return;
    }
    this.state.busy = true;
    for (const id of ["refresh", "refresh-char", "refresh-user", "settings", "start"]) {
      const el = $(id, this._overlay);
      if (el) el.disabled = true;
    }
    $("refresh-cancel", this._overlay).style.display = "";
    try {
      await this.ensureSceneSynced();
      let briefs = this.state.groupBriefs || {};
      let personaBrief = this.state.groupPersonaBrief || this.state.session?.personaBrief || null;
      let rev = null;
      try {
        const snap = await this.pushSnapshot();
        rev = snap?.rev ?? null;
        if (snap?.participantBrief) briefs = { ...briefs, [this.state.activeId]: snap.participantBrief };
        if (snap?.personaBrief) personaBrief = snap.personaBrief;
        this.state.groupBriefs = briefs;
        this.state.groupPersonaBrief = personaBrief;
      } catch {
        /* draw from the last known briefs */
      }
      if (data.imageConnectionId && !this._joinAbort) {
        void this.renderUser({ persona: personaBrief }).catch(() => null);
      }
      const list = this.state.group.participants.map((p) => p.id);
      let index = 0;
      for (const id of list) {
        index += 1;
        const entry = this.participant(id);
        this.setStatus(`Redrawing ${entry?.name || "character"} (${index} of ${list.length})...`);
        await this.renderCharacter({ character: briefs[id] || null }, id).catch(() => null);
      }
      this.state.lastAssistantCount = this.state.messages.filter((m) => m.role === "assistant").length;
      this.setStatus("Frames updated.");
      if (rev) void this.afterDraw(rev, list);
    } finally {
      this.state.busy = false;
      for (const id of ["refresh", "refresh-char", "refresh-user", "settings", "start"]) {
        const el = $(id, this._overlay);
        if (el) el.disabled = false;
      }
      $("refresh-cancel", this._overlay).style.display = "none";
      this._drawing = { character: null, persona: null };
    }
  }

  /** Join a group call: every character stays muted until their frame lands, then
   *  they are unmuted and asked for a greeting, one at a time, active first. */
  async joinGroupCall() {
    if (!this.isGroup() || this._joining) return;
    this._joining = true;
    this._joinAbort = false;
    const chatId = encodeURIComponent(this.state.chatId);
    // Replies are requested one character at a time, which only works in
    // individual mode; a merged chat is switched for the call and restored on hang-up.
    try {
      const fresh = await api(`/api/candid/participants/${chatId}`);
      if (fresh?.mode) this.state.group.mode = fresh.mode;
    } catch {
      /* use what we know */
    }
    if (this.state.group.mode && this.state.group.mode !== "individual") {
      let proceed = this.state.settings.groupSwitchAuto === true;
      if (!proceed) {
        proceed = await this.confirmDialog({
          title: "Switch this chat to individual replies?",
          message:
            "Group calls ask each character for their own reply as their camera comes on, which needs individual reply mode. The chat will be switched to individual for the call and put back on hang-up.",
          confirmLabel: "Switch and start",
        });
        if (proceed) {
          this.state.settings = { ...this.state.settings, groupSwitchAuto: true };
          void this.saveSettings();
        }
      }
      if (!proceed) {
        this._joining = false;
        this.setStatus("Call cancelled.");
        return;
      }
      try {
        await api(`/api/candid/group/mode/${chatId}`, { method: "POST", body: JSON.stringify({ mode: "individual" }) });
        this.state.group.mode = "individual";
      } catch (error) {
        this._joining = false;
        this.setStatus("Could not switch the chat to individual: " + error.message);
        return;
      }
    }
    this._callJoined = true;
    const list = this.state.group.participants.map((p) => p.id);
    if (!list.includes(this.state.activeId)) this.state.activeId = list[0];
    const others = list.filter((id) => id !== this.state.activeId);
    const all = [this.state.activeId, ...others];
    this.state.busy = true;
    $("refresh-cancel", this._overlay).style.display = "";
    try {
      // Start from the chat's own mute list, then mute everyone except the active character.
      await api(`/api/candid/group/restore/${chatId}`, { method: "POST", body: "{}" }).catch(() => null);
      await api(`/api/candid/group/mute/${chatId}`, {
        method: "POST",
        body: JSON.stringify({ ids: others }),
      }).catch(() => null);
      await api(`/api/candid/group/unmute/${chatId}`, {
        method: "POST",
        body: JSON.stringify({ ids: [this.state.activeId] }),
      }).catch(() => null);
      for (const p of this.state.group.participants) p.muted = others.includes(p.id);
      this.renderGroup();
      let briefs = this.state.groupBriefs || {};
      let personaBrief = this.state.session?.personaBrief || null;
      let rev = null;
      try {
        const snap = await this.pushSnapshot();
        rev = snap?.rev ?? null;
        if (snap?.participantBrief) briefs = { ...briefs, [this.state.activeId]: snap.participantBrief };
        if (snap?.personaBrief) personaBrief = snap.personaBrief;
        this.state.groupBriefs = briefs;
        this.state.groupPersonaBrief = personaBrief;
      } catch {
        /* joining still works without a fresh brief */
      }
      // Your own camera can render while the first character draws.
      if (this.state.context?.imageConnectionId) {
        void this.renderUser({ persona: personaBrief }).catch(() => null);
      }
      let index = 0;
      for (const id of all) {
        if (this._joinAbort) break;
        index += 1;
        const entry = this.participant(id);
        const name = entry?.name || "Character";
        if (!this.state.participantFrames[id]) {
          this.setStatus(`Drawing ${name} (${index} of ${all.length})...`);
          await this.renderCharacter({ character: briefs[id] || null }, id).catch((error) => {
            this.setStatus(`${name} could not be drawn: ${error.message}`);
          });
        }
        if (this._joinAbort) break;
        await api(`/api/candid/group/unmute/${chatId}`, {
          method: "POST",
          body: JSON.stringify({ ids: [id] }),
        }).catch(() => null);
        if (entry) entry.muted = false;
        this.renderGroup();
        await this.triggerCharacter(id);
      }
      if (!this._joinAbort) {
        this.state.lastAssistantCount = this.state.messages.filter((m) => m.role === "assistant").length;
        this.setStatus("Everyone has joined.");
        this.startGroupWatch();
        if (rev) void this.afterDraw(rev, all);
      }
    } finally {
      this._joining = false;
      this.state.busy = false;
      $("refresh-cancel", this._overlay).style.display = "none";
      this._drawing = { character: null, persona: null };
    }
  }

  /** Ask one character for a reply, the same way the chat's own trigger does. */
  async triggerCharacter(id) {
    if (!id || this.state.streaming) return;
    const entry = this.participant(id);
    const name = entry?.name || "Character";
    this.state.streaming = true;
    this.showStreaming(true);
    this.setStatus(`${name} is answering...`);
    try {
      const body = {
        chatId: this.state.chatId,
        streaming: true,
        skipPresenceDelay: true,
        forCharacterId: id,
      };
      if (this.state.session?.conversationConnectionId) body.connectionId = this.state.session.conversationConnectionId;
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-marinara-csrf": "1" },
        credentials: "include",
        body: JSON.stringify(body),
      });
      if (res.status === 409) {
        await this.recoverReply();
        return;
      }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      while (true) {
        const read = await reader.read();
        if (read.done || this._joinAbort) break;
      }
      if (this._joinAbort) {
        await reader.cancel().catch(() => null);
        return;
      }
      await this.reloadMessages();
      if (!this._joining) void this.ensureSceneSynced();
      this.setStatus(`${name} joined the call.`);
    } catch (error) {
      this.setStatus(`${name} did not reply: ${error.message}`);
    } finally {
      this.state.streaming = false;
      this.showStreaming(false);
    }
  }

  async refreshGroup(which) {
    if (this.state.busy) return;
    const data = this.state.context;
    if (!data?.imageConnectionId) {
      this.setStatus("No image model set for this chat.");
      return;
    }
    this.state.busy = true;
    for (const id of ["refresh", "refresh-char", "refresh-user", "settings", "start"]) {
      const el = $(id, this._overlay);
      if (el) el.disabled = true;
    }
    $("refresh-cancel", this._overlay).style.display = "";
    try {
      await this.ensureSceneSynced();
      let briefs = this.state.groupBriefs || {};
      let personaBrief = this.state.session?.personaBrief || null;
      let rev = null;
      try {
        const snap = await this.pushSnapshot();
        rev = snap?.rev ?? null;
        if (snap?.participantBrief) briefs = { ...briefs, [this.state.activeId]: snap.participantBrief };
        if (snap?.personaBrief) personaBrief = snap.personaBrief;
        this.state.groupBriefs = briefs;
        this.state.groupPersonaBrief = personaBrief;
      } catch {
        /* the frame still draws without a fresh snapshot */
      }
      const activeId = this.state.activeId;
      if (which !== "user") {
        await this.renderCharacter({ character: briefs[activeId] || null }, activeId);
      }
      let doUser = which !== "char";
      if (doUser && which === "both" && !this.personaNeedsRedraw()) doUser = false;
      if (doUser) await this.renderUser({ persona: personaBrief });
      this.state.lastAssistantCount = this.state.messages.filter((m) => m.role === "assistant").length;
      this._drawing = { character: null, persona: null };
      this.setStatus("Frames updated.");
      if (rev) void this.afterDraw(rev, [activeId]);
    } catch (error) {
      this._drawing = { character: null, persona: null };
      this.setStatus("Frame failed: " + error.message);
    } finally {
      this.state.busy = false;
      for (const id of ["refresh", "refresh-char", "refresh-user", "settings", "start"]) {
        const el = $(id, this._overlay);
        if (el) el.disabled = false;
      }
      $("refresh-cancel", this._overlay).style.display = "none";
    }
  }

  async refresh(which) {
    if (this.state.busy) return;
    if (this.isGroup()) return this.refreshGroup(which);
    const data = this.state.context;
    if (!data?.imageConnectionId) {
      this.setStatus("No image model set for this chat.");
      return;
    }
    const doChar = which !== "user";
    let doUser = which !== "char";
    this.state.busy = true;
    for (const id of ["refresh", "refresh-char", "refresh-user", "settings", "start"]) {
      const el = $(id, this._overlay);
      if (el) el.disabled = true;
    }
    $("refresh-cancel", this._overlay).style.display = "";
    try {
      await this.ensureSceneSynced();
      let brief = this.state.session?.brief || null;
      let rev = null;
      try {
        const snap = await this.pushSnapshot();
        rev = snap?.rev ?? null;
        brief = snap?.brief || brief;
        this.showTrackedState(brief);
      } catch {
        /* the image prompt still works from the last known brief */
      }
      // Their view changes with the conversation; yours only changes when the chat
      // gives you something to do or your own look/camera changes.
      if (doUser && which === "both" && !this.personaNeedsRedraw()) doUser = false;
      const jobs = [];
      if (doChar) jobs.push(this.renderCharacter(brief));
      if (doUser) jobs.push(this.renderUser(brief));
      await Promise.all(jobs);
      this.state.lastAssistantCount = this.state.messages.filter((m) => m.role === "assistant").length;
      this._drawing = { character: null, persona: null };
      this.setStatus("Frames updated.");
      if (rev) void this.afterDraw(rev, [null]);
    } catch (error) {
      this._drawing = { character: null, persona: null };
      this.setStatus("Frame failed: " + error.message);
    } finally {
      this.state.busy = false;
      for (const id of ["refresh", "refresh-char", "refresh-user", "settings", "start"]) {
        const el = $(id, this._overlay);
        if (el) el.disabled = false;
      }
      $("refresh-cancel", this._overlay).style.display = "none";
    }
  }

  cancel() {
    this.state.busy = false;
    this.setStatus("Refresh cancelled.");
    for (const id of ["refresh", "refresh-char", "refresh-user", "settings", "start"]) {
      const el = $(id, this._overlay);
      if (el) el.disabled = false;
    }
    $("refresh-cancel", this._overlay).style.display = "none";
  }

  /**
   * The capability record hands a package the card's `data`, which does not carry the
   * sheet, so read the persona card itself. Cached per chat: one GET per call.
   */
  async personaSheetId(info) {
    const id = info?.id;
    if (!id) return null;
    if (!this._personaSheet || this._personaSheet.id !== id) {
      let sheetId = null;
      let allowed = false;
      try {
        const card = await api(`/api/characters/personas/${encodeURIComponent(id)}`);
        sheetId = typeof card?.characterSheetImageId === "string" ? card.characterSheetImageId : null;
        const flag = card?.useCharacterSheetAsReference;
        allowed = flag === true || flag === "true";
      } catch {
        /* no card read: fall back to the avatar */
      }
      this._personaSheet = { id, sheetId, allowed };
    }
    return this._personaSheet.sheetId && this._personaSheet.allowed ? this._personaSheet.sheetId : null;
  }

  async sheetUrl(kind, id, sheetId) {
    if (!id || !sheetId) return null;
    try {
      const path =
        kind === "persona"
          ? `/api/characters/personas/${encodeURIComponent(id)}/gallery`
          : `/api/characters/${encodeURIComponent(id)}/gallery`;
      const data = await api(path);
      const items = Array.isArray(data) ? data : data.images || data.items || [];
      const item = items.find((entry) => entry.id === sheetId);
      return item?.url || null;
    } catch {
      return null;
    }
  }

  async dataUrl(url, max = 768) {
    if (!url) return null;
    try {
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) return null;
      const blob = await res.blob();
      const src = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      return await this.shrink(src, max);
    } catch {
      return null;
    }
  }

  shrink(src, max) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const longest = Math.max(img.naturalWidth || 0, img.naturalHeight || 0);
        if (!longest || longest <= max) return resolve(src);
        const scale = max / longest;
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.92));
      };
      img.onerror = () => resolve(src);
      img.src = src;
    });
  }

  async toWebp(dataUrl) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext("2d")?.drawImage(img, 0, 0);
        resolve(canvas.toDataURL("image/webp", 0.92));
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  /** Opening or resuming a call, with the character's say-so first when the chat asks for it. */
  async launcherAction() {
    const chatId = this.state?.chatId || this._props?.chatId;
    if (!chatId) return this.open();
    // The launcher can be clicked before this element has any state, so the
    // call's real status and the setting come from the server.
    let ask = !!this.state?.settings?.askToAccept;
    try {
      const data = await api(`/api/candid/context/${encodeURIComponent(chatId)}`);
      this._callLive = !!data?.session?.active;
      if (this.isGroup()) this._callJoined = !!data?.session?.active;
      ask = !!data?.session?.settings?.askToAccept;
      this.renderLauncherIcon();
    } catch {
      /* offline: fall back to whatever this instance already knows */
    }
    if (this.callIsLive()) return this.open();
    if (!ask) return this.open();
    this._launcherBusy = true;
    this.renderLauncherIcon();
    try {
      const reply = await this.requestCallReply();
      let accept = true;
      if (reply) {
        try {
          const decided = await api(`/api/candid/decide/${encodeURIComponent(chatId)}`, {
            method: "POST",
            body: JSON.stringify({ answer: reply }),
          });
          accept = decided?.accept !== false;
        } catch {
          /* a failed decision must never block the call */
        }
      }
      if (!accept) {
        this.showNote("They are not picking up. Their reply is in the chat.", "Call not taken");
        return;
      }
      return this.open();
    } finally {
      this._launcherBusy = false;
      this.renderLauncherIcon();
    }
  }

  /** Ask ME for a real reply to the call, and read it back off the stream. */
  async requestCallReply() {
    const chatId = this.state?.chatId || this._props?.chatId;
    if (!chatId) return "";
    const persona = this.state?.context?.persona?.name || "the other person";
    const body = {
      chatId,
      userMessage: `[Video call] ${persona} is calling you on video. Answer them, and make it clear whether you pick up.`,
      streaming: true,
      skipPresenceDelay: true,
    };
    if (this.state?.session?.conversationConnectionId) body.connectionId = this.state.session.conversationConnectionId;
    let res;
    try {
      res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-marinara-csrf": "1" },
        credentials: "include",
        body: JSON.stringify(body),
      });
    } catch {
      return "";
    }
    if (!res.ok || !res.body) return "";
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let reply = "";
    while (true) {
      const read = await reader.read();
      if (read.done) break;
      buffer += decoder.decode(read.value, { stream: true });
      let split;
      while ((split = buffer.indexOf("\n\n")) >= 0) {
        const chunk = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        for (const line of chunk.split("\n")) {
          if (!line.startsWith("data: ")) continue;
          const payload = line.slice(6).trim();
          if (!payload || payload === "[DONE]") continue;
          let event;
          try {
            event = JSON.parse(payload);
          } catch {
            continue;
          }
          const data = event.data || {};
          if (event.type === "message_saved" && data.role === "assistant" && data.content) reply = data.content;
          else if (typeof data.token === "string") reply += data.token;
          else if (typeof data.delta === "string") reply += data.delta;
        }
      }
    }
    if (this._overlay) void this.reloadMessages();
    return String(reply || "").trim();
  }

  /** Pull the transcript again, so a reply written while the call was closed shows up. */
  async reloadMessages() {
    try {
      const chatId = this.state?.chatId || this._props?.chatId;
      const messages = await api(`/api/chats/${encodeURIComponent(chatId)}/messages`);
      this.state.messages = Array.isArray(messages) ? messages : messages.items || [];
      this.renderMessages();
      const actionScheduled = this.scanActionMessages();
      this.renderCadence();
      void this.maybeCadence();
      if (actionScheduled) {
        void api(`/api/candid/frame-request/${encodeURIComponent(chatId)}`, {
          method: "POST",
          body: "{}",
        }).catch(() => null);
      } else {
        void this.checkFrameRequest();
      }
    } catch {
      /* the next open reloads anyway */
    }
  }

  /** Right-click the launcher: the quick switch for the character's say-so. */
  showLauncherMenu() {
    this._launcherMenu?.remove();
    const button = this._launcherButton;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const menu = document.createElement("div");
    menu.id = "candid-launcher-menu";
    menu.style.cssText = [
      "position:fixed",
      `left:${Math.round(rect.left)}px`,
      `top:${Math.round(rect.bottom + 6)}px`,
      "z-index:72",
      "min-width:190px",
      "padding:6px",
      "border-radius:10px",
      "border:1px solid var(--border, rgba(255,255,255,.18))",
      "background:var(--card, #14141c)",
      "color:var(--foreground, #e2e8f0)",
      "box-shadow:0 10px 28px rgba(0,0,0,.4)",
      "font:12px/1.4 system-ui, sans-serif",
    ].join(";");
    const item = (label, onClick, ticked) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = `${ticked ? "\u2713 " : ""}${label}`;
      b.style.cssText =
        "display:block;width:100%;text-align:left;padding:7px 9px;border-radius:7px;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer";
      b.addEventListener("click", () => {
        menu.remove();
        this._launcherMenu = null;
        onClick();
      });
      return b;
    };
    menu.appendChild(
      item("Ask them first", async () => {
        // Cold start: nothing has been built yet, so there is no chatId, no
        // session and no settings to toggle. Build first, quietly.
        if (!this._overlay) await this.buildOverlay().catch(() => {});
        if (!this.state) return;
        this.state.settings = { ...this.state.settings, askToAccept: !this.state.settings.askToAccept };
        if (this._overlay) this.fillForm();
        await this.saveSettings();
        this.setStatus(this.state.settings.askToAccept ? "They decide whether to take the call." : "Calls connect straight away.");
      }, !!this.state?.settings?.askToAccept),
    );
    menu.appendChild(
      item("Call settings", async () => {
        if (!this._overlay) await this.buildOverlay().catch(() => {});
        if (!this._overlay || !this.state) return;
        this._overlay.style.display = "block";
        this.fillForm();
        this.showSetup(true);
      }, false),
    );
    document.body.appendChild(menu);
    this._launcherMenu = menu;
    const close = (event) => {
      if (menu.contains(event.target)) return;
      menu.remove();
      this._launcherMenu = null;
      document.removeEventListener("pointerdown", close, true);
    };
    setTimeout(() => document.addEventListener("pointerdown", close, true), 0);
  }

  /** A small card for short messages that are not call requests. */
  showNote(text, title) {
    this._note?.remove();
    const card = document.createElement("div");
    card.id = "candid-note";
    card.style.cssText = [
      "position:fixed", "right:16px", "top:58px", "z-index:71", "width:252px",
      "box-sizing:border-box", "border-radius:14px", "border:1px solid var(--border, rgba(255,255,255,.18))",
      "background:var(--card, #14141c)", "color:var(--foreground, #e2e8f0)",
      "box-shadow:0 12px 32px rgba(0,0,0,.42)", "padding:12px", "font:13px/1.4 system-ui, sans-serif",
    ].join(";");
    const head = document.createElement("div");
    head.style.cssText = "font-weight:600;margin-bottom:6px";
    head.textContent = title;
    const body = document.createElement("div");
    body.style.cssText = "color:var(--muted-foreground, #cbd5e1)";
    body.textContent = text;
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "Close";
    close.style.cssText =
      "margin-top:9px;width:100%;padding:6px 8px;border-radius:8px;cursor:pointer;border:1px solid var(--border, rgba(255,255,255,.2));background:transparent;color:inherit;font:600 12px system-ui, sans-serif";
    close.addEventListener("click", () => card.remove());
    card.append(head, body, close);
    document.body.appendChild(card);
    this._note = card;
    setTimeout(() => card.remove(), 12000);
  }

  /** The text model writes the outfit once; the image model is never asked to invent clothes. */
  /** The prompt context says whether a call is live; hang up must clear the claim, not just the UI. */
  async setCallActive(active) {
    const chatId = this.state?.chatId || this._props?.chatId;
    if (!chatId) return;
    try {
      const res = await api(`/api/candid/active/${encodeURIComponent(chatId)}`, {
        method: "POST",
        body: JSON.stringify({ active: !!active }),
      });
      if (this.state) {
        this.state.session = { ...(this.state.session || {}), active: !!active };
        if (active && res?.settings) {
          this.state.settings = { ...DEFAULT_SETTINGS, ...res.settings };
          this.state.session.settings = res.settings;
        }
        if (active && res && Object.prototype.hasOwnProperty.call(res, "brief")) {
          this.state.session.brief = res.brief;
          this.state.session.personaBrief = res.brief?.persona || null;
        }
      }
    } catch {
      /* the next start or hang up retries */
    }
  }

  async chosenOutfit(side, who = null) {
    const key = side === "character" && who ? `character:${who}` : side;
    const cached = this.state.session?.guessedOutfit?.[key];
    if (cached?.text) return cached.text;
    try {
      const res = await api(`/api/candid/guess-outfit/${encodeURIComponent(this.state.chatId)}`, {
        method: "POST",
        body: JSON.stringify({ side, characterId: side === "character" && who ? who : undefined, settings: this.state.settings }),
      });
      const text = String(res?.text || "").trim();
      if (text) {
        this.state.session = {
          ...(this.state.session || {}),
          guessedOutfit: { ...(this.state.session?.guessedOutfit || {}), [key]: { text } },
        };
      }
      return text;
    } catch {
      return "";
    }
  }

  resolveSideInfo(side) {
    const data = this.state.context;
    if (!data) return null;
    if (side === "char") {
      if (this.isGroup()) return this.participant()?.info || data.character;
      return data.character;
    }
    if (side === "user") return data.persona;
    return null;
  }

  isGroup() {
    return Boolean(this.state?.group && (this.state.group.participants || []).length > 1);
  }

  participant(id = this.state.activeId) {
    return (this.state.group?.participants || []).find((p) => p.id === id) || null;
  }

  /** Group members, their frames, and which one is currently large. */
  async loadGroup() {
    try {
      const g = await api(`/api/candid/participants/${encodeURIComponent(this.state.chatId)}`);
      this.state.group = g;
      this.state.participantFrames = {};
      this.state.groupStart = {};
      for (const p of g.participants || []) {
        if (p.start) this.state.groupStart[p.id] = { ...p.start };
        if (p.hasFrame) {
          this.state.participantFrames[p.id] = {
            url: `/api/candid/group/frame/${encodeURIComponent(this.state.chatId)}/${p.id}`,
            createdAt: p.frameAt || "",
          };
        }
      }
      if (g.group && (g.participants || []).length > 1) {
        if (!this.state.activeId || !g.participants.some((p) => p.id === this.state.activeId)) {
          this.state.activeId = g.participants[0].id;
        }
        this.state.groupBriefs = {};
        for (const [id, state] of Object.entries(this.state.session?.participants || {})) {
          if (state?.brief) this.state.groupBriefs[id] = state.brief;
        }
      }
    } catch {
      this.state.group = null;
    }
  }

  renderGroup() {
    if (!this._overlay) return;
    const strip = $("group-strip", this._overlay);
    if (!strip) return;
    const refreshBtn = $("refresh", this._overlay);
    if (refreshBtn) refreshBtn.textContent = this.isGroup() ? "Refresh all" : "Refresh both";
    if (!this.isGroup()) {
      strip.classList.remove("show");
      strip.innerHTML = "";
      const plate = $("active-name", this._overlay);
      if (plate) plate.style.display = "none";
      this.renderTriggerMenu();
      return;
    }
    strip.classList.add("show");
    const tileW = Math.min(260, Math.max(60, Number(this.state.settings?.groupTileWidth) || 104));
    strip.style.setProperty("--tile-w", `${tileW}px`);
    strip.style.setProperty("--tile-h", `${Math.round(tileW * 1.327)}px`);
    strip.innerHTML = "";
    const resize = document.createElement("div");
    resize.className = "group-resize";
    resize.title = "Drag to resize the character panel";
    resize.textContent = "⤡";
    resize.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
      const startX = event.clientX;
      const startW = tileW;
      let current = startW;
      let id = event.pointerId;
      try {
        resize.setPointerCapture(id);
      } catch {
        /* synthetic pointer */
      }
      const move = (e) => {
        current = Math.min(260, Math.max(60, Math.round(startW + (e.clientX - startX))));
        strip.style.setProperty("--tile-w", `${current}px`);
        strip.style.setProperty("--tile-h", `${Math.round(current * 1.327)}px`);
        this.positionGroupStrip();
      };
      const end = () => {
        resize.removeEventListener("pointermove", move);
        resize.removeEventListener("pointerup", end);
        resize.removeEventListener("pointercancel", end);
        if (current !== startW) {
          this.state.settings = { ...this.state.settings, groupTileWidth: current };
          void this.saveSettings();
        }
      };
      resize.addEventListener("pointermove", move);
      resize.addEventListener("pointerup", end);
      resize.addEventListener("pointercancel", end);
    });
    strip.appendChild(resize);
    const handle = document.createElement("div");
    handle.className = "group-handle";
    handle.title = "Drag to move the character panel";
    handle.textContent = "⋮⋮ move";
    strip.appendChild(handle);
    for (const p of this.state.group.participants) {
      if (p.id === this.state.activeId) continue;
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "group-tile";
      tile.dataset.pid = p.id;
      tile.title = `Show ${p.name}`;
      const fr = this.state.participantFrames[p.id];
      if (fr) {
        const img = document.createElement("img");
        img.alt = p.name;
        img.src = `${fr.url}?t=${encodeURIComponent(fr.createdAt || "")}`;
        tile.appendChild(img);
      } else {
        const d = document.createElement("div");
        d.className = "group-empty";
        d.textContent = `${p.name} is joining…`;
        tile.appendChild(d);
      }
      const nm = document.createElement("div");
      nm.className = "group-name";
      nm.textContent = p.name + (p.muted ? " (muted)" : "");
      tile.appendChild(nm);
      const redraw = document.createElement("button");
      redraw.type = "button";
      redraw.className = "group-redraw";
      redraw.title = `Redraw ${p.name}`;
      redraw.setAttribute("aria-label", `Redraw ${p.name}`);
      redraw.textContent = "↻";
      redraw.addEventListener("click", (event) => {
        event.stopPropagation();
        void this.redrawParticipant(p.id);
      });
      tile.appendChild(redraw);
      tile.addEventListener("click", () => {
        if (this._stripDragged) return;
        this.setGroupActive(p.id);
      });
      strip.appendChild(tile);
    }
    this.showActiveFrame();
    this.renderTriggerMenu();
    this.renderSetupCharPicker();
    this.positionGroupStrip();
  }

  renderSetupCharPicker() {
    const wrap = $("setup-char-wrap", this._overlay);
    const select = $("setup-char", this._overlay);
    if (!wrap || !select) return;
    if (!this.isGroup()) {
      wrap.style.display = "none";
      select.innerHTML = "";
      return;
    }
    wrap.style.display = "";
    const current = this.state.activeId;
    select.innerHTML = "";
    for (const p of this.state.group.participants) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.name;
      select.appendChild(opt);
    }
    if (current) select.value = current;
  }

  /** Load the focused character's Image, Appearance and text state into the settings boxes. */
  loadActiveCharSettings() {
    if (!this._overlay) return;
    const s = this.state.settings;
    const id = this.state.activeId;
    this.fillForm();
    if (this.isGroup()) {
      const start = this.state.groupStart?.[id] || {};
      const ref = $("her-ref", this._overlay);
      const app = $("her-appearance", this._overlay);
      if (ref) ref.value = start.herRef || s.herRef;
      if (app) app.value = start.herAppearance || s.herAppearance;
    }
  }

  /** Fill both sets of scene boxes from the live chat outfits and tracked scene. */
  async populateSceneFields() {
    const chatId = this.state?.chatId || this._props?.chatId;
    if (!chatId || !this._overlay) return;
    try {
      const res = await api(`/api/candid/scene/prefill/${encodeURIComponent(chatId)}`, {
        method: "POST",
        body: JSON.stringify({ characterId: this.isGroup() ? this.state.activeId : undefined }),
      });
      const f = res?.fields;
      if (!f) return;
      const values = {
        "initial-location": f.character.location || "",
        "initial-outfit": f.character.outfit || "",
        "her-pose": f.character.pose || "",
        "your-location": f.persona.location || "",
        "your-outfit-text": f.persona.outfit || "",
        "your-pose": f.persona.pose || "",
      };
      for (const [key, value] of Object.entries(values)) {
        for (const el of this._overlay.querySelectorAll(`[data-state="${key}"]`)) {
          el.value = value;
          delete el.dataset.dirty;
        }
      }
      this.state.settings = {
        ...this.state.settings,
        ...(this.isGroup()
          ? {}
          : {
              initialLocation: values["initial-location"],
              initialOutfit: values["initial-outfit"],
              herPoseText: values["her-pose"],
            }),
        yourLocation: values["your-location"],
        yourOutfitText: values["your-outfit-text"],
        yourPoseText: values["your-pose"],
      };
      await this.saveSettings();
      await this.pushTrackedState("character");
      await this.pushTrackedState("user");
      this.setStatus("Fields populated. Adjust them if needed.");
    } catch (error) {
      this.setStatus("Could not populate fields: " + error.message);
    }
  }

  /** Empty every location, outfit and position box for both sides and persist it. */
  async clearAllTextFields() {
    const keys = ["initial-location", "initial-outfit", "her-pose", "your-location", "your-outfit-text", "your-pose"];
    for (const key of keys) {
      for (const el of this._overlay.querySelectorAll(`[data-state="${key}"]`)) {
        el.value = "";
        el.dataset.dirty = "1";
      }
    }
    const chatId = encodeURIComponent(this.state.chatId);
    try {
      if (this.isGroup()) {
        const id = this.state.activeId;
        const res = await api(`/api/candid/state/${chatId}`, {
          method: "POST",
          body: JSON.stringify({ side: "character", characterId: id, outfit: "", location: "", pose: "" }),
        }).catch(() => null);
        if (res?.participantBrief) {
          this.state.groupBriefs = { ...(this.state.groupBriefs || {}), [id]: res.participantBrief };
        }
        const ures = await api(`/api/candid/state/${chatId}`, {
          method: "POST",
          body: JSON.stringify({ side: "user", outfit: "", location: "" }),
        }).catch(() => null);
        if (ures?.brief) {
          this.state.session = { ...(this.state.session || {}), brief: ures.brief };
          if (ures.brief.persona) this.state.groupPersonaBrief = ures.brief.persona;
        }
        if (res?.brief) this.state.session = { ...(this.state.session || {}), brief: res.brief };
      } else {
        this.state.settings = { ...this.state.settings, herPoseText: "", yourPoseText: "" };
        await this.pushTrackedState("character");
        await this.pushTrackedState("user");
        await this.saveSettings();
      }
      for (const el of this._overlay.querySelectorAll("[data-state]")) delete el.dataset.dirty;
      this.setStatus("Text fields cleared.");
    } catch (error) {
      this.setStatus("Could not clear the fields: " + error.message);
    }
  }

  setGroupActive(id) {
    if (!this.isGroup() || !this.participant(id)) return;
    this.state.activeId = id;
    this.renderGroup();
    // Tile switch: drop any per-box edit markers so the focused character's own
    // pose/location/outfit paint cleanly instead of keeping the previous tile's text.
    for (const el of this._overlay?.querySelectorAll("[data-state]") || []) delete el.dataset.dirty;
    this.loadActiveCharSettings();
    const personaBrief = this.state.groupPersonaBrief || this.state.session?.brief?.persona || this.state.session?.personaBrief || null;
    this.showTrackedState({
      character: this.state.groupBriefs?.[id] || this.state.session?.participants?.[id]?.brief || null,
      persona: personaBrief,
    });
  }

  /** While a group call is live, notice replies typed from the chat's own reply bar. */
  startGroupWatch() {
    this.stopGroupWatch();
    if (!this.isGroup()) return;
    this._groupWatch = window.setInterval(() => {
      void this.pollGroupReplies();
    }, 5000);
  }

  stopGroupWatch() {
    if (this._groupWatch) {
      clearInterval(this._groupWatch);
      this._groupWatch = null;
    }
  }

  async pollGroupReplies() {
    if (!this.isGroup() || this._joining || this.state.busy || this._speakerBusy || this.state.streaming) return;
    try {
      const raw = await api(`/api/chats/${encodeURIComponent(this.state.chatId)}/messages`);
      const list = Array.isArray(raw) ? raw : raw.items || [];
      const count = list.filter((m) => m.role === "assistant").length;
      const seen = Number(this.state.lastAssistantCount) || 0;
      if (count <= seen) return;
      this.state.messages = list;
      this.renderMessages();
      HOST?.queryClient?.invalidateQueries?.({ queryKey: ["chats", "messages", this.state.chatId] });
      void this.ensureSceneSynced();
      const every = Number(this.state.settings.refreshEvery) || 0;
      // Manual refresh only: new replies update the transcript, never the frames.
      if (every <= 0) return;
      const drawn = Math.max(
        Number(this.state.frames?.character?.messageCount) || 0,
        Number(this.state.frames?.persona?.messageCount) || 0,
        Number(this.state.lastAssistantCount) || 0,
      );
      if (count - drawn < every) return;
      await this.redrawSpeakers([this.state.activeId]);
    } catch {
      /* the watcher retries on the next tick */
    }
  }

  /** Speaker-only redraw: every character who replied since the last draw gets a new frame. */
  /** Tile button: redraw one non-active character without changing who is focused. */
  async redrawParticipant(id) {
    if (!this.isGroup() || this.state.busy || this._joining || this._speakerBusy) return;
    const entry = this.participant(id);
    if (!entry) return;
    this._speakerBusy = true;
    try {
      await this.ensureSceneSynced();
      let briefs = this.state.groupBriefs || {};
      let rev = null;
      try {
        const snap = await this.pushSnapshot();
        rev = snap?.rev ?? null;
        if (snap?.participantBrief) briefs = { ...briefs, [this.state.activeId]: snap.participantBrief };
        this.state.groupBriefs = briefs;
      } catch {
        /* draw from the last known brief */
      }
      this.setStatus(`Redrawing ${entry.name}...`);
      await this.renderCharacter({ character: briefs[id] || null }, id);
      if (rev) void this.afterDraw(rev, [id]);
    } catch (error) {
      this.setStatus(`${entry.name} could not be redrawn: ${error.message}`);
    } finally {
      this._speakerBusy = false;
    }
  }

  async redrawSpeakers(ids) {
    if (!this.isGroup() || this._speakerBusy) return;
    const list = (ids || []).filter((id) => this.participant(id));
    if (!list.length) return;
    this._speakerBusy = true;
    try {
      await this.ensureSceneSynced();
      let briefs = this.state.groupBriefs || {};
      let personaBrief = this.state.groupPersonaBrief || null;
      let rev = null;
      try {
        const snap = await this.pushSnapshot();
        rev = snap?.rev ?? null;
        if (snap?.participantBrief) briefs = { ...briefs, [this.state.activeId]: snap.participantBrief };
        if (snap?.personaBrief) personaBrief = snap.personaBrief;
        this.state.groupBriefs = briefs;
        this.state.groupPersonaBrief = personaBrief;
      } catch {
        /* draw from the last known briefs */
      }
      for (const id of list) {
        const entry = this.participant(id);
        this.setStatus(`Redrawing ${entry?.name || "character"}...`);
        await this.renderCharacter({ character: briefs[id] || null }, id).catch(() => null);
      }
      this.state.lastAssistantCount = this.state.messages.filter((m) => m.role === "assistant").length;
      if (rev) void this.afterDraw(rev, list);
    } finally {
      this._speakerBusy = false;
    }
  }

  showActiveFrame() {
    if (!this.isGroup()) return;
    const p = this.participant();
    const img = $("char-img", this._overlay);
    const box = $("frame-box", this._overlay);
    const empty = $("char-empty", this._overlay);
    const fr = this.state.participantFrames[this.state.activeId];
    const plate = $("active-name", this._overlay);
    if (fr) {
      img.classList.add("ready");
      img.onload = () => {
        box.classList.add("ready");
        this.applyFrameSize();
        $("frame-handle", this._overlay)?.classList.add("show");
      };
      img.src = `${fr.url}?t=${encodeURIComponent(fr.createdAt || "")}`;
      box.classList.add("ready");
      empty.style.display = "none";
      this.applyFrameSize();
      if (plate) {
        plate.textContent = p?.name ? p.name + (p.muted ? " (muted)" : "") : "";
        plate.style.display = p?.name ? "block" : "none";
      }
    } else {
      img.classList.remove("ready");
      img.removeAttribute("src");
      box.classList.remove("ready");
      empty.style.display = "";
      empty.textContent = `${p?.name || "Character"} is joining the video chat…`;
      if (plate) plate.style.display = "none";
    }
  }

  async renderCharacter(brief, who = null) {
    const info = who ? this.participant(who)?.info : this.resolveSideInfo("char");
    if (!info) return;
    const groupMode = Boolean(who && this.isGroup());
    let s = this.state.settings;
    if (groupMode) {
      const start = this.state.groupStart?.[who] || {};
      s = {
        ...s,
        herRef: start.herRef || s.herRef,
        herAppearance: start.herAppearance || s.herAppearance,
      };
    }
    const outfit = resolveOutfit(info, s, "char");
    const size = sizeForCharacter(s);
    // One reference, one picture: the chosen sheet or the avatar. The previous
    // frame is only used when no card reference applies, so it cannot ride along.
    const refs = [];
    if (s.herRef !== "off") {
      let primary = null;
      const sheet = await this.sheetUrl("character", info.id, info.sheetImageId);
      if (s.herRef === "sheet" && sheet) primary = await this.dataUrl(sheet, 768);
      if (!primary) primary = await this.dataUrl(info.avatarPath, 768);
      if (primary) refs.push(primary);
    } else if (s.useLastFrame && this.state.charSrc) {
      refs.push(await this.shrink(this.state.charSrc, 640));
    }
    const briefOutfit = brief?.character?.outfit || "";
    const finalOutfit = outfit.text || briefOutfit || (await this.chosenOutfit("character", who));
    const overrides = s.promptOverrides || {};
    const fresh = s.herFreshPrompt === true;
    if (fresh && (overrides.character || overrides.characterNegative)) {
      // Checked discards the stored prompt before the draw, exactly as "Clear all" would.
      this.state.settings.promptOverrides = { ...overrides, character: "", characterNegative: "" };
      void this.saveSettings();
    }
    const keptPrompt =
      !fresh && this.state.settings.promptOverridesAt === this.promptSignature()
        ? String(overrides.character || "").trim()
        : "";
    const prompt =
      keptPrompt || characterPrompt(info, s, finalOutfit, outfit.item, outfit.allowGuess, this.styleTags(), brief?.character);
    const characterNegative =
      (fresh ? "" : this.liveOverrideNegative("character")) || contentSafeNegatives(negativeForCharacter(s));
    this.drawStatus("character", info.name + (refs.length ? ` (${refs.length} reference)` : ""));
    const res = await api("/api/characters/avatar-generation", {
      method: "POST",
      body: JSON.stringify({
        connectionId: this.state.context.imageConnectionId,
        appearance: outfit.item?.mode === "transformation" ? finalOutfit || "a person" : appearanceText(info, s.herAppearance) || "a person",
        name: "candid-frame",
        purpose: "avatar",
        width: size.width,
        height: size.height,
        referenceImages: refs.filter(Boolean).slice(0, 4),
        promptOverrides: [{ id: "avatar:candid-frame", prompt, negativePrompt: characterNegative }],
      }),
    });
    const webp = await this.toWebp(res.image);
    const count = this.state.messages.filter((m) => m.role === "assistant").length;
    const saved = groupMode
      ? await api(`/api/candid/group/frame/${encodeURIComponent(this.state.chatId)}`, {
          method: "POST",
          body: JSON.stringify({ who, base64: webp, width: size.width, height: size.height, prompt, brief, messageCount: count }),
        })
      : await api(`/api/candid/frame/${encodeURIComponent(this.state.chatId)}`, {
          method: "POST",
          body: JSON.stringify({ side: "character", base64: webp, width: size.width, height: size.height, prompt, brief, messageCount: count }),
        });
    if (groupMode) {
      this.state.participantFrames[who] = {
        url: `/api/candid/group/frame/${encodeURIComponent(this.state.chatId)}/${who}`,
        createdAt: saved.frame?.createdAt || String(Date.now()),
      };
      this.renderGroup();
    } else {
      this.state.frames.character = saved.frame;
      this.state.charSrc = webp;
      this.setFrames();
    }
    this.doneDrawing("character", `${info.name}'s frame updated.`);
  }

  async renderUser(brief, instruction = "") {
    const info = this.resolveSideInfo("user");
    if (!info) return;
    const s = this.state.settings;
    const outfit = resolveOutfit(info, s, "user");
    const size = sizeForPersona(s);
    // One reference, one picture: the sheet or the avatar, never both.
    const refs = [];
    if (s.yourRef !== "off") {
      let primary = null;
      const sheet = await this.sheetUrl(
        info.fromCharacter ? "character" : "persona",
        info.id,
        info.sheetImageId || (await this.personaSheetId(info)),
      );
      if (s.yourRef === "sheet" && sheet) primary = await this.dataUrl(sheet, 768);
      if (!primary) primary = await this.dataUrl(info.avatarPath, 768);
      if (primary) refs.push(primary);
    } else if (s.useLastFrame && this.state.userSrc) {
      refs.push(await this.shrink(this.state.userSrc, 512));
    }
    this.showTrackedState(brief);
    const briefOutfit = brief?.persona?.outfit || "";
    const finalOutfit = outfit.text || briefOutfit || (await this.chosenOutfit("user"));
    const overrides = s.promptOverrides || {};
    const freshUser = s.yourFreshPrompt === true;
    if (freshUser && (overrides.persona || overrides.personaNegative)) {
      this.state.settings.promptOverrides = { ...overrides, persona: "", personaNegative: "" };
      void this.saveSettings();
    }
    const basePrompt =
      (freshUser ? "" : this.liveOverride("persona")) ||
      personaPrompt(info, s, finalOutfit, outfit.allowGuess, this.styleTags(), brief?.persona);
    const personaNegative =
      (freshUser ? "" : this.liveOverrideNegative("persona")) || contentSafeNegatives(CandidElement.PERSONA_NEGATIVE);
    const prompt = instruction ? `${basePrompt} Right now: ${instruction}.` : basePrompt;
    this.drawStatus("persona", info.name + (refs.length ? ` (${refs.length} reference)` : ""));
    const res = await api("/api/characters/avatar-generation", {
      method: "POST",
      body: JSON.stringify({
        connectionId: this.state.context.imageConnectionId,
        appearance: personaLook(info, s),
        name: "candid-frame",
        purpose: "avatar",
        width: size.width,
        height: size.height,
        referenceImages: refs.filter(Boolean).slice(0, 4),
        promptOverrides: [{ id: "avatar:candid-frame", prompt, negativePrompt: personaNegative }],
      }),
    });
    const webp = await this.toWebp(res.image);
    const saved = await api(`/api/candid/frame/${encodeURIComponent(this.state.chatId)}`, {
      method: "POST",
      body: JSON.stringify({

        side: "persona",

        base64: webp,

        width: size.width,

        height: size.height,

        prompt,

        brief,

        signature: this.personaSettingsSignature() + " refs:" + refs.length,

        messageCount: this.state.messages.filter((m) => m.role === "assistant").length,

      }),
    });
    this.state.frames.persona = saved.frame;
    this.state.userSrc = webp;
    this.setFrames();
    this.doneDrawing("persona", "Your frame updated.");
  }

  /** What a hand-edited prompt was written against. Change any of it and the edit is stale. */
  promptSignature() {
    const s = this.state.settings;
    return JSON.stringify({
      style: s.styleProfileId,
      herCamera: s.herCamera,
      framing: s.framing,
      customFraming: normWords(s.customFraming),
      yourCamera: s.yourCamera,
      yourFraming: s.yourFraming,
      customYourFraming: normWords(s.customYourFraming),
      herAppearance: s.herAppearance,
      yourAppearance: s.yourAppearance,
      look: normWords(s.lookText),
      lookMode: s.lookMode,
      herOutfit: s.herOutfit,
      yourOutfit: s.yourOutfit,
    });
  }

  /** The override for a side, or "" when it is absent or was written against other settings. */
  liveOverride(side) {
    const s = this.state.settings;
    const overrides = s.promptOverrides || {};
    const text = String(overrides[side] || "").trim();
    if (!text) return "";
    // An override with no recorded signature predates the guard, so it cannot be trusted either.
    if (s.promptOverridesAt !== this.promptSignature()) return "";
    return text;
  }

  liveOverrideNegative(side) {
    const s = this.state.settings;
    const overrides = s.promptOverrides || {};
    const text = String(overrides[side + "Negative"] || "").trim();
    if (!text) return "";
    if (s.promptOverridesAt !== this.promptSignature()) return "";
    return text;
  }

  /** The brief is the wardrobe state; the settings boxes are its visible copy. */
  showTrackedState(brief) {
    if (!this._overlay) return;
    if (this.isGroup()) {
      const fallback = this.state.session?.participants?.[this.state.activeId]?.brief || null;
      const active = this.state.groupBriefs?.[this.state.activeId] || (fallback?.character && !fallback.outfit ? fallback.character : fallback) || null;
      brief = {
        character: active,
        persona: brief?.persona || this.state.groupPersonaBrief || this.state.session?.brief?.persona || this.state.session?.personaBrief || null,
      };
    }
    if (!brief) return;
    // A field being typed into is never overwritten: a draw that starts mid-edit
    // used to repaint the box from the old brief and wipe what was being entered.
    const emptyOk = this.isGroup();
    const set = (key, value) => {
      if (!value && !emptyOk) return;
      for (const el of this._overlay.querySelectorAll(`[data-state="${key}"]`)) {
        if (el.matches(":focus") || el.dataset.dirty === "1") continue;
        el.value = value || "";
      }
    };
    set("initial-location", brief.character?.room || "");
    set("initial-outfit", brief.character?.outfit || "");
    set("your-location", brief.persona?.room || "");
    set("your-outfit-text", brief.persona?.outfit || "");
    set("her-pose", this.isGroup() ? brief.character?.pose || "" : this.state.settings?.herPoseText || "");
    set("your-pose", this.state.settings?.yourPoseText || "");
  }

  /** Push any box whose text differs from the stored brief, for both sides. */
  async flushStateEdits() {
    if (!this._overlay) return;
    await this.pushTrackedState("character").catch(() => null);
    await this.pushTrackedState("user").catch(() => null);
  }

  /** Read the visible boxes as the state to draw with. The boxes are the truth pre-draw. */
  captureBoxState() {
    const box = (key) => this._overlay?.querySelector(`[data-state="${key}"]`)?.value ?? "";
    return {
      character: { outfit: box("initial-outfit"), location: box("initial-location"), pose: box("her-pose") },
      persona: { outfit: box("your-outfit-text"), location: box("your-location"), pose: box("your-pose") },
    };
  }

  /** Save the box snapshot with a new revision; the returned brief is exactly what gets drawn. */
  async pushSnapshot() {
    const chatId = this.state?.chatId || this._props?.chatId;
    if (!chatId || !this._overlay) return null;
    const captured = this.captureBoxState();
    const res = await api(`/api/candid/snapshot/${encodeURIComponent(chatId)}`, {
      method: "POST",
      body: JSON.stringify({
        characterId: this.isGroup() ? this.state.activeId : undefined,
        ...captured,
      }),
    });
    if (res?.rev) this.state.stateRev = res.rev;
    if (res?.brief) {
      this.state.session = {
        ...(this.state.session || {}),
        brief: res.brief,
        personaBrief: res.personaBrief || res.brief?.persona || this.state.session?.personaBrief,
      };
    }
    if (this.isGroup()) {
      const active = this.state.activeId;
      if (res?.participantBrief) {
        this.state.groupBriefs = { ...(this.state.groupBriefs || {}), [active]: res.participantBrief };
      }
      if (res?.personaBrief) this.state.groupPersonaBrief = res.personaBrief;
    }
    const capturedByKey = {
      "initial-outfit": captured.character.outfit,
      "initial-location": captured.character.location,
      "her-pose": captured.character.pose,
      "your-outfit-text": captured.persona.outfit,
      "your-location": captured.persona.location,
      "your-pose": captured.persona.pose,
    };
    for (const el of this._overlay.querySelectorAll("[data-state]")) {
      const key = el.dataset.state;
      if (el.dataset.dirty !== "1") continue;
      if (capturedByKey[key] !== undefined && el.value === capturedByKey[key]) delete el.dataset.dirty;
    }
    return res;
  }

  /** One hidden chat-model call per user turn, before any redraw prompt is built. */
  async ensureSceneSynced() {
    const chatId = this.state?.chatId || this._props?.chatId;
    if (!chatId) return null;
    if (this._sceneSyncPromise) return this._sceneSyncPromise;
    const pending = (async () => {
      try {
        const res = await api(`/api/candid/scene/sync/${encodeURIComponent(chatId)}`, {
          method: "POST",
          body: "{}",
        });
        if (res && res.skipped !== true) this.applySceneSync(res);
        return res || null;
      } catch {
        return null;
      } finally {
        this._sceneSyncPromise = null;
      }
    })();
    this._sceneSyncPromise = pending;
    return pending;
  }

  /** Write the synced fields into the call state and the visible boxes. */
  applySceneSync(res) {
    if (!res) return;
    if (res.settings) this.state.settings = { ...(this.state.settings || {}), ...res.settings };
    if (res.brief) {
      this.state.session = {
        ...(this.state.session || {}),
        brief: res.brief,
        personaBrief: res.persona || res.brief?.persona || this.state.session?.personaBrief || null,
        ...(res.participants ? { participants: res.participants } : {}),
      };
    }
    if (this.isGroup()) {
      const briefs = { ...(this.state.groupBriefs || {}) };
      for (const [id, brief] of Object.entries(res.characters || {})) briefs[id] = brief;
      this.state.groupBriefs = briefs;
      if (res.persona) this.state.groupPersonaBrief = res.persona;
      if (this._overlay) {
        this.showTrackedState({
          character: this.state.groupBriefs?.[this.state.activeId] || null,
          persona: res.persona || this.state.groupPersonaBrief || null,
        });
      }
    } else if (res.brief && this._overlay) {
      this.showTrackedState(res.brief);
    }
  }

  /** After the frame: run the director for next time only if nobody edited since the snapshot. */
  async afterDraw(rev, ids = [null]) {
    if (!rev) return;
    const chatId = this.state?.chatId || this._props?.chatId;
    if (!chatId) return;
    for (const rawId of ids) {
      const id = this.isGroup() ? rawId || this.state.activeId : null;
      try {
        const res = await api(`/api/candid/after-draw/${encodeURIComponent(chatId)}`, {
          method: "POST",
          body: JSON.stringify({ rev, characterId: id || undefined }),
        });
        if (!res || res.skipped) continue;
        if (res.brief) {
          this.state.session = {
            ...(this.state.session || {}),
            brief: res.brief,
            personaBrief: res.personaBrief || res.brief?.persona || this.state.session?.personaBrief,
          };
        }
        if (this.isGroup()) {
          if (res.characterBrief && id) {
            this.state.groupBriefs = { ...(this.state.groupBriefs || {}), [id]: res.characterBrief };
          }
          if (res.personaBrief) this.state.groupPersonaBrief = res.personaBrief;
          this.showTrackedState({
            character: this.state.groupBriefs?.[this.state.activeId] || null,
            persona: this.state.groupPersonaBrief || res.personaBrief || null,
          });
        } else {
          this.showTrackedState(res.brief);
        }
      } catch {
        /* the director is best effort; the next draw still starts from the boxes */
      }
    }
    this.consumePendingAction();
  }

  /** A hand edit is the new state, not a pin: the tracker carries on from it. */
  async pushTrackedState(side) {
    const chatId = this.state?.chatId || this._props?.chatId;
    if (!chatId) return;
    const grouped = this.isGroup() && side === "character";
    const brief = side === "character"
      ? (grouped ? this.state.groupBriefs?.[this.state.activeId] : this.state.session?.brief?.character)
      : this.state.session?.brief?.persona || this.state.groupPersonaBrief;
    const box = (key) => this._overlay.querySelector(`[data-state="${key}"]`)?.value ?? "";
    const wants =
      side === "character"
        ? { outfit: box("initial-outfit"), location: box("initial-location"), pose: box("her-pose") }
        : { outfit: box("your-outfit-text"), location: box("your-location") };
    const body = { side };
    if (grouped) body.characterId = this.state.activeId;
    if (wants.outfit !== String(brief?.outfit || "")) body.outfit = wants.outfit;
    if (wants.location !== String(brief?.room || "")) body.location = wants.location;
    if (grouped && wants.pose !== String(brief?.pose || "")) body.pose = wants.pose;
    if (body.outfit === undefined && body.location === undefined && body.pose === undefined) return;
    try {
      const res = await api(`/api/candid/state/${encodeURIComponent(chatId)}`, { method: "POST", body: JSON.stringify(body) });
      if (res?.brief) this.state.session = { ...(this.state.session || {}), brief: res.brief };
      if (grouped && res?.participantBrief) {
        this.state.groupBriefs = { ...(this.state.groupBriefs || {}), [this.state.activeId]: res.participantBrief };
      }
      if (this.isGroup() && side === "user" && res?.brief?.persona) {
        this.state.groupPersonaBrief = res.brief.persona;
        this.state.session = { ...(this.state.session || {}), personaBrief: res.brief.persona };
      }
      const sent = {};
      if (body.outfit !== undefined) sent[side === "character" ? "initial-outfit" : "your-outfit-text"] = wants.outfit;
      if (body.location !== undefined) sent[side === "character" ? "initial-location" : "your-location"] = wants.location;
      if (body.pose !== undefined) sent[side === "character" ? "her-pose" : "your-pose"] = wants.pose;
      for (const el of this._overlay.querySelectorAll("[data-state]")) {
        const key = el.dataset.state;
        if (sent[key] !== undefined && el.value === sent[key]) delete el.dataset.dirty;
      }
    } catch {
      /* the next snapshot will send the boxes again */
    }
  }

  savePromptOverrides(draw) {
    this.state.settings.promptOverrides = {
      character: $("prompt-char", this._overlay).value.trim(),
      characterNegative: $("prompt-char-neg", this._overlay).value.trim(),
      persona: $("prompt-user", this._overlay).value.trim(),
      personaNegative: $("prompt-user-neg", this._overlay).value.trim(),
    };
    this.state.settings.promptOverridesAt = this.promptSignature();
    $("preview-panel", this._overlay).classList.remove("show");
    this.setStatus(draw ? "Redrawing with your prompt..." : "Prompt saved for this chat.");
    void this.saveSettings().then(() => {
      if (draw) this.refresh("both");
    });
  }

  /** Empty every box and drop the overrides in one click, ready for a fresh draw. */
  clearPromptBoxes() {
    for (const id of ["prompt-char", "prompt-char-neg", "prompt-user", "prompt-user-neg"]) {
      const el = $(id, this._overlay);
      if (el) el.value = "";
    }
    this.state.settings.promptOverrides = { character: "", characterNegative: "", persona: "", personaNegative: "" };
    this.state.settings.promptOverridesAt = this.promptSignature();
    const meta = $("prompt-meta", this._overlay);
    if (meta) meta.textContent = "All boxes cleared. The next draw rebuilds both prompts from your settings and the scene.";
    this.setStatus("Prompt boxes cleared.");
    void this.saveSettings();
  }

  resetPromptOverrides() {
    // The settings route merges, so a deleted key would come straight back from
    // the saved session: empty strings mean "use the generated prompt".
    this.state.settings.promptOverrides = {
      character: "",
      characterNegative: "",
      persona: "",
      personaNegative: "",
    };
    $("preview-panel", this._overlay).classList.remove("show");
    this.setStatus("Prompt back to generated.");
    void this.saveSettings();
  }

  /** The style text belongs to ME: read its profiles rather than keep a copy that drifts. */
  styleTags() {
    const profiles = this._styleProfiles || [];
    const id = this.state.settings.styleProfileId;
    const profile = profiles.find((p) => p.id === id) || profiles.find((p) => p.id === "photorealistic");
    const text = String(profile?.text || "").trim();
    if (text) return text;
    return "photorealistic, natural skin texture, candid";
  }

  async loadStyleProfiles() {
    let profiles = [];
    let fallbackDefault = "";
    try {
      const ui = await api("/api/app-settings/ui");
      // The route hands back the stored blob as a JSON string under `value`.
      let parsed = ui?.value ?? ui ?? {};
      if (typeof parsed === "string") {
        try {
          parsed = JSON.parse(parsed);
        } catch {
          parsed = {};
        }
      }
      const stored = parsed?.imageStyleProfiles;
      if (stored && Array.isArray(stored.profiles) && stored.profiles.length) {
        profiles = stored.profiles.map((p) => ({
          id: String(p.id || ""),
          name: String(p.name || p.id || "Style"),
          text: String(p.styleText || ""),
        }));
        fallbackDefault = String(stored.defaultProfileId || "");
      }
    } catch {
      /* ME's settings are optional: the built-in text still works */
    }
    if (!profiles.length) {
      profiles = [
        { id: "photorealistic", name: "Photorealistic", text: "photorealistic, natural skin texture, candid" },
        { id: "cinematic", name: "Cinematic", text: "cinematic lighting, shallow depth of field, film still" },
        { id: "anime", name: "Anime", text: "anime style, illustration, clean lineart, detailed eyes" },
        { id: "digital-painting", name: "Digital Painting", text: "digital painting, painterly, rich lighting" },
      ];
    }
    this._styleProfiles = profiles.filter((p) => p.id && p.id !== "off");
    const select = $("style-profile", this._overlay);
    if (select) {
      const chosen = this.state.settings.styleProfileId;
      select.innerHTML = this._styleProfiles
        .map((p) => `<option value="${p.id}">${p.name.replace(/</g, "&lt;")}</option>`)
        .join("");
      const ids = this._styleProfiles.map((p) => p.id);
      const value = ids.includes(chosen) ? chosen : ids.includes(fallbackDefault) ? fallbackDefault : ids[0];
      if (value) select.value = value;
      this.state.settings = { ...this.state.settings, styleProfileId: select.value || chosen };
    }
  }

  async preview() {
    await this.readForm();
    const info = this.resolveSideInfo("char");
    const user = this.resolveSideInfo("user");
    const outfit = info ? resolveOutfit(info, this.state.settings, "char") : { text: "", item: null, allowGuess: true };
    const userOutfit = user ? resolveOutfit(user, this.state.settings, "user") : { text: "", item: null, allowGuess: true };
    // The inspector shows what will be drawn: the tracked state first, the text
    // model's guess only when the brief has nothing, never a wardrobe item.
    const previewCharOutfit =
      outfit.text || this.state.session?.brief?.character?.outfit || (outfit.allowGuess && info ? await this.chosenOutfit("character") : "");
    const previewUserOutfit =
      userOutfit.text || this.state.session?.brief?.persona?.outfit || (userOutfit.allowGuess && user ? await this.chosenOutfit("user") : "");
    const size = sizeForCharacter(this.state.settings);
    const charText = info
      ? characterPrompt(info, this.state.settings, previewCharOutfit, outfit.item, outfit.allowGuess, this.styleTags(), this.state.session?.brief?.character || null)
      : "(no character)";
    const userText = user
      ? personaPrompt(user, this.state.settings, previewUserOutfit, userOutfit.allowGuess, this.styleTags(), this.state.session?.brief?.persona || null)
      : "(no persona)";
    const overrides = this.state.settings.promptOverrides || {};
    $("prompt-char", this._overlay).value = String(overrides.character || "").trim() || charText;
    $("prompt-char-neg", this._overlay).value =
      String(overrides.characterNegative || "").trim() || contentSafeNegatives(negativeForCharacter(this.state.settings));
    $("prompt-user", this._overlay).value = String(overrides.persona || "").trim() || userText;
    $("prompt-user-neg", this._overlay).value =
      String(overrides.personaNegative || "").trim() || contentSafeNegatives(CandidElement.PERSONA_NEGATIVE);
    const edited = Object.values(overrides).some((value) => String(value || "").trim());
    $("prompt-meta", this._overlay).textContent =
      size.width + "x" + size.height +
      " · their reference " + this.state.settings.herRef +
      " · your reference " + this.state.settings.yourRef +
      " · style " + this.state.settings.styleProfileId +
      (edited ? " · edited for this chat" : "");
    $("preview-panel", this._overlay).classList.add("show");
  }
}

if (!customElements.get("marinara-capability-candid")) {
  customElements.define("marinara-capability-candid", CandidElement);
}
