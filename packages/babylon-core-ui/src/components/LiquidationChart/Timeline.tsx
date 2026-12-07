import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { twJoin } from "tailwind-merge";
import { localPoint } from "@visx/event";
import { GridColumns } from "@visx/grid";
import { Group } from "@visx/group";
import { scaleLinear } from "@visx/scale";
import { AreaClosed, Bar, Line, LinePath } from "@visx/shape";
import "./LiquidationChart.css";
import { ChartFrame, type LevelMarker } from "./ChartFrame";
import { useChartLayout } from "../charts/chartLayout";
import { SeizureGutter } from "./SeizureGutter";
import { BAND_POPOVER_GAP_PX, OVERLAY_INSET_PX } from "./chartGeometry";
import {
  createAnchoredPriceScale,
  createLinearPriceScale,
  timelineMinPlotHeight,
  timelineRegionFractions,
  type PriceAnchor,
} from "./priceScale";
import type { Candle, TimelineProps } from "./types";
import type { ChartGridConfig } from "../charts/types";

/** Fraction of plot width reserved on the left for the liquidation bands. */
const BAND_GUTTER_FRAC = 0.22;
/** Candle body width as a fraction of its slot. */
const CANDLE_BODY_RATIO = 0.6;
/** Zoom floor: never show fewer candles than this. */
const MIN_ZOOM_CANDLES = 10;
const ZOOM_IN_FACTOR = 0.8;
const ZOOM_OUT_FACTOR = 1.25;
/** Minimum candle body height as a plot fraction; keeps doji candles visible. */
const CANDLE_BODY_MIN_HEIGHT = 0.004;
/** Minimum candle body height in px (was the CSS `min-height: 1px`). */
const CANDLE_BODY_MIN_HEIGHT_PX = 1;
/** Past this fraction of the candle region, the readout flips to the left. */
const READOUT_FLIP_FRAC = 0.6;
/** Default height for every liquidation-event region, px: room for the event
 * label alone (BandLayer only adds the amount or sublabel to taller rows),
 * matching the design's compact, equal-height event rows. On this default a
 * long cascade compresses the rows to fit the plot, and a row too short for
 * the label goes unnamed. A caller passing `eventRowPx` gets that row at any
 * width instead: the plot grows to fit. */
const DEFAULT_EVENT_ROW_PX = 44;
/** Candle body corner radius, px. */
const CANDLE_BODY_RADIUS_PX = 2;
/** Radius of the dot marking the close line's latest price, px. */
const END_DOT_RADIUS_PX = 4;

const defaultFormatPrice = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const defaultFormatTime = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });

interface SeriesPoint {
  x: number;
  y: number;
}

interface CandleGeom {
  key: number;
  candle: Candle;
  center: number; // px within the candle region
  bodyLeft: number;
  bodyWidth: number;
  wickTop: number;
  wickBottom: number;
  bodyTop: number;
  bodyHeight: number;
  bullish: boolean;
}

/** One x-axis slot. `candle` is null for an interval with no price data. */
interface Slot {
  time: number;
  candle: Candle | null;
}

/**
 * Lays the candles out on the x-axis. Without `intervalMs`, each candle is one
 * slot. With it, slots step by `intervalMs` back from the newest candle and
 * number at least `minSlots`, so a gap or a series shorter than the window
 * stays empty space instead of stretching the candles across it.
 */
function toSlots(candles: Candle[], intervalMs: number | undefined, minSlots: number): Slot[] {
  if (intervalMs === undefined || candles.length === 0) {
    return candles.map((candle) => ({ time: candle.time, candle }));
  }
  const times = candles.map((candle) => candle.time);
  const newest = Math.max(...times);
  const slotsBack = (time: number) => Math.round((newest - time) / intervalMs);
  const count = Math.max(slotsBack(Math.min(...times)) + 1, minSlots);
  const slots: Slot[] = Array.from({ length: count }, (_, i) => ({
    time: newest - (count - 1 - i) * intervalMs,
    candle: null,
  }));
  for (const candle of candles) {
    slots[count - 1 - slotsBack(candle.time)].candle = candle;
  }
  return slots;
}

function layoutCandles(
  slots: Slot[],
  priceToPx: (price: number) => number,
  regionWidth: number,
  plotHeight: number,
): (CandleGeom | null)[] {
  const slot = slots.length ? regionWidth / slots.length : regionWidth;
  const bodyWidth = slot * CANDLE_BODY_RATIO;
  const minBodyHeight = Math.max(CANDLE_BODY_MIN_HEIGHT * plotHeight, CANDLE_BODY_MIN_HEIGHT_PX);
  return slots.map(({ candle: c }, i) => {
    if (!c) return null;
    const center = (i + 0.5) * slot;
    const bodyTop = priceToPx(Math.max(c.open, c.close));
    return {
      key: c.time,
      candle: c,
      center,
      bodyLeft: center - bodyWidth / 2,
      bodyWidth,
      wickTop: priceToPx(c.high),
      wickBottom: priceToPx(c.low),
      bodyTop,
      bodyHeight: Math.max(priceToPx(Math.min(c.open, c.close)) - bodyTop, minBodyHeight),
      bullish: c.close >= c.open,
    };
  });
}

export function Timeline({
  bands,
  candles = [],
  currentPrice,
  currentPriceLabel,
  priceAxis,
  timeAxisLabels,
  safeZone,
  interactions,
  seriesStyle = "candles",
  visibleCandles,
  candleIntervalMs,
  formatPrice = defaultFormatPrice,
  formatTime = defaultFormatTime,
  formatReadoutTime = formatTime,
  variant = "full",
  grid,
  hideBandLabels,
  liquidatedLabel,
  bandPlacement = "gutter",
  eventRowPx,
  aspectRatio,
  priceLineColor,
  className,
}: TimelineProps) {
  const compact = variant === "compact";
  const showCandles = seriesStyle === "candles" || seriesStyle === "candles+line";
  const showCloseLine = seriesStyle !== "candles";
  const showArea = seriesStyle === "area";
  // The time axis exists only when there is something to label: derived ticks
  // from candles, or the caller's static labels.
  const hasXAxis = !compact && (candles.length > 0 || Boolean(timeAxisLabels?.length));
  const priceMax = priceAxis[0]?.value ?? currentPrice;
  const priceMin = priceAxis[priceAxis.length - 1]?.value ?? 0;
  const triggers = useMemo(
    () => bands.map((b) => b.priceTop).filter((price) => price < priceMax && price > priceMin),
    [bands, priceMax, priceMin],
  );
  const rowPx = eventRowPx ?? DEFAULT_EVENT_ROW_PX;
  const { parentRef, layout, collapsed } = useChartLayout({
    axisSide: "right",
    hasTopLegend: false,
    hasXAxis,
    aspectRatio,
    minPlotHeight: eventRowPx === undefined ? undefined : timelineMinPlotHeight(triggers.length, eventRowPx),
  });
  // The gutter only reserves candle space in `"gutter"` placement; in
  // `"plot"` the bands span the whole plot and the candles are drawn over
  // them, so the candle region keeps the full width.
  const gutterWidth = bandPlacement === "gutter" ? BAND_GUTTER_FRAC * layout.plotWidth : 0;
  const bandWidth = bandPlacement === "plot" ? layout.plotWidth : gutterWidth;
  const regionWidth = Math.max(0, layout.plotWidth - gutterWidth);

  // Deliberately non-uniform Y scale: every trigger is an anchor, and each
  // event region (trigger-to-trigger, then last trigger-to-floor) gets a
  // fixed, compact row (`eventRowPx`) regardless of its real price span —
  // matching the design, which draws every "Liq Event N" band the same
  // size — so the safe zone (and its candles) keeps whatever height remains.
  // Without events (or with every trigger off-domain) it falls back to
  // linear.
  const priceScale = useMemo(() => {
    if (!triggers.length) {
      return createLinearPriceScale(priceMax, priceMin, layout.plotHeight);
    }
    const stops = [priceMax, ...triggers, priceMin];
    const fractions = timelineRegionFractions(
      stops.slice(1).map((price, i) => stops[i] - price),
      rowPx / layout.plotHeight,
    );
    let cumulative = 0;
    const anchors: PriceAnchor[] = [
      { price: priceMax, fraction: 0 },
      ...stops.slice(1).map((price, i) => {
        cumulative += fractions[i];
        return { price, fraction: i === fractions.length - 1 ? 1 : cumulative };
      }),
    ];
    return createAnchoredPriceScale(anchors, layout.plotHeight);
  }, [triggers, priceMax, priceMin, layout.plotHeight, rowPx]);

  const slots = useMemo(
    () => toSlots(candles, candleIntervalMs, visibleCandles ?? 0),
    [candles, candleIntervalMs, visibleCandles],
  );

  // Visible window, in slots. `startIndex === null` means "pinned to the most
  // recent candles" — this survives candles arriving asynchronously and is the
  // default-view state that zoom-reset returns to.
  const zoomEnabled = Boolean(interactions?.zoom) && slots.length > MIN_ZOOM_CANDLES;
  const defaultWindow = Math.min(visibleCandles ?? slots.length, slots.length) || slots.length;
  const [windowOverride, setWindowOverride] = useState<number | null>(null);
  const windowSize = Math.max(1, Math.min(windowOverride ?? defaultWindow, slots.length) || 1);
  const maxStart = Math.max(0, slots.length - windowSize);
  const [startIndex, setStartIndex] = useState<number | null>(null);
  const clampedStart = startIndex === null ? maxStart : Math.min(startIndex, maxStart);

  const panEnabled = Boolean(interactions?.pan) && slots.length > windowSize;
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const hitRef = useRef<SVGRectElement | null>(null);
  const drag = useRef<{ x: number; start: number } | null>(null);
  // Mirrors `drag.current` as state so the `grabbing` cursor toggles on the same
  // render as the drag starts/ends (a ref alone schedules no re-render).
  const [dragging, setDragging] = useState(false);

  const windowed = useMemo(
    () => slots.slice(clampedStart, clampedStart + windowSize),
    [slots, clampedStart, windowSize],
  );

  // A pan/zoom re-slices `windowed`, so a held hover index would describe a
  // different candle; drop it until the next pointer move.
  useEffect(() => {
    setHoverIndex(null);
  }, [clampedStart, windowSize]);
  const slotGeom = useMemo(
    () => layoutCandles(windowed, priceScale, regionWidth, layout.plotHeight),
    [windowed, priceScale, regionWidth, layout.plotHeight],
  );
  const candleGeom = useMemo(() => slotGeom.filter((g): g is CandleGeom => g !== null), [slotGeom]);
  const slotWidth = windowed.length ? regionWidth / windowed.length : regionWidth;

  const zoomBy = useCallback(
    (factor: number) => {
      const next = Math.max(MIN_ZOOM_CANDLES, Math.min(Math.round(windowSize * factor), slots.length));
      // Anchor the window's right edge so zooming doesn't jump through time.
      const end = clampedStart + windowSize;
      setWindowOverride(next);
      setStartIndex(end >= slots.length ? null : Math.max(0, end - next));
    },
    [windowSize, slots.length, clampedStart],
  );

  const resetView = useCallback(() => {
    setWindowOverride(null);
    setStartIndex(null);
  }, []);

  // Wheel zoom needs a native non-passive listener (React's root wheel
  // listener is passive, so preventDefault would be ignored). State is read
  // through refs so the listener survives pan/zoom ticks, and the page gets
  // its scroll back once the window bottoms out or covers every slot.
  const wheelState = useRef({ windowSize, slotCount: slots.length, zoomBy });
  wheelState.current = { windowSize, slotCount: slots.length, zoomBy };
  useEffect(() => {
    const el = hitRef.current;
    if (!el || !zoomEnabled) return;
    const onWheel = (e: WheelEvent) => {
      const { windowSize: size, slotCount, zoomBy: zoom } = wheelState.current;
      const zoomOut = e.deltaY > 0;
      const canAct = zoomOut ? size < slotCount : size > MIN_ZOOM_CANDLES;
      if (!canAct) return;
      e.preventDefault();
      zoom(zoomOut ? ZOOM_OUT_FACTOR : ZOOM_IN_FACTOR);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomEnabled, collapsed]);

  // Only mark liquidation levels that fall within the visible price domain;
  // off-scale levels would clamp to the floor and collide with each other.
  const levelMarkers: LevelMarker[] = useMemo(
    () =>
      bands
        .filter((b) => b.priceTop <= priceMax && b.priceTop >= priceMin)
        .map((b) => ({
          key: b.key,
          price: b.priceTop,
          label: formatPrice(b.priceTop),
          tone: b.tone,
        })),
    [bands, formatPrice, priceMax, priceMin],
  );

  const crosshairEnabled = Boolean(interactions?.crosshair) && candles.length > 0;

  // Derive the time axis from the visible slots so it stays coherent while
  // panning/zooming; fall back to the caller's static labels without candles.
  // Each tick sits at its slot's CENTER — (idx + 0.5) / n — so the label
  // names the candle under it rather than the slot boundary beside it.
  const xAxisTicks = useMemo(() => {
    if (compact || !windowed.length) return undefined;
    const tickCount = Math.min(7, windowed.length);
    const ticks = Array.from({ length: tickCount }, (_, i) => {
      // A single candle gets a single tick; the even spread needs ticks >= 2.
      const idx = tickCount < 2 ? 0 : Math.round((i / (tickCount - 1)) * (windowed.length - 1));
      return { fraction: (idx + 0.5) / windowed.length, label: formatTime(windowed[idx].time) };
    });
    // A coarse formatter (month names over weekly candles) repeats a label
    // across neighbouring ticks; keep only the first of each run, except that
    // the newest tick always survives and displaces the one it repeats.
    const kept: typeof ticks = [];
    ticks.forEach((tick, i) => {
      const last = kept.length - 1;
      if (last < 0 || tick.label !== kept[last].label) kept.push(tick);
      else if (i === ticks.length - 1) kept[last] = tick;
    });
    return kept;
  }, [compact, windowed, formatTime]);
  const xAxisLabels = compact || windowed.length ? undefined : timeAxisLabels;

  // The anchored/weighted Y scale makes horizontal gridlines misleading (a
  // tick's pixel gap no longer reflects an even price step), so Timeline
  // defaults to vertical-only unless the caller opts into something else —
  // unlike ChartFrame's generic "both" default, which still suits the
  // Seizure Map's evenly-segmented axis.
  const gridLines = grid?.lines ?? "vertical";
  const resolvedGrid: ChartGridConfig = { ...grid, lines: gridLines };

  // Vertical gridlines share the tick fractions exactly; the static-label
  // fallback spreads evenly (skipping the left edge, which the gutter owns).
  const gridFractions = xAxisTicks
    ? xAxisTicks.map((t) => t.fraction)
    : xAxisLabels && xAxisLabels.length > 1
      ? xAxisLabels.map((_, i) => i / (xAxisLabels.length - 1)).slice(1)
      : undefined;

  // Vertical gridline scale over the candle region, one line per time tick.
  const timeScale = useMemo(
    () => scaleLinear<number>({ domain: [0, 1], range: [gutterWidth, gutterWidth + regionWidth] }),
    [gutterWidth, regionWidth],
  );

  const regionFraction = (event: React.PointerEvent<SVGRectElement>) => {
    const point = localPoint(event);
    if (!point || regionWidth === 0) return 0;
    return Math.min(1, Math.max(0, (point.x - layout.plotLeft - gutterWidth) / regionWidth));
  };

  const onPointerMove = (e: React.PointerEvent<SVGRectElement>) => {
    if (drag.current) {
      const deltaFrac = regionWidth === 0 ? 0 : (e.clientX - drag.current.x) / regionWidth;
      const deltaIndex = Math.round(deltaFrac * windowSize);
      const next = Math.min(maxStart, Math.max(0, drag.current.start - deltaIndex));
      setStartIndex(next === maxStart ? null : next);
      return;
    }
    if (crosshairEnabled) {
      const f = regionFraction(e);
      setHoverIndex(Math.min(windowed.length - 1, Math.max(0, Math.floor(f * windowed.length))));
    }
  };

  const onPointerDown = (e: React.PointerEvent<SVGRectElement>) => {
    if (!panEnabled) return;
    drag.current = { x: e.clientX, start: clampedStart };
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const endDrag = (e: React.PointerEvent<SVGRectElement>) => {
    if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    drag.current = null;
    setDragging(false);
  };

  // An empty slot has no candle to read out, so hovering it shows nothing.
  const hovered = hoverIndex != null ? (slotGeom[hoverIndex] ?? null) : null;
  const interactive = crosshairEnabled || panEnabled || zoomEnabled;

  if (collapsed) return <div ref={parentRef} style={{ width: "100%" }} />;

  const bandLayer =
    bandPlacement === "none" ? null : (
      <SeizureGutter
        bands={bands}
        priceScale={priceScale}
        currentPrice={currentPrice}
        width={bandWidth}
        plotHeight={layout.plotHeight}
        fontAxis={layout.fontAxis}
        fontLabel={layout.fontLabel}
        fontAmount={layout.fontAmount}
        safeZone={safeZone}
        compact={compact}
        hideBandLabels={Boolean(hideBandLabels)}
        liquidatedLabel={liquidatedLabel}
        // A plot-width band ends at the axis column, so its popover clears
        // the tick labels and price pills instead of covering them.
        popoverOffsetPx={bandPlacement === "plot" ? layout.gutter + BAND_POPOVER_GAP_PX : undefined}
      />
    );

  // Interaction surface over the candle region. Rendered only when an
  // interaction is enabled: a transparent rect still hit-tests, so a bare one
  // would swallow the hover of anything painted under it.
  const interactionRect = interactive ? (
    <Bar
      innerRef={hitRef}
      className="bbn-liq-candles__hit bbn-liq-candles__hit--interactive"
      x={gutterWidth}
      y={0}
      width={regionWidth}
      height={layout.plotHeight}
      fill="transparent"
      onPointerMove={onPointerMove}
      onPointerLeave={crosshairEnabled ? () => setHoverIndex(null) : undefined}
      onPointerDown={panEnabled ? onPointerDown : undefined}
      onPointerUp={panEnabled ? endDrag : undefined}
      onPointerCancel={panEnabled ? endDrag : undefined}
      onDoubleClick={zoomEnabled ? resetView : undefined}
      data-dragging={panEnabled ? dragging : undefined}
    />
  ) : null;

  return (
    <ChartFrame
      parentRef={parentRef}
      layout={layout}
      priceAxis={priceAxis}
      priceScale={priceScale}
      currentPrice={currentPrice}
      currentPriceLabel={currentPriceLabel}
      axisSide="right"
      currentPricePill
      levelMarkers={levelMarkers}
      plotInsetLeft={gutterWidth}
      xAxisLabels={xAxisLabels}
      xAxisTicks={xAxisTicks}
      grid={resolvedGrid}
      priceLineColor={priceLineColor}
      className={twJoin(bandPlacement === "plot" && "bbn-liq-timeline--plot", className)}
      overlay={
        <>
          {hovered ? (
            <div
              className={
                hovered.center > READOUT_FLIP_FRAC * regionWidth
                  ? "bbn-liq-readout bbn-liq-readout--left"
                  : "bbn-liq-readout"
              }
              style={{
                left: layout.plotLeft + gutterWidth + hovered.center,
                top: layout.plotTop + OVERLAY_INSET_PX,
                fontSize: layout.fontAxis,
              }}
            >
              <span className="bbn-liq-readout__time">{formatReadoutTime(hovered.candle.time)}</span>
              <span className="bbn-liq-readout__row">
                <span>O</span>
                <span>{formatPrice(hovered.candle.open)}</span>
              </span>
              <span className="bbn-liq-readout__row">
                <span>H</span>
                <span>{formatPrice(hovered.candle.high)}</span>
              </span>
              <span className="bbn-liq-readout__row">
                <span>L</span>
                <span>{formatPrice(hovered.candle.low)}</span>
              </span>
              <span className="bbn-liq-readout__row">
                <span>C</span>
                <span>{formatPrice(hovered.candle.close)}</span>
              </span>
            </div>
          ) : null}
          {zoomEnabled ? (
            <div
              className="bbn-liq-zoom"
              style={{
                marginRight: layout.gutter + OVERLAY_INSET_PX,
                fontSize: layout.fontLabel,
              }}
            >
              <button type="button" aria-label="Zoom in" onClick={() => zoomBy(ZOOM_IN_FACTOR)}>
                +
              </button>
              <button type="button" aria-label="Zoom out" onClick={() => zoomBy(ZOOM_OUT_FACTOR)}>
                −
              </button>
              <button type="button" aria-label="Reset view" onClick={resetView}>
                ⟲
              </button>
            </div>
          ) : null}
        </>
      }
    >
      {(gridLines === "both" || gridLines === "vertical") && gridFractions?.length ? (
        <GridColumns
          className="bbn-liq-grid"
          scale={timeScale}
          height={layout.plotHeight}
          tickValues={gridFractions}
          aria-hidden
        />
      ) : null}

      {/* Plot-width bands cover part of the interaction surface, so it
          paints under them and they keep their hover; the candle region
          above the bands still drives the crosshair/pan/zoom. */}
      {bandPlacement === "plot" ? interactionRect : null}

      {/* Full-width bands sit UNDER the candles; the gutter column sits
          beside them and is drawn after, so its labels stay on top. */}
      {bandPlacement === "plot" ? bandLayer : null}

      {/* Candle marks, right of the band gutter. */}
      <Group left={gutterWidth}>
        {candleGeom.length > 0 ? (
          <>
            {showArea ? (
              // The fill reaches the outer edges of the first and last candle
              // slots via synthetic bottom-corner points; the stroked line
              // below spans only the candle centers.
              <AreaClosed<SeriesPoint>
                className="bbn-liq-series__area"
                data={[
                  { x: candleGeom[0].center - slotWidth / 2, y: layout.plotHeight },
                  ...candleGeom.map((g) => ({ x: g.center, y: priceScale(g.candle.close) })),
                  { x: candleGeom[candleGeom.length - 1].center + slotWidth / 2, y: layout.plotHeight },
                ]}
                x={(p) => p.x}
                y={(p) => p.y}
                y0={layout.plotHeight}
                yScale={priceScale}
              />
            ) : null}
            {showCandles
              ? candleGeom.map((g) => (
                  <Group
                    key={g.key}
                    className={g.bullish ? "bbn-liq-candle--up" : "bbn-liq-candle--down"}
                    data-testid="liq-candle"
                  >
                    <Line
                      className="bbn-liq-candle__wick"
                      from={{ x: g.center, y: g.wickTop }}
                      to={{ x: g.center, y: g.wickBottom }}
                    />
                    <Bar
                      className="bbn-liq-candle__body"
                      x={g.bodyLeft}
                      y={g.bodyTop}
                      width={g.bodyWidth}
                      height={g.bodyHeight}
                      rx={CANDLE_BODY_RADIUS_PX}
                    />
                  </Group>
                ))
              : null}
            {showCloseLine ? (
              <LinePath<CandleGeom>
                className={
                  showCandles ? "bbn-liq-series__line bbn-liq-series__line--over-candles" : "bbn-liq-series__line"
                }
                data={candleGeom}
                x={(g) => g.center}
                y={(g) => priceScale(g.candle.close)}
              />
            ) : null}
            {seriesStyle === "candles+line" ? (
              <circle
                className="bbn-liq-series__end-dot"
                cx={candleGeom[candleGeom.length - 1].center}
                cy={priceScale(candleGeom[candleGeom.length - 1].candle.close)}
                r={END_DOT_RADIUS_PX}
              />
            ) : null}
          </>
        ) : null}

        {hovered ? (
          <Line
            className="bbn-liq-crosshair"
            from={{ x: hovered.center, y: 0 }}
            to={{ x: hovered.center, y: layout.plotHeight }}
            aria-hidden
          />
        ) : null}
      </Group>

      {bandPlacement === "gutter" ? bandLayer : null}

      {bandPlacement === "plot" ? null : interactionRect}
    </ChartFrame>
  );
}
