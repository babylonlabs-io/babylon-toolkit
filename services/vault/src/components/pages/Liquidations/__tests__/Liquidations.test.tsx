import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { calculate } from "@/applications/aave/positionNotifications";
import type { CalculatorParams } from "@/applications/aave/positionNotifications/types";
import { formatHealthFactor } from "@/applications/aave/utils";
import { COPY } from "@/copy";
import type { LiquidationPositionOverride } from "@/overrides/liquidations";
import { formatBtcAmount, formatPriceUsd, formatUsd } from "@/utils/formatting";

/**
 * `usePositionNotifications` and `useDashboardState` are the Aave-scoped data
 * hooks — mocked at the module boundary, same as the Loans page tests. Every
 * other collaborator (the calculator, the chart projection, the toolbar) runs
 * for real: `LIVE_RESULT` below is the actual `calculate()` output for
 * `LIVE_PARAMS`, so the two can never disagree the way hand-picked numbers
 * could.
 */

const walletMock = vi.hoisted(() => ({
  btcConnected: false,
  ethConnected: false,
  confirmed: false,
  address: undefined as string | undefined,
}));
const useDashboardStateMock = vi.fn();
const usePositionNotificationsMock = vi.fn();
const usePositionCascadeOverrideMock = vi.fn();
const useLiquidationPositionOverrideMock = vi.fn();

vi.mock("@babylonlabs-io/wallet-connector/btc-eth", () => ({
  useWalletConnect: () => ({ connected: walletMock.confirmed }),
  useBTCWallet: () => ({ connected: walletMock.btcConnected }),
  useETHWallet: () => ({
    connected: walletMock.ethConnected,
    address: walletMock.address,
  }),
}));

// The real gate, so `useConnection` decides what this page counts as
// connected. A hand-supplied `isConnected` would pass whatever the gate's rule.
vi.mock("@/context/wallet", async () => ({
  useConnection: (await import("@/context/wallet/useConnection")).useConnection,
  useETHWallet: (await import("@babylonlabs-io/wallet-connector/btc-eth"))
    .useETHWallet,
}));

vi.mock("@/hooks/useDashboardState", () => ({
  useDashboardState: (address: unknown) => useDashboardStateMock(address),
}));

vi.mock("@/applications/aave/hooks/usePositionNotifications", () => ({
  usePositionNotifications: () => usePositionNotificationsMock(),
}));

vi.mock("@/overrides/position", () => ({
  usePositionCascadeOverride: () => usePositionCascadeOverrideMock(),
}));

vi.mock("@/overrides/liquidations", () => ({
  useLiquidationPositionOverride: () => useLiquidationPositionOverrideMock(),
}));

/**
 * The candle series is a separate indexer read from the cascade, mocked at the
 * same module boundary as the other Aave-scoped data hooks.
 */
const useBtcPriceCandlesMock = vi.fn();

vi.mock("@/applications/aave/hooks/useBtcPriceCandles", () => ({
  useBtcPriceCandles: () => useBtcPriceCandlesMock(),
  TIMELINE_VISIBLE_CANDLES: 365,
  CANDLE_INTERVAL_MS: 86_400_000,
}));

/** Whether the deposit dialog or the loan overlay is open over the page. */
const openDialogs = vi.hoisted(() => ({ deposit: false, loan: false }));

const pageActions = vi.hoisted(() => ({
  openRepay: vi.fn(),
  openDeposit: vi.fn(),
}));

vi.mock("@/hooks/useLoanActions", () => ({
  useLoanActions: () => ({
    openBorrowPicker: vi.fn(),
    openRepay: pageActions.openRepay,
    goToReserve: vi.fn(),
    isLoanFlowOpen: openDialogs.loan,
  }),
}));

vi.mock("react-router", () => ({
  useOutletContext: () => ({
    openDeposit: pageActions.openDeposit,
    isDepositOpen: openDialogs.deposit,
  }),
}));

vi.mock("@/components/simple/PositionNotificationBanner", () => ({
  PositionNotificationBanner: ({
    connectedAddress,
    onDeposit,
    onRepay,
  }: {
    connectedAddress?: string;
    onDeposit: () => void;
    onRepay: () => void;
  }) => (
    <div data-testid="position-banner" data-address={connectedAddress}>
      <button type="button" onClick={() => onDeposit()}>
        banner deposit
      </button>
      <button type="button" onClick={() => onRepay()}>
        banner repay
      </button>
    </div>
  ),
}));

vi.mock("@/components/shared", () => ({
  EmptyState: ({
    isConnected,
    title,
    description,
    actionLabel,
  }: {
    isConnected?: boolean;
    title?: string;
    description?: string;
    actionLabel?: string;
  }) => (
    <div
      data-testid="liquidations-empty-state"
      data-connected={String(Boolean(isConnected))}
      data-action-label={actionLabel ?? ""}
    >
      <p>{title}</p>
      {description && <p>{description}</p>}
    </div>
  ),
}));

import Liquidations from "../index";
import { axisFloorPrice, simulatorFloorPrice } from "../liquidationChartData";

const CANDLES = Array.from({ length: 30 }, (_, i) => ({
  time: Date.UTC(2026, 4, 5) + i * 86_400_000,
  open: 60_000,
  high: 66_000,
  low: 58_000,
  close: 62_000,
}));

// The launch curve: 1.0504 at HF 0.99, and its 105.55% maximum at HF 0.90.
const LAUNCH_BONUS_CURVE = {
  healthFactorForMaxBonus: 900_000_000_000_000_000n,
  liquidationBonusFactor: 9_000n,
  maxLiquidationBonus: 10_555n,
};

// A flat bonus: 105% at every health factor.
const FLAT_BONUS_CURVE = {
  healthFactorForMaxBonus: 0n,
  liquidationBonusFactor: 10_000n,
  maxLiquidationBonus: 10_500n,
};

// A real 2-vault, non-cliff, non-dust position (B1 in calculate.test.ts:
// [0.65, 0.35] at the default params produces exactly 2 groups, the second a
// full liquidation).
const LIVE_PARAMS: CalculatorParams = {
  btcPrice: 61_722.5,
  totalDebtUsd: 44_287.72,
  vaults: [
    { id: "vault-1", name: "Vault 1", btc: 0.65 },
    { id: "vault-2", name: "Vault 2", btc: 0.35 },
  ],
  CF: 0.75,
  THF: 1.1,
  LB: 1.05,
  bonusCurve: FLAT_BONUS_CURVE,
  expectedHF: 0.95,
  minPeginBtc: 0.0005,
};
const LIVE_RESULT = calculate(LIVE_PARAMS);
const [firstGroup, secondGroup] = LIVE_RESULT.groups;

const CONNECTED_WITH_CASCADE = {
  collateralBtc: 1,
  collateralValueUsd: 61_722.5,
  debtValueUsd: 44_287.72,
  healthFactor: LIVE_RESULT.currentHF,
  healthFactorStatus: "safe" as const,
  hasCollateral: true,
  hasLoans: true,
  // CF 0.75 as bps, matching LIVE_PARAMS.CF exactly (7_500 / BPS_SCALE).
  collateralFactorBps: 7_500,
  isLoading: false,
  borrowedAssets: [{ symbol: "USDC" }],
  selectableBorrowedAssets: [{ symbol: "USDC", name: "USDC", icon: "" }],
};

const READY_NOTIFICATIONS = {
  result: LIVE_RESULT,
  params: LIVE_PARAMS,
  status: "ready" as const,
  isLoading: false,
  reorderVerificationContext: null,
};

// A single-vault god-mode scenario, deliberately shaped nothing like
// LIVE_PARAMS/CONNECTED_WITH_CASCADE above (different price, debt, vault
// count) so a test can tell at a glance whether the page rendered the real
// live position or the fabricated one.
const GOD_MODE_PARAMS: CalculatorParams = {
  btcPrice: 100_000,
  totalDebtUsd: 50_000,
  vaults: [{ id: "god-vault-1", name: "God Vault 1", btc: 2 }],
  CF: 0.5,
  THF: 1.1,
  LB: 1.05,
  bonusCurve: FLAT_BONUS_CURVE,
  expectedHF: 0.95,
  minPeginBtc: 0.0005,
};
const GOD_MODE_RESULT = calculate(GOD_MODE_PARAMS);

// The text entry and the slider share an accessible name (both drive the same
// simulated price), so disambiguate by role rather than label text alone.
const priceInput = () =>
  screen.getByRole("textbox", {
    name: COPY.liquidations.simulatePriceEntryLabel,
  }) as HTMLInputElement;

const priceSlider = () =>
  screen.getByRole("slider", {
    name: COPY.liquidations.simulateLabel,
  }) as HTMLInputElement;

const resetButton = () =>
  screen.getByRole("button", { name: COPY.liquidations.reset });

/**
 * The header's "Seized" figure. Scoped to its label so an assertion reads this
 * figure and no other percentage on the page.
 */
const seizedSummary = () =>
  screen.getByText(COPY.liquidations.seizedSummaryLabel).parentElement
    ?.textContent;

function setPrice(price: number) {
  fireEvent.change(priceInput(), { target: { value: String(price) } });
  fireEvent.blur(priceInput());
}

function connectWallet() {
  walletMock.btcConnected = true;
  walletMock.ethConnected = true;
  walletMock.confirmed = true;
  walletMock.address = "0xabc";
}

function disconnectWallet() {
  walletMock.btcConnected = false;
  walletMock.ethConnected = false;
  walletMock.confirmed = false;
  walletMock.address = undefined;
}

/** Manual mode off, matching the real store's default (untouched in production). */
function disableGodMode() {
  usePositionCascadeOverrideMock.mockReturnValue(null);
}

function enableGodMode() {
  usePositionCascadeOverrideMock.mockReturnValue({
    result: GOD_MODE_RESULT,
    status: null,
    params: GOD_MODE_PARAMS,
  });
}

/** Position override off, matching the real store's default (untouched in production). */
function disablePositionOverride() {
  useLiquidationPositionOverrideMock.mockReturnValue(null);
}

// Deliberately shaped nothing like CONNECTED_WITH_CASCADE/GOD_MODE_RESULT
// (different collateral, debt, health factor) so a test can tell at a glance
// whether the page rendered the live/cascade position or this override.
const POSITION_OVERRIDE: LiquidationPositionOverride = {
  collateralBtc: 5,
  debtUsd: 123_456,
  healthFactor: 1.8,
};

function enablePositionOverride() {
  useLiquidationPositionOverrideMock.mockReturnValue(POSITION_OVERRIDE);
}

beforeEach(() => {
  localStorage.setItem("tbv-liquidation-tour-seen", "true");
});

afterEach(() => {
  localStorage.removeItem("tbv-liquidation-tour-seen");
});

describe("Liquidation Dashboard tour", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.removeItem("tbv-liquidation-tour-seen");
    openDialogs.deposit = false;
    openDialogs.loan = false;
    connectWallet();
    disableGodMode();
    disablePositionOverride();
    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
    usePositionNotificationsMock.mockReturnValue(READY_NOTIFICATIONS);
    useBtcPriceCandlesMock.mockReturnValue({
      candles: CANDLES,
      isLoading: false,
      error: null,
    });
  });

  it("shows the position banner for WBTC debt", () => {
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      result: calculate({ ...LIVE_PARAMS, hasWbtcDebt: true }),
    });
    render(<Liquidations />);
    expect(screen.queryByTestId("position-banner") !== null).toBe(true);
  });

  it("does not show the position banner without WBTC debt", () => {
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      result: calculate({ ...LIVE_PARAMS, hasWbtcDebt: false }),
    });
    render(<Liquidations />);
    expect(screen.queryByTestId("position-banner") !== null).toBe(false);
  });

  it("welcomes the first visitor when the analysis is ready", async () => {
    render(<Liquidations />);

    expect(
      await screen.findByRole("dialog", {
        name: COPY.liquidations.tour.welcomeTitle,
      }),
    ).toBeVisible();
    expect(
      screen.getByText(COPY.liquidations.tour.welcomeBody),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: COPY.liquidations.tour.start }),
    ).toBeVisible();
    expect(localStorage.getItem("tbv-liquidation-tour-seen")).toBeNull();
  });

  it("keeps the welcome open after a click outside its card", async () => {
    render(<Liquidations />);
    const welcome = await screen.findByRole("dialog", {
      name: COPY.liquidations.tour.welcomeTitle,
    });
    const backdrop = welcome.querySelector(":scope > svg");
    if (!backdrop) throw new Error("The tour renders no dimmed backdrop.");

    fireEvent.click(backdrop);

    expect(welcome).toBeVisible();
    expect(localStorage.getItem("tbv-liquidation-tour-seen")).toBeNull();
  });

  it.each(["deposit", "loan"] as const)(
    "waits while the %s dialog is open and welcomes once it closes",
    async (dialog) => {
      openDialogs[dialog] = true;
      const { rerender } = render(<Liquidations />);

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(localStorage.getItem("tbv-liquidation-tour-seen")).toBeNull();

      openDialogs[dialog] = false;
      rerender(<Liquidations />);

      expect(
        await screen.findByRole("dialog", {
          name: COPY.liquidations.tour.welcomeTitle,
        }),
      ).toBeVisible();
    },
  );

  it.each(["notNow", "close", "escape"] as const)(
    "keeps the welcome dismissed after %s and a remount",
    async (action) => {
      const { unmount } = render(<Liquidations />);
      const welcome = await screen.findByRole("dialog", {
        name: COPY.liquidations.tour.welcomeTitle,
      });

      if (action === "escape") {
        fireEvent.keyDown(welcome, { key: "Escape" });
      } else {
        fireEvent.click(
          screen.getByRole("button", { name: COPY.liquidations.tour[action] }),
        );
      }

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(localStorage.getItem("tbv-liquidation-tour-seen")).toBe("true");
      unmount();
      render(<Liquidations />);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    },
  );

  it("waits while disconnected and welcomes once the wallet connects", async () => {
    disconnectWallet();
    const { rerender } = render(<Liquidations />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(localStorage.getItem("tbv-liquidation-tour-seen")).toBeNull();

    connectWallet();
    rerender(<Liquidations />);

    expect(
      await screen.findByRole("dialog", {
        name: COPY.liquidations.tour.welcomeTitle,
      }),
    ).toBeVisible();
  });

  it("waits while there is no collateral and welcomes once it exists", async () => {
    useDashboardStateMock.mockReturnValue({
      ...CONNECTED_WITH_CASCADE,
      hasCollateral: false,
    });
    const { rerender } = render(<Liquidations />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(localStorage.getItem("tbv-liquidation-tour-seen")).toBeNull();

    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
    rerender(<Liquidations />);

    expect(
      await screen.findByRole("dialog", {
        name: COPY.liquidations.tour.welcomeTitle,
      }),
    ).toBeVisible();
  });

  it("waits while there is no loan and welcomes once one exists", async () => {
    useDashboardStateMock.mockReturnValue({
      ...CONNECTED_WITH_CASCADE,
      hasLoans: false,
    });
    const { rerender } = render(<Liquidations />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(localStorage.getItem("tbv-liquidation-tour-seen")).toBeNull();

    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
    rerender(<Liquidations />);

    expect(
      await screen.findByRole("dialog", {
        name: COPY.liquidations.tour.welcomeTitle,
      }),
    ).toBeVisible();
  });

  it("waits while the analysis is unavailable and welcomes once it is ready", async () => {
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      result: null,
      params: null,
      status: "stale-price",
    });
    const { rerender } = render(<Liquidations />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(localStorage.getItem("tbv-liquidation-tour-seen")).toBeNull();

    usePositionNotificationsMock.mockReturnValue(READY_NOTIFICATIONS);
    rerender(<Liquidations />);

    expect(
      await screen.findByRole("dialog", {
        name: COPY.liquidations.tour.welcomeTitle,
      }),
    ).toBeVisible();
  });

  it("waits while the position loads and welcomes once it has loaded", async () => {
    useDashboardStateMock.mockReturnValue({
      ...CONNECTED_WITH_CASCADE,
      isLoading: true,
    });
    const { rerender } = render(<Liquidations />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(localStorage.getItem("tbv-liquidation-tour-seen")).toBeNull();

    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
    rerender(<Liquidations />);

    expect(
      await screen.findByRole("dialog", {
        name: COPY.liquidations.tour.welcomeTitle,
      }),
    ).toBeVisible();
  });

  it("waits while the candles load and welcomes once they have loaded", async () => {
    useBtcPriceCandlesMock.mockReturnValue({
      candles: null,
      isLoading: true,
      error: null,
    });
    const { rerender } = render(<Liquidations />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(localStorage.getItem("tbv-liquidation-tour-seen")).toBeNull();

    useBtcPriceCandlesMock.mockReturnValue({
      candles: CANDLES,
      isLoading: false,
      error: null,
    });
    rerender(<Liquidations />);

    expect(
      await screen.findByRole("dialog", {
        name: COPY.liquidations.tour.welcomeTitle,
      }),
    ).toBeVisible();
  });
});

describe("Liquidation Dashboard — connection and position gates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    disconnectWallet();
    useBtcPriceCandlesMock.mockReturnValue({
      candles: CANDLES,
      isLoading: false,
      error: null,
    });
    disableGodMode();
    disablePositionOverride();
  });

  it("renders the connect empty state and no chart while disconnected", () => {
    disconnectWallet();
    walletMock.address = "0xabc";
    useDashboardStateMock.mockReturnValue({
      ...CONNECTED_WITH_CASCADE,
      hasCollateral: false,
      hasLoans: false,
    });
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      result: null,
      params: null,
      status: "no-wallet",
    });

    render(<Liquidations />);

    const emptyState = screen.getByTestId("liquidations-empty-state");
    expect(emptyState).toHaveAttribute("data-connected", "false");
    expect(useDashboardStateMock).toHaveBeenCalledWith(undefined);
    expect(
      screen.getByText(COPY.liquidations.emptyDisconnected),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("liq-current-price-line"),
    ).not.toBeInTheDocument();
  });

  it("renders the real collateral figure alongside the borrow empty state once collateral exists with no loans yet", () => {
    connectWallet();
    useDashboardStateMock.mockReturnValue({
      ...CONNECTED_WITH_CASCADE,
      hasCollateral: true,
      hasLoans: false,
    });
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      result: null,
      params: null,
      status: "no-vaults",
    });

    render(<Liquidations />);

    const emptyState = screen.getByTestId("liquidations-empty-state");
    expect(emptyState).toHaveAttribute("data-connected", "true");
    expect(emptyState).toHaveAttribute(
      "data-action-label",
      COPY.liquidations.empty.borrow,
    );
    expect(
      screen.getByText(COPY.liquidations.empty.noLoanTitle),
    ).toBeInTheDocument();
    // Regression: known collateral must stay visible here — a depositor with
    // real collateral must not see a bare empty state with no stats at all
    // just because they haven't borrowed yet (mirrors Loans.tsx, whose
    // LoansSummary stays visible once `hasCollateral` and only the
    // loans-list region swaps to its own inline empty state).
    expect(
      screen.getByText(
        `${formatUsd(CONNECTED_WITH_CASCADE.collateralValueUsd)} USD`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("liq-current-price-line"),
    ).not.toBeInTheDocument();
  });

  it("shows a loader instead of the chart while candles load", () => {
    connectWallet();
    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
    usePositionNotificationsMock.mockReturnValue(READY_NOTIFICATIONS);
    useBtcPriceCandlesMock.mockReturnValue({
      candles: null,
      isLoading: true,
      error: null,
    });

    const { container } = render(<Liquidations />);

    expect(container.querySelector(".bbn-loader")).toBeInTheDocument();
    expect(
      screen.queryByTestId("liq-current-price-line"),
    ).not.toBeInTheDocument();
  });

  it("charts the live position for Ethereum alone", () => {
    connectWallet();
    walletMock.btcConnected = false;
    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
    usePositionNotificationsMock.mockReturnValue(READY_NOTIFICATIONS);

    render(<Liquidations />);

    expect(useDashboardStateMock).toHaveBeenCalledWith("0xabc");
    expect(screen.getByTestId("liq-current-price-line")).toBeInTheDocument();
    expect(
      screen.queryByTestId("liquidations-empty-state"),
    ).not.toBeInTheDocument();
  });

  it("draws the candle series and the safe zone above the first trigger", () => {
    connectWallet();
    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
    usePositionNotificationsMock.mockReturnValue(READY_NOTIFICATIONS);

    render(<Liquidations />);

    expect(screen.getAllByTestId("liq-candle")).toHaveLength(CANDLES.length);
    expect(
      screen.getByText(COPY.liquidations.safeZone.title),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        COPY.liquidations.safeZone.noEventsAbove(
          formatPriceUsd(firstGroup.liquidationPrice),
        ),
      ),
    ).toBeInTheDocument();
    // The dashboard names the seized amount inline in the band label.
    expect(
      screen.getByText(
        `${COPY.liquidations.eventTitle(1)} (${formatBtcAmount(firstGroup.combinedBtc)})`,
      ),
    ).toBeInTheDocument();
  });

  it("exposes the timeline's zoom controls, including Reset view", () => {
    connectWallet();
    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
    usePositionNotificationsMock.mockReturnValue(READY_NOTIFICATIONS);

    render(<Liquidations />);

    expect(screen.getByRole("button", { name: "Zoom in" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Reset view" }),
    ).toBeInTheDocument();
  });

  // The series is a separate request from the cascade, so the frame has to
  // stand on its own while it is missing.
  it("still renders the chart frame with no candle series", () => {
    connectWallet();
    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
    usePositionNotificationsMock.mockReturnValue(READY_NOTIFICATIONS);
    useBtcPriceCandlesMock.mockReturnValue({
      candles: null,
      isLoading: false,
      error: new Error("indexer down"),
    });

    render(<Liquidations />);

    expect(screen.getByTestId("liq-current-price-line")).toBeInTheDocument();
    expect(screen.getByTestId("liq-band-0")).toBeInTheDocument();
    expect(screen.queryAllByTestId("liq-candle")).toHaveLength(0);
  });

  it("renders the live position figures and the chart once a cascade exists", () => {
    connectWallet();
    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
    usePositionNotificationsMock.mockReturnValue(READY_NOTIFICATIONS);

    render(<Liquidations />);

    expect(
      screen.queryByTestId("liquidations-empty-state"),
    ).not.toBeInTheDocument();
    // Position Overview reads straight from useDashboardState, not a fixture
    // — its USD caption is unique on the page (the analysis header's own
    // "Collateral" stat only ever prints a BTC amount, which can coincide
    // with the position card's BTC value when nothing is liquidated yet).
    expect(
      screen.getByText(
        `${formatUsd(CONNECTED_WITH_CASCADE.collateralValueUsd)} USD`,
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId("liq-current-price-line")).toBeInTheDocument();
    expect(
      screen.getByText(COPY.liquidations.vaultsLiquidated(0, 2)),
    ).toBeInTheDocument();
  });
});

describe("Liquidation Dashboard simulator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBtcPriceCandlesMock.mockReturnValue({
      candles: CANDLES,
      isLoading: false,
      error: null,
    });
    disableGodMode();
    disablePositionOverride();
    connectWallet();
    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
    usePositionNotificationsMock.mockReturnValue(READY_NOTIFICATIONS);
  });

  it("starts at the live price with nothing liquidated and Reset disabled", () => {
    render(<Liquidations />);

    expect(
      screen.getByText(COPY.liquidations.vaultsLiquidated(0, 2)),
    ).toBeInTheDocument();
    expect(seizedSummary()).toContain("0%");
    expect(resetButton()).toBeDisabled();
    expect(
      screen.queryByText(COPY.liquidations.simulationChip),
    ).not.toBeInTheDocument();
  });

  it("keeps the reported second BTCVault after the first clears the debt", async () => {
    // The report does not show CF or bonus. Use the existing launch case.
    const params: CalculatorParams = {
      btcPrice: 1_017,
      totalDebtUsd: 103.4,
      vaults: [
        { id: "first", name: "Vault 1", btc: 0.12016827 },
        { id: "second", name: "Vault 2", btc: 0.01 },
      ],
      CF: 0.78,
      THF: 1.08,
      LB: 1.0504,
      bonusCurve: LAUNCH_BONUS_CURVE,
      expectedHF: 0.99,
      minPeginBtc: 0.0005,
    };
    const result = calculate(params);
    usePositionCascadeOverrideMock.mockReturnValue({
      params,
      result,
      status: null,
    });

    render(<Liquidations />);

    expect(
      screen.getByText(COPY.liquidations.vaultsLiquidated(1, 2)),
    ).toBeVisible();
    expect(seizedSummary()).toContain("92%");
    expect(
      screen
        .getByText(COPY.liquidations.vaultsLiquidated(1, 2))
        .closest("section"),
    ).toHaveTextContent(formatBtcAmount(0.01));
    expect(screen.queryByTestId("liq-band-1")).not.toBeInTheDocument();
    fireEvent.focus(screen.getByTestId("liq-band-0"));
    expect(await screen.findByText("92% seized")).toBeVisible();
  });

  it("keeps a partial event's estimate price when the simulator price moves", () => {
    render(<Liquidations />);
    const simulated = Math.round(firstGroup.liquidationPrice * 0.9);
    const distanceAt = (price: number) =>
      `${(((firstGroup.liquidationPrice - price) / price) * 100).toFixed(1)}%`;

    setPrice(simulated);

    expect(
      screen.getAllByText(formatUsd(firstGroup.debtRepaid)).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText(`+${distanceAt(simulated)}`)).toBeVisible();
    expect(
      screen.getByText(COPY.liquidations.events.estimatedAtPrice).parentElement,
    ).toHaveTextContent(
      formatPriceUsd(firstGroup.liquidationPrice * LIVE_PARAMS.expectedHF),
    );
  });

  it("says the events ahead assume a gradual fall", () => {
    render(<Liquidations />);

    expect(
      screen.getByText(COPY.liquidations.simulationAssumption),
    ).toBeVisible();
  });

  it("prices an event at the live price when BTC is already below its trigger", () => {
    const params = { ...LIVE_PARAMS, btcPrice: 50_000 };
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      params,
      result: calculate(params),
    });

    render(<Liquidations />);

    expect(
      screen.getByText(COPY.liquidations.events.estimatedAtPrice),
    ).toBeVisible();
    expect(
      screen.getByText(COPY.liquidations.events.estimatedAtPrice).parentElement
        ?.parentElement,
    ).toHaveTextContent(formatPriceUsd(50_000));
    expect(
      screen.queryByText(formatUsd(firstGroup.debtRepaid)),
    ).not.toBeInTheDocument();
  });

  // What `usePositionNotifications` returns when a fresh Spoke reading at or
  // above 1 overrules a calculator that has the price below every trigger.
  it("charts the overruled cascade at its triggers, with no market-priced estimate", () => {
    const params = { ...LIVE_PARAMS, btcPrice: 10_000 };
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      params,
      result: calculate(params, "gradual"),
    });

    render(<Liquidations />);

    expect(screen.getByTestId("liq-band-0")).toBeInTheDocument();
    expect(
      screen.getByText(COPY.liquidations.events.estimatedAtPrice).parentElement,
    ).toHaveTextContent(
      formatPriceUsd(firstGroup.liquidationPrice * LIVE_PARAMS.expectedHF),
    );
  });

  // The Timeline's price scale throws on triggers out of order. Below HF
  // LB × CF (0.7875 here) a seizure lowers the health factor, so a later trigger
  // could rise past an earlier one. Four equal vaults with a $50,000 first
  // trigger keep those triggers under the $66,000 candles, inside the axis,
  // where the scale would see them.
  it("charts a live gap at every depth without throwing", () => {
    for (const hf of [0.99, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4]) {
      const params: CalculatorParams = {
        ...LIVE_PARAMS,
        btcPrice: 50_000 * hf,
        totalDebtUsd: 37_500,
        vaults: [1, 2, 3, 4].map((n) => ({
          id: `vault-${n}`,
          name: `Vault ${n}`,
          btc: 0.25,
        })),
      };
      usePositionNotificationsMock.mockReturnValue({
        ...READY_NOTIFICATIONS,
        params,
        result: calculate(params),
      });

      const { unmount } = render(<Liquidations />);

      expect(screen.getByTestId("liq-band-0")).toBeInTheDocument();
      unmount();
    }
  });

  it("liquidates the events the simulated price has fallen through, without mutating the live result", () => {
    render(<Liquidations />);

    setPrice(secondGroup.liquidationPrice);

    // Both groups are seized at the second group's trigger — 2 of 2 vaults,
    // 100% of collateral.
    expect(
      screen.getByText(COPY.liquidations.vaultsLiquidated(2, 2)),
    ).toBeInTheDocument();
    expect(seizedSummary()).toContain("100%");
    expect(screen.getByText(COPY.liquidations.simulationChip)).toBeVisible();

    fireEvent.click(resetButton());
    expect(
      screen.getByText(COPY.liquidations.vaultsLiquidated(0, 2)),
    ).toBeInTheDocument();
    expect(seizedSummary()).toContain("0%");
  });

  it("clamps an out-of-range entry to the simulator's bounds", () => {
    render(<Liquidations />);

    setPrice(10_000_000);

    expect(resetButton()).toBeDisabled();
    expect(
      screen.getByText(COPY.liquidations.vaultsLiquidated(0, 2)),
    ).toBeInTheDocument();
  });

  it("ignores a blank price entry instead of committing the floor", () => {
    render(<Liquidations />);

    fireEvent.change(priceInput(), { target: { value: "" } });
    fireEvent.blur(priceInput());

    expect(resetButton()).toBeDisabled();
    expect(
      screen.getByText(COPY.liquidations.vaultsLiquidated(0, 2)),
    ).toBeInTheDocument();
  });

  it("ignores a non-numeric price entry instead of committing the floor", () => {
    render(<Liquidations />);

    fireEvent.change(priceInput(), { target: { value: "abc" } });
    fireEvent.blur(priceInput());

    expect(resetButton()).toBeDisabled();
    expect(
      screen.getByText(COPY.liquidations.vaultsLiquidated(0, 2)),
    ).toBeInTheDocument();
  });

  it("aligns the slider's domain so its native step grid always lands on the live price", () => {
    render(<Liquidations />);

    const slider = priceSlider();
    const min = Number(slider.min);
    const max = Number(slider.max);
    const step = Number(slider.step);

    // A native range input only ever lands on `min + n*step` — if the domain
    // isn't aligned, the highest reachable value falls short of `max` and
    // dragging fully right can never clear the simulation.
    const highestReachable = min + Math.floor((max - min) / step) * step;
    expect(highestReachable).toBeCloseTo(max, 6);

    fireEvent.change(slider, { target: { value: String(highestReachable) } });

    expect(resetButton()).toBeDisabled();
    expect(
      screen.queryByText(COPY.liquidations.simulationChip),
    ).not.toBeInTheDocument();
  });

  // The live price refetches every minute, so resetting on a live-price
  // change would throw away the depositor's what-if about once a minute
  // mid-analysis.
  it("keeps the simulation through a live price refresh instead of discarding it", () => {
    const { rerender } = render(<Liquidations />);

    setPrice(secondGroup.liquidationPrice);
    const seizedWhileSimulating = seizedSummary();
    expect(resetButton()).toBeEnabled();

    // A new oracle round lands: same position, a BTC price that ticked up.
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      params: { ...LIVE_PARAMS, btcPrice: LIVE_PARAMS.btcPrice + 250 },
      result: calculate({
        ...LIVE_PARAMS,
        btcPrice: LIVE_PARAMS.btcPrice + 250,
      }),
    });
    rerender(<Liquidations />);

    expect(seizedSummary()).toBe(seizedWhileSimulating);
    expect(resetButton()).toBeEnabled();
    expect(
      screen.getByText(COPY.liquidations.simulationChip),
    ).toBeInTheDocument();
  });

  it("reads a held simulation as live once a gap leaves nothing to simulate", () => {
    const { rerender } = render(<Liquidations />);

    setPrice(secondGroup.liquidationPrice);
    expect(resetButton()).toBeEnabled();

    // At $40,000 the Spoke seizes both vaults, so no trigger is left below.
    const params = { ...LIVE_PARAMS, btcPrice: 40_000 };
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      params,
      result: calculate(params),
    });
    rerender(<Liquidations />);

    expect(priceInput()).toHaveValue(formatPriceUsd(40_000));
    expect(resetButton()).toBeDisabled();
    expect(
      screen.queryByText(COPY.liquidations.simulationChip),
    ).not.toBeInTheDocument();
  });

  it("re-clamps a held simulation to the slider's lowest price when a gap lifts it past that price", () => {
    const { rerender } = render(<Liquidations />);

    setPrice(secondGroup.liquidationPrice);

    // At $52,000 one vault goes and the next trigger rises, lifting the floor.
    const params = { ...LIVE_PARAMS, btcPrice: 52_000 };
    const result = calculate(params);
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      params,
      result,
    });
    rerender(<Liquidations />);

    const lowest = Number(priceSlider().min);
    expect(lowest).toBeGreaterThan(secondGroup.liquidationPrice);
    expect(priceInput()).toHaveValue(formatPriceUsd(lowest));
    // The chart reads its own deferred copy of the price: its pill has to agree.
    expect(
      screen.getByText(formatPriceUsd(lowest), { selector: "tspan" }),
    ).toBeInTheDocument();
    expect(resetButton()).toBeEnabled();
  });

  it("holds a full-left drag on the slider's grid", () => {
    render(<Liquidations />);

    setPrice(1);

    const lowest = Number(priceSlider().min);
    expect(lowest).toBeLessThan(simulatorFloorPrice(LIVE_RESULT));
    expect(priceInput()).toHaveValue(formatPriceUsd(lowest));
    expect(priceSlider().value).toBe(String(lowest));
  });

  // Rounding the span up to a whole step overshoots by up to one step, which
  // lands under zero whenever the lowest trigger is small. A range input takes
  // a negative `min` happily, so a full-left drag would feed a negative price
  // into the cascade and paint `$-23.00` on the axis.
  it("never offers a negative price, even with a trigger near zero", () => {
    const params = {
      ...LIVE_PARAMS,
      // Tiny debt against the same collateral puts the only trigger near $0.
      totalDebtUsd: 1,
    };
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      params,
      result: calculate(params),
    });

    render(<Liquidations />);

    expect(Number(priceSlider().min)).toBeGreaterThanOrEqual(0);
  });

  it("returns to the live price on Reset", () => {
    render(<Liquidations />);

    setPrice(firstGroup.liquidationPrice);
    expect(
      screen.getByText(
        COPY.liquidations.vaultsLiquidated(firstGroup.vaults.length, 2),
      ),
    ).toBeInTheDocument();
    expect(resetButton()).toBeEnabled();

    fireEvent.click(resetButton());

    expect(
      screen.getByText(COPY.liquidations.vaultsLiquidated(0, 2)),
    ).toBeInTheDocument();
    expect(resetButton()).toBeDisabled();
  });
});

// A distressed position (HF below the expected-HF floor) puts the whole
// cascade at or above the live price, so there is nothing left to simulate
// down to. `min === max` makes the core-ui Slider divide by a zero span and
// emit a `NaN%` colour stop, which invalidates the whole `background`
// declaration and drops the track fill — broken-looking but still live.
describe("Liquidation Dashboard simulator — nothing left to simulate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBtcPriceCandlesMock.mockReturnValue({
      candles: CANDLES,
      isLoading: false,
      error: null,
    });
    disableGodMode();
    disablePositionOverride();
    connectWallet();
    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
  });

  it("disables the simulator when the cascade sits at or above the live price", () => {
    // One vault, already underwater: its only trigger is above spot.
    const params: CalculatorParams = {
      ...LIVE_PARAMS,
      btcPrice: 50_000,
      totalDebtUsd: 44_287.72,
      vaults: [{ id: "vault-1", name: "Vault 1", btc: 1 }],
    };
    const result = calculate(params);
    expect(simulatorFloorPrice(result)).toBeGreaterThan(params.btcPrice);
    // The price line itself stays on the plot.
    expect(axisFloorPrice(result)).toBeLessThan(params.btcPrice);

    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      params,
      result,
    });

    render(<Liquidations />);

    const slider = priceSlider();
    expect(slider).toBeDisabled();
    expect(priceInput()).toBeDisabled();
    // Never an inverted domain: that silently pins the thumb instead.
    expect(Number(slider.min)).toBeLessThanOrEqual(Number(slider.max));
  });
});

// `usePositionNotifications` returns `params: null` for `stale-price` and
// `no-price`, so a depositor with a stale oracle reaches this with `isLoading`
// false — previously rendering the position and then nothing at all.
describe("Liquidation Dashboard — no cascade to chart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBtcPriceCandlesMock.mockReturnValue({
      candles: CANDLES,
      isLoading: false,
      error: null,
    });
    disableGodMode();
    disablePositionOverride();
    connectWallet();
    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
  });

  it("explains itself instead of rendering a half-blank page", () => {
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      result: null,
      params: null,
      status: "stale-price",
    });

    render(<Liquidations />);

    expect(
      screen.getByText(COPY.liquidations.empty.unavailableTitle),
    ).toBeInTheDocument();
    // The position itself does not depend on the price feed, so it stays.
    expect(
      screen.getByText(
        `${formatUsd(CONNECTED_WITH_CASCADE.collateralValueUsd)} USD`,
      ),
    ).toBeInTheDocument();
  });
});

describe("Liquidation Dashboard — position unavailable", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBtcPriceCandlesMock.mockReturnValue({
      candles: CANDLES,
      isLoading: false,
      error: null,
    });
    disableGodMode();
    disablePositionOverride();
    connectWallet();
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      result: null,
      params: null,
      status: "position-unavailable",
    });
  });

  it("explains itself instead of inviting a first deposit when the first read failed", () => {
    useDashboardStateMock.mockReturnValue({
      ...CONNECTED_WITH_CASCADE,
      hasCollateral: false,
      hasLoans: false,
      isPositionUnavailable: true,
    });

    render(<Liquidations />);

    expect(
      screen.getByText(COPY.liquidations.empty.positionUnavailableDescription),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(COPY.liquidations.empty.noDepositTitle),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("liquidations-empty-state")).toHaveAttribute(
      "data-action-label",
      "",
    );
  });

  it("mounts the position banner above the explanation, for the connected account, with Deposit and Repay wired", () => {
    useDashboardStateMock.mockReturnValue({
      ...CONNECTED_WITH_CASCADE,
      isPositionUnavailable: true,
    });

    render(<Liquidations />);

    const banner = screen.getByTestId("position-banner");
    expect(banner).toHaveAttribute("data-address", walletMock.address);
    expect(
      banner.compareDocumentPosition(
        screen.getByTestId("liquidations-empty-state"),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "banner repay" }));
    expect(pageActions.openRepay).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "banner deposit" }));
    expect(pageActions.openDeposit).toHaveBeenCalledTimes(1);
  });

  it("stays on the explanation, not the loader, while the next poll retries that read", () => {
    useDashboardStateMock.mockReturnValue({
      ...CONNECTED_WITH_CASCADE,
      hasCollateral: false,
      hasLoans: false,
      isLoading: true,
      isPositionUnavailable: true,
    });

    const { container } = render(<Liquidations />);

    expect(
      screen.getByText(COPY.liquidations.empty.positionUnavailableDescription),
    ).toBeInTheDocument();
    expect(container.querySelector(".bbn-loader")).not.toBeInTheDocument();
  });

  it("takes a cached position's figures off the page", () => {
    useDashboardStateMock.mockReturnValue({
      ...CONNECTED_WITH_CASCADE,
      isPositionUnavailable: true,
    });

    render(<Liquidations />);

    expect(
      screen.getByText(COPY.liquidations.empty.positionUnavailableDescription),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        `${formatUsd(CONNECTED_WITH_CASCADE.collateralValueUsd)} USD`,
      ),
    ).not.toBeInTheDocument();
  });

  it("leaves a god-mode cascade charted", () => {
    enableGodMode();
    useDashboardStateMock.mockReturnValue({
      ...CONNECTED_WITH_CASCADE,
      isPositionUnavailable: true,
    });

    render(<Liquidations />);

    expect(
      screen.queryByText(
        COPY.liquidations.empty.positionUnavailableDescription,
      ),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("liq-current-price-line")).toBeInTheDocument();
  });
});

describe("Liquidation Dashboard god mode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    disconnectWallet();
    useBtcPriceCandlesMock.mockReturnValue({
      candles: CANDLES,
      isLoading: false,
      error: null,
    });
    enableGodMode();
    disablePositionOverride();
  });

  it("charts the god-mode cascade without a wallet or a real position, bypassing every empty-state gate", () => {
    disconnectWallet();
    useDashboardStateMock.mockReturnValue({
      ...CONNECTED_WITH_CASCADE,
      hasCollateral: false,
      hasLoans: false,
    });
    usePositionNotificationsMock.mockReturnValue({
      result: null,
      params: null,
      status: "no-wallet",
      isLoading: false,
      reorderVerificationContext: null,
    });

    render(<Liquidations />);

    expect(
      screen.queryByTestId("liquidations-empty-state"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("liq-current-price-line")).toBeInTheDocument();
    expect(
      screen.getByText(`${formatUsd(GOD_MODE_RESULT.collateralValue)} USD`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        COPY.liquidations.vaultsLiquidated(0, GOD_MODE_RESULT.groups.length),
      ),
    ).toBeInTheDocument();
  });

  it("never shows the real connected position's figures once the god-mode cascade takes over", () => {
    connectWallet();
    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
    usePositionNotificationsMock.mockReturnValue(READY_NOTIFICATIONS);

    render(<Liquidations />);

    // The safety invariant: a real connected position with real collateral is
    // present in the mocks, but god mode is on, so the live figures (from
    // useDashboardState / usePositionNotifications) must never render —
    // showing them here would be presenting a fabricated cascade above real
    // collateral.
    expect(
      screen.queryByText(
        `${formatUsd(CONNECTED_WITH_CASCADE.collateralValueUsd)} USD`,
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(COPY.liquidations.vaultsLiquidated(0, 2)),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(`${formatUsd(GOD_MODE_RESULT.collateralValue)} USD`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        COPY.liquidations.vaultsLiquidated(0, GOD_MODE_RESULT.groups.length),
      ),
    ).toBeInTheDocument();
  });
});

describe("Liquidation Dashboard position override", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBtcPriceCandlesMock.mockReturnValue({
      candles: CANDLES,
      isLoading: false,
      error: null,
    });
    disableGodMode();
    connectWallet();
    useDashboardStateMock.mockReturnValue(CONNECTED_WITH_CASCADE);
    usePositionNotificationsMock.mockReturnValue(READY_NOTIFICATIONS);
  });

  it("renders the override's own stat-card figures, never the live position's", () => {
    enablePositionOverride();

    render(<Liquidations />);

    expect(
      screen.getByText(formatBtcAmount(POSITION_OVERRIDE.collateralBtc)),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`${formatUsd(POSITION_OVERRIDE.debtUsd)} USD`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(formatHealthFactor(POSITION_OVERRIDE.healthFactor)),
    ).toBeInTheDocument();
    // No live figure leaks in.
    expect(
      screen.queryByText(
        `${formatUsd(CONNECTED_WITH_CASCADE.collateralValueUsd)} USD`,
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        formatHealthFactor(CONNECTED_WITH_CASCADE.healthFactor),
      ),
    ).not.toBeInTheDocument();
  });

  it("renders the live position's figures once disabled — no mock leak", () => {
    disablePositionOverride();

    render(<Liquidations />);

    expect(
      screen.getByText(
        `${formatUsd(CONNECTED_WITH_CASCADE.collateralValueUsd)} USD`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(formatHealthFactor(CONNECTED_WITH_CASCADE.healthFactor)),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(`${formatUsd(POSITION_OVERRIDE.debtUsd)} USD`),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(formatHealthFactor(POSITION_OVERRIDE.healthFactor)),
    ).not.toBeInTheDocument();
  });

  it("derives the USD caption from the override and the live BTC price", () => {
    const override: LiquidationPositionOverride = {
      collateralBtc: 2,
      debtUsd: 44_287.72,
      healthFactor: 1.1,
    };
    useLiquidationPositionOverrideMock.mockReturnValue(override);

    render(<Liquidations />);

    expect(
      screen.getByText(
        `${formatUsd(override.collateralBtc * LIVE_PARAMS.btcPrice)} USD`,
      ),
    ).toBeInTheDocument();
  });

  it("leaves the USD caption absent (not a fabricated $0.00) when no BTC price is available", () => {
    disconnectWallet();
    usePositionNotificationsMock.mockReturnValue({
      ...READY_NOTIFICATIONS,
      result: null,
      params: null,
      status: "no-wallet",
    });
    enablePositionOverride();

    render(<Liquidations />);

    expect(
      screen.getByText(formatBtcAmount(POSITION_OVERRIDE.collateralBtc)),
    ).toBeInTheDocument();
    expect(screen.queryByText("$0.00 USD")).not.toBeInTheDocument();
  });

  it("wins for the stat cards over an active god-mode cascade, which keeps driving the chart", () => {
    enableGodMode();
    enablePositionOverride();

    render(<Liquidations />);

    // Stat cards: the position override, not the cascade's own derived figures.
    expect(
      screen.getByText(formatBtcAmount(POSITION_OVERRIDE.collateralBtc)),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`${formatUsd(POSITION_OVERRIDE.debtUsd)} USD`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(formatHealthFactor(POSITION_OVERRIDE.healthFactor)),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(`${formatUsd(GOD_MODE_RESULT.collateralValue)} USD`),
    ).not.toBeInTheDocument();
    // Chart: still the god-mode cascade, independent of the stat-card override.
    expect(screen.getByTestId("liq-current-price-line")).toBeInTheDocument();
    expect(
      screen.getByText(
        COPY.liquidations.vaultsLiquidated(0, GOD_MODE_RESULT.groups.length),
      ),
    ).toBeInTheDocument();
  });
});
