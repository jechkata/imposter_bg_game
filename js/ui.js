import {
  MIN_PLAYERS,
  MAX_PLAYERS,
  MIN_TIMER_MINUTES,
  MAX_TIMER_MINUTES,
  getMaxImposters,
  createPlayer,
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
} from "./engine.js";

const STORAGE_KEY = "imposter_bg_state_v1";
const HOLD_DURATION_MS = 600;

const appState = {
  categories: [],
  config: createInitialConfig(),
  round: null,
  currentScreen: "screen-setup",
  hasSeenCurrentCard: false,
  selectedStealWord: null,
  audioEnabled: true,
  audioCtx: null,
  timer: {
    remainingSeconds: 0,
    running: false,
    intervalId: null,
    chimesPlayed: new Set(),
  },
};

const els = {};

function cacheElements() {
  const ids = [
    "header-round-badge",
    "btn-open-scores",
    "btn-open-rules",
    "player-count-label",
    "add-player-form",
    "input-player-name",
    "player-error",
    "player-list",
    "imposter-selector",
    "imposter-hint-sub",
    "timer-value-label",
    "btn-timer-dec",
    "btn-timer-unlimited",
    "btn-timer-inc",
    "hint-toggle",
    "btn-cats-all",
    "btn-cats-none",
    "category-pills",
    "category-error",
    "btn-start-round",
    "reveal-progress-text",
    "btn-reroll-word",
    "reveal-player-name",
    "hold-card",
    "hold-card-front",
    "hold-instruction-text",
    "hold-seen-badge",
    "card-role-badge",
    "card-category-label",
    "card-secret-word",
    "card-extra-info",
    "btn-confirm-reveal",
    "starter-player-name",
    "starter-category-name",
    "btn-start-timer",
    "timer-starter-badge",
    "timer-category-badge",
    "timer-display",
    "timer-status-text",
    "btn-timer-pause",
    "btn-timer-plus",
    "btn-audio-toggle",
    "btn-go-vote",
    "vote-tally-summary",
    "vote-tie-banner",
    "vote-list",
    "btn-vote-reset",
    "btn-vote-confirm",
    "steal-accused-title",
    "steal-category-name",
    "steal-options-grid",
    "btn-steal-confirm",
    "result-winner-badge",
    "result-headline",
    "result-detail",
    "result-secret-word",
    "result-imposters",
    "result-score-list",
    "btn-back-setup",
    "btn-next-round",
    "modal-scores",
    "modal-score-list",
    "modal-pool-stat",
    "btn-reset-scores",
    "btn-reset-words",
    "modal-rules",
  ];
  for (const id of ids) {
    els[id] = document.getElementById(id);
  }
}

/* ---------- Persistence & URL Hash Deck ---------- */

function saveConfig() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appState.config));
  } catch {
    // Ignore storage quota errors silently.
  }
}

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialConfig();
    const parsed = JSON.parse(raw);
    return createInitialConfig(parsed);
  } catch {
    return createInitialConfig();
  }
}

function decodeHashDeck() {
  const hash = window.location.hash || "";
  if (!hash.startsWith("#deck=")) return null;
  try {
    const encoded = hash.slice(6);
    const json = decodeURIComponent(escape(atob(encoded)));
    const data = JSON.parse(json);
    if (!data || !Array.isArray(data.items) || data.items.length < 6) return null;
    return {
      id: "custom_hash_deck",
      name: String(data.name || "Споделено тесте").slice(0, 24),
      group: "custom",
      items: data.items
        .filter((item) => item && typeof item.word === "string" && item.word.trim())
        .map((item) => ({
          word: item.word.trim(),
          hint: typeof item.hint === "string" && item.hint.trim() ? item.hint.trim() : "Асоциация",
        })),
    };
  } catch {
    return null;
  }
}

/* ---------- Web Audio Chimes ---------- */

function ensureAudioContext() {
  if (!appState.audioEnabled) return null;
  if (!appState.audioCtx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      appState.audioCtx = new AudioCtx();
    }
  }
  if (appState.audioCtx && appState.audioCtx.state === "suspended") {
    appState.audioCtx.resume().catch(() => {});
  }
  return appState.audioCtx;
}

function playTone(freq, duration = 0.14, delay = 0, type = "triangle", gainValue = 0.14) {
  const ctx = ensureAudioContext();
  if (!ctx) return;

  const start = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);

  gain.gain.setValueAtTime(0.001, start);
  gain.gain.exponentialRampToValueAtTime(gainValue, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.001, start + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(start);
  osc.stop(start + duration + 0.02);
}

function playRevealChime() {
  playTone(523.25, 0.1, 0, "sine", 0.08);
}

function playWarningChime() {
  playTone(587.33, 0.12, 0, "triangle", 0.12);
  playTone(587.33, 0.12, 0.16, "triangle", 0.12);
}

function playTimesUpChime() {
  playTone(659.25, 0.16, 0, "triangle", 0.16);
  playTone(523.25, 0.16, 0.18, "triangle", 0.16);
  playTone(392.0, 0.35, 0.36, "triangle", 0.18);
}

/* ---------- Navigation ---------- */

function showScreen(screenId) {
  stopTimerInterval();
  appState.currentScreen = screenId;

  document.querySelectorAll(".screen").forEach((el) => {
    el.classList.toggle("screen--active", el.id === screenId);
  });

  const showRoundBadge = screenId !== "screen-setup" && appState.round;
  els["header-round-badge"].hidden = !showRoundBadge;
  if (showRoundBadge) {
    els["header-round-badge"].textContent = `Рунд ${appState.round.roundNumber}`;
  }
}

/* ---------- Setup Screen Rendering ---------- */

function renderSetup() {
  const { config, categories } = appState;

  els["player-count-label"].textContent = `${config.players.length} / ${MAX_PLAYERS}`;
  els["player-list"].innerHTML = "";

  const canRemove = config.players.length > MIN_PLAYERS;
  for (const player of config.players) {
    const li = document.createElement("li");
    li.className = "player-chip";

    const nameSpan = document.createElement("span");
    nameSpan.textContent = player.name;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "player-chip__remove";
    removeBtn.textContent = "×";
    removeBtn.disabled = !canRemove;
    removeBtn.setAttribute("aria-label", `Премахни ${player.name}`);
    removeBtn.addEventListener("click", () => handleRemovePlayer(player.id));

    li.append(nameSpan, removeBtn);
    els["player-list"].appendChild(li);
  }

  // Imposter count selector
  const maxImp = getMaxImposters(config.players.length);
  if (config.imposterCount > maxImp) {
    config.imposterCount = maxImp;
    saveConfig();
  }

  els["imposter-selector"].querySelectorAll(".segmented__btn").forEach((btn) => {
    const val = Number(btn.dataset.imposters);
    btn.disabled = val > maxImp;
    btn.classList.toggle("segmented__btn--active", val === config.imposterCount);
  });
  els["imposter-hint-sub"].textContent =
    config.imposterCount > 1
      ? `${config.imposterCount} импостъра (виждат се взаимно)`
      : "Колко играчи не знаят думата";

  // Timer setting
  if (config.timerMinutes === 0) {
    els["timer-value-label"].textContent = "Без ограничение";
    els["btn-timer-unlimited"].classList.add("stepper-pill--active");
    els["btn-timer-dec"].disabled = false;
    els["btn-timer-inc"].disabled = false;
  } else {
    const unit = config.timerMinutes === 1 ? "минута" : "минути";
    els["timer-value-label"].textContent = `${config.timerMinutes} ${unit}`;
    els["btn-timer-unlimited"].classList.remove("stepper-pill--active");
    els["btn-timer-dec"].disabled = config.timerMinutes <= MIN_TIMER_MINUTES;
    els["btn-timer-inc"].disabled = config.timerMinutes >= MAX_TIMER_MINUTES;
  }

  // Hint toggle
  els["hint-toggle"].querySelectorAll(".segmented__btn").forEach((btn) => {
    const isOn = btn.dataset.hint === "on";
    btn.classList.toggle("segmented__btn--active", isOn === config.imposterHint);
  });

  // Categories
  els["category-pills"].innerHTML = "";
  for (const cat of categories) {
    const isSelected = config.selectedCategoryIds.includes(cat.id);
    const remaining = getRemainingWordCount(cat, config.usedWordsByCategory);

    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = `cat-pill${isSelected ? " cat-pill--active" : ""}`;
    pill.setAttribute("aria-pressed", String(isSelected));

    const label = document.createElement("span");
    label.textContent = cat.name;

    const count = document.createElement("span");
    count.className = "cat-pill__count";
    count.textContent = `${remaining}/${cat.items.length}`;

    pill.append(label, count);
    pill.addEventListener("click", () => toggleCategory(cat.id));
    els["category-pills"].appendChild(pill);
  }
}

function handleAddPlayer(event) {
  event.preventDefault();
  const input = els["input-player-name"];
  const rawName = input.value.trim();
  const errorEl = els["player-error"];
  errorEl.hidden = true;

  if (!rawName) return;
  if (appState.config.players.length >= MAX_PLAYERS) {
    errorEl.textContent = `Максимумът е ${MAX_PLAYERS} играчи.`;
    errorEl.hidden = false;
    return;
  }
  const duplicate = appState.config.players.some(
    (p) => p.name.toLowerCase() === rawName.toLowerCase()
  );
  if (duplicate) {
    errorEl.textContent = "Вече има играч с това име.";
    errorEl.hidden = false;
    return;
  }

  appState.config.players.push(createPlayer(rawName));
  input.value = "";
  saveConfig();
  renderSetup();
}

function handleRemovePlayer(playerId) {
  if (appState.config.players.length <= MIN_PLAYERS) return;
  appState.config.players = appState.config.players.filter((p) => p.id !== playerId);
  els["player-error"].hidden = true;
  saveConfig();
  renderSetup();
}

function toggleCategory(catId) {
  const selected = appState.config.selectedCategoryIds;
  if (selected.includes(catId)) {
    appState.config.selectedCategoryIds = selected.filter((id) => id !== catId);
  } else {
    appState.config.selectedCategoryIds = [...selected, catId];
  }
  els["category-error"].hidden = true;
  saveConfig();
  renderSetup();
}

/* ---------- Round Start & Role Reveal ---------- */

function handleStartRound() {
  els["category-error"].hidden = true;
  els["player-error"].hidden = true;

  if (appState.config.selectedCategoryIds.length === 0) {
    els["category-error"].textContent = "Изберете поне една категория.";
    els["category-error"].hidden = false;
    return;
  }

  ensureAudioContext();
  const { config, round } = startRound(appState.config, appState.categories);
  appState.config = config;
  appState.round = round;
  appState.hasSeenCurrentCard = false;
  saveConfig();

  renderRevealScreen();
  showScreen("screen-reveal");
}

function renderRevealScreen() {
  const { round, config } = appState;
  const idx = round.currentRevealIndex;
  const total = round.revealOrder.length;
  const currentPlayerId = round.revealOrder[idx];
  const player = config.players.find((p) => p.id === currentPlayerId);
  const revealData = getPlayerRevealData(round, config, currentPlayerId);

  els["reveal-progress-text"].textContent = `Играч ${idx + 1} от ${total}`;
  els["reveal-player-name"].textContent = player ? player.name : "";

  // Populate card front
  const front = els["hold-card-front"];
  front.classList.toggle("hold-card__face--imposter", revealData.isImposter);
  front.classList.toggle("hold-card__face--civilian", !revealData.isImposter);

  const badge = els["card-role-badge"];
  badge.className = `role-badge ${revealData.isImposter ? "role-badge--imposter" : "role-badge--civilian"}`;
  badge.textContent = revealData.isImposter ? "Импостър" : "Гражданин";

  els["card-category-label"].textContent = `Категория: ${revealData.categoryName}`;

  const extraEl = els["card-extra-info"];
  extraEl.innerHTML = "";

  if (revealData.isImposter) {
    els["card-secret-word"].textContent = "Не знаеш думата";
    if (revealData.hint) {
      const hintLine = document.createElement("div");
      hintLine.textContent = `Подсказка: ${revealData.hint}`;
      extraEl.appendChild(hintLine);
    } else {
      const noHint = document.createElement("div");
      noHint.textContent = "Без подсказка";
      extraEl.appendChild(noHint);
    }
    if (revealData.fellowImposters.length > 0) {
      const matesLine = document.createElement("div");
      matesLine.textContent = `Друг импостър: ${revealData.fellowImposters.join(", ")}`;
      extraEl.appendChild(matesLine);
    }
  } else {
    els["card-secret-word"].textContent = revealData.word;
  }

  // Reset hold card state
  els["hold-card"].classList.remove("hold-card--holding", "hold-card--revealed");
  els["hold-seen-badge"].hidden = !appState.hasSeenCurrentCard;
  els["btn-confirm-reveal"].disabled = !appState.hasSeenCurrentCard;
  els["btn-confirm-reveal"].textContent =
    idx === total - 1 ? "Завърши раздаването" : "Потвърди и предай нататък";
}

function handleRerollWord() {
  const { config, round } = rerollRoundWord(appState.config, appState.round, appState.categories);
  appState.config = config;
  appState.round = round;
  appState.hasSeenCurrentCard = false;
  saveConfig();
  renderRevealScreen();
}

function handleConfirmReveal() {
  if (!appState.hasSeenCurrentCard) return;

  const { round, config } = appState;
  if (round.currentRevealIndex < round.revealOrder.length - 1) {
    round.currentRevealIndex += 1;
    appState.hasSeenCurrentCard = false;
    renderRevealScreen();
    return;
  }

  // Last player confirmed: pick starting speaker uniformly at random from ALL players
  const starter = pickStartingPlayer(config.players);
  round.starterPlayerId = starter ? starter.id : config.players[0].id;
  els["starter-player-name"].textContent = starter ? starter.name : "";
  els["starter-category-name"].textContent = `Категория: ${round.categoryName}`;
  showScreen("screen-starter");
}

/* ---------- Press-and-Hold 0.6s Gesture ---------- */

function setupHoldGesture() {
  const card = els["hold-card"];
  let holdTimer = null;
  let activePointerId = null;

  const startHold = (pointerId = null) => {
    if (holdTimer !== null) return;
    activePointerId = pointerId;
    card.classList.add("hold-card--holding");

    holdTimer = window.setTimeout(() => {
      holdTimer = null;
      card.classList.add("hold-card--revealed");
      if (!appState.hasSeenCurrentCard) {
        appState.hasSeenCurrentCard = true;
        els["hold-seen-badge"].hidden = false;
        els["btn-confirm-reveal"].disabled = false;
        playRevealChime();
      }
    }, HOLD_DURATION_MS);
  };

  const endHold = () => {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    activePointerId = null;
    card.classList.remove("hold-card--holding", "hold-card--revealed");
  };

  card.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    if (card.setPointerCapture) {
      try {
        card.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture is unsupported.
      }
    }
    startHold(e.pointerId);
  });

  card.addEventListener("pointerup", (e) => {
    if (activePointerId === null || e.pointerId === activePointerId) {
      endHold();
    }
  });

  card.addEventListener("pointercancel", endHold);
  card.addEventListener("contextmenu", (e) => e.preventDefault());

  // Keyboard accessibility (Space / Enter)
  card.addEventListener("keydown", (e) => {
    if ((e.key === " " || e.key === "Enter") && !e.repeat) {
      e.preventDefault();
      startHold();
    }
  });
  card.addEventListener("keyup", (e) => {
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      endHold();
    }
  });
}

/* ---------- Discussion Timer ---------- */

function stopTimerInterval() {
  if (appState.timer.intervalId !== null) {
    clearInterval(appState.timer.intervalId);
    appState.timer.intervalId = null;
  }
  appState.timer.running = false;
}

function formatClock(totalSeconds) {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function renderTimerDisplay() {
  const isUnlimited = appState.config.timerMinutes === 0;
  if (isUnlimited) {
    els["timer-display"].textContent = "∞";
    els["timer-display"].classList.remove("timer-clock--urgent");
    els["timer-status-text"].textContent = "Без ограничение във времето";
    els["btn-timer-pause"].hidden = true;
    els["btn-timer-plus"].hidden = true;
    return;
  }

  els["btn-timer-pause"].hidden = false;
  els["btn-timer-plus"].hidden = false;
  const secs = appState.timer.remainingSeconds;
  els["timer-display"].textContent = formatClock(secs);
  els["timer-display"].classList.toggle("timer-clock--urgent", secs <= 15);

  if (secs === 0) {
    els["timer-status-text"].textContent = "Времето изтече! Време е за гласуване.";
  } else if (!appState.timer.running) {
    els["timer-status-text"].textContent = "Таймерът е на пауза";
  } else {
    els["timer-status-text"].textContent = "Време за обсъждане";
  }

  els["btn-timer-pause"].textContent = appState.timer.running ? "Пауза" : "Продължи";
}

function startTimerScreen() {
  const { config, round } = appState;
  const starter = config.players.find((p) => p.id === round.starterPlayerId);
  els["timer-starter-badge"].textContent = `Започва: ${starter ? starter.name : ""}`;
  els["timer-category-badge"].textContent = round.categoryName;
  els["btn-audio-toggle"].textContent = `Звук: ${appState.audioEnabled ? "ВКЛ" : "ИЗКЛ"}`;

  showScreen("screen-timer");

  appState.timer.chimesPlayed = new Set();
  appState.timer.remainingSeconds = config.timerMinutes * 60;

  if (config.timerMinutes > 0) {
    appState.timer.running = true;
    appState.timer.intervalId = window.setInterval(tickTimer, 1000);
  }

  renderTimerDisplay();
}

function tickTimer() {
  if (!appState.timer.running) return;
  if (appState.timer.remainingSeconds <= 0) {
    stopTimerInterval();
    renderTimerDisplay();
    return;
  }

  appState.timer.remainingSeconds -= 1;
  const rem = appState.timer.remainingSeconds;

  if ((rem === 30 || rem === 10) && !appState.timer.chimesPlayed.has(rem)) {
    appState.timer.chimesPlayed.add(rem);
    playWarningChime();
  } else if (rem === 0 && !appState.timer.chimesPlayed.has(0)) {
    appState.timer.chimesPlayed.add(0);
    playTimesUpChime();
    stopTimerInterval();
  }

  renderTimerDisplay();
}

/* ---------- Voting & Steal ---------- */

function openVotingScreen() {
  appState.round.votesByTargetId = createEmptyVotes(appState.config.players);
  els["vote-tie-banner"].hidden = true;
  renderVoteList();
  showScreen("screen-vote");
}

function renderVoteList() {
  const { config, round } = appState;
  const votes = round.votesByTargetId;
  const totalVotes = Object.values(votes).reduce((sum, n) => sum + n, 0);
  const maxAllowed = config.players.length;
  const maxForAny = Math.max(0, ...Object.values(votes));

  els["vote-tally-summary"].textContent = `Подадени гласове: ${totalVotes} от ${maxAllowed}`;
  els["btn-vote-confirm"].disabled = totalVotes === 0;

  els["vote-list"].innerHTML = "";
  for (const player of config.players) {
    const count = votes[player.id] || 0;
    const li = document.createElement("li");
    li.className = `vote-row${count > 0 && count === maxForAny ? " vote-row--leading" : ""}`;

    const nameSpan = document.createElement("span");
    nameSpan.className = "vote-row__name";
    nameSpan.textContent = player.name;

    const controls = document.createElement("div");
    controls.className = "vote-row__controls";

    const decBtn = document.createElement("button");
    decBtn.type = "button";
    decBtn.className = "stepper-btn";
    decBtn.textContent = "−";
    decBtn.disabled = count === 0;
    decBtn.setAttribute("aria-label", `Премахни глас за ${player.name}`);
    decBtn.addEventListener("click", () => {
      votes[player.id] = Math.max(0, count - 1);
      els["vote-tie-banner"].hidden = true;
      renderVoteList();
    });

    const countSpan = document.createElement("span");
    countSpan.className = "vote-row__count";
    countSpan.textContent = String(count);

    const incBtn = document.createElement("button");
    incBtn.type = "button";
    incBtn.className = "stepper-btn";
    incBtn.textContent = "+";
    incBtn.disabled = totalVotes >= maxAllowed;
    incBtn.setAttribute("aria-label", `Добави глас за ${player.name}`);
    incBtn.addEventListener("click", () => {
      if (totalVotes < maxAllowed) {
        votes[player.id] = count + 1;
        els["vote-tie-banner"].hidden = true;
        renderVoteList();
      }
    });

    controls.append(decBtn, countSpan, incBtn);
    li.append(nameSpan, controls);
    els["vote-list"].appendChild(li);
  }
}

function handleConfirmVote() {
  const result = tallyVotes(appState.round.votesByTargetId, appState.round);

  if (result.status === "none") return;
  if (result.status === "tie") {
    els["vote-tie-banner"].hidden = false;
    return;
  }

  appState.round.accusedPlayerId = result.accusedPlayerId;

  if (result.status === "caught") {
    appState.round.stealOptions = generateStealOptions(
      appState.categories,
      appState.round.categoryId,
      appState.round.word
    );
    appState.selectedStealWord = null;
    renderStealScreen();
    showScreen("screen-steal");
  } else {
    const outcome = applyRoundOutcome(appState.config, appState.round, "imposters");
    appState.config = outcome.config;
    appState.round = outcome.round;
    saveConfig();
    renderResultsScreen();
    showScreen("screen-results");
  }
}

function renderStealScreen() {
  const accused = appState.config.players.find((p) => p.id === appState.round.accusedPlayerId);
  els["steal-accused-title"].textContent = `Разкрихте ${accused ? accused.name : "импостъра"}!`;
  els["steal-category-name"].textContent = appState.round.categoryName;
  els["btn-steal-confirm"].disabled = !appState.selectedStealWord;

  const grid = els["steal-options-grid"];
  grid.innerHTML = "";

  for (const word of appState.round.stealOptions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `steal-option${appState.selectedStealWord === word ? " steal-option--selected" : ""}`;
    btn.textContent = word;
    btn.addEventListener("click", () => {
      appState.selectedStealWord = word;
      renderStealScreen();
    });
    grid.appendChild(btn);
  }
}

function handleConfirmSteal() {
  if (!appState.selectedStealWord) return;
  const outcome = resolveStealAttempt(appState.config, appState.round, appState.selectedStealWord);
  appState.config = outcome.config;
  appState.round = outcome.round;
  saveConfig();
  renderResultsScreen();
  showScreen("screen-results");
}

/* ---------- Results & Modals ---------- */

function renderResultsScreen() {
  const { config, round } = appState;
  const badge = els["result-winner-badge"];
  const accused = config.players.find((p) => p.id === round.accusedPlayerId);

  if (round.winner === "civilians") {
    badge.className = "role-badge role-badge--civilian";
    badge.textContent = "Гражданите печелят";
    els["result-headline"].textContent = "Импостърът не позна думата";
    els["result-detail"].textContent = round.stealGuess
      ? `${accused ? accused.name : "Импостърът"} заложи на „${round.stealGuess}“.`
      : "";
  } else if (round.winner === "imposter_steal") {
    badge.className = "role-badge role-badge--imposter";
    badge.textContent = "Открадната победа";
    els["result-headline"].textContent = "Импостърът позна тайната дума!";
    els["result-detail"].textContent = `${accused ? accused.name : "Импостърът"} отгатна „${round.word}“ в последния шанс.`;
  } else {
    badge.className = "role-badge role-badge--imposter";
    badge.textContent = "Импостърът печели";
    els["result-headline"].textContent = "Обвинихте невинен гражданин";
    els["result-detail"].textContent = accused
      ? `${accused.name} беше гражданин.`
      : "";
  }

  els["result-secret-word"].textContent = round.word;
  const imposterNames = config.players
    .filter((p) => round.imposterIds.includes(p.id))
    .map((p) => p.name)
    .join(", ");
  els["result-imposters"].textContent = imposterNames;

  renderScoreList(els["result-score-list"], round.pointsAwarded);
}

function renderScoreList(container, pointsAwarded = {}) {
  const sorted = [...appState.config.players].sort((a, b) => b.score - a.score);
  container.innerHTML = "";

  for (const player of sorted) {
    const li = document.createElement("li");
    li.className = "score-row";

    const left = document.createElement("div");
    left.className = "score-row__left";
    const name = document.createElement("span");
    name.textContent = player.name;
    left.appendChild(name);

    const delta = pointsAwarded[player.id] || 0;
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
    container.appendChild(li);
  }
}

function openScoresModal() {
  renderScoreList(els["modal-score-list"]);
  const usedTotal = Object.values(appState.config.usedWordsByCategory).reduce(
    (sum, arr) => sum + (Array.isArray(arr) ? arr.length : 0),
    0
  );
  const allTotal = appState.categories.reduce((sum, cat) => sum + cat.items.length, 0);
  els["modal-pool-stat"].textContent = `Изиграни думи: ${usedTotal} от ${allTotal}`;
  els["modal-scores"].hidden = false;
}

/* ---------- Event Binding ---------- */

function bindEvents() {
  els["add-player-form"].addEventListener("submit", handleAddPlayer);

  els["imposter-selector"].querySelectorAll(".segmented__btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      appState.config.imposterCount = Number(btn.dataset.imposters);
      saveConfig();
      renderSetup();
    });
  });

  els["btn-timer-dec"].addEventListener("click", () => {
    if (appState.config.timerMinutes === 0) {
      appState.config.timerMinutes = 4;
    } else if (appState.config.timerMinutes > MIN_TIMER_MINUTES) {
      appState.config.timerMinutes -= 1;
    }
    saveConfig();
    renderSetup();
  });

  els["btn-timer-inc"].addEventListener("click", () => {
    if (appState.config.timerMinutes === 0) {
      appState.config.timerMinutes = 4;
    } else if (appState.config.timerMinutes < MAX_TIMER_MINUTES) {
      appState.config.timerMinutes += 1;
    }
    saveConfig();
    renderSetup();
  });

  els["btn-timer-unlimited"].addEventListener("click", () => {
    appState.config.timerMinutes = appState.config.timerMinutes === 0 ? 4 : 0;
    saveConfig();
    renderSetup();
  });

  els["hint-toggle"].querySelectorAll(".segmented__btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      appState.config.imposterHint = btn.dataset.hint === "on";
      saveConfig();
      renderSetup();
    });
  });

  els["btn-cats-all"].addEventListener("click", () => {
    appState.config.selectedCategoryIds = appState.categories.map((c) => c.id);
    els["category-error"].hidden = true;
    saveConfig();
    renderSetup();
  });

  els["btn-cats-none"].addEventListener("click", () => {
    appState.config.selectedCategoryIds = [];
    saveConfig();
    renderSetup();
  });

  els["btn-start-round"].addEventListener("click", handleStartRound);
  els["btn-reroll-word"].addEventListener("click", handleRerollWord);
  els["btn-confirm-reveal"].addEventListener("click", handleConfirmReveal);
  els["btn-start-timer"].addEventListener("click", startTimerScreen);

  els["btn-timer-pause"].addEventListener("click", () => {
    if (appState.timer.remainingSeconds <= 0) return;
    if (appState.timer.running) {
      stopTimerInterval();
    } else {
      appState.timer.running = true;
      appState.timer.intervalId = window.setInterval(tickTimer, 1000);
    }
    renderTimerDisplay();
  });

  els["btn-timer-plus"].addEventListener("click", () => {
    appState.timer.remainingSeconds += 60;
    if (!appState.timer.running) {
      appState.timer.running = true;
      appState.timer.intervalId = window.setInterval(tickTimer, 1000);
    }
    renderTimerDisplay();
  });

  els["btn-audio-toggle"].addEventListener("click", () => {
    appState.audioEnabled = !appState.audioEnabled;
    els["btn-audio-toggle"].textContent = `Звук: ${appState.audioEnabled ? "ВКЛ" : "ИЗКЛ"}`;
  });

  els["btn-go-vote"].addEventListener("click", openVotingScreen);

  els["btn-vote-reset"].addEventListener("click", () => {
    appState.round.votesByTargetId = createEmptyVotes(appState.config.players);
    els["vote-tie-banner"].hidden = true;
    renderVoteList();
  });

  els["btn-vote-confirm"].addEventListener("click", handleConfirmVote);
  els["btn-steal-confirm"].addEventListener("click", handleConfirmSteal);

  els["btn-next-round"].addEventListener("click", handleStartRound);
  els["btn-back-setup"].addEventListener("click", () => {
    renderSetup();
    showScreen("screen-setup");
  });

  // Modals
  els["btn-open-scores"].addEventListener("click", openScoresModal);
  els["btn-open-rules"].addEventListener("click", () => {
    els["modal-rules"].hidden = false;
  });

  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById(btn.dataset.closeModal).hidden = true;
    });
  });

  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.hidden = true;
    });
  });

  els["btn-reset-scores"].addEventListener("click", () => {
    appState.config.players = appState.config.players.map((p) => ({ ...p, score: 0 }));
    saveConfig();
    openScoresModal();
    if (appState.currentScreen === "screen-results") {
      renderResultsScreen();
    }
  });

  els["btn-reset-words"].addEventListener("click", () => {
    appState.config.usedWordsByCategory = {};
    saveConfig();
    openScoresModal();
    renderSetup();
  });

  setupHoldGesture();
}

/* ---------- Bootstrap ---------- */

async function init() {
  cacheElements();
  appState.config = loadConfig();

  const response = await fetch("./data/words-bg.json");
  const payload = await response.json();
  appState.categories = Array.isArray(payload.categories) ? payload.categories : [];

  const hashDeck = decodeHashDeck();
  if (hashDeck) {
    appState.categories = [hashDeck, ...appState.categories];
    if (!appState.config.selectedCategoryIds.includes(hashDeck.id)) {
      appState.config.selectedCategoryIds.push(hashDeck.id);
    }
  }

  // Filter out stale category IDs and default to all classic categories if none selected
  const validIds = new Set(appState.categories.map((c) => c.id));
  appState.config.selectedCategoryIds = appState.config.selectedCategoryIds.filter((id) =>
    validIds.has(id)
  );
  if (appState.config.selectedCategoryIds.length === 0) {
    appState.config.selectedCategoryIds = appState.categories
      .filter((c) => c.group === "classic" || c.group === "custom")
      .map((c) => c.id);
    if (appState.config.selectedCategoryIds.length === 0) {
      appState.config.selectedCategoryIds = appState.categories.map((c) => c.id);
    }
  }

  bindEvents();
  renderSetup();
  showScreen("screen-setup");
}

init().catch((err) => {
  console.error("Грешка при зареждане на играта:", err);
});
