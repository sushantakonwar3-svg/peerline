"use strict";

const ROOM_PATTERN = /^[a-z0-9][a-z0-9-]{2,39}$/;
const NAME_LIMIT = 24;
const MESSAGE_LIMIT = 2000;
const RTC_CONFIG = {
  iceServers: [
    {
      urls: [
        "stun:stun.cloudflare.com:3478",
        "stun:stun.l.google.com:19302",
      ],
    },
  ],
};

const ROOM_ADJECTIVES = [
  "amber", "brisk", "calm", "clever", "cosmic", "crisp", "dusty",
  "gentle", "golden", "hidden", "lively", "lucky", "mellow", "misty",
  "nimble", "quiet", "rapid", "silver", "sunny", "tidy", "velvet", "wild",
];

const ROOM_NOUNS = [
  "badger", "cedar", "comet", "cove", "finch", "harbor", "heron",
  "lantern", "maple", "meadow", "orbit", "otter", "pine", "river",
  "sparrow", "stone", "summit", "tiger", "willow", "wren",
];

const joinScreen = document.querySelector("#join-screen");
const joinForm = document.querySelector("#join-form");
const nameInput = document.querySelector("#name-input");
const roomInput = document.querySelector("#room-input");
const newRoomButton = document.querySelector("#new-room-button");
const joinButton = document.querySelector("#join-button");
const joinError = document.querySelector("#join-error");
const chatScreen = document.querySelector("#chat-screen");
const roomName = document.querySelector("#room-name");
const transportStatus = document.querySelector("#transport-status");
const transportText = document.querySelector("#transport-text");
const leaveButton = document.querySelector("#leave-button");
const inviteHint = document.querySelector("#invite-hint");
const copyInviteButton = document.querySelector("#copy-invite-button");
const peopleCount = document.querySelector("#people-count");
const peerList = document.querySelector("#peer-list");
const messages = document.querySelector("#messages");
const emptyState = document.querySelector("#empty-state");
const messageForm = document.querySelector("#message-form");
const messageInput = document.querySelector("#message-input");
const sendButton = document.querySelector("#send-button");
const composerHint = document.querySelector("#composer-hint");
const toast = document.querySelector("#toast");

let activeRoom = "";
let displayName = "";
let self = null;
let ws = null;
let peers = new Map();
let leaving = true;
let joinedBefore = false;
let fatalError = false;
let socketGeneration = 0;
let reconnectAttempt = 0;
let reconnectTimer = null;
let toastTimer = null;
let toastHideTimer = null;

function cleanRoom(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function cleanName(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NAME_LIMIT);
}

function generateRoom() {
  const adjective = ROOM_ADJECTIVES[Math.floor(Math.random() * ROOM_ADJECTIVES.length)];
  const noun = ROOM_NOUNS[Math.floor(Math.random() * ROOM_NOUNS.length)];
  const number = Math.floor(100 + Math.random() * 900);
  return `${adjective}-${noun}-${number}`;
}

function readStoredName() {
  try {
    return cleanName(localStorage.getItem("peerline:name") ?? "");
  } catch {
    return "";
  }
}

function storeName(name) {
  try {
    localStorage.setItem("peerline:name", name);
  } catch {
    // Storage can be unavailable in private browsing. The room still works.
  }
}

function setTransportStatus(state, label) {
  transportStatus.dataset.state = state;
  transportText.textContent = label;
}

function showJoinError(message) {
  joinError.textContent = message;
  joinError.hidden = false;
}

function clearJoinError() {
  joinError.hidden = true;
  joinError.textContent = "";
}

function showToast(message) {
  clearTimeout(toastTimer);
  clearTimeout(toastHideTimer);
  toast.textContent = message;
  toast.hidden = false;
  requestAnimationFrame(() => toast.classList.add("show"));

  toastTimer = setTimeout(() => {
    toast.classList.remove("show");
    toastHideTimer = setTimeout(() => {
      toast.hidden = true;
    }, 220);
  }, 2400);
}

function clearMessages() {
  messages.replaceChildren(emptyState);
  emptyState.hidden = false;
}

function scrollMessages() {
  messages.scrollTop = messages.scrollHeight;
}

function addSystemMessage(text) {
  emptyState.hidden = true;
  const line = document.createElement("div");
  line.className = "system-line";
  line.textContent = text;
  messages.append(line);
  scrollMessages();
}

function initialsFor(name) {
  const parts = cleanName(name).split(" ").filter(Boolean).slice(0, 2);
  const initials = parts
    .map((part) => Array.from(part)[0] ?? "")
    .join("")
    .toUpperCase();
  return initials || "?";
}

function avatarColor(name) {
  let hue = 0;
  for (const character of name) {
    hue = (hue * 31 + (character.codePointAt(0) ?? 0)) % 360;
  }
  return `hsl(${hue} 34% 27%)`;
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat([], {
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function addMessage(author, text, mine) {
  const safeText = String(text).slice(0, MESSAGE_LIMIT);
  if (!safeText.trim()) return;

  emptyState.hidden = true;

  const row = document.createElement("article");
  row.className = mine ? "message mine" : "message";

  const avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = initialsFor(author);
  avatar.style.setProperty("--avatar-color", avatarColor(author));

  const body = document.createElement("div");
  body.className = "message-body";

  const meta = document.createElement("div");
  meta.className = "message-meta";

  const authorNode = document.createElement("span");
  authorNode.className = "message-author";
  authorNode.textContent = mine ? `${cleanName(author)} (you)` : cleanName(author);

  const time = document.createElement("time");
  time.className = "message-time";
  time.dateTime = new Date().toISOString();
  time.textContent = formatTime(Date.now());

  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.textContent = safeText;

  meta.append(authorNode, time);
  body.append(meta, bubble);
  row.append(avatar, body);
  messages.append(row);

  while (messages.children.length > 500) {
    const first = messages.firstElementChild;
    if (!first || first === emptyState) break;
    first.remove();
  }

  scrollMessages();
}

function peerState(peer) {
  if (peer.dc?.readyState === "open") return "connected";
  if (peer.connectionState === "failed") return "failed";
  return "connecting";
}

function peerStateLabel(state) {
  if (state === "connected") return "direct";
  if (state === "failed") return "no link";
  return "linking";
}

function makePeerChip(name, state, label, isSelf = false) {
  const chip = document.createElement("span");
  chip.className = isSelf ? "peer-chip self" : "peer-chip";
  chip.title = `${cleanName(name)} — ${label}`;

  const dot = document.createElement("span");
  dot.className = "peer-dot";
  dot.dataset.state = state;
  dot.setAttribute("aria-hidden", "true");

  const nameNode = document.createElement("span");
  nameNode.textContent = cleanName(name);

  const labelNode = document.createElement("span");
  labelNode.className = "peer-state";
  labelNode.textContent = label;

  chip.append(dot, nameNode, labelNode);
  return chip;
}

function renderPeers() {
  const chips = [
    makePeerChip(displayName, "connected", "you", true),
  ];

  for (const peer of peers.values()) {
    const state = peerState(peer);
    chips.push(makePeerChip(peer.name, state, peerStateLabel(state)));
  }

  peerList.replaceChildren(...chips);
  peopleCount.textContent = `${peers.size + 1} here`;
  inviteHint.textContent = peers.size
    ? "Anyone with this link can join."
    : "Send this link to someone you trust.";
}

function updateComposer() {
  const connected = [...peers.values()].filter(
    (peer) => peer.dc?.readyState === "open",
  ).length;
  const ready = connected > 0;

  messageInput.disabled = !ready;
  sendButton.disabled = !ready;

  if (ready) {
    messageInput.placeholder = "Write a message…";
    composerHint.textContent = connected === 1
      ? "Direct to 1 peer. Nothing is stored."
      : `Direct to ${connected} peers. Nothing is stored.`;
    composerHint.dataset.tone = "ready";
  } else if (peers.size > 0) {
    messageInput.placeholder = "Opening a direct connection…";
    composerHint.textContent = "Opening a direct connection…";
    composerHint.dataset.tone = "";
  } else {
    messageInput.placeholder = "Waiting for someone to join…";
    composerHint.textContent = "Waiting for someone to join.";
    composerHint.dataset.tone = "";
  }
}

function teardownPeers() {
  for (const peer of peers.values()) destroyPeer(peer);
  peers.clear();
  renderPeers();
  updateComposer();
}

function destroyPeerConnection(peer) {
  peer.pending = [];

  if (peer.dc) {
    peer.dc.onopen = null;
    peer.dc.onclose = null;
    peer.dc.onerror = null;
    peer.dc.onmessage = null;
    try {
      peer.dc.close();
    } catch {
      // Already closed.
    }
    peer.dc = null;
  }

  if (peer.pc) {
    peer.pc.onicecandidate = null;
    peer.pc.ondatachannel = null;
    peer.pc.onconnectionstatechange = null;
    try {
      peer.pc.close();
    } catch {
      // Already closed.
    }
    peer.pc = null;
  }

  peer.connectionState = "new";
}

function destroyPeer(peer) {
  destroyPeerConnection(peer);
}

function startSession() {
  leaving = false;
  fatalError = false;
  joinedBefore = false;
  reconnectAttempt = 0;
  self = null;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  teardownPeers();
  clearMessages();

  roomName.textContent = activeRoom;
  messageInput.value = "";
  updateComposer();
  renderPeers();

  joinScreen.hidden = true;
  chatScreen.hidden = false;
  document.title = `#${activeRoom} — Peerline`;
  setTransportStatus("connecting", "Connecting");

  connectSignaling();
}

function leaveRoom() {
  leaving = true;
  fatalError = false;
  socketGeneration += 1;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;

  if (ws) {
    try {
      ws.close(1000, "Left room");
    } catch {
      // Already closed.
    }
  }

  ws = null;
  self = null;
  teardownPeers();

  chatScreen.hidden = true;
  joinScreen.hidden = false;
  roomInput.value = activeRoom;
  document.title = "Peerline — peer-to-peer chat";
  setTransportStatus("connecting", "Connecting");
  roomInput.focus();
}

function handleJoin(event) {
  event.preventDefault();
  clearJoinError();

  const nextName = cleanName(nameInput.value);
  const nextRoom = cleanRoom(roomInput.value);

  if (!nextName) {
    showJoinError("Enter a name so the other people know who is talking.");
    nameInput.focus();
    return;
  }

  if (!ROOM_PATTERN.test(nextRoom)) {
    showJoinError("Use 3–40 letters, numbers or dashes for the room code.");
    roomInput.focus();
    return;
  }

  displayName = nextName;
  activeRoom = nextRoom;
  nameInput.value = nextName;
  roomInput.value = nextRoom;
  storeName(nextName);

  history.replaceState(
    null,
    "",
    `${location.pathname}${location.search}#${activeRoom}`,
  );
  startSession();
}

function chooseNewRoom() {
  roomInput.value = generateRoom();
  roomInput.focus();
  roomInput.select();
}

async function copyInvite() {
  const inviteUrl = new URL(location.href);
  inviteUrl.hash = activeRoom;

  try {
    await navigator.clipboard.writeText(inviteUrl.toString());
    showToast("Invite link copied.");
    return;
  } catch {
    // Fall back for browsers that block the clipboard API.
  }

  const helper = document.createElement("textarea");
  helper.value = inviteUrl.toString();
  helper.setAttribute("readonly", "");
  helper.style.position = "fixed";
  helper.style.opacity = "0";
  document.body.append(helper);
  helper.select();

  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  helper.remove();

  if (copied) {
    showToast("Invite link copied.");
  } else {
    showToast("Could not copy. Use the address bar link.");
  }
}

function ensurePeer(id, name) {
  if (typeof id !== "string" || !id || id.length > 64) return null;
  if (self && id === self.id) return null;

  let peer = peers.get(id);
  if (!peer) {
    peer = {
      id,
      name: cleanName(name) || "Guest",
      pc: null,
      dc: null,
      pending: [],
      connectionState: "new",
    };
    peers.set(id, peer);
  } else if (cleanName(name)) {
    peer.name = cleanName(name);
  }

  renderPeers();
  updateComposer();
  return peer;
}

function removePeer(id) {
  const peer = peers.get(id);
  if (!peer) return;
  destroyPeer(peer);
  peers.delete(id);
  renderPeers();
  updateComposer();
}

function connectSignaling() {
  if (leaving || fatalError) return;

  if (!navigator.onLine) {
    setTransportStatus("offline", "Offline");
    return;
  }

  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) {
    return;
  }

  clearTimeout(reconnectTimer);
  reconnectTimer = null;

  const generation = ++socketGeneration;
  const url = new URL("/api/ws", location.origin);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("room", activeRoom);
  url.searchParams.set("name", displayName);

  const socket = new WebSocket(url);
  ws = socket;
  setTransportStatus("connecting", reconnectAttempt ? "Reconnecting" : "Connecting");

  socket.addEventListener("open", () => {
    if (generation !== socketGeneration) return;
    setTransportStatus("connecting", "Joining room");
  });

  socket.addEventListener("message", (event) => {
    if (generation !== socketGeneration) return;
    if (typeof event.data === "string") handleSignalPayload(event.data);
  });

  socket.addEventListener("close", () => {
    if (generation !== socketGeneration) return;
    ws = null;
    handleSignalingClosed();
  });

  socket.addEventListener("error", () => {
    // The close event that follows does the recovery work.
  });
}

function handleSignalingClosed() {
  self = null;
  teardownPeers();

  if (leaving || fatalError) return;

  if (!navigator.onLine) {
    setTransportStatus("offline", "Offline");
    return;
  }

  reconnectAttempt += 1;
  const delay = Math.min(700 * 2 ** (reconnectAttempt - 1), 10_000);
  setTransportStatus(
    "reconnecting",
    reconnectAttempt === 1 ? "Reconnecting" : `Retrying (${reconnectAttempt})`,
  );

  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connectSignaling, delay);
}

function handleSignalPayload(raw) {
  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    return;
  }

  if (!message || typeof message.type !== "string") return;

  switch (message.type) {
    case "welcome":
      handleWelcome(message);
      break;
    case "peer-joined":
      handlePeerJoined(message);
      break;
    case "peer-left":
      handlePeerLeft(message);
      break;
    case "offer":
    case "answer":
    case "ice":
      void handleRtcSignal(message);
      break;
    case "error":
      handleRoomError(message);
      break;
  }
}

function handleWelcome(message) {
  const incomingSelf = message.self;
  if (
    !incomingSelf ||
    typeof incomingSelf.id !== "string" ||
    !incomingSelf.id ||
    incomingSelf.id.length > 64
  ) {
    return;
  }

  self = {
    id: incomingSelf.id,
    name: cleanName(incomingSelf.name) || displayName,
  };
  reconnectAttempt = 0;
  setTransportStatus("online", "Room live");

  const existingPeers = Array.isArray(message.peers) ? message.peers : [];
  for (const candidate of existingPeers) {
    if (!candidate || typeof candidate.id !== "string") continue;
    const peer = ensurePeer(candidate.id, candidate.name);
    if (peer && !peer.pc) void startOffer(peer);
  }

  if (!joinedBefore) {
    joinedBefore = true;
    addSystemMessage("Room opened. Copy the invite link to bring someone in.");
  } else {
    addSystemMessage("Signaling restored. Rejoining the room.");
  }

  renderPeers();
  updateComposer();
}

function handlePeerJoined(message) {
  const incoming = message.peer;
  if (!incoming || typeof incoming.id !== "string") return;
  if (self && incoming.id === self.id) return;

  const alreadyHere = peers.has(incoming.id);
  const peer = ensurePeer(incoming.id, incoming.name);
  if (!peer) return;

  if (!alreadyHere) addSystemMessage(`${peer.name} joined.`);
}

function handlePeerLeft(message) {
  const incoming = message.peer;
  if (!incoming || typeof incoming.id !== "string") return;

  const peer = peers.get(incoming.id);
  if (!peer) return;

  const name = cleanName(incoming.name) || peer.name;
  addSystemMessage(`${name} left.`);
  removePeer(incoming.id);
}

function handleRoomError(message) {
  fatalError = true;
  const text = typeof message.message === "string"
    ? message.message.slice(0, 180)
    : "This room is not available.";

  setTransportStatus("offline", "Room unavailable");
  addSystemMessage(text);
  showToast(text);

  if (ws) {
    try {
      ws.close(1008, "Room unavailable");
    } catch {
      // Already closed.
    }
  }
}

function sendSignal(type, to, payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type, to, payload }));
}

function createPeerConnection(peer) {
  const pc = new RTCPeerConnection(RTC_CONFIG);
  peer.pc = pc;
  peer.connectionState = "new";
  peer.pending = [];

  pc.onicecandidate = (event) => {
    if (!event.candidate || peers.get(peer.id) !== peer) return;
    sendSignal("ice", peer.id, event.candidate.toJSON());
  };

  pc.onconnectionstatechange = () => {
    if (peers.get(peer.id) !== peer) return;
    peer.connectionState = pc.connectionState;
    renderPeers();
    updateComposer();
  };

  pc.ondatachannel = (event) => {
    if (peers.get(peer.id) !== peer) return;
    attachDataChannel(peer, event.channel);
  };

  return pc;
}

async function startOffer(peer) {
  if (peers.get(peer.id) !== peer || peer.pc) return;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

  const pc = createPeerConnection(peer);
  const channel = pc.createDataChannel("peerline-chat", { ordered: true });
  attachDataChannel(peer, channel);

  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    if (peers.get(peer.id) !== peer || !pc.localDescription) return;
    sendSignal("offer", peer.id, {
      type: pc.localDescription.type,
      sdp: pc.localDescription.sdp,
    });
  } catch {
    failPeer(peer);
  }
}

async function handleRtcSignal(message) {
  const from = message.from;
  if (typeof from !== "string" || !from || from.length > 64) return;
  if (self && from === self.id) return;

  const payload = message.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;

  if (message.type === "offer") {
    await acceptOffer(from, message.fromName, payload);
    return;
  }

  const peer = peers.get(from);
  if (!peer) return;

  if (message.type === "answer") {
    if (typeof payload.sdp !== "string" || !peer.pc) return;

    try {
      await peer.pc.setRemoteDescription({ type: "answer", sdp: payload.sdp });
      if (peers.get(peer.id) !== peer) return;
      await flushPendingCandidates(peer);
    } catch {
      failPeer(peer);
    }
    return;
  }

  if (message.type === "ice") {
    if (typeof payload.candidate !== "string") return;

    let candidate;
    try {
      candidate = new RTCIceCandidate(payload);
    } catch {
      return;
    }

    if (peer.pc?.remoteDescription) {
      try {
        await peer.pc.addIceCandidate(candidate);
      } catch {
        // A stale candidate is harmless.
      }
    } else {
      if (peer.pending.length >= 100) peer.pending.shift();
      peer.pending.push(candidate);
    }
  }
}

async function acceptOffer(from, fromName, payload) {
  if (typeof payload.sdp !== "string" || payload.sdp.length > 60_000) return;

  const peer = ensurePeer(from, fromName);
  if (!peer) return;

  // The existing peer never offers first, so a second offer is a duplicate.
  if (peer.pc || peer.dc) return;

  const pc = createPeerConnection(peer);

  try {
    await pc.setRemoteDescription({ type: "offer", sdp: payload.sdp });
    if (peers.get(peer.id) !== peer) return;
    await flushPendingCandidates(peer);

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    if (peers.get(peer.id) !== peer || !pc.localDescription) return;
    sendSignal("answer", peer.id, {
      type: pc.localDescription.type,
      sdp: pc.localDescription.sdp,
    });
  } catch {
    failPeer(peer);
  }
}

async function flushPendingCandidates(peer) {
  const pc = peer.pc;
  if (!pc || !pc.remoteDescription) return;

  const queued = peer.pending.splice(0);
  for (const candidate of queued) {
    try {
      await pc.addIceCandidate(candidate);
    } catch {
      // A candidate can become irrelevant when the connection changes.
    }
  }
}

function attachDataChannel(peer, channel) {
  if (peers.get(peer.id) !== peer) {
    try {
      channel.close();
    } catch {
      // Already closed.
    }
    return;
  }

  if (peer.dc && peer.dc !== channel) {
    try {
      peer.dc.close();
    } catch {
      // Already closed.
    }
  }

  peer.dc = channel;

  channel.onopen = () => {
    if (peers.get(peer.id) !== peer || peer.dc !== channel) return;
    peer.connectionState = "connected";
    renderPeers();
    updateComposer();
    if (document.activeElement === document.body) messageInput.focus();
  };

  channel.onclose = () => {
    if (peers.get(peer.id) !== peer || peer.dc !== channel) return;
    peer.dc = null;
    peer.connectionState = "failed";
    renderPeers();
    updateComposer();
  };

  channel.onerror = () => {
    if (peers.get(peer.id) !== peer || peer.dc !== channel) return;
    renderPeers();
    updateComposer();
  };

  channel.onmessage = (event) => {
    handleChatData(peer, event.data);
  };
}

function handleChatData(peer, raw) {
  if (typeof raw !== "string" || raw.length > 10_000) return;
  if (peers.get(peer.id) !== peer) return;

  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    return;
  }

  if (!message || message.type !== "chat" || typeof message.text !== "string") {
    return;
  }

  const text = message.text.slice(0, MESSAGE_LIMIT);
  if (!text.trim()) return;
  addMessage(peer.name, text, false);
}

function failPeer(peer) {
  if (peers.get(peer.id) !== peer) return;
  destroyPeerConnection(peer);
  peer.connectionState = "failed";

  if (!peer.failureNoted) {
    peer.failureNoted = true;
    addSystemMessage(`Could not open a direct link to ${peer.name}.`);
  }

  renderPeers();
  updateComposer();
}

function handleChatSubmit(event) {
  event.preventDefault();

  const text = messageInput.value.trim().slice(0, MESSAGE_LIMIT);
  if (!text) return;

  const targets = [...peers.values()].filter(
    (peer) => peer.dc?.readyState === "open",
  );

  if (targets.length === 0) {
    showToast("No one is connected yet.");
    updateComposer();
    return;
  }

  let delivered = 0;
  const payload = JSON.stringify({
    type: "chat",
    id: crypto.randomUUID(),
    text,
  });

  for (const peer of targets) {
    try {
      peer.dc.send(payload);
      delivered += 1;
    } catch {
      // A peer can drop between the readiness check and this send.
    }
  }

  if (delivered === 0) {
    showToast("The direct link dropped. Try again in a moment.");
    updateComposer();
    return;
  }

  addMessage(displayName, text, true);
  messageInput.value = "";
  messageInput.focus();
}

function setup() {
  let hashRoom = location.hash.slice(1);
  try {
    hashRoom = decodeURIComponent(hashRoom);
  } catch {
    // Keep the raw hash if it is not valid URI encoding.
  }
  hashRoom = cleanRoom(hashRoom);

  nameInput.value = readStoredName();
  roomInput.value = ROOM_PATTERN.test(hashRoom) ? hashRoom : generateRoom();

  joinForm.addEventListener("submit", handleJoin);
  newRoomButton.addEventListener("click", chooseNewRoom);
  leaveButton.addEventListener("click", leaveRoom);
  copyInviteButton.addEventListener("click", () => void copyInvite());
  messageForm.addEventListener("submit", handleChatSubmit);

  nameInput.addEventListener("input", clearJoinError);
  roomInput.addEventListener("input", clearJoinError);
  roomInput.addEventListener("blur", () => {
    roomInput.value = cleanRoom(roomInput.value);
  });

  window.addEventListener("offline", () => {
    if (!leaving) setTransportStatus("offline", "Offline");
  });

  window.addEventListener("online", () => {
    if (leaving || chatScreen.hidden) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    reconnectAttempt = 0;
    connectSignaling();
  });

  window.addEventListener("pagehide", () => {
    if (leaving) return;
    leaving = true;
    socketGeneration += 1;
    try {
      ws?.close(1000, "Page closed");
    } catch {
      // The page is going away.
    }
  });

  if (nameInput.value) {
    roomInput.focus();
  } else {
    nameInput.focus();
  }
}

setup();
