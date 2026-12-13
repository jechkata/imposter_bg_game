import {
  MIN_PLAYERS,
  MAX_PLAYERS,
  MIN_TIMER_MINUTES,
  MAX_TIMER_MINUTES,
  getMaxImposters,
  createInitialConfig,
  getRemainingWordCount,
  startRound,
  rerollRoundWord,
  getPlayerRevealData,
  pickStartingPlayer,
  createEmptyVotes,
  tallyVotes,
  generateStealOptions,
  resolveStealAttempt,
  applyRoundOutcome,
} from "../../js/engine.js";
import { createHostRoom, joinGuestRoom } from "./net.js";

const NICK_STORAGE_KEY = "imposter_bg_online_nick_v1";
const HOST_STORAGE_KEY = "imposter_bg_online_host_v1";

const state = {
  role: null, // 'host' | 'guest'
  myId: null,
  myName: "",
  roomCode: "",
  net: null,
  categories: [],
  // Host-only authoritative state
  hostConfig: createInitialConfig({ players: [] }),
  hostRound: null,
  readySet: new Set(),
  ballots: new Map(), // voterId -> targetId
  // Client view state
  lobbyPlayers: [], // [{ id, name, score, isHost }]
  lobbySettings: {
    imposterCount: 1,
    timerMinutes: 4,
    imposterHint: true,
    selectedCategoryIds: [],
  },
  roundNumber: 0,
  myRoleData: null,
  cardHidden: false,
  isReady: false,
  playInfo: {
    starterName: "",
    categoryName: "",
    timerMinutes: 4,
    remainingSeconds: 0,
    running: false,
  },
  timerInterval: null,
  selectedVoteTargetId: null,
  hasVoted: false,
  stealInfo: {
    accusedId: null,
    accusedName: "",
    categoryName: "",
    options: [],
    selectedWord: null,
  },
  resultsInfo: null,
};

const els = {};

function cacheElements() {
  const ids = [
    "online-round-badge",
    "btn-open-rules",
    "btn-close-rules",
    "modal-rules",
    "input-nickname",
    "entry-error",
    "btn-create-room",
    "join-room-form",
    "input-room-code",
    "lobby-room-code",
    "btn-copy-code",
    "btn-copy-link",
    "lobby-copy-status",
    "lobby-player-count",
    "lobby-player-list",
    "lobby-error",
    "host-settings-wrap",
    "online-imposter-sub",
    "online-imposter-selector",
    "online-timer-label",
    "online-timer-dec",
    "online-timer-unlimited",
    "online-timer-inc",
    "online-hint-toggle",
    "online-cats-all",
    "online-cats-none",
    "online-category-pills",
    "guest-waiting-box",
    "guest-settings-summary",
    "btn-leave-room",
    "btn-host-start",
    "role-ready-counter",
    "btn-online-reroll",
    "online-role-card",
    "online-card-badge",
    "online-card-category",
    "online-card-secret",
    "online-card-extra",
    "btn-toggle-privacy",
    "btn-mark-ready",
    "role-host-footer",
    "btn-host-begin-discussion",
    "role-guest-footer",
    "online-starter-badge",
    "online-play-category",
    "online-timer-display",
    "online-timer-status",
    "online-host-timer-controls",
    "btn-online-pause",
    "btn-online-plus",
    "play-host-footer",
    "btn-host-go-vote",
    "play-guest-footer",
    "online-vote-progress",
    "online-vote-tie",
    "online-vote-choices",
    "btn-cast-online-vote",
    "online-steal-title",
    "online-steal-sub",
    "online-steal-grid",
    "online-steal-footer",
    "btn-online-steal-confirm",
    "online-result-badge",
    "online-result-headline",
    "online-result-detail",
    "online-result-word",
    "online-result-imposters",
    "online-result-scores",
    "results-host-footer",
    "btn-host-lobby",
    "btn-host-next-round",
    "results-guest-footer",
  ];
  for (const id of ids) {
    els[id] = document.getElementById(id);
  }
}

function showScreen(screenId) {
  document.querySelectorAll(".screen").forEach((el) => {
    el.classList.toggle("screen--active", el.id === screenId);
  });

  const showBadge = screenId !== "screen-entry" && screenId !== "screen-lobby" && state.roundNumber > 0;
  els["online-round-badge"].hidden = !showBadge;
  if (showBadge) {
    els["online-round-badge"].textContent = `Рунд ${state.roundNumber}`;
  }
}

function stopLocalTimer() {
  if (state.timerInterval !== null) {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
  }
}

function formatClock(totalSeconds) {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function saveHostSettings() {
  try {
    localStorage.setItem(
      HOST_STORAGE_KEY,
      JSON.stringify({
        imposterCount: state.hostConfig.imposterCount,
        timerMinutes: state.hostConfig.timerMinutes,
        imposterHint: state.hostConfig.imposterHint,
        selectedCategoryIds: state.hostConfig.selectedCategoryIds,
        usedWordsByCategory: state.hostConfig.usedWordsByCategory,
      })
    );
  } catch {
    // Ignore storage errors.
  }
}

function loadHostSettings() {
  try {
    const raw = localStorage.getItem(HOST_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/* ---------- Host Authoritative Actions ---------- */

function buildLobbyPayload() {
  return {
    type: "lobby_state",
    roomCode: state.roomCode,
    players: state.hostConfig.players.map((p) => ({
      id: p.id,
      name: p.name,
      score: p.score,
      isHost: p.id === state.myId,
    })),
    settings: {
      imposterCount: state.hostConfig.imposterCount,
      timerMinutes: state.hostConfig.timerMinutes,
      imposterHint: state.hostConfig.imposterHint,
      selectedCategoryIds: state.hostConfig.selectedCategoryIds,
    },
  };
}

function syncLobby() {
  const payload = buildLobbyPayload();
  state.net?.broadcast(payload);
  applyLobbyState(payload);
}

function handleCreateRoom() {
  const name = els["input-nickname"].value.trim();
  els["entry-error"].hidden = true;
  if (!name) {
    els["entry-error"].textContent = "Въведете вашето име.";
    els["entry-error"].hidden = false;
    return;
  }

  localStorage.setItem(NICK_STORAGE_KEY, name);
  state.myName = name;
  state.role = "host";

  const savedHost = loadHostSettings();
  const validIds = new Set(state.categories.map((c) => c.id));
  let selectedCats = Array.isArray(savedHost.selectedCategoryIds)
    ? savedHost.selectedCategoryIds.filter((id) => validIds.has(id))
    : [];
  if (selectedCats.length === 0) {
    selectedCats = state.categories
      .filter((c) => c.group === "classic")
      .map((c) => c.id);
    if (selectedCats.length === 0) {
      selectedCats = state.categories.map((c) => c.id);
    }
  }

  state.hostConfig = createInitialConfig({
    ...savedHost,
    players: [],
    selectedCategoryIds: selectedCats,
  });

  els["btn-create-room"].disabled = true;

  try {
    state.net = createHostRoom({
      onReady: ({ roomCode, peerId }) => {
        state.roomCode = roomCode;
        state.myId = peerId;
        state.hostConfig.players = [{ id: peerId, name, score: 0 }];
        els["btn-create-room"].disabled = false;
        syncLobby();
        showScreen("screen-lobby");
      },
      onPlayerJoin: (peerId, meta) => {
        if (state.hostConfig.players.length >= MAX_PLAYERS) {
          state.net.kick(peerId);
          return;
        }
        const baseName = String(meta?.name || "Играч").trim().slice(0, 22) || "Играч";
        let finalName = baseName;
        let suffix = 2;
        while (state.hostConfig.players.some((p) => p.name.toLowerCase() === finalName.toLowerCase())) {
          finalName = `${baseName} (${suffix})`;
          suffix += 1;
        }
        state.hostConfig.players.push({ id: peerId, name: finalName, score: 0 });
        syncLobby();
      },
      onPlayerMessage: (peerId, msg) => handleHostIncomingMessage(peerId, msg),
      onPlayerLeave: (peerId) => {
        state.hostConfig.players = state.hostConfig.players.filter((p) => p.id !== peerId);
        state.readySet.delete(peerId);
        state.ballots.delete(peerId);
        syncLobby();
      },
      onError: (err) => {
        els["btn-create-room"].disabled = false;
        els["entry-error"].textContent = err?.message || "Грешка при създаване на стая.";
        els["entry-error"].hidden = false;
      },
    });
  } catch (err) {
    els["btn-create-room"].disabled = false;
    els["entry-error"].textContent = err.message;
    els["entry-error"].hidden = false;
  }
}

function handleJoinRoom(event) {
  event.preventDefault();
  const name = els["input-nickname"].value.trim();
  const code = els["input-room-code"].value.trim().toUpperCase();
  els["entry-error"].hidden = true;

  if (!name) {
    els["entry-error"].textContent = "Въведете вашето име.";
    els["entry-error"].hidden = false;
    return;
  }
  if (code.length < 4) {
    els["entry-error"].textContent = "Въведете валиден код на стаята.";
    els["entry-error"].hidden = false;
    return;
  }

  localStorage.setItem(NICK_STORAGE_KEY, name);
  state.myName = name;
  state.role = "guest";

  const joinBtn = document.getElementById("btn-join-room");
  joinBtn.disabled = true;

  try {
    state.net = joinGuestRoom({
      roomCode: code,
      playerName: name,
      onOpen: ({ peerId, roomCode: joinedCode }) => {
        state.myId = peerId;
        state.roomCode = joinedCode;
        joinBtn.disabled = false;
        showScreen("screen-lobby");
      },
      onMessage: (msg) => handleClientMessage(msg),
      onClose: () => {
        stopLocalTimer();
        state.net = null;
        els["entry-error"].textContent = "Връзката със стаята беше прекъсната.";
        els["entry-error"].hidden = false;
        showScreen("screen-entry");
      },
      onError: (err) => {
        joinBtn.disabled = false;
        els["entry-error"].textContent =
          err?.message || "Неуспешно свързване със стаята.";
        els["entry-error"].hidden = false;
      },
    });
  } catch (err) {
    joinBtn.disabled = false;
    els["entry-error"].textContent = err.message;
    els["entry-error"].hidden = false;
  }
}

function handleHostIncomingMessage(peerId, msg) {
  if (!msg || typeof msg.type !== "string") return;

  if (msg.type === "player_ready") {
    state.readySet.add(peerId);
    const readyPayload = {
      type: "ready_update",
      readyCount: state.readySet.size,
      total: state.hostConfig.players.length,
    };
    state.net.broadcast(readyPayload);
    applyReadyUpdate(readyPayload);
  } else if (msg.type === "cast_vote" && state.hostRound) {
    if (!state.hostConfig.players.some((p) => p.id === msg.targetId)) return;
    state.ballots.set(peerId, msg.targetId);
    broadcastVoteProgress();
    if (state.ballots.size >= state.hostConfig.players.length) {
      finalizeHostVotes();
    }
  } else if (msg.type === "steal_guess" && state.hostRound) {
    if (peerId !== state.hostRound.accusedPlayerId) return;
    const outcome = resolveStealAttempt(state.hostConfig, state.hostRound, msg.word);
    state.hostConfig = outcome.config;
    state.hostRound = outcome.round;
    saveHostSettings();
    broadcastResults();
  }
}

function hostStartOrNextRound() {
  if (state.hostConfig.players.length < MIN_PLAYERS) {
    els["lobby-error"].textContent = `Нужни са поне ${MIN_PLAYERS} играчи.`;
    els["lobby-error"].hidden = false;
    return;
  }
  if (state.hostConfig.selectedCategoryIds.length === 0) {
    els["lobby-error"].textContent = "Изберете поне една категория.";
    els["lobby-error"].hidden = false;
    return;
  }
  els["lobby-error"].hidden = true;

  const { config, round } = startRound(state.hostConfig, state.categories);
  state.hostConfig = config;
  state.hostRound = round;
  state.readySet = new Set();
  state.ballots = new Map();
  saveHostSettings();

  dispatchPrivateRoles();
}

function hostRerollWord() {
  if (!state.hostRound) return;
  const { config, round } = rerollRoundWord(state.hostConfig, state.hostRound, state.categories);
  state.hostConfig = config;
  state.hostRound = round;
  state.readySet = new Set();
  saveHostSettings();

  dispatchPrivateRoles();
}

function dispatchPrivateRoles() {
  const total = state.hostConfig.players.length;
  for (const player of state.hostConfig.players) {
    const roleData = getPlayerRevealData(state.hostRound, state.hostConfig, player.id);
    const payload = {
      type: "role_assigned",
      roundNumber: state.hostRound.roundNumber,
      roleData,
      totalPlayers: total,
    };
    if (player.id === state.myId) {
      handleClientMessage(payload);
    } else {
      state.net.sendTo(player.id, payload);
    }
  }
}

function hostBeginDiscussion() {
  const starter = pickStartingPlayer(state.hostConfig.players);
  state.hostRound.starterPlayerId = starter ? starter.id : state.hostConfig.players[0].id;
  const mins = state.hostConfig.timerMinutes;

  const payload = {
    type: "play_state",
    starterName: starter ? starter.name : "",
    categoryName: state.hostRound.categoryName,
    timerMinutes: mins,
    remainingSeconds: mins * 60,
    running: mins > 0,
  };
  state.net.broadcast(payload);
  handleClientMessage(payload);
}

function broadcastVoteProgress() {
  const payload = {
    type: "vote_progress",
    votedCount: state.ballots.size,
    total: state.hostConfig.players.length,
  };
  state.net.broadcast(payload);
  applyVoteProgress(payload);
}

function finalizeHostVotes() {
  const votesMap = createEmptyVotes(state.hostConfig.players);
  for (const targetId of state.ballots.values()) {
    votesMap[targetId] = (votesMap[targetId] || 0) + 1;
  }

  const result = tallyVotes(votesMap, state.hostRound);
  if (result.status === "tie") {
    state.ballots = new Map();
    const tiePayload = { type: "vote_tie", total: state.hostConfig.players.length };
    state.net.broadcast(tiePayload);
    handleClientMessage(tiePayload);
    return;
  }

  if (result.status === "none") return;

  state.hostRound.accusedPlayerId = result.accusedPlayerId;

  if (result.status === "caught") {
    const options = generateStealOptions(
      state.categories,
      state.hostRound.categoryId,
      state.hostRound.word
    );
    state.hostRound.stealOptions = options;
    const accused = state.hostConfig.players.find((p) => p.id === result.accusedPlayerId);
    const stealPayload = {
      type: "steal_state",
      accusedId: result.accusedPlayerId,
      accusedName: accused ? accused.name : "Импостърът",
      categoryName: state.hostRound.categoryName,
      options,
    };
    state.net.broadcast(stealPayload);
    handleClientMessage(stealPayload);
  } else {
    const outcome = applyRoundOutcome(state.hostConfig, state.hostRound, "imposters");
    state.hostConfig = outcome.config;
    state.hostRound = outcome.round;
    saveHostSettings();
    broadcastResults();
  }
}

function broadcastResults() {
  const imposterNames = state.hostConfig.players
    .filter((p) => state.hostRound.imposterIds.includes(p.id))
    .map((p) => p.name);
  const accused = state.hostConfig.players.find((p) => p.id === state.hostRound.accusedPlayerId);

  const payload = {
    type: "results_state",
    winner: state.hostRound.winner,
    word: state.hostRound.word,
    stealGuess: state.hostRound.stealGuess,
    accusedName: accused ? accused.name : "",
    imposterNames,
    players: state.hostConfig.players,
    pointsAwarded: state.hostRound.pointsAwarded,
  };
  state.net.broadcast(payload);
  handleClientMessage(payload);
}

/* ---------- Client Message Router & Renderers ---------- */

function handleClientMessage(msg) {
  if (!msg || typeof msg.type !== "string") return;

  switch (msg.type) {
    case "kicked":
      state.net?.destroy();
      state.net = null;
      els["entry-error"].textContent = "Стаята е пълна или бяхте премахнат.";
      els["entry-error"].hidden = false;
      showScreen("screen-entry");
      break;
    case "lobby_state":
      applyLobbyState(msg);
      showScreen("screen-lobby");
      break;
    case "role_assigned":
      state.roundNumber = msg.roundNumber;
      state.myRoleData = msg.roleData;
      state.cardHidden = false;
      state.isReady = false;
      applyReadyUpdate({ readyCount: 0, total: msg.totalPlayers });
      renderPrivateRoleScreen();
      showScreen("screen-online-role");
      break;
    case "ready_update":
      applyReadyUpdate(msg);
      break;
    case "play_state":
      state.playInfo = {
        starterName: msg.starterName,
        categoryName: msg.categoryName,
        timerMinutes: msg.timerMinutes,
        remainingSeconds: msg.remainingSeconds,
        running: msg.running,
      };
      startSyncedTimerView();
      showScreen("screen-online-play");
      break;
    case "timer_sync":
      state.playInfo.remainingSeconds = msg.remainingSeconds;
      state.playInfo.running = msg.running;
      renderSyncedTimer();
      break;
    case "vote_state":
      state.selectedVoteTargetId = null;
      state.hasVoted = false;
      els["online-vote-tie"].hidden = true;
      applyVoteProgress({ votedCount: 0, total: state.lobbyPlayers.length });
      renderOnlineVoteScreen();
      showScreen("screen-online-vote");
      break;
    case "vote_progress":
      applyVoteProgress(msg);
      break;
    case "vote_tie":
      state.selectedVoteTargetId = null;
      state.hasVoted = false;
      els["online-vote-tie"].hidden = false;
      applyVoteProgress({ votedCount: 0, total: msg.total });
      renderOnlineVoteScreen();
      break;
    case "steal_state":
      state.stealInfo = {
        accusedId: msg.accusedId,
        accusedName: msg.accusedName,
        categoryName: msg.categoryName,
        options: msg.options || [],
        selectedWord: null,
      };
      renderOnlineStealScreen();
      showScreen("screen-online-steal");
      break;
    case "results_state":
      stopLocalTimer();
      state.resultsInfo = msg;
      renderOnlineResultsScreen();
      showScreen("screen-online-results");
      break;
    default:
      break;
  }
}

function applyLobbyState(msg) {
  state.roomCode = msg.roomCode;
  state.lobbyPlayers = msg.players || [];
  state.lobbySettings = msg.settings || state.lobbySettings;

  els["lobby-room-code"].textContent = state.roomCode;
  els["lobby-player-count"].textContent = `${state.lobbyPlayers.length} / ${MAX_PLAYERS}`;

  const list = els["lobby-player-list"];
  list.innerHTML = "";
  for (const player of state.lobbyPlayers) {
    const li = document.createElement("li");
    li.className = "lobby-player";

    const left = document.createElement("div");
    left.className = "lobby-player__left";
    const nameSpan = document.createElement("span");
    nameSpan.textContent = player.id === state.myId ? `${player.name} (Ти)` : player.name;
    left.appendChild(nameSpan);

    if (player.isHost) {
      const badge = document.createElement("span");
      badge.className = "host-tag";
      badge.textContent = "Домакин";
      left.appendChild(badge);
    }

    li.appendChild(left);

    if (state.role === "host" && player.id !== state.myId) {
      const kickBtn = document.createElement("button");
      kickBtn.type = "button";
      kickBtn.className = "player-chip__remove";
      kickBtn.textContent = "×";
      kickBtn.setAttribute("aria-label", `Премахни ${player.name}`);
      kickBtn.addEventListener("click", () => {
        state.net.kick(player.id);
        state.hostConfig.players = state.hostConfig.players.filter((p) => p.id !== player.id);
        syncLobby();
      });
      li.appendChild(kickBtn);
    }

    list.appendChild(li);
  }

  const isHost = state.role === "host";
  els["host-settings-wrap"].hidden = !isHost;
  els["guest-waiting-box"].hidden = isHost;
  els["btn-host-start"].hidden = !isHost;
  els["btn-host-start"].disabled = state.lobbyPlayers.length < MIN_PLAYERS;

  if (isHost) {
    renderHostSettings();
  } else {
    const s = state.lobbySettings;
    const timerTxt = s.timerMinutes === 0 ? "Безкраен таймер" : `${s.timerMinutes} мин`;
    const hintTxt = s.imposterHint ? "Подсказка: ВКЛ" : "Подсказка: ИЗКЛ";
    els["guest-settings-summary"].textContent =
      `Импостъри: ${s.imposterCount} · ${timerTxt} · ${hintTxt}`;
  }
}

function renderHostSettings() {
  const cfg = state.hostConfig;
  const maxImp = getMaxImposters(Math.max(MIN_PLAYERS, cfg.players.length));
  if (cfg.imposterCount > maxImp) cfg.imposterCount = maxImp;

  els["online-imposter-selector"].querySelectorAll(".segmented__btn").forEach((btn) => {
    const val = Number(btn.dataset.imposters);
    btn.disabled = val > maxImp;
    btn.classList.toggle("segmented__btn--active", val === cfg.imposterCount);
  });

  if (cfg.timerMinutes === 0) {
    els["online-timer-label"].textContent = "Без ограничение";
    els["online-timer-unlimited"].classList.add("stepper-pill--active");
  } else {
    els["online-timer-label"].textContent = `${cfg.timerMinutes} ${cfg.timerMinutes === 1 ? "минута" : "минути"}`;
    els["online-timer-unlimited"].classList.remove("stepper-pill--active");
    els["online-timer-dec"].disabled = cfg.timerMinutes <= MIN_TIMER_MINUTES;
    els["online-timer-inc"].disabled = cfg.timerMinutes >= MAX_TIMER_MINUTES;
  }

  els["online-hint-toggle"].querySelectorAll(".segmented__btn").forEach((btn) => {
    const isOn = btn.dataset.hint === "on";
    btn.classList.toggle("segmented__btn--active", isOn === cfg.imposterHint);
  });

  const container = els["online-category-pills"];
  container.innerHTML = "";
  for (const cat of state.categories) {
    const isSelected = cfg.selectedCategoryIds.includes(cat.id);
    const remaining = getRemainingWordCount(cat, cfg.usedWordsByCategory);
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = `cat-pill${isSelected ? " cat-pill--active" : ""}`;

    const label = document.createElement("span");
    label.textContent = cat.name;
    const count = document.createElement("span");
    count.className = "cat-pill__count";
    count.textContent = `${remaining}/${cat.items.length}`;

    pill.append(label, count);
    pill.addEventListener("click", () => {
      if (cfg.selectedCategoryIds.includes(cat.id)) {
        cfg.selectedCategoryIds = cfg.selectedCategoryIds.filter((id) => id !== cat.id);
      } else {
        cfg.selectedCategoryIds = [...cfg.selectedCategoryIds, cat.id];
      }
      saveHostSettings();
      syncLobby();
    });
    container.appendChild(pill);
  }
}

function applyReadyUpdate({ readyCount, total }) {
  els["role-ready-counter"].textContent = `Готови: ${readyCount} / ${total}`;
}

function renderPrivateRoleScreen() {
  const isHost = state.role === "host";
  els["btn-online-reroll"].hidden = !isHost;
  els["role-host-footer"].hidden = !isHost;
  els["role-guest-footer"].hidden = isHost;

  const data = state.myRoleData;
  const card = els["online-role-card"];
  const badge = els["online-card-badge"];
  const extra = els["online-card-extra"];
  extra.innerHTML = "";

  if (state.cardHidden) {
    card.className = "online-role-card online-role-card--hidden";
    badge.hidden = true;
    els["online-card-category"].hidden = true;
    els["online-card-secret"].textContent = "Картата е скрита";
    els["btn-toggle-privacy"].textContent = "Покажи картата";
    els["btn-toggle-privacy"].style.color = "";
    els["btn-toggle-privacy"].style.borderColor = "";
  } else {
    badge.hidden = false;
    els["online-card-category"].hidden = false;
    card.className = `online-role-card ${data.isImposter ? "online-role-card--imposter" : "online-role-card--civilian"}`;
    badge.className = `role-badge ${data.isImposter ? "role-badge--imposter" : "role-badge--civilian"}`;
    badge.textContent = data.isImposter ? "Импостър" : "Гражданин";
    els["online-card-category"].textContent = `Категория: ${data.categoryName}`;

    if (data.isImposter) {
      els["online-card-secret"].textContent = "Не знаеш думата";
      const hintDiv = document.createElement("div");
      hintDiv.textContent = data.hint ? `Подсказка: ${data.hint}` : "Без подсказка";
      extra.appendChild(hintDiv);
      if (data.fellowImposters.length > 0) {
        const matesDiv = document.createElement("div");
        matesDiv.textContent = `Друг импостър: ${data.fellowImposters.join(", ")}`;
        extra.appendChild(matesDiv);
      }
    } else {
      els["online-card-secret"].textContent = data.word;
    }

    els["btn-toggle-privacy"].textContent = "Скрий картата";
    els["btn-toggle-privacy"].style.color = "#4A515E";
    els["btn-toggle-privacy"].style.borderColor = "rgba(20,23,29,0.2)";
  }

  els["btn-mark-ready"].disabled = state.isReady;
  els["btn-mark-ready"].textContent = state.isReady ? "Готов си ✓" : "Готов съм";
}

function startSyncedTimerView() {
  stopLocalTimer();
  const isHost = state.role === "host";
  els["online-host-timer-controls"].hidden = !isHost || state.playInfo.timerMinutes === 0;
  els["play-host-footer"].hidden = !isHost;
  els["play-guest-footer"].hidden = isHost;

  els["online-starter-badge"].textContent = `Пръв говори: ${state.playInfo.starterName}`;
  els["online-play-category"].textContent = state.playInfo.categoryName;

  if (state.playInfo.timerMinutes > 0) {
    state.timerInterval = window.setInterval(() => {
      if (!state.playInfo.running || state.playInfo.remainingSeconds <= 0) return;
      state.playInfo.remainingSeconds -= 1;
      if (state.playInfo.remainingSeconds === 0) {
        state.playInfo.running = false;
      }
      renderSyncedTimer();
      if (state.role === "host" && state.playInfo.remainingSeconds % 5 === 0) {
        state.net.broadcast({
          type: "timer_sync",
          remainingSeconds: state.playInfo.remainingSeconds,
          running: state.playInfo.running,
        });
      }
    }, 1000);
  }

  renderSyncedTimer();
}

function renderSyncedTimer() {
  if (state.playInfo.timerMinutes === 0) {
    els["online-timer-display"].textContent = "∞";
    els["online-timer-display"].classList.remove("timer-clock--urgent");
    els["online-timer-status"].textContent = "Без ограничение във времето";
    return;
  }

  const secs = state.playInfo.remainingSeconds;
  els["online-timer-display"].textContent = formatClock(secs);
  els["online-timer-display"].classList.toggle("timer-clock--urgent", secs <= 15);
  els["btn-online-pause"].textContent = state.playInfo.running ? "Пауза" : "Продължи";

  if (secs === 0) {
    els["online-timer-status"].textContent = "Времето изтече! Време е за гласуване.";
  } else if (!state.playInfo.running) {
    els["online-timer-status"].textContent = "Таймерът е на пауза";
  } else {
    els["online-timer-status"].textContent = "Време за обсъждане";
  }
}

function applyVoteProgress({ votedCount, total }) {
  els["online-vote-progress"].textContent = `Гласували: ${votedCount} / ${total}`;
}

function renderOnlineVoteScreen() {
  const container = els["online-vote-choices"];
  container.innerHTML = "";

  for (const player of state.lobbyPlayers) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `vote-choice${state.selectedVoteTargetId === player.id ? " vote-choice--selected" : ""}`;
    btn.disabled = state.hasVoted;

    const nameSpan = document.createElement("span");
    nameSpan.textContent = player.id === state.myId ? `${player.name} (Ти)` : player.name;

    const mark = document.createElement("span");
    mark.textContent = state.selectedVoteTargetId === player.id ? "Избран" : "";

    btn.append(nameSpan, mark);
    btn.addEventListener("click", () => {
      if (state.hasVoted) return;
      state.selectedVoteTargetId = player.id;
      renderOnlineVoteScreen();
    });
    container.appendChild(btn);
  }

  const castBtn = els["btn-cast-online-vote"];
  if (state.hasVoted) {
    castBtn.disabled = true;
    castBtn.textContent = "Гласът е изпратен — изчакване...";
  } else {
    castBtn.disabled = !state.selectedVoteTargetId;
    castBtn.textContent = "Изпрати глас";
  }
}

function renderOnlineStealScreen() {
  const info = state.stealInfo;
  const isMe = info.accusedId === state.myId;
  els["online-steal-title"].textContent = `Разкрихте ${info.accusedName}!`;
  els["online-steal-sub"].textContent = isMe
    ? `Избери тайната дума от категория ${info.categoryName}, за да откраднеш победата.`
    : `${info.accusedName} има последен шанс да познае думата от категория ${info.categoryName}...`;

  els["online-steal-footer"].hidden = !isMe;
  els["btn-online-steal-confirm"].disabled = !info.selectedWord;

  const grid = els["online-steal-grid"];
  grid.innerHTML = "";
  for (const word of info.options) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `steal-option${info.selectedWord === word ? " steal-option--selected" : ""}`;
    btn.textContent = word;
    btn.disabled = !isMe;
    if (isMe) {
      btn.addEventListener("click", () => {
        state.stealInfo.selectedWord = word;
        renderOnlineStealScreen();
      });
    }
    grid.appendChild(btn);
  }
}

function renderOnlineResultsScreen() {
  const res = state.resultsInfo;
  const badge = els["online-result-badge"];

  if (res.winner === "civilians") {
    badge.className = "role-badge role-badge--civilian";
    badge.textContent = "Гражданите печелят";
    els["online-result-headline"].textContent = "Импостърът не позна думата";
    els["online-result-detail"].textContent = res.stealGuess
      ? `${res.accusedName} заложи на „${res.stealGuess}“.`
      : "";
  } else if (res.winner === "imposter_steal") {
    badge.className = "role-badge role-badge--imposter";
    badge.textContent = "Открадната победа";
    els["online-result-headline"].textContent = "Импостърът позна тайната дума!";
    els["online-result-detail"].textContent = `${res.accusedName} отгатна „${res.word}“.`;
  } else {
    badge.className = "role-badge role-badge--imposter";
    badge.textContent = "Импостърът печели";
    els["online-result-headline"].textContent = "Обвинихте невинен гражданин";
    els["online-result-detail"].textContent = `${res.accusedName} беше гражданин.`;
  }

  els["online-result-word"].textContent = res.word;
  els["online-result-imposters"].textContent = (res.imposterNames || []).join(", ");

  const sorted = [...(res.players || [])].sort((a, b) => b.score - a.score);
  const list = els["online-result-scores"];
  list.innerHTML = "";
  for (const player of sorted) {
    const li = document.createElement("li");
    li.className = "score-row";

    const left = document.createElement("div");
    left.className = "score-row__left";
    const name = document.createElement("span");
    name.textContent = player.id === state.myId ? `${player.name} (Ти)` : player.name;
    left.appendChild(name);

    const delta = (res.pointsAwarded && res.pointsAwarded[player.id]) || 0;
    if (delta > 0) {
      const deltaSpan = document.createElement("span");
      deltaSpan.className = "score-row__delta";
      deltaSpan.textContent = `+${delta}`;
      left.appendChild(deltaSpan);
    }

    const total = document.createElement("span");
    total.className = "score-row__total";
    total.textContent = `${player.score} т.`;

    li.append(left, total);
    list.appendChild(li);
  }

  const isHost = state.role === "host";
  els["results-host-footer"].hidden = !isHost;
  els["results-guest-footer"].hidden = isHost;
}

/* ---------- Events ---------- */

function bindEvents() {
  els["btn-create-room"].addEventListener("click", handleCreateRoom);
  els["join-room-form"].addEventListener("submit", handleJoinRoom);

  els["btn-copy-code"].addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(state.roomCode);
      els["lobby-copy-status"].textContent = "Кодът е копиран!";
      els["lobby-copy-status"].hidden = false;
      window.setTimeout(() => {
        els["lobby-copy-status"].hidden = true;
      }, 2000);
    } catch {
      // Clipboard blocked.
    }
  });

  els["btn-copy-link"].addEventListener("click", async () => {
    const url = new URL(window.location.href);
    url.searchParams.set("room", state.roomCode);
    try {
      await navigator.clipboard.writeText(url.toString());
      els["lobby-copy-status"].textContent = "Линкът е копиран!";
      els["lobby-copy-status"].hidden = false;
      window.setTimeout(() => {
        els["lobby-copy-status"].hidden = true;
      }, 2000);
    } catch {
      // Clipboard blocked.
    }
  });

  els["btn-leave-room"].addEventListener("click", () => {
    stopLocalTimer();
    state.net?.destroy();
    state.net = null;
    showScreen("screen-entry");
  });

  // Host settings
  els["online-imposter-selector"].querySelectorAll(".segmented__btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.hostConfig.imposterCount = Number(btn.dataset.imposters);
      saveHostSettings();
      syncLobby();
    });
  });

  els["online-timer-dec"].addEventListener("click", () => {
    if (state.hostConfig.timerMinutes === 0) state.hostConfig.timerMinutes = 4;
    else if (state.hostConfig.timerMinutes > MIN_TIMER_MINUTES) state.hostConfig.timerMinutes -= 1;
    saveHostSettings();
    syncLobby();
  });

  els["online-timer-inc"].addEventListener("click", () => {
    if (state.hostConfig.timerMinutes === 0) state.hostConfig.timerMinutes = 4;
    else if (state.hostConfig.timerMinutes < MAX_TIMER_MINUTES) state.hostConfig.timerMinutes += 1;
    saveHostSettings();
    syncLobby();
  });

  els["online-timer-unlimited"].addEventListener("click", () => {
    state.hostConfig.timerMinutes = state.hostConfig.timerMinutes === 0 ? 4 : 0;
    saveHostSettings();
    syncLobby();
  });

  els["online-hint-toggle"].querySelectorAll(".segmented__btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.hostConfig.imposterHint = btn.dataset.hint === "on";
      saveHostSettings();
      syncLobby();
    });
  });

  els["online-cats-all"].addEventListener("click", () => {
    state.hostConfig.selectedCategoryIds = state.categories.map((c) => c.id);
    saveHostSettings();
    syncLobby();
  });

  els["online-cats-none"].addEventListener("click", () => {
    state.hostConfig.selectedCategoryIds = [];
    saveHostSettings();
    syncLobby();
  });

  els["btn-host-start"].addEventListener("click", hostStartOrNextRound);
  els["btn-online-reroll"].addEventListener("click", hostRerollWord);

  els["btn-toggle-privacy"].addEventListener("click", () => {
    state.cardHidden = !state.cardHidden;
    renderPrivateRoleScreen();
  });

  els["btn-mark-ready"].addEventListener("click", () => {
    if (state.isReady) return;
    state.isReady = true;
    renderPrivateRoleScreen();
    if (state.role === "host") {
      handleHostIncomingMessage(state.myId, { type: "player_ready" });
    } else {
      state.net.send({ type: "player_ready" });
    }
  });

  els["btn-host-begin-discussion"].addEventListener("click", hostBeginDiscussion);

  els["btn-online-pause"].addEventListener("click", () => {
    if (state.role !== "host" || state.playInfo.remainingSeconds <= 0) return;
    state.playInfo.running = !state.playInfo.running;
    renderSyncedTimer();
    state.net.broadcast({
      type: "timer_sync",
      remainingSeconds: state.playInfo.remainingSeconds,
      running: state.playInfo.running,
    });
  });

  els["btn-online-plus"].addEventListener("click", () => {
    if (state.role !== "host") return;
    state.playInfo.remainingSeconds += 60;
    state.playInfo.running = true;
    renderSyncedTimer();
    state.net.broadcast({
      type: "timer_sync",
      remainingSeconds: state.playInfo.remainingSeconds,
      running: state.playInfo.running,
    });
  });

  els["btn-host-go-vote"].addEventListener("click", () => {
    if (state.role !== "host") return;
    state.ballots = new Map();
    const votePayload = { type: "vote_state" };
    state.net.broadcast(votePayload);
    handleClientMessage(votePayload);
  });

  els["btn-cast-online-vote"].addEventListener("click", () => {
    if (!state.selectedVoteTargetId || state.hasVoted) return;
    state.hasVoted = true;
    renderOnlineVoteScreen();
    if (state.role === "host") {
      handleHostIncomingMessage(state.myId, {
        type: "cast_vote",
        targetId: state.selectedVoteTargetId,
      });
    } else {
      state.net.send({
        type: "cast_vote",
        targetId: state.selectedVoteTargetId,
      });
    }
  });

  els["btn-online-steal-confirm"].addEventListener("click", () => {
    const word = state.stealInfo.selectedWord;
    if (!word) return;
    if (state.role === "host") {
      handleHostIncomingMessage(state.myId, { type: "steal_guess", word });
    } else {
      state.net.send({ type: "steal_guess", word });
    }
  });

  els["btn-host-next-round"].addEventListener("click", hostStartOrNextRound);
  els["btn-host-lobby"].addEventListener("click", () => {
    if (state.role === "host") syncLobby();
  });

  // Rules modal
  els["btn-open-rules"].addEventListener("click", () => {
    els["modal-rules"].hidden = false;
  });
  els["btn-close-rules"].addEventListener("click", () => {
    els["modal-rules"].hidden = true;
  });
  els["modal-rules"].addEventListener("click", (e) => {
    if (e.target === els["modal-rules"]) els["modal-rules"].hidden = true;
  });
}

async function init() {
  cacheElements();

  const savedNick = localStorage.getItem(NICK_STORAGE_KEY);
  if (savedNick) {
    els["input-nickname"].value = savedNick;
  }

  const params = new URLSearchParams(window.location.search);
  const roomFromUrl = params.get("room");
  if (roomFromUrl) {
    els["input-room-code"].value = roomFromUrl.trim().toUpperCase();
  }

  const res = await fetch("../data/words-bg.json");
  const data = await res.json();
  state.categories = Array.isArray(data.categories) ? data.categories : [];

  bindEvents();
  showScreen("screen-entry");
}

init().catch((err) => {
  console.error("Грешка при зареждане на онлайн режима:", err);
});
