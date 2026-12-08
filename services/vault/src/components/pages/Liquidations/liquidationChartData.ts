import type {
  LiquidationBand,
  LiquidationBandTone,
  PriceAxisTick,
  SafeZone,
} from "@babylonlabs-io/core-ui";

import type {
  CalculatorResult,
  LiquidationGroup,
} from "@/applications/aave/positionNotifications/types";
import { COPY } from "@/copy";
import {
  formatBtcAmount,
  formatBtcValue,
  formatPriceUsd,
  formatUsd,
  getBtcSymbol,
} from "@/utils/formatting";

/**
 * Projects the liquidation cascade (`CalculatorResult.groups`) into the shapes
 * the core-ui charts + event cards consume. core-ui is a dumb renderer, so ALL
 * derivation and formatting happens here.
 *
 * Three values are derived (no new financial model — see issue #2043):
 *  - post-liquidation Health factor: remaining collateral × price × CF ÷ debt.
 *    Uses the collateral factor, matching `calculate.ts`, NOT the SDK's
 *    liquidation-threshold HF.
 *  - fairness payment in wBTC: USD payment divided by the estimate's BTC price
 *    — that event's estimate price, not the simulated price, since the
 *    fairness payment is a property of that liquidation, not of wherever the
 *    simulator currently sits.
 */

const TONES: LiquidationBandTone[] = ["1", "2", "3"];

/** A BTC amount pre-formatted as separate parts so the card can style the
 *  number and the unit differently without re-parsing a formatted string. */
export interface AmountParts {
  amount: string;
  unit: string;
}

export interface LiquidationEventCard {
  key: string;
  title: string;
  /** Matches the band's colour lane — drives the card's top rule. */
  tone: LiquidationBandTone;
  /** The price has fallen to or through this event's trigger. */
  triggered: boolean;
  /** The simulated price has fallen through this event's trigger while the
   *  live price has not. Implies `triggered`. */
  liquidatedInSimulation: boolean;
  collateralLabel: string;
  liqPriceLabel: string;
  distanceLabel: string;
  /** Sign of the distance, so a consumer can tint it without re-parsing
   *  `distanceLabel`. The overview cards tint negative distances. */
  distanceNegative: boolean;
  seizedVaults: ({ name: string } & AmountParts)[];
  targetSeizure: AmountParts;
  overSeizure: AmountParts;
  collateralLiquidatedLabel: string;
  /** The price the estimates use, when it is not the trigger: the price at
   *  the expected health factor for a partial event, or the live price below
   *  the trigger. Null when they use the trigger itself, which the card shows. */
  executionPriceLabel: string | null;
  debtRepaidLabel: string;
  liquidatorProfitLabel: string;
  /** Show a positive fairness payment in wBTC. Otherwise show fairness debt repaid. */
  fairness: { label: string; value: string; tooltip: string };
  btcRemainingLabel: string;
  debtRemainingLabel: string;
  hfAfterLabel: string;
}

export interface LiquidationChartData {
  bands: LiquidationBand[];
  priceAxis: PriceAxisTick[];
  cards: LiquidationEventCard[];
  summary: LiquidationSimulationSummary;
}

export interface LiquidationChartOptions {
  /** Simulated (or live) BTC price driving which bands read as liquidated. */
  btcPrice: number;
  /** Collateral factor (0–1) from on-chain params, for post-liq HF. */
  collateralFactor: number;
  /**
   * The live BTC price anchoring the top of the axis. Defaults to `btcPrice`.
   * Keeping the axis anchored here (never to the simulated price) is what lets
   * the price line move smoothly through the fixed segments while dragging,
   * instead of re-flowing the axis on every step.
   */
  livePrice?: number;
  /** Vaults in the position, for the header counts. See the summary below. */
  vaultsTotal: number;
}

/** Header figures for the analysis section at a (simulated) price. */
export interface LiquidationSimulationSummary {
  vaultsLiquidated: number;
  vaultsTotal: number;
  /** True cumulative share of collateral seized, whole percent. */
  seizedPct: number;
  /** Collateral left after the seized groups, pre-formatted. */
  collateralRemainingLabel: string;
}

/**
 * The whole position's collateral, which the groups alone do not describe:
 * `calculate()` stops emitting groups the moment the remaining debt clears, so
 * any vault it never had to consume has no group at all. What it does leave is
 * the last group's `btcRemainingAfter` — the collateral still standing once the
 * cascade is exhausted — so the true total is the seized run plus that tail.
 * Every seized percentage, the header's and each band's, is a share of this.
 */
function positionCollateralBtc(result: CalculatorResult): number {
  const groups = result.groups;
  const inGroups = groups.reduce((sum, g) => sum + g.combinedBtc, 0);
  return inGroups + (groups[groups.length - 1]?.btcRemainingAfter ?? 0);
}

/** Whole-percent share of the position seized. One rounding for the header and
 *  the band popovers, so the two can never print different figures for the
 *  same seizure. */
function seizedPercent(seizedBtc: number, positionBtc: number): number {
  return positionBtc > 0 ? Math.round((seizedBtc / positionBtc) * 100) : 0;
}

/**
 * What the cascade looks like at `btcPrice`: a group is seized once the price
 * is at or below its trigger — the same rule that flips a band's `state`.
 *
 * Normalised against the whole position, never against the emitted groups —
 * otherwise a position whose cascade ends early reads "100% seized / 0 BTC"
 * while the position card directly above still shows the surviving collateral.
 */
export function buildSimulationSummary(
  result: CalculatorResult,
  btcPrice: number,
  /** Vaults in the position. Not derivable: an unconsumed vault has no group. */
  vaultsTotal: number,
): LiquidationSimulationSummary {
  const totalBtc = positionCollateralBtc(result);
  const seized = result.groups.filter((g) => btcPrice <= g.liquidationPrice);
  const seizedBtc = seized.reduce((sum, g) => sum + g.combinedBtc, 0);
  return {
    vaultsLiquidated: seized.reduce((sum, g) => sum + g.vaults.length, 0),
    vaultsTotal,
    seizedPct: seizedPercent(seizedBtc, totalBtc),
    collateralRemainingLabel: formatBtcAmount(
      Math.max(0, totalBtc - seizedBtc),
    ),
  };
}

/**
 * Headroom below the last trigger for the axis floor, so the final event reads
 * as a band rather than a hairline. The axis deliberately stops above $0.
 */
const AXIS_FLOOR_MARGIN = 0.05;

/** Just under the lowest of `prices`, or 0 with none. */
function floorUnder(prices: number[]): number {
  if (prices.length === 0) return 0;
  return Math.min(...prices) * (1 - AXIS_FLOOR_MARGIN);
}

/**
 * Bottom of the price axis: just under the last trigger, or 0 with no events.
 * It also clears the price a gapped event executes at, which sits below that
 * event's trigger, so the price line and the candles of the fall stay on the
 * plot.
 */
export function axisFloorPrice(result: CalculatorResult): number {
  return floorUnder(
    result.groups.flatMap((g) => [g.liquidationPrice, g.executionPrice]),
  );
}

/**
 * The simulator's lower bound: just under the last trigger, below which no event
 * is left to reach. A live price at or under it leaves nothing to simulate, and
 * the toolbar disables itself.
 */
export function simulatorFloorPrice(result: CalculatorResult): number {
  return floorUnder(result.groups.map((g) => g.liquidationPrice));
}

/**
 * Simulator slider granularity. $100 keeps the whole cascade reachable without
 * the thumb snapping past a trigger price.
 */
export const SIMULATOR_PRICE_STEP_USD = 100;

/**
 * The lowest price the simulator offers. A native range input only lands on
 * `min + n*step`, and the floor isn't step-aligned with the live price, so this
 * realigns down to the nearest step below it. That guarantees the live price
 * itself sits on the grid and is reachable by dragging fully right.
 *
 * The inner `Math.max(0, …)` guards an already-liquidatable position, where the
 * live price sits BELOW the simulator floor: the span would go negative and put
 * the min above the live price, and a range input with `min > max` silently
 * clamps `max` to `min`, pinning the thumb and making every typed price a no-op.
 * The outer one keeps the min off negative prices: rounding the span UP to a
 * whole step overshoots by up to one step, which lands below zero whenever the
 * lowest trigger is under ~$105 (ordinary on a well over-collateralised
 * position). A range input accepts a negative `min` happily, so a full-left drag
 * would otherwise feed a negative price into the cascade and paint `$-23.00` on
 * the axis.
 */
export function simulatorMinPrice(
  livePrice: number,
  floorPrice: number,
): number {
  return Math.max(
    0,
    livePrice -
      Math.ceil(
        Math.max(0, livePrice - floorPrice) / SIMULATOR_PRICE_STEP_USD,
      ) *
        SIMULATOR_PRICE_STEP_USD,
  );
}

/**
 * Round-number ticks the Timeline's price axis aims for above the first
 * trigger. Four keeps the safe zone legible without crowding the price pills.
 */
const TIMELINE_AXIS_TICK_TARGET = 4;

/** Guards the tick loop against a degenerate step; never reached in practice. */
const TIMELINE_AXIS_MAX_TICKS = 24;

/** Span of a degenerate two-tick axis, USD. Nothing is plotted between them;
 *  they only have to differ so the price scale stays strictly descending. */
const DEGENERATE_AXIS_SPAN_USD = 1;

/**
 * A round step covering `span` in roughly `target` intervals — the 1/2/2.5/5/10
 * ladder, so the ticks land on prices a depositor reads at a glance.
 */
function niceStep(span: number, target: number): number {
  const rough = span / target;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const normalized = rough / magnitude;
  const step =
    normalized >= 5 ? 10 : normalized >= 2.5 ? 5 : normalized >= 2 ? 2.5 : 1;
  return step * magnitude;
}

/**
 * The Timeline's price axis: round ticks down the safe zone, then the axis
 * floor.
 *
 * Deliberately different from the Seizure Map's segmented axis, which labels
 * every trigger. On the Timeline each trigger already carries its own dashed
 * level line and price pill, and the scale compresses the trigger-to-trigger
 * regions — round ticks placed inside them would bunch against those pills.
 *
 * `topPrice` anchors the top of the domain, so it must cover both the current
 * price and the highest candle: anything above `priceAxis[0]` is clipped.
 *
 * The floor tick carries no label: it only anchors the scale's lower domain
 * bound, and the design shows no price at the very bottom of the axis (the
 * lowest trigger already has its own pill).
 *
 * `formatLabel` renders the tick labels; full dollar amounts by default.
 *
 * `projected` is a cascade charted against this axis without driving its
 * step or top — the borrow preview's would-be position. The floor drops to
 * clear its lowest trigger, and no labelled tick lands on or below its first
 * trigger, where its event rows sit.
 */
export function buildTimelinePriceAxis(
  result: CalculatorResult,
  topPrice: number,
  {
    formatLabel = formatPriceUsd,
    projected,
  }: {
    formatLabel?: (price: number) => string;
    projected?: CalculatorResult;
  } = {},
): PriceAxisTick[] {
  const liveFloor = axisFloorPrice(result);
  const floorPrice = projected
    ? Math.min(liveFloor, axisFloorPrice(projected))
    : liveFloor;
  const firstTrigger = result.groups[0]?.liquidationPrice ?? liveFloor;
  const toTick = (value: number): PriceAxisTick => ({
    value,
    label: formatLabel(value),
  });
  const toFloorTick = (value: number): PriceAxisTick => ({ value, label: "" });
  // A trigger the price has already fallen through sits above the live price.
  // With no candle above it, it would fall off the axis and take its level line
  // and price pill with it.
  const axisTop = Math.max(topPrice, firstTrigger);

  if (!Number.isFinite(axisTop) || axisTop <= floorPrice) {
    // Degenerate input — a broken price feed, or no event and no price above
    // zero. The two ticks still have to be strictly descending: `Math.max`
    // propagates NaN, and a NaN or duplicated tick trips the chart's axis
    // assertion, taking the whole card down with it.
    const top =
      firstTrigger > floorPrice
        ? firstTrigger
        : floorPrice + DEGENERATE_AXIS_SPAN_USD;
    return [toTick(top), toFloorTick(floorPrice)];
  }

  // Below the first trigger the scale is compressed per event, so the ticks
  // stop there and the (unlabelled) floor tick closes the axis. A trigger at the
  // axis top leaves no span above it to size the step from, so the step reads the
  // span down to the floor.
  const span = axisTop - (axisTop > firstTrigger ? firstTrigger : liveFloor);
  const step = niceStep(span, TIMELINE_AXIS_TICK_TARGET);
  const tickCutoff = Math.max(
    firstTrigger,
    projected?.groups[0]?.liquidationPrice ?? firstTrigger,
  );
  const ticks: PriceAxisTick[] = [];
  const top = Math.ceil(axisTop / step) * step;
  for (let i = 0; i < TIMELINE_AXIS_MAX_TICKS; i++) {
    const value = top - i * step;
    if (value <= tickCutoff) break;
    ticks.push(toTick(value));
  }
  // The top tick bounds the domain, so a trigger landing on it, or a projection
  // triggering above it, keeps that one tick rather than collapsing the axis onto
  // the floor.
  return [
    ...(ticks.length > 0 ? ticks : [toTick(top)]),
    toFloorTick(floorPrice),
  ];
}

/**
 * The bordered callout above the first liquidation trigger: how far the price
 * can fall before anything is seized.
 */
export function buildTimelineSafeZone(
  result: CalculatorResult,
  btcPrice: number,
): SafeZone {
  const firstTrigger = result.groups[0]?.liquidationPrice ?? 0;
  const dropPct =
    btcPrice > firstTrigger ? ((btcPrice - firstTrigger) / btcPrice) * 100 : 0;
  return {
    title: COPY.liquidations.safeZone.title,
    lines: [
      COPY.liquidations.safeZone.noEventsAbove(formatPriceUsd(firstTrigger)),
      COPY.liquidations.safeZone.dropToFirstEvent(dropPct.toFixed(1)),
    ],
  };
}

/**
 * Time-axis label for a candle: month + day, so a year-long window always
 * says where it is. Matches the design's date axis (e.g. "Sep 12").
 */
export function formatCandleDate(timeMs: number): string {
  return new Date(timeMs).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Time-axis label for a weekly candle: the month only. The Overview card's
 * one-year axis reads Sep / Nov / Jan / Mar in the design.
 */
export function formatCandleMonthName(timeMs: number): string {
  return new Date(timeMs).toLocaleDateString("en-US", {
    month: "short",
    timeZone: "UTC",
  });
}

/**
 * Time-axis label for a weekly candle: the month, and the year at the start of
 * one. Matches the borrow preview's locked one-year window, whose axis reads
 * Aug / Oct / 2025 / Feb — `formatCandleDate`'s day numbers say nothing at that
 * span.
 */
export function formatCandleMonth(timeMs: number): string {
  const date = new Date(timeMs);
  return date.getUTCMonth() === 0
    ? String(date.getUTCFullYear())
    : formatCandleMonthName(timeMs);
}

/** The hovered candle's own date. Spelled out, because the axis label under it
 *  lacks only the year. */
export function formatCandleTimestamp(timeMs: number): string {
  return new Date(timeMs).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Bands with the seized amount folded into the label, e.g.
 * "Liquidation event 1 (0.6 BTC)". The dashboard page names the amount inline; the
 * overview preview keeps the bare event title. `amountLabel` is dropped so a
 * band tall enough for its own amount line does not print it twice.
 */
export function withAmountInBandLabel(
  bands: LiquidationBand[],
): LiquidationBand[] {
  return bands.map((band) => ({
    ...band,
    label: band.amountLabel
      ? `${band.label} (${band.amountLabel})`
      : band.label,
    amountLabel: undefined,
  }));
}

/** Decimals a preview band prints its per-BTCVault amounts to. Enough to keep
 *  a small vault from reading as "0", short enough for a one-line band. */
const PREVIEW_VAULT_DECIMALS = 4;

/**
 * Bands labelled the way the borrow flow's liquidation preview names them: the
 * full event title and the BTCVaults the event seizes, e.g.
 * "Liquidation event 1 | 0.1 + 0.3 BTCVaults". The bands there span the whole
 * plot width, so the vault sizes fit inline; `sublabel` and `amountLabel` are
 * dropped so each event stays one line.
 */
export function withVaultAmountsInBandLabel(
  bands: LiquidationBand[],
  groups: LiquidationGroup[],
): LiquidationBand[] {
  return bands.map((band, index) => ({
    ...band,
    label: COPY.liquidations.preview.bandLabel(
      index + 1,
      (groups[index]?.vaults ?? [])
        .map((vault) => formatBtcValue(vault.btc, PREVIEW_VAULT_DECIMALS))
        .join(" + "),
    ),
    sublabel: undefined,
    amountLabel: undefined,
  }));
}

/**
 * Exponent applied to a collateral share before it becomes a band width. 1 is
 * true proportions, which renders a 1% event as an unreadable sliver; 0 is all
 * bands equal, which hides that some events seize far more. The square root
 * keeps both the ordering and a visible size difference.
 */
const SHARE_WIDTH_EXPONENT = 0.5;

/**
 * Band widths from collateral shares, compressed by {@link SHARE_WIDTH_EXPONENT}
 * and renormalised to fill the axis. Returns cumulative edges, `[0, …, 1]`.
 */
export function compressedShareBoundaries(shares: number[]): number[] {
  const weights = shares.map((share) =>
    Math.pow(Math.max(0, share), SHARE_WIDTH_EXPONENT),
  );
  const total = weights.reduce((sum, w) => sum + w, 0);
  const boundaries = [0];
  let cumulative = 0;
  for (const weight of weights) {
    cumulative += total > 0 ? weight / total : 0;
    boundaries.push(cumulative);
  }
  // Guard against float drift leaving the last edge just shy of the axis end.
  boundaries[boundaries.length - 1] = 1;
  return boundaries;
}

const toneFor = (index: number): LiquidationBandTone =>
  TONES[index % TONES.length];

// Explicit `+`: a trigger ABOVE the current price is one the cascade has
// already passed, and without a sign "18.1%" is indistinguishable from the
// "-18.1%" of an event still that far away.
function formatSignedPct(pct: number): string {
  return `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

/** Splits a BTC amount into the parts a card styles separately, rather than
 *  handing it a pre-formatted string to re-split. */
function toAmountParts(btc: number, sign: "" | "+" = ""): AmountParts {
  return { amount: `${sign}${formatBtcValue(btc)}`, unit: getBtcSymbol() };
}

function hfAfter(group: LiquidationGroup, cf: number, price: number): string {
  if (group.debtRemainingAfter <= 0) return "∞";
  return (
    (group.btcRemainingAfter * price * cf) /
    group.debtRemainingAfter
  ).toFixed(3);
}

// `position` is the group's array index: `calculate()` emits 1-based
// `group.index`, so array position is the only safe identity for titles
// and keys. Use the same BTC price for all the estimates on the card.
function toCard(
  group: LiquidationGroup,
  position: number,
  cf: number,
  btcPrice: number,
  livePrice: number,
): LiquidationEventCard {
  const price = group.valuationPrice ?? group.executionPrice;
  const fairness =
    group.fairnessPaymentUsd > 0
      ? {
          label: COPY.liquidations.events.fairnessPaymentWbtc,
          value: `${formatUsd(group.fairnessPaymentUsd)} (${formatBtcAmount(group.fairnessPaymentUsd / price)})`,
          tooltip: COPY.liquidations.events.fairnessPaymentTooltip,
        }
      : {
          label: COPY.liquidations.events.fairnessDebtRepaid,
          value: formatUsd(group.fairnessDebtRepay),
          tooltip: COPY.liquidations.events.fairnessDebtRepaidTooltip,
        };

  return {
    key: String(position),
    title: COPY.liquidations.eventTitle(position + 1),
    // Same rule as a band's `state`, so a card and its band can never
    // disagree about whether the event has fired.
    triggered: btcPrice <= group.liquidationPrice,
    liquidatedInSimulation:
      btcPrice <= group.liquidationPrice && livePrice > group.liquidationPrice,
    tone: toneFor(position),
    collateralLabel: formatBtcAmount(group.combinedBtc),
    liqPriceLabel: formatPriceUsd(group.liquidationPrice),
    distanceLabel: formatSignedPct(group.distancePct),
    distanceNegative: group.distancePct < 0,
    seizedVaults: group.vaults.map((v) => ({
      name: v.name,
      ...toAmountParts(v.btc),
    })),
    targetSeizure: toAmountParts(group.targetSeizureBtc),
    overSeizure: toAmountParts(group.overSeizureBtc, "+"),
    collateralLiquidatedLabel: formatBtcAmount(group.combinedBtc),
    executionPriceLabel:
      price === group.liquidationPrice ? null : formatPriceUsd(price),
    debtRepaidLabel: formatUsd(group.debtRepaid),
    liquidatorProfitLabel: formatUsd(group.liquidatorProfitUsd),
    fairness,
    btcRemainingLabel: formatBtcAmount(group.btcRemainingAfter),
    debtRemainingLabel: formatUsd(group.debtRemainingAfter),
    hfAfterLabel: hfAfter(group, cf, price),
  };
}

export function buildLiquidationChartData(
  result: CalculatorResult,
  {
    btcPrice,
    collateralFactor,
    livePrice,
    vaultsTotal,
  }: LiquidationChartOptions,
): LiquidationChartData {
  const groups = result.groups;
  const positionBtc = positionCollateralBtc(result);
  const floorPrice = axisFloorPrice(result);
  // Shares of the whole position. The widths renormalise, so the bands still
  // fill the axis when collateral outlives the cascade; that tail is not drawn.
  const shares = groups.map((g) =>
    positionBtc > 0 ? g.combinedBtc / positionBtc : 0,
  );
  const widthBoundaries = compressedShareBoundaries(shares);

  let cumulativeBtc = 0;
  const bands: LiquidationBand[] = groups.map((group, i) => {
    const shareStart = widthBoundaries[i];
    cumulativeBtc += group.combinedBtc;
    const shareEnd = widthBoundaries[i + 1];
    // Band spans from where this event triggers down to the next event's
    // trigger; the last band bottoms out at the axis floor.
    const priceBottom =
      i < groups.length - 1 ? groups[i + 1].liquidationPrice : floorPrice;
    const tone = toneFor(i);

    return {
      key: String(i),
      label: COPY.liquidations.eventTitle(i + 1),
      accessibleDetail: COPY.liquidations.containVaults(
        group.vaults.map((v) => v.name.toLowerCase()).join(", "),
      ),
      amountLabel: formatBtcAmount(group.combinedBtc),
      priceTop: group.liquidationPrice,
      priceBottom,
      shareStart,
      shareEnd,
      state: btcPrice <= group.liquidationPrice ? "liquidated" : "live",
      tone,
      popoverMetrics: [
        {
          label: COPY.liquidations.popover.atPrice,
          value: formatPriceUsd(group.liquidationPrice),
          emphasis: true,
        },
        {
          label: COPY.liquidations.popover.distance,
          value: formatSignedPct(group.distancePct),
        },
        {
          label: COPY.liquidations.popover.vaults,
          value: group.vaults.map((v) => v.name).join(", "),
        },
        {
          label: COPY.liquidations.popover.seizes,
          value: formatBtcAmount(group.combinedBtc),
        },
      ],
      cumulativeLabel: COPY.liquidations.cumulativeSeized(
        seizedPercent(cumulativeBtc, positionBtc),
      ),
    };
  });

  // Segmented axis: the LIVE price, each trigger price, and the floor, sorted
  // descending and deduped. The simulated price is deliberately NOT a tick —
  // the chart interpolates it within its segment, so the line moves
  // progressively while dragging and never mints an empty segment below the
  // floor. Sorting keeps the axis ordered when the live price sits below a
  // trigger; dedup avoids duplicate tick values (React keys) when prices
  // coincide.
  const axisAnchor = livePrice ?? btcPrice;
  // A price-feed miss (NaN/Infinity) must degrade the axis, not crash the
  // chart's strictly-descending assertion downstream.
  const axisValues = Array.from(
    new Set(
      [axisAnchor, ...groups.map((g) => g.liquidationPrice), floorPrice].filter(
        (value) => Number.isFinite(value),
      ),
    ),
  ).sort((a, b) => b - a);
  const priceAxis: PriceAxisTick[] = axisValues.map((value) => ({
    value,
    label: formatPriceUsd(value),
  }));

  // Header figures, bundled here so they can never be paired with a different
  // price than the bands. Deliberately the SAME `buildSimulationSummary` the
  // overview card uses: two definitions of "seized" would print two different
  // percentages for one position. `combinedBtc` IS the seized amount
  // (`calculate.ts` sets it from the prefix sum of the seized vaults), so
  // summing `targetSeizureBtc + overSeizureBtc` instead would overstate the
  // share whenever the seizure loop exits on its tolerance slack — enough to
  // print ">100% seized" beside a band that reads 100%.
  const summary = buildSimulationSummary(result, btcPrice, vaultsTotal);

  return {
    bands,
    priceAxis,
    cards: groups.map((g, i) =>
      toCard(g, i, collateralFactor, btcPrice, axisAnchor),
    ),
    summary,
  };
}
