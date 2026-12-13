/**
 * Pure game state machine for Импостър: Българско издание.
 * No DOM, audio, or localStorage calls belong here.
 */

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 15;
export const MIN_TIMER_MINUTES = 1;
export const MAX_TIMER_MINUTES = 10;
export const STEAL_OPTIONS_COUNT = 6;

/**
 * Fisher-Yates shuffle returning a new array.
 * @template T
 * @param {readonly T[]} items
 * @param {() => number} [rng=Math.random]
 * @returns {T[]}
 */
export function shuffleArray(items, rng = Math.random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Maximum allowed imposters for a given player count (keeps civilian majority).
 * @param {number} playerCount
 * @returns {number}
 */
export function getMaxImposters(playerCount) {
  return Math.max(1, Math.min(3, Math.floor((playerCount - 1) / 2)));
}

/**
 * Create a new player object.
 * @param {string} name
 * @param {number} [score=0]
 * @param {string} [id]
 */
export function createPlayer(name, score = 0, id = undefined) {
  const cleanName = String(name || "").trim();
  return {
    id: id || `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: cleanName,
    score: Number.isFinite(score) ? score : 0,
  };
}

/**
 * Default starter players for first-time sessions.
 */
export function createDefaultPlayers() {
  return [
    createPlayer("Иван", 0, "p_default_1"),
    createPlayer("Мария", 0, "p_default_2"),
    createPlayer("Георги", 0, "p_default_3"),
    createPlayer("Елена", 0, "p_default_4"),
  ];
}

/**
 * Create initial game configuration state.
 * @param {object} [overrides]
 */
export function createInitialConfig(overrides = {}) {
  const players = Array.isArray(overrides.players) && overrides.players.length >= MIN_PLAYERS
    ? overrides.players.slice(0, MAX_PLAYERS)
    : createDefaultPlayers();

  const maxImp = getMaxImposters(players.length);
  const imposterCount = Math.max(1, Math.min(maxImp, Number(overrides.imposterCount) || 1));

  const rawTimer = overrides.timerMinutes;
  const timerMinutes = rawTimer === 0
    ? 0
    : Math.max(MIN_TIMER_MINUTES, Math.min(MAX_TIMER_MINUTES, Number(rawTimer) || 4));

  return {
    players,
    imposterCount,
    timerMinutes,
    imposterHint: overrides.imposterHint !== undefined ? Boolean(overrides.imposterHint) : true,
    selectedCategoryIds: Array.isArray(overrides.selectedCategoryIds)
      ? [...overrides.selectedCategoryIds]
      : [],
    usedWordsByCategory: overrides.usedWordsByCategory && typeof overrides.usedWordsByCategory === "object"
      ? { ...overrides.usedWordsByCategory }
      : {},
    roundNumber: Number(overrides.roundNumber) || 0,
  };
}

/**
 * Count how many unplayed words remain in a category.
 * @param {{ id: string, items: Array<{ word: string, hint: string }> }} category
 * @param {Record<string, string[]>} usedWordsByCategory
 * @returns {number}
 */
export function getRemainingWordCount(category, usedWordsByCategory) {
  const used = new Set(usedWordsByCategory[category.id] || []);
  return category.items.filter((item) => !used.has(item.word)).length;
}

/**
 * Pick an unplayed word from the selected categories.
 * If all selected categories are exhausted, resets the used pool for those categories.
 *
 * @param {Array<{ id: string, name: string, items: Array<{ word: string, hint: string }> }>} allCategories
 * @param {string[]} selectedCategoryIds
 * @param {Record<string, string[]>} usedWordsByCategory
 * @param {string | null} [excludeWord=null]
 * @param {() => number} [rng=Math.random]
 */
export function pickWordForRound(
  allCategories,
  selectedCategoryIds,
  usedWordsByCategory,
  excludeWord = null,
  rng = Math.random
) {
  const activeCategories = allCategories.filter(
    (cat) => selectedCategoryIds.includes(cat.id) && Array.isArray(cat.items) && cat.items.length > 0
  );

  if (activeCategories.length === 0) {
    throw new Error("Няма избрана категория с думи.");
  }

  const nextUsed = { ...usedWordsByCategory };
  let candidates = [];

  for (const cat of activeCategories) {
    const usedSet = new Set(nextUsed[cat.id] || []);
    for (const item of cat.items) {
      if (!usedSet.has(item.word) && item.word !== excludeWord) {
        candidates.push({ category: cat, item });
      }
    }
  }

  let poolReset = false;
  if (candidates.length === 0) {
    // All selected category pools are exhausted; reset only selected categories.
    poolReset = true;
    for (const cat of activeCategories) {
      nextUsed[cat.id] = [];
      for (const item of cat.items) {
        if (item.word !== excludeWord) {
          candidates.push({ category: cat, item });
        }
      }
    }
    // Edge case: category only had 1 word total and it matched excludeWord.
    if (candidates.length === 0) {
      for (const cat of activeCategories) {
        for (const item of cat.items) {
          candidates.push({ category: cat, item });
        }
      }
    }
  }

  const chosen = candidates[Math.floor(rng() * candidates.length)];
  const existingUsed = Array.isArray(nextUsed[chosen.category.id])
    ? nextUsed[chosen.category.id]
    : [];
  if (!existingUsed.includes(chosen.item.word)) {
    nextUsed[chosen.category.id] = [...existingUsed, chosen.item.word];
  }

  return {
    category: chosen.category,
    word: chosen.item.word,
    hint: chosen.item.hint,
    usedWordsByCategory: nextUsed,
    poolReset,
  };
}

/**
 * Start a new round: assign roles uniformly at random and pick the secret word.
 *
 * @param {ReturnType<typeof createInitialConfig>} config
 * @param {Array<{ id: string, name: string, items: Array<{ word: string, hint: string }> }>} allCategories
 * @param {() => number} [rng=Math.random]
 */
export function startRound(config, allCategories, rng = Math.random) {
  if (config.players.length < MIN_PLAYERS) {
    throw new Error(`Нужни са поне ${MIN_PLAYERS} играчи.`);
  }

  const maxImp = getMaxImposters(config.players.length);
  const imposterCount = Math.max(1, Math.min(maxImp, config.imposterCount));

  const wordPick = pickWordForRound(
    allCategories,
    config.selectedCategoryIds,
    config.usedWordsByCategory,
    null,
    rng
  );

  const shuffledPlayers = shuffleArray(config.players, rng);
  const imposterIds = shuffledPlayers.slice(0, imposterCount).map((p) => p.id);
  const imposterSet = new Set(imposterIds);

  const rolesByPlayerId = {};
  for (const player of config.players) {
    rolesByPlayerId[player.id] = imposterSet.has(player.id) ? "imposter" : "civilian";
  }

  const round = {
    roundNumber: config.roundNumber + 1,
    categoryId: wordPick.category.id,
    categoryName: wordPick.category.name,
    word: wordPick.word,
    hint: wordPick.hint,
    imposterIds,
    rolesByPlayerId,
    revealOrder: config.players.map((p) => p.id),
    currentRevealIndex: 0,
    starterPlayerId: null,
    votesByTargetId: createEmptyVotes(config.players),
    accusedPlayerId: null,
    stealOptions: [],
    stealGuess: null,
    winner: null, // 'civilians' | 'imposters' | 'imposter_steal'
    pointsAwarded: {},
    poolReset: wordPick.poolReset,
  };

  return {
    config: {
      ...config,
      imposterCount,
      usedWordsByCategory: wordPick.usedWordsByCategory,
      roundNumber: round.roundNumber,
    },
    round,
  };
}

/**
 * Reroll the secret word during the reveal phase, keeping roles or re-dealing cleanly.
 * Resets reveal progress to the first player so everyone sees the new word.
 *
 * @param {ReturnType<typeof createInitialConfig>} config
 * @param {object} round
 * @param {Array<{ id: string, name: string, items: Array<{ word: string, hint: string }> }>} allCategories
 * @param {() => number} [rng=Math.random]
 */
export function rerollRoundWord(config, round, allCategories, rng = Math.random) {
  const wordPick = pickWordForRound(
    allCategories,
    config.selectedCategoryIds,
    config.usedWordsByCategory,
    round.word,
    rng
  );

  return {
    config: {
      ...config,
      usedWordsByCategory: wordPick.usedWordsByCategory,
    },
    round: {
      ...round,
      categoryId: wordPick.category.id,
      categoryName: wordPick.category.name,
      word: wordPick.word,
      hint: wordPick.hint,
      currentRevealIndex: 0,
      poolReset: wordPick.poolReset,
    },
  };
}

/**
 * Build the role card payload for a given player.
 * @param {object} round
 * @param {object} config
 * @param {string} playerId
 */
export function getPlayerRevealData(round, config, playerId) {
  const role = round.rolesByPlayerId[playerId];
  const isImposter = role === "imposter";
  const fellowImposters = isImposter
    ? config.players
        .filter((p) => p.id !== playerId && round.imposterIds.includes(p.id))
        .map((p) => p.name)
    : [];

  return {
    role,
    isImposter,
    categoryName: round.categoryName,
    word: isImposter ? null : round.word,
    hint: isImposter && config.imposterHint ? round.hint : null,
    fellowImposters,
  };
}

/**
 * Pick the starting speaker uniformly at random from ALL players.
 * Every player (including Imposters) has an equal 1/N chance.
 *
 * @param {Array<{ id: string, name: string }>} players
 * @param {() => number} [rng=Math.random]
 */
export function pickStartingPlayer(players, rng = Math.random) {
  if (!players.length) return null;
  const index = Math.floor(rng() * players.length);
  return players[index];
}

/**
 * Create an empty vote tally map keyed by player ID.
 * @param {Array<{ id: string }>} players
 * @returns {Record<string, number>}
 */
export function createEmptyVotes(players) {
  const votes = {};
  for (const p of players) {
    votes[p.id] = 0;
  }
  return votes;
}

/**
 * Tally votes and determine outcome:
 * - 'none': no votes cast
 * - 'tie': multiple players tied for most votes
 * - 'caught': accused player is an imposter -> triggers 'Последен шанс' steal
 * - 'escaped': accused player is a civilian -> imposters win
 *
 * @param {Record<string, number>} votesByTargetId
 * @param {object} round
 */
export function tallyVotes(votesByTargetId, round) {
  const entries = Object.entries(votesByTargetId);
  const totalVotes = entries.reduce((sum, [, count]) => sum + count, 0);

  if (totalVotes === 0) {
    return { status: "none", totalVotes: 0, accusedPlayerId: null, tiedPlayerIds: [] };
  }

  let maxVotes = -1;
  let leaders = [];
  for (const [playerId, count] of entries) {
    if (count > maxVotes) {
      maxVotes = count;
      leaders = [playerId];
    } else if (count === maxVotes) {
      leaders.push(playerId);
    }
  }

  if (leaders.length > 1) {
    return {
      status: "tie",
      totalVotes,
      accusedPlayerId: null,
      tiedPlayerIds: leaders,
    };
  }

  const accusedPlayerId = leaders[0];
  const isImposterCaught = round.imposterIds.includes(accusedPlayerId);

  return {
    status: isImposterCaught ? "caught" : "escaped",
    totalVotes,
    accusedPlayerId,
    tiedPlayerIds: [],
  };
}

/**
 * Generate 6 plausible words from the same category for the 'Последен шанс' steal screen,
 * always including the secret word.
 *
 * @param {Array<{ id: string, items: Array<{ word: string }> }>} allCategories
 * @param {string} categoryId
 * @param {string} secretWord
 * @param {() => number} [rng=Math.random]
 * @returns {string[]}
 */
export function generateStealOptions(allCategories, categoryId, secretWord, rng = Math.random) {
  const category = allCategories.find((c) => c.id === categoryId);
  const otherWords = category
    ? shuffleArray(
        category.items.map((item) => item.word).filter((w) => w !== secretWord),
        rng
      ).slice(0, STEAL_OPTIONS_COUNT - 1)
    : [];

  return shuffleArray([secretWord, ...otherWords], rng);
}

/**
 * Resolve the Imposter's 'Последен шанс' guess and compute cumulative scores.
 *
 * @param {object} config
 * @param {object} round
 * @param {string} guessedWord
 */
export function resolveStealAttempt(config, round, guessedWord) {
  const isCorrect = guessedWord === round.word;
  const winner = isCorrect ? "imposter_steal" : "civilians";
  return applyRoundOutcome(config, { ...round, stealGuess: guessedWord }, winner);
}

/**
 * Apply round outcome ('civilians' | 'imposters' | 'imposter_steal') to player scores.
 *
 * @param {object} config
 * @param {object} round
 * @param {'civilians' | 'imposters' | 'imposter_steal'} winner
 */
export function applyRoundOutcome(config, round, winner) {
  const pointsAwarded = {};
  const imposterSet = new Set(round.imposterIds);

  const updatedPlayers = config.players.map((player) => {
    let delta = 0;
    const isImposter = imposterSet.has(player.id);

    if (winner === "civilians" && !isImposter) {
      delta = 1;
    } else if (winner === "imposters" && isImposter) {
      delta = 2;
    } else if (winner === "imposter_steal" && isImposter) {
      delta = player.id === round.accusedPlayerId ? 3 : 1;
    }

    pointsAwarded[player.id] = delta;
    return {
      ...player,
      score: player.score + delta,
    };
  });

  return {
    config: {
      ...config,
      players: updatedPlayers,
    },
    round: {
      ...round,
      winner,
      pointsAwarded,
    },
  };
}
