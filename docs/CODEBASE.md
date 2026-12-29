# Limit Poker Simulator — Codebase Reference

> Fast-onboarding technical reference for future sessions. Covers architecture, game rules, AI logic, UI structure, and known bugs/quirks as of the initial revival audit.

---

## 1. Project Overview & Tech Stack

- **App**: Single-page 8-handed **4/8 Fixed-Limit Texas Hold'em** poker simulator (`limit-poker`).
- **Stack**: React 19, TypeScript (~6.0), Vite 8, `lucide-react`, vanilla CSS (`src/index.css`).
- **Runtime / State**: 100% client-side in-memory React state (`src/App.tsx`). No backend, no `localStorage`/DB persistence, no test runner configured (`scripts/verify.ts` is standalone).
- **Commands** (`package.json`):
  - `npm run dev` — Vite dev server
  - `npm run build` — `tsc -b && vite build`
  - `npm run lint` — `eslint .`
  - `docker-compose up` — Runs Vite dev server bound to `127.0.0.1:3000` (`Dockerfile`, `docker-compose.yml`).

---

## 2. Game Rules Currently Implemented

Hardcoded in `src/poker/gameEngine.ts`:
- **Table size**: Fixed 8 seats. Seat `0` is always Hero (`"Hero (You)"`); Seats `1–7` are randomly named AI players.
- **Starting stack / Rebuy**: `$400` (50 big bets). Any player with `chips <= 0` at the start of a new hand is auto-topped-up to `$400`.
- **Stakes**: `$2` SB / `$4` BB. Small bet = `$4` (preflop & flop); Big bet = `$8` (turn & river).
- **Betting cap**: `raisesCount >= 4` caps the street (`isCapped`). *(Note: preflop starts at `currentBet = 4, raisesCount = 0`, so 4 raises reaches `$20` / 5 total bets; postflop starts at `currentBet = 0, raisesCount = 0`, so 1 bet + 3 raises reaches 4 total bets.)*
- **Rake**: 10% of pot, rounded to nearest `$0.10`, capped at `$4.00`. **"No Flop, No Drop"** applies when a hand ends preflop (`$0` rake).

---

## 3. Directory & File Map

```
src/
├── main.tsx                    # React root mount
├── App.tsx                     # Root state, AI/auto-play timer loop, session stats aggregation, layout
├── index.css                   # All styling (dark theme, 3D perspective oval table, cards, panels, logs)
├── App.css                     # Unused placeholder
├── poker/
│   ├── deck.ts                 # Card/Rank/Suit types, createDeck, Fisher-Yates shuffleDeck, cardToString
│   ├── evaluator.ts            # 5-card & 7-card hand evaluation, HandRankType (1..9), compareScores
│   ├── gameEngine.ts           # GameState, Player, createInitialState, startHand, processAction,
│   │                           # advanceStreet, endHandEarly, runShowdown, triggerAIAction
│   ├── ai.ts                   # AIProfile, STYLE_RANGES, preflop model, opponent reads, makeAIDecision
│   └── postflopAI.ts           # Postflop bot decisions: range tracking, EV simulation, personality
└── components/
    ├── PokerTable.tsx          # Felt table, board cards, pot/cap display, 8 seats, Hero action console
    ├── StatsPanel.tsx          # Session metrics (net balance, rake, win rate, flop%) + AI opponent list
    ├── SettingsPanel.tsx       # Speed slider, history awareness slider, auto-play/auto-next/debug toggles, reset
    └── HandHistory.tsx         # Collapsible right-sidebar scrolling text log
scripts/
└── verify.ts                   # Manual verification script (2 evaluator checks + 10k-hand preflop sim)
```

---

### Hand Analysis dashboard (header **Analysis** button)
- `src/poker/analysis.ts` — pure stat aggregation (by position, starting hand, session; cumulative profit).
- `src/components/analysis/` — modal, profit chart, 13×13 hand matrix, stats table, hand drill-down.
- Data comes from `GET /api/hands/analysis` (`listAnalysisHands` in `server/handHistoryDb.ts`), one compact row per saved hand.
- `reached_showdown` in SQLite is table-wide; Hero's showdown also requires Hero to still be active.

---

## 4. State Flow & Core Data Structures

### State Ownership (`src/App.tsx`)
- `gameState: GameState` — Entire table state; updated via pure-ish transitions (`startHand`, `processAction`, `triggerAIAction`).
- UI/Sim settings: `speed` (ms delay, default `800`), `autoPlayHero`, `autoNextHand`, `sidebarCollapsed`, `historyAwarenessScale` (`0.0–1.5`, default `1.0`), `debugMode` (reveals AI hole cards once Hero folds).
- Session stats (only in `App.tsx` state): `handsPlayed`, `handsWon`, `flopsSeen`, `totalRake`. Processed once per completed hand via `processedHandNumRef`.
- **Loop**: A `useEffect` watches `gameState` turn fields. When `activePlayerIndex` is an AI (or Hero with `autoPlayHero`), schedules a `setTimeout(..., speed)` to invoke `triggerAIAction` (or `makeAIDecision` with a hardcoded `heroAIProfile`). When `currentStreet === 'complete'` and `autoNextHand` is true, schedules `startHand` after `2200ms`.

### Key Types (`src/poker/gameEngine.ts`)
- `Street`: `'preflop' | 'flop' | 'turn' | 'river' | 'showdown' | 'complete'`
- `Player`:
  - Identity/Config: `id` (0..7), `name`, `style`, `profile: AIProfile`, `isHero`
  - Hand state: `chips`, `holeCards: Card[]`, `isActive`, `isAllIn`, `currentStreetBet`, `totalHandBet`, `lastAction`, `hasActed`, `showCards`, `handEvaluation?`
  - Current-hand tracking (reset every `startHand`):
    - `streetBets: { preflop, flop, turn, river }`
    - `streetActions: { preflop, flop, turn, river }` (arrays of `'sb' | 'bb' | 'fold' | 'check' | 'call' | 'bet' | 'raise'`)
- `GameState`:
  - `players`, `deck`, `communityCards`, `pot`, `rake`
  - `btnIndex`, `sbIndex`, `bbIndex`, `activePlayerIndex`
  - `currentStreet`, `currentBet`, `raisesCount`
  - `handHistory: string[]` (flat append-only text lines for entire session)
  - `winners: number[]`, `winnerDescriptions: string[]`, `handCount`

---

## 5. Current AI System (`src/poker/ai.ts`)

### Archetypes & Table Distribution (`getRandomAIProfile`)
Each live AI seat is randomly generated via `getRandomAIProfile()` by sampling parameters uniformly from `STYLE_RANGES` (plus rolling `preflopQuirk`, `tiltProne`, and `positionInelastic` from `POSITION_INELASTIC_CHANCE`).

> **Note (`AI_PROFILES` vs `STYLE_RANGES`):** The named presets in `AI_PROFILES` (`Maniac Mike`, `Shark Sam`, etc.) are **not** used for live opponents — they are only deterministic fixtures for `scripts/verify.ts` (plus `AI_PROFILES[5]` as a placeholder on Hero's seat). To tune live-table opponents, edit `STYLE_RANGES` and `POSITION_INELASTIC_CHANCE` in `src/poker/ai.ts`.

| Style | Weight | Position Aware | Base Chen | Raise Chen | Postflop Agg | History Awareness |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `STANDARD` | 45% | Yes | 3.0–4.5 | 6.0–7.5 | 0.40–0.60 | 0.35–0.50 |
| `TAG` | 20% | Yes | 4.5–5.5 | 7.5–9.0 | 0.70–0.85 | 0.70–0.95 |
| `LP` (Calling Station) | 23% | No | 2.5–3.5 | 9.0–11.0 | 0.10–0.25 | 0.05–0.25 |
| `LAG` | 6% | No | 2.5–3.5 | 4.5–5.0 | 0.85–0.95 | 0.10–0.30 |
| `NIT` | 6% | Yes | 7.0–8.0 | 9.0–10.5 | 0.30–0.50 | 0.65–0.85 |

*(Note: `AIProfile.style` also includes `'TP'` in the union type, which is unused.)*

### Preflop Logic (`makeAIDecision`, `street === 'preflop'`)
1. Computes **Chen Formula** score (`calculateChenScore`, 0–20).
2. Adds `getPositionModifier(seatIndex, btnIndex, 8)` if `isPositionAware`:
   - `BTN (-1.5)`, `CO (-1.0)`, `BB (0.0)`, `MP2 (0.0)`, `SB (+0.5)`, `MP1 (+0.5)`, `UTG+1 (+1.0)`, `UTG (+1.5)`.
3. Adds random variance (`±0.5 * randomnessFactor`).
4. Modifiers applied to `callThreshold` / `raiseThreshold`:
   - Field size: `+(activePlayersCount - 2) * 0.35`
   - Action facing: `toCall > 4` (+1.5 call / +2.0 raise), `toCall > 8` (additional +2.0 / +2.5), `raisesCount >= 2` (additional +2.0 / +3.5).
   - Pot odds: `-clamp(log2((potSize / toCall) / 2.0) * 0.8, -2, 2)`.
5. Does **not** know *who* limped/raised, does **not** differentiate multi-way drawing hands, and has **no** cross-hand memory.

### Preflop Commitment Rules (`getPreflopActionProbabilities`)
- Anyone who limped, completed the SB, or called a raise almost never folds for one more small bet (NIT 5%, TAG 3%, others 1.5%).
- `TAG` enters unopened pots with a raise or not at all. The BB defends wider as pot odds improve. JJ+/AK are not folded to normal action.
- Loose styles still limp too many hands on purpose. That is their leak, not a bug.

### Postflop Logic (`src/poker/postflopAI.ts`)
**Design goal: believable low-stakes opponents, not a strong bot.** Decisions should make sense from that player's point of view, with leaks that match the archetype.

1. **Read opponents.** `readOpponent` (`ai.ts`) builds a believed preflop range from public actions and observed session stats. Bots never see real profiles or cards.
2. **Narrow ranges.** `trackRange` reweights each opponent's 1,326 combos after every postflop action, re-ranking them on each new board. `awareness` (profile x settings slider) controls how much a bot trusts this.
3. **Compare lines.** `evaluatePostflopSpot` simulates check/bet or fold/call/raise, including folds, callers and rough future-street costs.
4. **Apply personality.** `decidePostflop` distorts the EVs using `TEMPERAMENTS` (stickiness, bluff frequency, slowplay), `postFlopAggression` and `randomnessFactor` (misreads).

`buildActionTable` is the generic "how do people at this table act" model. Its constants were fitted to measured bot frequencies, so re-check it after large behavior changes.

---

## 6. Known Bugs, Quirks & Technical Debt

### AI Evaluation Bugs (`src/poker/ai.ts`)
1. **Board pair treated as Top/Middle/Bottom Pair**: On a paired board like `K♠ K♦ 7♣ 3♥ 2♠`, an AI holding `A♣ 9♦` evaluates to `OnePair` (Kings, Ace kicker). `pairRank === highestBoardRank` triggers `isTopPair = true`, giving it **strength ~32 (Top Pair Top Kicker)** instead of Ace-high!
2. **Board-only draws counted as AI draws**: `evaluateDraws` inspects `[...holeCards, ...communityCards]` without verifying that at least one hole card contributes. A 4-flush or 4-straight on the board tricks a HighCard hand into thinking it holds a flush/straight draw.
3. **Draws ignored when paired & combo draws ignored**: `evaluateDraws` is only called under `case HandRankType.HighCard`. Pair + Flush Draw or Pair + OESD gets no draw equity credit, and FD + OESD only scores as FD (uses `if / else if`).
4. **Flop flush draw comment vs logic**: Comment says "15 outs", which is actually flush draw + overcards/pair; raw FD is 9 outs. Also draws on the river still receive turn strength (`12`/`10`/`4`) in `calculatePostFlopStrength` before being caught by the `< 25` river cutoff.
5. **Preflop `activePlayersCount` counts players yet to act**: Every player starts `isActive = true`. UTG always sees `activePlayersCount = 8`, adding `+2.1` to Chen thresholds on top of UTG's `+1.5` position modifier, and uniformly penalizing hands that actually like multi-way pots (suited connectors, small pairs).
6. **No postflop position awareness**: `makeAIDecision` ignores IP vs OOP after the flop (no c-betting, check-raising, or positional floating/pot-control concepts).
7. **Zero cross-hand memory**: `streetActions`/`streetBets` reset every hand; AI never tracks session stats (VPIP, PFR, AF, showdowns) for Hero or other AIs.

### Engine & State Bugs (`src/poker/gameEngine.ts`, `src/App.tsx`)
8. **State mutation in `processAction`**: `state.players.map(p => ({ ...p }))` shallow-copies `streetBets` and `streetActions`, then mutates `player.streetActions[street].push(...)` in place. Will break React StrictMode double-invocations, undo/replay, or snapshot diffing.
9. **No side pots / short-stack all-in edge cases**:
   - Single `pot` awarded to best overall hand without side-pot slicing.
   - Short-stack all-in on a raise still sets `nextState.currentBet = newBet` even if `actualAdded < addedAmount`.
   - Posting blinds in `startHand` does not set `isAllIn = true` if a player hits `$0`.
10. **Preflop raise cap**: Allows 4 raises (`$20`, 5 bets total) instead of the standard 4 bets total (`$16`), while postflop allows 1 bet + 3 raises (`$16`/`$32`, 4 bets total).
11. **`flopsSeen` stat in `App.tsx` is table-wide, not Hero-specific**: Increments whenever `gameState.communityCards.length >= 3`, even if Hero folded preflop.
12. **Unbounded `handHistory` array**: Plain text strings accumulate forever; no structured hand records exist for stats computation, hand replay, or decision auditing.
13. **`scripts/verify.ts` bug**: `AI_PROFILES` has 6 elements (`0..5`), so `idx === 7` accesses `AI_PROFILES[6]` (`undefined`).

---

## 7. Gaps Relative to Revival Goals

1. **Smarter AI with Memory**:
   - Needs **cross-hand opponent modeling** (tracking observed VPIP, PFR, 3-bet, aggression, fold-to-bet, showdown hands) scoped by each archetype's intelligence/memory (e.g., TAGs adapt strongly; Calling Stations stay Calling Stations).
   - Needs **deeper intra-hand line awareness** (who is the preflop aggressor, facing a check-raise vs donk bet vs c-bet, calling station waking up with a raise, IP vs OOP play, proper board-texture & combo-draw evaluation).
2. **Live-Table Training & Decision-Point Analytics**:
   - Currently no seat-position labels (`UTG`, `MP`, `CO`, `BTN`, `SB`, `BB`) on the table.
   - No live decision-point helper (preflop hand rankings/percentiles, positional RFI/call/3-bet charts & VPIP comparison, live pot odds / required equity / outs / implied odds).
   - No real Hero stat tracking (Hero VPIP, PFR, AF, WTSD, positional stats) or leak/decision grading.
   - Opponent styles are currently spoiled in `StatsPanel`; live-table training likely wants a toggleable HUD (observed stats like VPIP/PFR/AF with sample size instead of revealing archetype labels).
