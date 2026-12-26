import { cardToString } from './deck';
import type { ActionEvent } from './gameEngine';
import type { HeroDecisionSnapshot, ReviewedHand } from './handReview';

export interface LLMChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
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

export const DEFAULT_OPENROUTER_MODEL = 'google/gemini-helium';

export const OPENROUTER_MODEL_PRESETS: { id: string; label: string }[] = [
  { id: 'google/gemini-helium', label: 'Gemini Helium (Default)' },
  { id: 'openai/gpt-6-luna', label: 'GPT-6 Luna (Cheaper Backup)' },
  { id: 'deepseek/deepseek-v4.1-flash-1214', label: 'DeepSeek V4.1 Flash (Even Cheaper)' },
  { id: 'anthropic/claude-sonnet-5.6', label: 'Claude Sonnet 5.6 (Premium)' },
];

const MODEL_STORAGE_KEY = 'limit_poker_openrouter_model_v2';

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
    `- Once the flop is dealt, you will be given **model-estimated preflop ranges** for every active opponent (line, % of hands, combos, and shorthand range) along with exact pot odds, clean/dirty outs, and range-weighted equity.`,
    `- Stay strictly focused on **strong +EV Fixed-Limit Hold'em strategy** (NOT No-Limit Hold'em instincts!):`,
    `  - Express pot sizes and pot odds in **SB (flop/preflop)** and **BB (turn/river)**.`,
    `  - Weigh immediate pot odds, implied vs. reverse-implied odds, clean vs. dirty outs, domination risk, multi-way equity realization, protection vs. pot equity, free-card raises, waiting for the $8 turn vs. raising the $4 flop, thin value betting, and bluff-catching math in large Limit pots.`,
    `  - Factor Hero's session image (VPIP & Aggression Factor, weighted by sample size) into how observant opponents react to Hero's raises/bluffs and into long-run balance/leak feedback.`,
    ``,
    `## Response Format for Each Decision Turn`,
    `Keep each turn crisp, math-forward, and scannable (~170–260 words):`,
    `1. **Pot Odds & Range Math**: Key numbers (pot in SB/BB, required equity vs. estimated range equity/outs, how Hero's hand interacts with villains' ranges & board texture).`,
    `2. **+EV Line Comparison**: Concrete strategic comparison of the available actions (Fold / Check-Call / Bet-Raise) under Fixed-Limit rules.`,
    `3. **Verdict**: Clear grade/recommendation on the highest-+EV play (and critique of Hero's chosen action when provided).`,
  ].join('\n');
}

/**
 * Generates the user message for one Hero decision round (Turn `snapshot.turnIndex`),
 * feeding only new actions since the prior turn plus estimated opponent ranges on flop+.
 */
export function buildDecisionTurnPrompt(params: {
  hand: ReviewedHand;
  snapshot: HeroDecisionSnapshot;
  blindMode: boolean;
  prevSnapshot?: HeroDecisionSnapshot;
}): string {
  const { snapshot, blindMode, prevSnapshot } = params;
  const streetUpper = snapshot.street.toUpperCase();
  const potInBets = snapshot.potBefore / snapshot.betUnit;
  const lines: string[] = [];

  // If the previous turn was analyzed in Blind Mode, reveal what Hero actually did before moving on
  if (blindMode && prevSnapshot) {
    lines.push(
      `*(Resolution of Turn ${prevSnapshot.turnIndex} — ${prevSnapshot.street.toUpperCase()}: Hero actually chose **${formatHeroActionLabel(prevSnapshot)}**.)*`
    );
    lines.push('');
  }

  lines.push(`### Turn ${snapshot.turnIndex} — ${streetUpper} Decision`);
  lines.push(`- **Hero**: ${snapshot.heroPosition} holding **${snapshot.heroCards.map(cardToString).join(' ')}**`);

  if (snapshot.communityCards.length > 0) {
    const prevBoardLen = prevSnapshot?.communityCards.length ?? 0;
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
    lines.push('**Quantitative Spot Context (Range-Weighted Postflop Math):**');
    lines.push(
      `- Hand: **${pf.madeLabel}**${pf.drawLabels.length > 0 ? ` + ${pf.drawLabels.join(', ')}` : ''} | Board: ${pf.boardTextureBadges.join(', ')}`
    );
    lines.push(
      `- Range-Weighted Equity: **${pf.equity.toFixed(1)}%** (Win ${pf.winPct.toFixed(1)}% / Tie ${pf.tiePct.toFixed(1)}%) vs active opponent ranges`
    );
    if (snapshot.toCall > 0) {
      lines.push(
        `- Pot Odds: **${pf.potOddsRatio.toFixed(1)}:1** → Required Equity: **${pf.requiredEquity.toFixed(1)}%** (Raw Equity Edge: ${pf.evEdge >= 0 ? '+' : ''}${pf.evEdge.toFixed(1)}%)`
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
      `**Task**: Analyze this ${streetUpper} spot mathematically and strategically, compare the alternatives, and critique whether Hero's **${formatHeroActionLabel(snapshot)}** was the highest-+EV Fixed-Limit play.`
    );
  }

  return lines.join('\n');
}

/**
 * Generates the final wrap-up turn after Hero's last decision, revealing the rest
 * of the runout, showdown hands, and final result for holistic takeaways.
 */
export function buildFinalWrapUpPrompt(hand: ReviewedHand, blindMode: boolean): string {
  const lines: string[] = [];
  const lastSnap = hand.decisionSnapshots[hand.decisionSnapshots.length - 1];

  if (blindMode && lastSnap) {
    lines.push(
      `*(Resolution of Turn ${lastSnap.turnIndex} — ${lastSnap.street.toUpperCase()}: Hero actually chose **${formatHeroActionLabel(lastSnap)}**.)*`
    );
    lines.push('');
  }

  lines.push(`### Hand #${hand.handCount} Final Outcome & Wrap-Up`);

  if (hand.finalBoard.length > 0) {
    lines.push(`- **Final Board**: **${hand.finalBoard.map(cardToString).join(' ')}**`);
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

  lines.push('');
  lines.push(
    '**Task (Final Coaching Wrap-Up)**: In ~140–200 words, avoid results-oriented bias while summarizing: (1) Hero\'s strongest decision this hand, (2) the biggest EV leak or closest inflection point across all streets, and (3) what any revealed showdown hands tell us about updating our reads on these opponents.'
  );

  return lines.join('\n');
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
