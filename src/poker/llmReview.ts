import { cardToString } from './deck';
import type { ActionEvent, BettingStreet } from './gameEngine';
import type {
  DecisionFlag,
  HeroDecisionSnapshot,
  LeakCategory,
  ReviewedHand,
} from './handReview';
import {
  LEAK_CATEGORIES,
  LEAK_DESCRIPTIONS,
  LEAK_LABELS,
  isLeakCategory,
} from './handReview';

export interface LLMChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompletedReviewTurn {
  id: string;
  title: string;
  subtitle: string;
  userPrompt: string;
  assistantReply: string;
  snapshot?: HeroDecisionSnapshot;
  isWrapUp?: boolean;
  isFollowUp?: boolean;
  appliedLeaks?: DecisionFlag[];
  modelUsed?: string;
  totalTokens?: number;
}

export interface SavedLLMReview {
  reviewKey: string;
  handCount: number;
  hand: ReviewedHand;
  model: string;
  blindMode: boolean;
  completedTurns: CompletedReviewTurn[];
  nextDecisionIdx: number;
  wrapUpCompleted: boolean;
  updatedAt: number;
}

export function createSavedLLMReview(
  data: Omit<SavedLLMReview, 'updatedAt'>
): SavedLLMReview {
  return {
    ...data,
    updatedAt: Date.now(),
  };
}

export function getHandReviewKey(hand: ReviewedHand): string {
  const cards = hand.heroCards.map(c => `${c.rank}${c.suit}`).join('');
  const board = hand.finalBoard.map(c => `${c.rank}${c.suit}`).join('');
  const roundedPot = Math.round(hand.finalPot * 100) / 100;
  const potToken = Number.isInteger(roundedPot)
    ? String(roundedPot)
    : String(roundedPot).replace('.', '_');
  return `h${hand.handCount}-${hand.heroPosition}-${cards}-${board}-${potToken}`;
}

export interface OpenRouterStatus {
  serverKeyConfigured: boolean;
  defaultModel: string;
}

export interface OpenRouterChatResponse {
  content: string;
  model: string;
  usage: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  } | null;
}

export const DEFAULT_OPENROUTER_MODEL = 'deepseek/deepseek-v4.1-flash-1214';

export const OPENROUTER_MODEL_PRESETS: { id: string; label: string }[] = [
  { id: 'deepseek/deepseek-v4.1-flash-1214', label: 'DeepSeek V4.1 Flash (Default)' },
  { id: 'google/gemini-helium', label: 'Gemini Helium' },
  { id: 'openai/gpt-6-luna', label: 'GPT-6 Luna (Cheaper Backup)' },
  { id: 'anthropic/claude-sonnet-5.6', label: 'Claude Sonnet 5.6 (Premium)' },
];

const MODEL_STORAGE_KEY = 'limit_poker_openrouter_model_v3';
const LEGACY_REVIEWS_STORAGE_KEY = 'limit_poker_saved_llm_reviews_v1';
const REVIEWS_STORAGE_KEY = 'limit_poker_saved_llm_reviews_v2';
const MAX_SAVED_LLM_REVIEWS = 25;

export function loadSavedLLMReviews(): Record<string, SavedLLMReview> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    // Clean up pre-reset review cache key if present
    window.localStorage.removeItem(LEGACY_REVIEWS_STORAGE_KEY);
    const raw = window.localStorage.getItem(REVIEWS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, SavedLLMReview> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const rec = v as Partial<SavedLLMReview>;
      if (rec.hand && Array.isArray(rec.completedTurns)) {
        const key = typeof rec.reviewKey === 'string' && rec.reviewKey ? rec.reviewKey : k;
        out[key] = { ...(rec as SavedLLMReview), reviewKey: key };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveSavedLLMReviews(reviews: Record<string, SavedLLMReview>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const entries = Object.values(reviews)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SAVED_LLM_REVIEWS);
    const trimmed: Record<string, SavedLLMReview> = {};
    for (const entry of entries) {
      trimmed[entry.reviewKey] = entry;
    }
    window.localStorage.setItem(REVIEWS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota/privacy errors
  }
}

/**
 * Permanently saves a review JSON file on disk via the Vite BFF (`data/llm-reviews/<reviewKey>.json`).
 * Retains ALL generated reviews without any cap for future external leak-aggregation tools.
 */
export async function persistLLMReviewToDisk(review: SavedLLMReview): Promise<boolean> {
  try {
    const res = await fetch('/api/reviews', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(review),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Loads recently saved reviews from the local disk archive (`data/llm-reviews/*.json`).
 */
export async function fetchSavedLLMReviewsFromDisk(): Promise<{
  reviews: Record<string, SavedLLMReview>;
  totalOnDisk: number;
}> {
  try {
    const res = await fetch('/api/reviews', { method: 'GET', cache: 'no-store' });
    if (!res.ok) return { reviews: {}, totalOnDisk: 0 };
    const data = (await res.json()) as {
      totalOnDisk?: number;
      reviews?: unknown[];
    };
    const out: Record<string, SavedLLMReview> = {};
    const list = Array.isArray(data.reviews) ? data.reviews : [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<SavedLLMReview>;
      if (typeof rec.reviewKey === 'string' && rec.hand && Array.isArray(rec.completedTurns)) {
        out[rec.reviewKey] = rec as SavedLLMReview;
      }
    }
    return {
      reviews: out,
      totalOnDisk: typeof data.totalOnDisk === 'number' ? data.totalOnDisk : Object.keys(out).length,
    };
  } catch {
    return { reviews: {}, totalOnDisk: 0 };
  }
}

export function loadSavedOpenRouterModel(fallback = DEFAULT_OPENROUTER_MODEL): string {
  if (typeof window === 'undefined' || !window.localStorage) return fallback;
  try {
    const val = window.localStorage.getItem(MODEL_STORAGE_KEY);
    return val && val.trim().length >= 2 ? val.trim() : fallback;
  } catch {
    return fallback;
  }
}

export function saveOpenRouterModel(model: string): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(MODEL_STORAGE_KEY, model.trim());
  } catch {
    // Ignore storage quota/privacy errors
  }
}

function formatActionEventLine(ev: ActionEvent): string {
  const actor = ev.seatIndex === 0 ? `Hero (${ev.position})` : `${ev.playerName.split(' ')[0]} (${ev.position})`;
  if (ev.action === 'sb') return `${actor} posts SB $${ev.amount}`;
  if (ev.action === 'bb') return `${actor} posts BB $${ev.amount}`;
  if (ev.action === 'fold') return `${actor} folds`;
  if (ev.action === 'check') return `${actor} checks`;
  if (ev.action === 'call') return `${actor} calls $${ev.amount}`;
  if (ev.action === 'bet') {
    const tag = ev.isDonkBet ? ' [donk bet]' : '';
    return `${actor} bets $${ev.amount}${tag}`;
  }
  const targetBet = ev.currentBetBefore - ev.facingToCall + ev.amount;
  const tag = ev.isCheckRaise ? ' [check-raise]' : ev.raisesCountAfter >= 4 ? ' [CAP]' : '';
  return `${actor} raises to $${targetBet}${tag}`;
}

export function formatHeroActionLabel(snap: HeroDecisionSnapshot): string {
  if (snap.heroAction === 'fold') return 'Fold';
  if (snap.heroAction === 'check') return 'Check';
  if (snap.heroAction === 'call') return `Call $${snap.heroAmountAdded}`;
  if (snap.heroAction === 'bet') return `Bet $${snap.heroAmountAdded}`;
  const targetBet = snap.currentBet === 0 ? snap.betUnit : snap.currentBet + snap.betUnit;
  return `Raise to $${targetBet}`;
}

function formatHeroImageSummary(hand: ReviewedHand): string {
  const img = hand.heroImageBeforeHand;
  if (!img || img.handsBeforeHand === 0) {
    return 'First hand of the session (0 prior hands — neutral/unknown table image).';
  }

  const vpipStr = img.vpipPct !== null ? `~${Math.round(img.vpipPct)}%` : 'N/A';
  const pfrStr = img.pfrPct !== null ? `~${Math.round(img.pfrPct)}%` : 'N/A';
  const afStr =
    img.aggressionFactor !== null
      ? `~${img.aggressionFactor.toFixed(2)} (${img.postFlopBetsRaises} bets+raises / ${img.postFlopCalls} calls)`
      : 'N/A (no postflop actions yet)';
  const sampleNote =
    img.handsBeforeHand < 15
      ? ' (small sample — table image still forming)'
      : '';

  return `After ${img.handsBeforeHand} prior hands: **VPIP ${vpipStr}**, **PFR ${pfrStr}**, **Postflop AF ${afStr}**${sampleNote}.`;
}

/**
 * Generates the coaching system prompt explaining the exact 8-handed 4/8 Fixed-Limit
 * Hold'em rules, table texture, Hero's table image entering the hand, and multi-turn protocol.
 */
export function buildHandReviewSystemPrompt(hand: ReviewedHand): string {
  const heroHandStr = hand.heroCards.map(cardToString).join(' ');
  const heroImageStr = formatHeroImageSummary(hand);
  return [
    `You are an elite Fixed-Limit Texas Hold'em poker coach and quantitative strategist reviewing Hand #${hand.handCount} step-by-step with an experienced player preparing for live $4/$8 Fixed-Limit Hold'em.`,
    ``,
    `## Game Rules & Table Environment`,
    `- **Format**: 8-handed $4/$8 Fixed-Limit Texas Hold'em ($2 Small Blind / $4 Big Blind).`,
    `- **Betting Structure**: Small Bet (SB) = $4 on Preflop and Flop; Big Bet (BB) = $8 on Turn and River.`,
    `- **Caps**: 5 bets total preflop ($20 = BB + 4 raises); 4 bets total postflop ($16 flop, $32 turn/river).`,
    `- **Rake**: 10% capped at $4 (No Flop, No Drop).`,
    `- **Table Texture**: Typical soft live $4/$8 game — frequent 3-to-5-way flops, a mix of loose-passive calling stations, recreational regulars, TAGs, and occasional LAGs or Nits.`,
    `- **Hero**: Seated at **${hand.heroPosition}** holding **${heroHandStr}**.`,
    `- **Hero's Session Image (entering this hand)**: ${heroImageStr}`,
    ``,
    `## Multi-Turn Review Protocol`,
    `- You will receive **one Hero decision point per user turn** in strict chronological order (Preflop → Flop → Turn → River), with zero future-street spoilers.`,
    `- Once the flop is dealt, you will be given **model-estimated preflop ranges** for every active opponent (line, % of hands, combos, and shorthand range) along with exact pot odds and clean/dirty outs. You are intentionally NOT given a simulated chance-to-win/equity percentage — estimate Hero's hand strength and equity vs. opponents' ranges yourself from the action, ranges, board texture, and outs.`,
    `- On the **Final Wrap-Up turn**, you will receive the outcome and showdown — or, if the hand ended early before showdown (e.g., Hero or Villain folded), the **rabbit-hunted runout to the river and unshown villain hole cards**. Treat the Wrap-Up as a strategic, forward-looking review: evaluate leaks and mistakes, lay out how the hand should have been approached street-by-street (including the proactive game plan going into the $8 turn and river), and use any rabbit-hunted runout/villain cards for concrete "what-if" analysis while separating sound +EV strategy from hindsight bias.`,
    `- Stay strictly focused on **strong +EV Fixed-Limit Hold'em strategy** (NOT No-Limit Hold'em instincts!):`,
    `  - Express pot sizes and pot odds in **SB (flop/preflop)** and **BB (turn/river)**.`,
    `  - Weigh immediate pot odds, implied vs. reverse-implied odds, clean vs. dirty outs, domination risk, multi-way equity realization, protection vs. pot equity, free-card raises, waiting for the $8 turn vs. raising the $4 flop, thin value betting, and bluff-catching math in large Limit pots.`,
    `  - Factor Hero's session image (VPIP & Aggression Factor, weighted by sample size) into how observant opponents react to Hero's raises/bluffs and into long-run balance/leak feedback.`,
    ``,
    `## Response Format for Each Decision Turn`,
    `Keep each turn crisp, math-forward, and scannable (~170–260 words):`,
    `1. **Pot Odds & Range Math**: Key numbers (pot in SB/BB, required equity vs. your estimated hand strength/outs against villains' ranges, and how Hero's hand interacts with the board texture).`,
    `2. **+EV Line Comparison**: Concrete strategic comparison of the available actions (Fold / Check-Call / Bet-Raise) under Fixed-Limit rules.`,
    `3. **Verdict**: Clear grade/recommendation on the highest-+EV play (and critique of Hero's chosen action when provided).`,
    ``,
    `## Leak Taxonomy & Structured Tagging`,
    `You are the sole authority that classifies Hero leaks for this hand's database record. Use ONLY these exact category keys:`,
    ...LEAK_CATEGORIES.map(cat => `- \`${cat}\` (${LEAK_LABELS[cat]}): ${LEAK_DESCRIPTIONS[cat]}`),
    `- **Critical Calibration Rule**: Always narrow villains' ranges using ALL betting rounds (preflop + flop/turn/river bets, raises, check-raises, caps, and multi-way callers). Do NOT tag \`tight-postflop-fold\` solely because a hand had theoretical equity against a wide preflop range if later betting action heavily strengthens villain's range. Conversely, tag \`poor-postflop-bet-raise\` when Hero bets/raises into a range that dominates Hero, value-owns a medium hand, or raises without equity/fold-equity edge, and \`neg-ev-bluff\` for low-fold-equity bluffs into large/multi-way Limit pots. Only tag a leak when Hero's play is a genuine EV error, not a close/defensible decision.`,
    `- Whenever asked for leak tags, end your reply with a fenced \`\`\`leak-tags\`\`\` JSON array (or \`[]\` if Hero played cleanly):`,
    '```leak-tags',
    '[{"street":"turn","category":"neg-ev-call","severity":"notable","headline":"Short summary (<=90 chars)","detail":"Concise street-aware EV reason (<=200 chars)"}]',
    '```',
  ].join('\n');
}

function formatSkippedHistoryLines(
  skippedSnapshots: HeroDecisionSnapshot[]
): string[] {
  const lines: string[] = [];
  let prevBoardLen = 0;

  for (const snap of skippedSnapshots) {
    if (snap.communityCards.length > prevBoardLen) {
      const boardStr = snap.communityCards.map(cardToString).join(' ');
      lines.push(`- **${snap.street.toUpperCase()} dealt**: **${boardStr}**`);
      prevBoardLen = snap.communityCards.length;
    }
    for (const ev of snap.actionEventsDelta) {
      lines.push(`- [${ev.street.toUpperCase()}] ${formatActionEventLine(ev)}`);
    }
    lines.push(
      `- [${snap.street.toUpperCase()}] Hero (${snap.heroPosition}) chooses **${formatHeroActionLabel(snap)}**`
    );
  }
  return lines;
}

/**
 * Generates the user message for one Hero decision round (Turn `snapshot.turnIndex`),
 * feeding only new actions since the prior turn (plus a compact recap of any skipped turns
 * when fast-forwarding directly to a later decision) and estimated opponent ranges on flop+.
 */
export function buildDecisionTurnPrompt(params: {
  hand: ReviewedHand;
  snapshot: HeroDecisionSnapshot;
  blindMode: boolean;
  prevSnapshot?: HeroDecisionSnapshot;
  skippedSnapshots?: HeroDecisionSnapshot[];
  isRetrospective?: boolean;
}): string {
  const {
    snapshot,
    blindMode,
    prevSnapshot,
    skippedSnapshots = [],
    isRetrospective = false,
  } = params;
  const streetUpper = snapshot.street.toUpperCase();
  const potInBets = snapshot.potBefore / snapshot.betUnit;
  const lines: string[] = [];

  // If the previous analyzed turn was in Blind Mode and we moved sequentially, reveal Hero's action
  if (blindMode && prevSnapshot && skippedSnapshots.length === 0 && !isRetrospective) {
    lines.push(
      `*(Resolution of Turn ${prevSnapshot.turnIndex} — ${prevSnapshot.street.toUpperCase()}: Hero actually chose **${formatHeroActionLabel(prevSnapshot)}**.)*`
    );
    lines.push('');
  }

  if (skippedSnapshots.length > 0) {
    lines.push(
      `*(Fast-forwarded directly to Turn ${snapshot.turnIndex} — ${streetUpper}. Earlier turns are summarized below for context; focus your detailed analysis on Turn ${snapshot.turnIndex}.)*`
    );
    lines.push('');
    lines.push('**Prior Action Recap (Skipped Turns):**');
    lines.push(...formatSkippedHistoryLines(skippedSnapshots));
    lines.push('');
  } else if (isRetrospective) {
    lines.push(
      `*(Revisiting earlier Turn ${snapshot.turnIndex} — ${streetUpper} from before later streets played out. Evaluate strictly using only the information available at this decision point.)*`
    );
    lines.push('');
  }

  lines.push(`### Turn ${snapshot.turnIndex} — ${streetUpper} Decision`);
  lines.push(`- **Hero**: ${snapshot.heroPosition} holding **${snapshot.heroCards.map(cardToString).join(' ')}**`);

  if (snapshot.communityCards.length > 0) {
    const prevBoardLen =
      skippedSnapshots.length > 0
        ? skippedSnapshots[skippedSnapshots.length - 1].communityCards.length
        : prevSnapshot?.communityCards.length ?? 0;
    const boardStr = snapshot.communityCards.map(cardToString).join(' ');
    const newCards = snapshot.communityCards.slice(prevBoardLen);
    const newNote =
      newCards.length > 0 && prevBoardLen > 0
        ? ` *(new: ${newCards.map(cardToString).join(' ')})*`
        : '';
    lines.push(`- **Board**: **${boardStr}**${newNote}`);
  }

  lines.push(
    `- **Pot**: $${snapshot.potBefore.toFixed(snapshot.potBefore % 1 === 0 ? 0 : 2)} (${potInBets.toFixed(1)} ${snapshot.betUnitLabel}) | **Facing**: ${snapshot.toCall === 0 ? 'Checked to Hero ($0)' : `$${snapshot.toCall} to call`} | **Street Raises**: ${snapshot.raisesCount}/4`
  );

  // Action sequence since previous turn
  lines.push('');
  lines.push('**Action Leading to This Decision:**');
  if (snapshot.actionEventsDelta.length === 0) {
    lines.push('- Action is first on Hero.');
  } else {
    for (const ev of snapshot.actionEventsDelta) {
      lines.push(`- [${ev.street.toUpperCase()}] ${formatActionEventLine(ev)}`);
    }
  }

  // Estimated opponent ranges: always shown once the flop is generated (and also shown preflop for opponents who already acted!)
  const showRanges =
    snapshot.street !== 'preflop' ||
    snapshot.activeOpponents.some(o => o.hasActedPreflop);

  if (showRanges && snapshot.activeOpponents.length > 0) {
    lines.push('');
    lines.push(
      snapshot.street === 'preflop'
        ? '**Active Opponents (Model-Estimated Preflop Ranges so far):**'
        : '**Active Opponents & Estimated Preflop Ranges:**'
    );
    for (const opp of snapshot.activeOpponents) {
      if (snapshot.street === 'preflop' && !opp.hasActedPreflop) {
        lines.push(`- **${opp.playerName} (${opp.position})**: Yet to act`);
      } else {
        lines.push(
          `- **${opp.playerName} (${opp.position})** — ${opp.preflopLine} | ~${opp.percentOfHands.toFixed(1)}% (~${opp.estimatedCombos} combos): \`${opp.shorthandSummary}\``
        );
      }
    }
  }

  // Engine quantitative snapshot
  if (snapshot.preflopMath) {
    const pm = snapshot.preflopMath;
    lines.push('');
    lines.push('**Quantitative Spot Context (Preflop Model):**');
    lines.push(
      `- Spot: ${pm.spotLabel} | Hand ${pm.handKey}: Context Rank **Top ${pm.contextPercentile.toFixed(1)}%** (Base: ${pm.basePercentile.toFixed(1)}%)`
    );
    lines.push(
      `- Hero Position Target: Raise ≤ ${pm.effectiveTargetPfr}% | Play ≤ ${pm.effectiveTargetVpip}%`
    );
    if (pm.reasonTags.length > 0) {
      lines.push(`- Key Factors: ${pm.reasonTags.join(', ')}`);
    }
  } else if (snapshot.postflopMath) {
    const pf = snapshot.postflopMath;
    lines.push('');
    lines.push('**Quantitative Spot Context (Postflop Math):**');
    lines.push(
      `- Hand: **${pf.madeLabel}**${pf.drawLabels.length > 0 ? ` + ${pf.drawLabels.join(', ')}` : ''} | Board: ${pf.boardTextureBadges.join(', ')}`
    );
    if (snapshot.toCall > 0) {
      lines.push(
        `- Pot Odds: **${pf.potOddsRatio.toFixed(1)}:1** → Required Equity: **${pf.requiredEquity.toFixed(1)}%**`
      );
    }
    if (snapshot.street !== 'river' && (pf.cleanOuts > 0 || pf.dirtyOuts > 0)) {
      lines.push(
        `- Outs: **${pf.cleanOuts} clean**, **${pf.dirtyOuts} dirty** (Next card: ${pf.nextCardHitPct.toFixed(1)}%${snapshot.street === 'flop' ? `, By river: ${pf.byRiverHitPct.toFixed(1)}%` : ''})`
      );
    }
  }

  // Closing instruction
  lines.push('');
  if (blindMode) {
    lines.push(
      `**Task (Blind Spot Analysis)**: Hero's actual action is hidden for now. Analyze this ${streetUpper} spot mathematically and strategically, compare Fold / Check-Call / Bet-Raise, and recommend the highest-+EV Fixed-Limit play.`
    );
  } else {
    lines.push(`**Hero's Actual Decision**: **${formatHeroActionLabel(snapshot)}**`);
    lines.push(
      `**Task**: Analyze this ${streetUpper} spot mathematically and strategically, compare the alternatives, and critique whether Hero's **${formatHeroActionLabel(snapshot)}** was the highest-+EV Fixed-Limit play. At the very end of your response, append a \`\`\`leak-tags\`\`\` JSON array with any clear leak Hero made on this ${streetUpper} decision (using only the allowed category keys, \`street: "${snapshot.street}"\`, and \`severity: "notable" | "major"\`), or \`[]\` if the play was sound or close.`
    );
  }

  return lines.join('\n');
}

function formatRabbitRunoutStreets(
  actualBoardCount: number,
  fullBoard: ReviewedHand['finalBoard']
): string {
  const parts: string[] = [];
  if (actualBoardCount === 0 && fullBoard.length >= 3) {
    parts.push(`Flop: **${fullBoard.slice(0, 3).map(cardToString).join(' ')}**`);
  }
  if (actualBoardCount < 4 && fullBoard.length >= 4) {
    parts.push(`Turn: **${cardToString(fullBoard[3])}**`);
  }
  if (actualBoardCount < 5 && fullBoard.length >= 5) {
    parts.push(`River: **${cardToString(fullBoard[4])}**`);
  }
  return parts.join(' · ');
}

/**
 * Generates the final wrap-up turn after Hero's last decision, revealing the rest
 * of the runout, showdown hands (or rabbit-hunted runout + villain cards if the
 * hand ended early), and final result for holistic & "what-if" takeaways.
 */
export function buildFinalWrapUpPrompt(
  hand: ReviewedHand,
  blindMode: boolean,
  skippedSnapshots: HeroDecisionSnapshot[] = []
): string {
  const lines: string[] = [];
  const lastSnap = hand.decisionSnapshots[hand.decisionSnapshots.length - 1];

  if (skippedSnapshots.length > 0) {
    lines.push('**Hand Action Leading to Final Outcome (Fast-Forwarded):**');
    lines.push(...formatSkippedHistoryLines(skippedSnapshots));
    lines.push('');
  } else if (blindMode && lastSnap) {
    lines.push(
      `*(Resolution of Turn ${lastSnap.turnIndex} — ${lastSnap.street.toUpperCase()}: Hero actually chose **${formatHeroActionLabel(lastSnap)}**.)*`
    );
    lines.push('');
  }

  lines.push(`### Hand #${hand.handCount} Final Outcome & Wrap-Up`);

  if (hand.finalBoard.length > 0) {
    lines.push(`- **Final Board Dealt**: **${hand.finalBoard.map(cardToString).join(' ')}**`);
  } else {
    lines.push(`- **Final Board Dealt**: *None (hand ended preflop)*`);
  }
  lines.push(
    `- **Final Pot**: $${hand.finalPot.toFixed(2)} (Rake: $${hand.rake.toFixed(2)}) | **Hero Net**: ${hand.heroNet >= 0 ? '+' : '-'}$${Math.abs(hand.heroNet).toFixed(2)}`
  );

  if (hand.remainingActionEvents.length > 0) {
    lines.push('');
    lines.push('**Remaining Action After Hero\'s Last Decision:**');
    for (const ev of hand.remainingActionEvents) {
      lines.push(`- [${ev.street.toUpperCase()}] ${formatActionEventLine(ev)}`);
    }
  }

  if (hand.showdownHands.length > 0) {
    lines.push('');
    lines.push('**Showdown Reveal:**');
    for (const sh of hand.showdownHands) {
      lines.push(
        `- **${sh.playerName} (${sh.position})**: **${sh.holeCards.map(cardToString).join(' ')}** — ${sh.handName}${sh.isWinner ? ' *(WINNER)*' : ''}`
      );
    }
  } else if (hand.winnerSummaries.length > 0) {
    lines.push(`- **Winner**: ${hand.winnerSummaries.join(' | ')}`);
  }

  const rh = hand.rabbitHunt;
  const hasEarlyRabbitData = Boolean(rh && rh.endedEarly);
  const hasHeroFoldedShowdownWhatIf = Boolean(rh && hand.reachedShowdown && rh.heroFoldedEarly);

  if (hasEarlyRabbitData && rh) {
    const keySet = new Set(rh.keyVillainSeats);
    const keyVillains = rh.villainHands.filter(v => keySet.has(v.seatIndex));
    const hypoWinSet = new Set(rh.hypotheticalWinnerSeats);

    lines.push('');
    lines.push('**Rabbit-Hunt Runout & Unshown Villain Cards (What-If Data — Hand Ended Early):**');

    if (rh.undealtBoardCards.length > 0) {
      const streetRunout = formatRabbitRunoutStreets(rh.actualBoardCount, rh.fullBoard);
      lines.push(`- **Rabbit-Hunted Remaining Streets**: ${streetRunout}`);
      lines.push(`- **Full 5-Card Rabbit Board**: **${rh.fullBoard.map(cardToString).join(' ')}**`);
    } else {
      lines.push(`- **Board**: All 5 community cards were already dealt; villain hole cards were unshown because the hand ended before showdown.`);
    }

    const heroHypoTag = hypoWinSet.has(0)
      ? hypoWinSet.size > 1
        ? ' *(would tie for hypothetical river showdown)*'
        : ' *(would win hypothetical river showdown)*'
      : '';
    lines.push(
      `- **Hero (${hand.heroPosition})**: **${hand.heroCards.map(cardToString).join(' ')}** — ${rh.heroFinalHandName}${heroHypoTag}`
    );

    for (const v of keyVillains) {
      const statusTag = v.isActualWinner
        ? 'actual winner — uncontested'
        : v.foldedOnStreet
          ? `folded ${v.foldedOnStreet}`
          : 'active at end';
      const vsHeroLabel =
        v.vsHeroOnFullBoard === 'beats'
          ? 'beats Hero'
          : v.vsHeroOnFullBoard === 'ties'
            ? 'ties Hero'
            : 'loses to Hero';
      const hypoTag = hypoWinSet.has(v.seatIndex)
        ? hypoWinSet.size > 1
          ? ' · *ties hypothetical showdown*'
          : ' · *wins hypothetical showdown*'
        : '';
      lines.push(
        `- **${v.playerName} (${v.position})**: **${v.holeCards.map(cardToString).join(' ')}** — ${v.handNameOnFullBoard} *(${statusTag}; ${vsHeroLabel} on full board${hypoTag})*`
      );
    }
  } else if (hasHeroFoldedShowdownWhatIf && rh) {
    const hypoWinSet = new Set(rh.hypotheticalWinnerSeats);
    const showdownSeats = new Set(hand.showdownHands.map(sh => sh.seatIndex));
    const extraFoldedVillains = rh.villainHands.filter(
      v => rh.keyVillainSeats.includes(v.seatIndex) && !showdownSeats.has(v.seatIndex)
    );

    lines.push('');
    lines.push('**What-If Context (Hero Folded Before Showdown):**');
    lines.push(
      `- **Hero (${hand.heroPosition})** holding **${hand.heroCards.map(cardToString).join(' ')}** would have finished with **${rh.heroFinalHandName}**${
        hypoWinSet.has(0)
          ? hypoWinSet.size > 1
            ? ' *(would have tied the showdown winner)*'
            : ' *(would have beaten the showdown field)*'
          : ' *(would have lost at showdown)*'
      }.`
    );
    for (const v of extraFoldedVillains) {
      lines.push(
        `- **${v.playerName} (${v.position})** *(folded ${v.foldedOnStreet ?? 'early'})*: **${v.holeCards.map(cardToString).join(' ')}** — ${v.handNameOnFullBoard}`
      );
    }
  }

  lines.push('');
  const leakTagWrapUpInstruction =
    ' Finally, at the very end of your response, append the authoritative full-hand ```leak-tags``` JSON array listing every clear leak Hero made across the entire hand (accounting for all betting rounds and narrowed ranges, using only the allowed category keys, `street`, `severity`, `headline`, and `detail`), or `[]` if Hero played cleanly with no clear leaks.';

  if (hasEarlyRabbitData || hasHeroFoldedShowdownWhatIf) {
    lines.push(
      '**Task (Final Strategic Wrap-Up & What-If Plan)**: In ~220–300 words, strictly avoid results-oriented bias while covering: (1) **Strategic Review & Leaks** — Hero\'s strongest decision and the biggest EV leak, mistake, or closest inflection point across the hand; (2) **Optimal Approach & Forward-Looking Turn/River Plan (What-If)** — how Hero should have approached the hand strategically and what the proactive game plan should have been going into the $8 turn and river (value vs. pot control, handling aggression, and adjusting to improving vs. blank/scare cards), grounded in a concrete "what-if" walkthrough using the rabbit-hunted runout and revealed villain card(s) while clearly separating sound +EV planning from hindsight outcome; and (3) **Opponent Read Updates** — what the revealed villain holding(s) tell us about updating our reads and exploiting these opponents going forward.' +
        leakTagWrapUpInstruction
    );
  } else {
    lines.push(
      '**Task (Final Strategic Wrap-Up)**: In ~190–260 words, avoid results-oriented bias while covering: (1) **Strategic Review & Leaks** — Hero\'s strongest decision and the biggest EV leak, mistake, or closest inflection point across all streets; (2) **Optimal Approach & Forward-Looking Turn/River Plan** — how Hero should have approached the hand as a cohesive line and what the proactive strategy should have been going into the $8 turn and river (thin value vs. bluff-catching, pot control, handling raises, and adapting to key runout cards); and (3) **Opponent Read Updates** — what any revealed showdown hands tell us about updating our reads and future adjustments against these opponents.' +
        leakTagWrapUpInstruction
    );
  }

  return lines.join('\n');
}

const VALID_BETTING_STREETS = new Set<string>(['preflop', 'flop', 'turn', 'river']);
const LEAK_TAGS_BLOCK_RE = /```(?:leak-tags|json)\s*([\s\S]*?)```/gi;

/**
 * Strips the machine-readable ```leak-tags``` block from an LLM reply so the coaching
 * prose stays clean while leak pills are rendered separately in the UI.
 */
export function stripLeakTagsBlock(rawReply: string): string {
  return rawReply
    .replace(/```leak-tags\s*[\s\S]*?```/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Safely parses and validates LLM-emitted leak tags from a fenced ```leak-tags``` JSON block
 * against strict allow-lists (`LeakCategory`, `BettingStreet`, severity, bounded strings).
 * Returns `{ found: false, flags: [] }` when no structured leak-tags block is present.
 */
export function extractLLMLeakFlags(
  rawReply: string,
  hand: ReviewedHand,
  streetFilter?: BettingStreet
): { found: boolean; flags: DecisionFlag[] } {
  const matches: { isExplicit: boolean; body: string }[] = [];
  LEAK_TAGS_BLOCK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LEAK_TAGS_BLOCK_RE.exec(rawReply)) !== null) {
    const isExplicit = m[0].toLowerCase().startsWith('```leak-tags');
    matches.push({ isExplicit, body: m[1].trim() });
  }

  // Prefer explicit ```leak-tags``` block (take the last one if multiple)
  const explicitMatches = matches.filter(x => x.isExplicit);
  const candidate =
    explicitMatches.length > 0
      ? explicitMatches[explicitMatches.length - 1]
      : matches.length > 0 && matches[matches.length - 1].body.startsWith('[')
        ? matches[matches.length - 1]
        : null;

  if (!candidate) {
    return { found: false, flags: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate.body);
  } catch {
    return { found: false, flags: [] };
  }

  if (!Array.isArray(parsed)) {
    return { found: false, flags: [] };
  }

  const flags: DecisionFlag[] = [];
  const seenKeys = new Set<string>();

  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;

    const rawCat = typeof rec.category === 'string' ? rec.category.trim().toLowerCase() : '';
    if (!isLeakCategory(rawCat)) continue;
    const category: LeakCategory = rawCat;

    const rawStreet = typeof rec.street === 'string' ? rec.street.trim().toLowerCase() : '';
    const street: BettingStreet | null = VALID_BETTING_STREETS.has(rawStreet)
      ? (rawStreet as BettingStreet)
      : (streetFilter ?? null);
    if (!street) continue;
    if (streetFilter && street !== streetFilter) continue;

    const dedupeKey = `${street}:${category}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const severity: 'notable' | 'major' = rec.severity === 'major' ? 'major' : 'notable';

    // Match closest HeroDecisionSnapshot on this street to enrich pot/board/action metadata
    const matchingSnap =
      [...hand.decisionSnapshots].reverse().find(s => s.street === street) ??
      hand.decisionSnapshots[hand.decisionSnapshots.length - 1];

    const headlineRaw =
      typeof rec.headline === 'string' && rec.headline.trim()
        ? rec.headline.trim().slice(0, 120)
        : LEAK_LABELS[category];
    const detailRaw =
      typeof rec.detail === 'string' && rec.detail.trim()
        ? rec.detail.trim().slice(0, 300)
        : LEAK_DESCRIPTIONS[category];

    flags.push({
      street,
      category,
      severity,
      heroAction: matchingSnap?.heroAction ?? 'call',
      headline: headlineRaw,
      detail: detailRaw,
      potBefore: matchingSnap?.potBefore ?? hand.finalPot,
      toCall: matchingSnap?.toCall ?? 0,
      boardAtDecision: matchingSnap ? [...matchingSnap.communityCards] : [...hand.finalBoard],
      source: 'llm',
    });

    if (flags.length >= 8) break;
  }

  return { found: true, flags };
}

/**
 * Merges newly classified per-turn LLM leak flags into a hand's existing flags
 * (deduplicating by street + category and upgrading severity if needed).
 */
export function mergeDecisionFlags(
  existing: DecisionFlag[],
  incoming: DecisionFlag[]
): DecisionFlag[] {
  const byKey = new Map<string, DecisionFlag>();
  for (const f of existing) {
    byKey.set(`${f.street}:${f.category}`, f);
  }
  for (const f of incoming) {
    byKey.set(`${f.street}:${f.category}`, f);
  }
  const streetOrder: Record<BettingStreet, number> = {
    preflop: 0,
    flop: 1,
    turn: 2,
    river: 3,
  };
  return Array.from(byKey.values()).sort(
    (a, b) => streetOrder[a.street] - streetOrder[b.street]
  );
}

export async function fetchOpenRouterStatus(): Promise<OpenRouterStatus> {
  try {
    const res = await fetch('/api/openrouter/status', { method: 'GET', cache: 'no-store' });
    if (!res.ok) {
      return { serverKeyConfigured: false, defaultModel: DEFAULT_OPENROUTER_MODEL };
    }
    const data = (await res.json()) as Partial<OpenRouterStatus>;
    return {
      serverKeyConfigured: Boolean(data.serverKeyConfigured),
      defaultModel: typeof data.defaultModel === 'string' ? data.defaultModel : DEFAULT_OPENROUTER_MODEL,
    };
  } catch {
    return { serverKeyConfigured: false, defaultModel: DEFAULT_OPENROUTER_MODEL };
  }
}

export async function sendOpenRouterChat(params: {
  messages: LLMChatMessage[];
  model: string;
  sessionApiKey?: string;
  temperature?: number;
}): Promise<OpenRouterChatResponse> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (params.sessionApiKey && params.sessionApiKey.trim()) {
    headers['X-OpenRouter-Key'] = params.sessionApiKey.trim();
  }

  const res = await fetch('/api/openrouter/chat', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: params.model.trim(),
      messages: params.messages,
      temperature: params.temperature ?? 0.3,
    }),
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg =
      typeof data.error === 'string'
        ? data.error
        : `Request failed (HTTP ${res.status})`;
    throw new Error(msg);
  }

  return {
    content: typeof data.content === 'string' ? data.content : '',
    model: typeof data.model === 'string' ? data.model : params.model,
    usage: (data.usage as OpenRouterChatResponse['usage']) ?? null,
  };
}
