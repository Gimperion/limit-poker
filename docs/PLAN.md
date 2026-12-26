# Limit Poker Simulator — Revival & Training Roadmap

> Companion to [`docs/CODEBASE.md`](./CODEBASE.md). Captures the agreed product vision, design decisions, architecture, and phased implementation plan for reviving the 4/8 Limit Hold'em training simulator.

---

## 1. Purpose & Design Philosophy

- **Target User**: Experienced Limit Hold'em player (formerly semi-pro at 3/6–30/60) shaking off rust across **4–20 hours of focused prep** before live 4/8 Limit Hold'em sessions.
- **Core Goals**:
  1. **Fast, frictionless reps** with **mathematical & statistical clarity** at every decision point (preflop VPIP-range framing + postflop range-weighted equity, pot odds, outs, and board texture).
  2. **Realistic, non-robotic live 4/8 AI**: Keep the existing 5 archetypes (`STANDARD`, `TAG`, `LP`/Calling Station, `LAG`, `NIT`) so the table feels like a soft live 4/8 game, while fixing evaluation bugs, removing rigid threshold cliffs, and adding both **intra-hand narrative memory** and **internal cross-hand memory**.
  3. **Live-table mental discipline**: Do **not** display an online-style opponent stats HUD (`VPIP/PFR/AF`) on seats — Hero trains their own brain to track opponent tendencies. Hovering over a seat provides a **model-derived preflop range self-check** to verify range-reading intuition without spoiling archetype labels (unless `Debug Mode` is on).

---

## 2. Locked-In Design Decisions

| Area | Decision |
| :--- | :--- |
| **Game Rules** | 8-handed 4/8 Fixed-Limit Hold'em (`$2/$4` blinds, `$4/$8` bets, 10% rake capped at `$4` with No Flop No Drop). |
| **Betting Caps** | **5 bets total preflop** (`$20`: BB + 4 raises) and **4 bets total postflop** (`$16` flop / `$32` turn & river: 1 bet + 3 raises). Matches current `gameEngine.ts` behavior. |
| **Preflop Model** | **Dynamic context-aware 169-hand scoring** (no rigid/locked static charts). Configurable via **4 position buckets** (`Early`, `Mid`, `Late`, `Blinds`) with VPIP/PFR targets persisted in `localStorage`. |
| **Opponent Hover** | Driven by the opponent's hidden `AIProfile` + **preflop actions this hand** only. Displays mini 13×13 range heatmap, range shorthand, combo count, and preflop action line. Archetype labels stay hidden unless `Debug Mode` is on. |
| **Postflop Equity** | **Range-weighted Monte Carlo equity** ("Chance to Win") against active opponents' preflop ranges, paired with pot odds, required equity, clean/dirty outs, and board texture badges. |
| **Training UI Placement** | Lives in the **right sidebar** as a **toggle between `Live Stats` and `Hand History`** (leaving room for future training widgets). Includes a quick **Hide / Reveal** toggle inside `Live Stats` so Hero can test instincts before peeking. |
| **Fast-Play Ergonomics** | Add a **Fast-Forward Hand** button when Hero folds (plus optional "Auto Fast-Forward on Fold" toggle in Settings) that resolves remaining AI turns immediately through the real engine. No complex keyboard-shortcut framework needed for now. |

---

## 3. Target Module Architecture

New modules planned under `src/poker/` and `src/components/`:

```
src/
├── poker/
│   ├── deck.ts                 # (existing) Card, Rank, Suit, deck utilities
│   ├── evaluator.ts            # (existing + upgraded) Exact 5/7-card hand eval + fast bitmask 7-card scorer for Monte Carlo
│   ├── handAnalysis.ts         # (NEW) Board texture analyzer, accurate made-hand relative strength (board-pair/set-vs-trips),
│   │                           #       hole-card-verified draw & combo-draw detection, clean/dirty outs counter
│   ├── preflopModel.ts         # (NEW) 169-hand canonical table (short-handed, multi-way, domination attributes),
│   │                           #       dynamic spot scorer, 4-bucket positional targets, Hero preflop spot report
│   ├── rangeEstimator.ts       # (NEW) Model-consistent opponent preflop range builder (169-hand weights + shorthand)
│   ├── equity.ts               # (NEW) Fast range-weighted Monte Carlo equity + pot odds / EV math
│   ├── sessionMemory.ts        # (NEW) Internal cross-hand stat & showdown tracker (powers AI adaptation) + Hero session stats
│   ├── ai.ts                   # (refactored) Uses handAnalysis + sessionMemory + mixed frequencies + Limit tactics
│   └── gameEngine.ts           # (upgraded) Immutable cloning fixes, structured ActionEvents, preflopAggressorId,
│                               #            fastForwardHand(), all-in edge case fixes
└── components/
    ├── PokerTable.tsx          # Position badges, seat hover trigger for RangePopover, Fast-Forward button on fold
    ├── OpponentRangePopover.tsx# (NEW) Hover popover: preflop line, range %, shorthand, mini 13×13 heatmap
    ├── TrainingSidebar.tsx     # (NEW) Right-sidebar container toggling between LiveStatsPanel and HandHistory
    ├── LiveStatsPanel.tsx      # (NEW) Preflop dynamic VPIP readout + 4-bucket sliders + expandable 13×13 grid;
    │                           #       Postflop range-weighted equity, pot odds, outs, board texture; Hide/Reveal toggle
    ├── HandHistory.tsx         # (existing, hosted inside TrainingSidebar)
    ├── StatsPanel.tsx          # (upgraded) Real Hero VPIP/PFR/positional stats; hide AI archetype list unless Debug Mode
    └── SettingsPanel.tsx       # (upgraded) Add Auto Fast-Forward on Fold toggle
```

---

## 4. Phased Implementation Plan

### Phase 1 — Engine Correctness, Fast Evaluator & Structured Tracking
**Goal**: Fix foundational bugs from the audit, introduce structured hand/session tracking, add Fast-Forward on Fold, and prepare a fast evaluator for Monte Carlo equity.

1. **Engine Fixes (`src/poker/gameEngine.ts`)**:
   - Deep-clone `streetBets` and `streetActions` in `processAction` (eliminating in-place state mutation).
   - Fix blind posting all-in detection (`isAllIn = true` if chips hit `0`) and guard short-stack all-in raises from inflating `currentBet` beyond `actualAdded` (or handle partial raises cleanly).
   - Add structured per-hand metadata to `GameState`:
     - `preflopAggressorId: number | null` (last player who raised preflop)
     - `actionLog: ActionEvent[]` (structured events: `seatIndex`, `position`, `street`, `action`, `amount`, `potBefore`, `raisesCount`, `isCheckRaise`, `isDonkBet`, `facingToCall`)
   - Add helper `getSeatPosition(seatIndex, btnIndex)` returning `'BTN' | 'SB' | 'BB' | 'UTG' | 'UTG+1' | 'MP1' | 'MP2' | 'CO'` and bucket mapper `'early' | 'mid' | 'late' | 'blinds'`.
   - Add `fastForwardHand(state, historyAwarenessScale, sessionMemory)`: synchronously runs `triggerAIAction` until `currentStreet === 'complete'`, preserving full logs and memory updates.
2. **Fast 7-Card Evaluator (`src/poker/evaluator.ts`)**:
   - Implement a high-speed numeric 7-card evaluator (`evaluate7CardFast`) using rank/suit counts & bitmasks (zero intermediate 21-combo array allocations) returning a comparable integer score so 1,500 Monte Carlo trials execute in `<10ms`.
   - Verify 100% ranking equivalence against existing `evaluate7CardHand` across randomized test hands in `scripts/verify.ts`.
3. **Session Memory & Real Hero Stats (`src/poker/sessionMemory.ts`)**:
   - Track **internal** per-player stats across hands: `handsDealt`, `vpipCount`, `pfrCount`, `threeBetCount`, `postFlopBetsRaises`, `postFlopCalls`, `facedBetCount`, `foldedToBetCount`, `sawFlopCount`, `wentToShowdownCount`, and last N showdown hand summaries.
   - Track **Hero's** accurate session metrics: `handsPlayed`, `handsWon`, Hero-specific `flopsSeen` (fixes the current bug where table flops counted for Hero), overall `VPIP` / `PFR`, and `VPIP` / `PFR` split across the 4 position buckets (`early`, `mid`, `late`, `blinds`).
4. **Quick UI/Ergonomic Wins**:
   - Add position badges (`UTG`, `CO`, `BTN`, etc.) on seats in `PokerTable.tsx`.
   - Add **Fast-Forward Hand** button in the action bar when Hero has folded + **Auto Fast-Forward on Fold** checkbox in `SettingsPanel.tsx`.
   - Hide the AI archetype list in `StatsPanel.tsx` behind `debugMode` so opponent styles aren't spoiled during live-table practice.
   - Fix out-of-bounds `AI_PROFILES[6]` bug in `scripts/verify.ts`.

---

### Phase 2 — Realistic 4/8 Limit Post-Flop AI & Memory
**Goal**: Eliminate robotic bot tells and make the 5 existing archetypes play like believable low-stakes live 4/8 humans with intra-hand and cross-hand memory.

1. **Accurate Hand & Board Analysis (`src/poker/handAnalysis.ts`)**:
   - **Board Texture Analyzer**: Classify flop/turn/river into `wetness` (`dry | semi-wet | very-wet`), `flushTexture` (`rainbow | two-tone | monotone | four-flush`), `straightTexture` (`disconnected | connected | four-straight`), `pairing` (`unpaired | paired | two-pair-board | trips-board`), and high-card tier.
   - **True Relative Made-Hand Strength**:
     - Detect **Board Pair** (neither hole card pairs the board → score as High Card with overcard/kicker nuance, *never* Top Pair).
     - Distinguish **Set** (pocket pair hitting board) vs. **Trips** (paired board + 1 hole card, kicker-sensitive).
     - Classify `Overpair`, `Top Pair (Good/Weak Kicker)`, `Second/Middle Pair`, `Bottom Pair`, `Underpair`, `Two Pair (Top Two / Board-Paired Two Pair)`.
   - **Accurate Draw & Combo-Draw Evaluation**:
     - Require `>= 1` hole card contributing to any flush draw or straight draw (fixes 4-to-flush/straight board hallucinations).
     - Evaluate draws **in addition to** made hands (`Pair + Flush Draw`, `Pair + OESD`, `FD + OESD` combo draws).
     - Account for **nut vs. non-nut flush draws**, **overcards on dry flops**, and **backdoor draws** on cheap multi-way flops.
     - Zero out all draw strength on the river.
2. **Preflop AI Refinements (`src/poker/ai.ts`)**:
   - Fix `activePlayersCount` bug: distinguish `playersEnteredPot` (limpers/raisers) from `playersYetToAct`.
   - Give multi-way drawing hands (small pairs, suited aces, suited connectors) a realistic multi-way boost when limpers are already in the pot instead of uniformly penalizing them.
3. **Human-Like Post-Flop Tactics & Mixed Frequencies (`src/poker/ai.ts`)**:
   - **Soft probabilistic cutoffs**: Replace crisp `if (strength >= cutoff)` walls with sigmoid/blended action probabilities near boundaries so opponents aren't mechanically readable.
   - **Initiative & Position (IP vs. OOP)**:
     - Track `isPreflopAggressor` and `isInPosition` relative to remaining active players.
     - PFAs continuation-bet favorable/dry flops at archetype-appropriate frequencies (`TAG`/`LAG` high, `STANDARD` moderate, `NIT`/`LP` honest).
     - OOP non-aggressors default to checking to the PFA, mixing in check-raises with strong hands/combo draws instead of always donk-betting.
     - IP players mix in **free-card flop raises** with strong draws, **thin value bets** when checked to, **pot-control check-backs** with medium showdown hands, and **river stabs** when action checks through.
   - **Limit Big-Bet Street Dynamics (`$4` Flop → `$8` Turn)**:
     - Occasional **slowplay on dry flops** with sets/two-pair/monsters to raise/check-raise the `$8` turn.
     - Realistic **flop-peel → turn-fold** behavior for loose/standard players facing big pot odds on the flop and bricking the `$8` turn.
   - **Equity-driven semi-bluffs**: Tie bluffing to draws, overcards, and scare cards rather than flat random air-bluff rolls (keeping pure air bluffs rare, mostly `LAG` or checked-down spots).
4. **Intra-Hand Narrative Memory**:
   - Detect and react to concrete lines: check-raises, donk bets, capped streets, and **passive-player wake-ups** (when an `LP` or `NIT` raises the turn/river, aware players heavily downgrade 1-pair hands; when a `LAG` barrels, aware players call down lighter).
   - Scale hand value properly between heads-up and 4–6 way family pots.
5. **Internal Cross-Hand Session Memory**:
   - After a warm-up sample (~10–15 hands observed on an opponent), blend observed `VPIP`, `PFR`, `AF`, `Fold-to-Bet%`, and recent showdowns into decisions weighted by `profile.historyAwareness * historyAwarenessScale`:
     - `TAG`: Actively exploits — bluff-catches loose-aggressive Heroes, folds marginal hands vs. nitty Heroes, value-bets Calling Stations thinner without bluffing them.
     - `STANDARD` / `NIT`: Moderate/conservative table-image adjustments to extreme player tendencies.
     - `LP` (Calling Station): Minimal adaptation — stays sticky and passive.
     - `LAG`: Continues pressuring passive/high-fold opponents.
6. **Simulation Verification (`scripts/verify.ts`)**:
   - Run multi-thousand-hand full-street simulations checking: avg players per flop (~3–5), realistic per-archetype VPIP / PFR / AF / WTSD separation, Calling Station stickiness, and regression tests for board pairs & board-only draws.

---

### Phase 3 — Dynamic Preflop Model, Preflop Range Estimator & Equity Engine
**Goal**: Build all mathematical models powering the training sidebar and hover range checks (pure TypeScript modules, independently testable).

1. **Dynamic Preflop Model (`src/poker/preflopModel.ts`)**:
   - Canonical 169-hand dataset (`AA` through `32o`) with exact combo weights (`6 / 4 / 12`) and 3 attributes:
     - `shortHandedScore` (high-card / pair / steal strength)
     - `multiWayScore` (multi-way Limit equity, suitedness, connectedness, set-mining)
     - `dominationRisk` (reverse implied odds vs. tight raising ranges)
   - `evaluatePreflopSpot(params)` given `(heroCards, positionBucket, numLimpers, numRaises, raiserPosition, potSize, toCall, alreadyInvested, heroTargets)`:
     - Dynamically blends the 3 attributes for the exact live context and ranks all 169 hands (`<1ms`).
     - Computes Hero's **Base Unopened Percentile** vs. **Context-Adjusted VPIP Percentile** for this exact spot.
     - Adjusts effective target VPIP/PFR cutoff for facing-raise / 3-bet / pot-odds situations (e.g., tightening cold-calls vs. EP raises, loosening BB defense with huge multi-way pot odds).
     - Returns: verdict (`In Range` / `Borderline` / `Too Loose`), recommended action band (`Raise` / `Call/Limp` / `Fold`), explanation tags (e.g., *"Multi-way drawing boost (+3 limpers)"*, *"Domination risk vs. EP raise"*), and the full 169-hand dynamic grid classification for inspection.
   - `localStorage` persistence for Hero's 4 position-bucket VPIP/PFR targets (`Early`, `Mid`, `Late`, `Blinds`) with sensible 4/8 Limit defaults.
2. **Model-Consistent Opponent Preflop Range Estimator (`src/poker/rangeEstimator.ts`)**:
   - Based strictly on **preflop actions** in the current hand + the opponent's underlying `AIProfile`.
   - Replays each preflop decision point the opponent faced (seat, position, limpers/raises at that moment, pot size, toCall) across all 169 canonical hands using the AI's preflop probability model, multiplying likelihoods across multiple preflop actions (e.g., limp → call raise, or open-raise → call 3-bet) to yield a normalized probability distribution over the 169 hands.
   - Generates:
     - `rangeGrid`: 13×13 weights (`0..1`) for heatmap rendering
     - `percentOfHands` & `estimatedCombos` (respecting Hero/board dead cards)
     - `shorthandSummary`: readable range string (e.g., `22-99, A9s-A2s, KTs-K6s, Q9s+, J9s+, T8s+, ATo, KJo, QJo...`)
     - `preflopLine`: e.g., `"Limped MP1 → Called Raise"`
   - Cached per opponent as preflop progresses so hover and postflop equity computations are instant.
3. **Range-Weighted Post-Flop Equity & Outs (`src/poker/equity.ts`)**:
   - `calculateRangeWeightedEquity(heroCards, communityCards, activeOpponentRanges, trials = 1500)`:
     - Samples non-colliding hole cards for each active opponent weighted by their preflop range (falling back gracefully if an opponent took a rare outlier line), deals remaining community cards, evaluates with `evaluate7CardFast`, and returns Hero's win/tie equity %.
     - Runs in `<10ms` on the main thread (or via memoized hook per decision state).
   - `calculatePotOddsAndOuts(heroCards, communityCards, pot, toCall, street)`:
     - Exact pot odds ratio, pot in `SB` (flop) or `BB` (turn/river), required equity %, EV edge (`estEquity - requiredEquity`).
     - Clean vs. dirty/board-pairing outs breakdown + next-card and by-river hit probabilities.

---

### Phase 4 — Training Sidebar UI, Range Hover Popover & Polish
**Goal**: Wire the math engines into a fast, clean, non-intrusive live-table training interface.

1. **Right Sidebar Toggle (`src/components/TrainingSidebar.tsx`)**:
   - Clean tab toggle at the top of the right sidebar: **`Live Stats`** | **`Hand History`** (retaining the existing `Hide/Show` collapse button in the header).
   - Designed cleanly so additional training tabs/widgets can be plugged in later.
2. **`Live Stats` Panel (`src/components/LiveStatsPanel.tsx`)**:
   - **Hide / Reveal ("Test Instinct") toggle** at top of the panel so Hero can decide first and reveal the math on demand (or leave it always visible during fast reps).
   - **Preflop Mode**:
     - Spot header: Position badge + live situation (e.g., `CO · 3 Limpers` or `MP1 · Facing UTG Raise`).
     - Primary comparison: Hand's **Context-Adjusted VPIP %** vs. Hero's bucket target + verdict pill + brief reason tags (multi-way boost, domination risk, pot odds).
     - Live session VPIP impact preview (*"Your CO VPIP: 26% → 29% if played / 24% if folded"*).
     - Collapsible **Dynamic 13×13 Grid** showing the current spot's range with Hero's hand highlighted.
     - Collapsible **Position Target Sliders** (`Early`, `Mid`, `Late`, `Blinds` VPIP & PFR) saved to `localStorage`.
   - **Post-Flop Mode**:
     - **Chance to Win (Range-Weighted Equity %)** headline metric + active opponent count.
     - **Pot Odds & Call Math**: Pot (`$` & `SB/BB`), To Call, Pot Odds ratio, Required Equity %, and edge badge (`+EV Call` / `Marginal` / `-EV Call`).
     - **Board Texture & Made Hand/Draw Badges** (from `handAnalysis.ts`).
     - **Outs Breakdown** (flop & turn): Clean vs. dirty outs and hit %.
3. **Opponent Hover Range Popover (`src/components/OpponentRangePopover.tsx`)**:
   - Hovering over any AI seat that has acted preflop shows a crisp popover anchored near the seat:
     - Opponent name, seat position, and **preflop action line** this hand.
     - Estimated `% of hands` & combo count.
     - **Mini 13×13 color-coded range heatmap** + concise range shorthand text.
     - Does **not** display archetype name (`LP`, `TAG`, etc.) unless `Debug Mode` is enabled.
4. **Updated `StatsPanel.tsx`**:
   - Displays Hero's true session metrics: Net Balance, Win Rate, Total Rake, **Hero VPIP% / PFR%**, Hero Flop Seen %, and a compact 4-bucket positional VPIP bar (`EP / MP / LP / Blinds`).
   - AI opponent archetype breakdown hidden unless `Debug Mode` is enabled.

---

## 5. Verification Strategy Across Future Sessions

- **Unit & Simulation Script (`scripts/verify.ts`)**:
  - Fast evaluator equivalence check vs. brute-force 21-combo evaluator (10,000+ random 7-card hands).
  - Hand-analysis regression assertions (board pairs, sets vs. trips, board-only flush/straight draws, pair+draw combos, river draw zeroing).
  - Preflop dynamic model sanity checks (`QTo` CO unopened vs. facing UTG raise; `76s`/`44` unopened vs. 3 limpers).
  - Multi-street AI simulation verifying realistic 4/8 table dynamics (3–5 players/flop, Calling Station stickiness, TAG adaptation, zero crashes/infinite loops).
- **Build & Lint**: `npm run build` (`tsc -b && vite build`) and `npm run lint` clean at the end of every phase.
- **Interactive UI Verification**: Run the app via Vite dev server, play through preflop/postflop hands, verify hover range popovers, sidebar `Live Stats` / `Hand History` toggle, `Hide/Reveal` peek flow, and `Fast-Forward Hand` after folding.

---

## 6. Future Ideas / Explicitly Out of Scope (v1)

Captured for later consideration — **do not implement during Phases 1–4**, though Phase 1's structured `ActionEvent[]` hand logs will naturally keep these easy to bolt on later:

- **AI Post-Hand Breakdown Button**: One-click LLM/AI coaching review of a completed hand based on its structured action history, positions, ranges, and Hero's lines (fits cleanly into the `TrainingSidebar` later).
- **Hand History Export (Solver / External Tools)**: Exporting hands in standard hand-history formats for external review or solver import (especially relevant if ever expanding toward No-Limit or external study tools).

