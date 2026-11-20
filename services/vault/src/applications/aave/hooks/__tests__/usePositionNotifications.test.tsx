/**
 * Tests for usePositionNotifications — verifies the cascade is priced at the
 * Spoke oracle's BTC price, and the live-HF urgency guardrail layered on top
 * of the calculator output.
 */

import { renderHook } from "@testing-library/react";
import type { Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { COPY } from "@/copy";
import type { CollateralVaultEntry } from "@/types/collateral";
import { parseBtcToSatoshis } from "@/utils/btcConversion";

const mockUseDashboardState = vi.fn();
vi.mock("@/hooks/useDashboardState", () => ({
  useDashboardState: (...args: unknown[]) => mockUseDashboardState(...args),
}));

const mockUsePrices = vi.fn();
vi.mock("@/hooks/usePrices", () => ({
  usePrices: (...args: unknown[]) => mockUsePrices(...args),
}));

const mockUseAaveReservePrice = vi.fn();
vi.mock("../useAaveReservePrice", () => ({
  useAaveReservePrice: (...args: unknown[]) => mockUseAaveReservePrice(...args),
}));

const SPOKE = "0x5b0e000000000000000000000000000000000001";
const VBTC_RESERVE_ID = 2n;
vi.mock("../../context", () => ({
  useAaveConfig: () => ({
    config: { coreSpokeAddress: SPOKE, vaultBtcReserveId: VBTC_RESERVE_ID },
  }),
}));

const mockUseVaultSplitParams = vi.fn();
vi.mock("../useVaultSplitParams", () => ({
  useVaultSplitParams: (...args: unknown[]) => mockUseVaultSplitParams(...args),
}));

// The hook reads the minimum peg-in through the shared peg-in config query.
const mockUseQuery = vi.fn();
vi.mock("@tanstack/react-query", () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
}));
vi.mock("@/context/ProtocolParamsContext", () => ({
  pegInConfigQueryOptions: () => ({ queryKey: ["pegInConfig"] }),
}));

import { deriveBannerState } from "../../positionNotifications";
import { usePositionNotifications } from "../usePositionNotifications";

const VAULT_A =
  "0xaaaa000000000000000000000000000000000000000000000000000000000001" as Hex;
const VAULT_B =
  "0xbbbb000000000000000000000000000000000000000000000000000000000002" as Hex;

const USER = "0xuser" as const;

function makeVault(
  vaultId: Hex,
  amountBtc: number,
  liquidationIndex: number,
): CollateralVaultEntry {
  return {
    id: vaultId,
    lifecycle: "active",
    vaultId,
    amountBtc,
    amountSats: parseBtcToSatoshis(String(amountBtc)),
    addedAt: 0,
    inUse: true,
    providerAddress: "0xprovider",
    providerName: "Test VP",
    liquidationIndex,
  };
}

interface DashboardStateOverrides {
  collateralVaults?: CollateralVaultEntry[];
  borrowedAssets?: { symbol: string }[];
  debtValueUsd?: number;
  healthFactor?: number | null;
  isLoading?: boolean;
  indexerError?: Error | null;
  positionError?: Error | null;
  isPositionUnavailable?: boolean;
  healthFactorReceivedAt?: number;
}

/** When the default Spoke price last changed; the default position read is newer. */
const SPOKE_PRICE_CHANGED_AT = 1_000_000;
/** "Now" in these tests: the default position read is 5s old. */
const NOW = SPOKE_PRICE_CHANGED_AT + 10_000;
/** Past the 90s position staleness threshold, measured from the default read. */
const STALE_NOW = SPOKE_PRICE_CHANGED_AT + 5_000 + 91_000;

function setDashboardState(overrides: DashboardStateOverrides = {}) {
  mockUseDashboardState.mockReturnValue({
    collateralVaults: [makeVault(VAULT_A, 0.5, 0), makeVault(VAULT_B, 0.5, 1)],
    debtValueUsd: 30_000,
    borrowedAssets: [],
    healthFactor: 2.0,
    isLoading: false,
    indexerError: null,
    positionError: null,
    isPositionUnavailable: false,
    healthFactorReceivedAt: SPOKE_PRICE_CHANGED_AT + 5_000,
    ...overrides,
  });
}

function setHappyPrices() {
  mockUsePrices.mockReturnValue({
    prices: { BTC: 60_000 },
    metadata: { BTC: { isStale: false, fetchFailed: false } },
  });
}

// A flat bonus: 105% at every health factor.
const FLAT_BONUS_CURVE = {
  healthFactorForMaxBonus: 0n,
  liquidationBonusFactor: 10_000n,
  maxLiquidationBonus: 10_500n,
};

function setSpokeBtcPrice(priceUsd: number) {
  mockUseAaveReservePrice.mockReturnValue({
    priceUsd,
    isLoading: false,
    isPriceStale: false,
    error: null,
    priceChangedAt: SPOKE_PRICE_CHANGED_AT,
  });
}

function setHappySplitParams() {
  mockUseVaultSplitParams.mockReturnValue({
    params: {
      THF: 1.1,
      expectedHF: 0.95,
      CF: 0.7,
      LB: 1.05,
      bonusCurve: FLAT_BONUS_CURVE,
      maxLB: 1.05,
    },
    isLoading: false,
  });
}

function setPegInConfig() {
  mockUseQuery.mockReturnValue({
    data: { minimumPegInAmount: 5_460_000n },
    isLoading: false,
  });
}

describe("usePositionNotifications — live-HF urgency guardrail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    setHappyPrices();
    setSpokeBtcPrice(60_000);
    setHappySplitParams();
    setPegInConfig();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("detects WBTC debt when WBTC is the only borrowed asset", () => {
    setDashboardState({ borrowedAssets: [{ symbol: "WBTC" }] });
    const warnings = renderHook(() => usePositionNotifications(USER)).result
      .current.result?.warnings;
    expect(warnings?.some((w) => w.type === "wbtc-debt")).toBe(true);
  });

  it("detects WBTC debt alongside USDC debt", () => {
    setDashboardState({
      borrowedAssets: [{ symbol: "WBTC" }, { symbol: "USDC" }],
    });
    const warnings = renderHook(() => usePositionNotifications(USER)).result
      .current.result?.warnings;
    expect(warnings?.some((w) => w.type === "wbtc-debt")).toBe(true);
  });

  it("does not detect WBTC debt when only USDC is borrowed", () => {
    setDashboardState({ borrowedAssets: [{ symbol: "USDC" }] });
    const warnings = renderHook(() => usePositionNotifications(USER)).result
      .current.result?.warnings;
    expect(warnings?.some((w) => w.type === "wbtc-debt")).toBe(false);
  });

  it("does not detect WBTC debt without borrowed assets", () => {
    setDashboardState({ borrowedAssets: [] });
    const warnings = renderHook(() => usePositionNotifications(USER)).result
      .current.result?.warnings;
    expect(warnings?.some((w) => w.type === "wbtc-debt")).toBe(false);
  });

  it("passes the protocol minimum peg-in to the calculator in BTC", () => {
    setDashboardState();

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.params?.minPeginBtc).toBe(0.0546);
    expect(result.current.reorderVerificationContext?.minPeginBtc).toBe(0.0546);
  });

  it("still computes every warning, unfloored, when the peg-in configuration read fails", () => {
    setDashboardState();
    mockUseQuery.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error("RPC failure"),
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("ready");
    expect(result.current.result).not.toBeNull();
    expect(result.current.params?.minPeginBtc).toBeNull();
  });

  it("reports params-unavailable when the split-parameter read has failed", () => {
    setDashboardState();
    mockUseVaultSplitParams.mockReturnValue({
      params: null,
      isLoading: false,
      error: new RangeError("healthFactorForMaxBonus out of range"),
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("params-unavailable");
    expect(result.current.result).toBeNull();
  });

  it("reports params-unavailable when the read succeeded but the bonus curve is out of range", () => {
    // The shape a bad curve actually produces now: params present, collateral
    // factor intact for the borrow and repay pre-sign checks, and no query
    // error — only the bonus is missing. Keyed on the value, so an empty
    // reason string cannot strand this on "loading".
    setDashboardState();
    mockUseVaultSplitParams.mockReturnValue({
      params: {
        THF: 1.08,
        expectedHF: 0.99,
        CF: 0.78,
        LB: null,
        bonusCurve: null,
        lbUnavailableReason: "",
        maxLB: 1.0555,
      },
      isLoading: false,
      error: null,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("params-unavailable");
    expect(result.current.result).toBeNull();
  });

  it("hands the Spoke's bonus curve to the calculator and the reorder guard", () => {
    setDashboardState();
    setHappySplitParams();

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.params?.bonusCurve).toBe(FLAT_BONUS_CURVE);
    expect(result.current.reorderVerificationContext?.bonusCurve).toBe(
      FLAT_BONUS_CURVE,
    );
  });

  it("reports no-vaults rather than params-unavailable when there is nothing to warn about", () => {
    setDashboardState({ collateralVaults: [] });
    mockUseVaultSplitParams.mockReturnValue({
      params: null,
      isLoading: false,
      error: new RangeError("healthFactorForMaxBonus out of range"),
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("no-vaults");
  });

  it("reports no-vaults rather than stale-price when a depositor without active vaults has a stale price", () => {
    setDashboardState({ collateralVaults: [], debtValueUsd: 0 });
    mockUsePrices.mockReturnValue({
      prices: { BTC: 60_000 },
      metadata: { BTC: { isStale: true, fetchFailed: false } },
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("no-vaults");
  });

  it("reports stale-price for a position with active vaults when the price is stale", () => {
    setDashboardState();
    mockUsePrices.mockReturnValue({
      prices: { BTC: 60_000 },
      metadata: { BTC: { isStale: true, fetchFailed: false } },
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("stale-price");
    expect(result.current.result).toBeNull();
  });

  it("stays loading while the split-parameter read is still in flight", () => {
    setDashboardState();
    mockUseVaultSplitParams.mockReturnValue({
      params: null,
      isLoading: true,
      error: null,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("loading");
  });

  it("stays loading until the peg-in configuration has loaded", () => {
    setDashboardState();
    mockUseQuery.mockReturnValue({ data: undefined, isLoading: true });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("loading");
    expect(result.current.result).toBeNull();
  });

  it("forces the returned live warning itself into the result when live HF is below 1.0", () => {
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      // Tiny debt → calculator alone would not flag urgent.
      debtValueUsd: 100,
      healthFactor: 0.95,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("ready");
    expect(result.current.liveUrgentWarning).not.toBeNull();
    // Same object, not a copy: the top banner compares by reference.
    expect(result.current.result?.warnings[0]).toBe(
      result.current.liveUrgentWarning,
    );
  });

  it("titles a live health factor of 0.996 as 0.99, not as the 1.00 threshold", () => {
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 100,
      healthFactor: 0.996,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.liveUrgentWarning?.title).toBe(
      COPY.liquidationWarnings.liveHealthFactor.title("0.99"),
    );
  });

  it("forces an urgent warning when live HF is just inside the calculator's urgent band", () => {
    // The calculator is urgent within 5% of liquidation: HF below
    // 1 / 0.95 ≈ 1.0526.
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 100,
      healthFactor: 1.052,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(
      result.current.result?.warnings.some((w) => w.type === "urgent"),
    ).toBe(true);
  });

  it("does not force an urgent warning when live HF is just outside the calculator's urgent band", () => {
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 100,
      healthFactor: 1.053,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.liveUrgentWarning).toBeNull();
  });

  it("keeps only the calculator's approaching warning when the live HF is exactly 1.0", () => {
    // Large debt → calculator's own URGENT_DISTANCE_PCT rule fires (4.8%
    // away). The Spoke cannot liquidate at exactly 1.0, so its warning does
    // not replace the calculator's.
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 40_000,
      healthFactor: 1.0,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    const urgentTitles = result.current.result?.warnings
      .filter((w) => w.type === "urgent")
      .map((w) => w.title);
    expect(urgentTitles).toEqual([
      COPY.liquidationWarnings.urgent.approachingTitle("4.8"),
    ]);
  });

  it("replaces the calculator's approaching warning with the live warning when the live HF is below 1.0", () => {
    // The calculator still sees a 4.8% buffer at the $60k Spoke price while
    // the Spoke's health factor already allows liquidation.
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 40_000,
      healthFactor: 0.98,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    const warnings = result.current.result?.warnings;
    // Only the calculator's urgent warning is replaced: the single-vault cliff
    // warning, which carries the add-BTC action, stays.
    expect(warnings?.map((w) => w.type)).toEqual(["urgent", "cliff"]);
    expect(warnings?.[0]).toBe(result.current.liveUrgentWarning);
  });

  it("keeps the calculator's liquidatable warning when the live HF is also below 1.0", () => {
    // Debt above the collateral's borrowing power at the $60k Spoke price →
    // the calculator itself says liquidation can trigger now.
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 43_000,
      healthFactor: 0.98,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    const urgentTitles = result.current.result?.warnings
      .filter((w) => w.type === "urgent")
      .map((w) => w.title);
    expect(urgentTitles).toEqual([
      COPY.liquidationWarnings.urgent.liquidatableTitle,
    ]);
  });

  it("does not force urgent for a healthy live HF", () => {
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 100,
      healthFactor: 2.0,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(
      result.current.result?.warnings.some((w) => w.type === "urgent"),
    ).toBe(false);
  });

  it("returns ready with no spurious warnings when HF is healthy", () => {
    setDashboardState({
      collateralVaults: [
        makeVault(VAULT_A, 0.5, 0),
        makeVault(VAULT_B, 0.5, 1),
      ],
      debtValueUsd: 100,
      healthFactor: 5.0,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("ready");
    expect(
      result.current.result?.warnings.some((w) => w.type === "urgent"),
    ).toBe(false);
  });

  // Optimistic activating rows are collateral the contract has not seen yet.
  // Counting them inflates the collateral the cascade thinks is seizable, which
  // pushes every liquidation price DOWN — the position reads safer than it is.
  it("excludes optimistic activating vaults from the calculator inputs", () => {
    const activating: CollateralVaultEntry = {
      ...makeVault(VAULT_B, 5, Number.MAX_SAFE_INTEGER),
      lifecycle: "activating",
    };
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 0.5, 0), activating],
      debtValueUsd: 30_000,
      borrowedAssets: [],
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("ready");
    expect(result.current.params?.vaults.map((v) => v.id)).toEqual([VAULT_A]);
    // The sentinel index would otherwise surface as "Vault 9007199254740992".
    expect(result.current.params?.vaults.map((v) => v.name)).toEqual([
      "BTCVault 1",
    ]);
  });

  it("excludes a withdrawing vault from the calculator inputs", () => {
    const withdrawing: CollateralVaultEntry = {
      ...makeVault(VAULT_B, 5, 1),
      lifecycle: "withdrawing",
    };
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 0.5, 0), withdrawing],
      debtValueUsd: 30_000,
      borrowedAssets: [],
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("ready");
    expect(result.current.params?.vaults.map((v) => v.id)).toEqual([VAULT_A]);
    expect(result.current.params?.vaults.map((v) => v.btc)).toEqual([0.5]);
  });

  it("reports no vaults when every collateral row is still activating", () => {
    setDashboardState({
      collateralVaults: [
        { ...makeVault(VAULT_A, 0.5, 0), lifecycle: "activating" },
      ],
      debtValueUsd: 30_000,
      borrowedAssets: [],
      healthFactor: 0.95,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("no-vaults");
    expect(result.current.result).toBeNull();
    expect(result.current.params).toBeNull();
    expect(result.current.reorderVerificationContext).toBeNull();
    expect(result.current.liveUrgentWarning?.type).toBe("urgent");
  });

  it.each([
    { collateralVaults: [] },
    { collateralVaults: [makeVault(VAULT_A, 0.5, 0)] },
  ])(
    "keeps the live warning without calculations when indexed rows are incomplete: $collateralVaults.length indexed rows",
    ({ collateralVaults }) => {
      setDashboardState({
        collateralVaults,
        healthFactor: 0.95,
        indexerError: new Error("Indexed collateral is incomplete"),
      });

      const { result } = renderHook(() => usePositionNotifications(USER));

      expect(result.current.status).toBe("incomplete-position");
      expect(result.current.result).toBeNull();
      expect(result.current.params).toBeNull();
      expect(result.current.reorderVerificationContext).toBeNull();
      expect(result.current.liveUrgentWarning?.type).toBe("urgent");
    },
  );

  it("does not create a live warning without a health factor", () => {
    setDashboardState({ healthFactor: null, collateralVaults: [] });
    const { result } = renderHook(() => usePositionNotifications(USER));
    expect(result.current.liveUrgentWarning).toBeNull();
  });

  it("prices the cascade at the Spoke oracle's BTC price, not the dApp's Chainlink read", () => {
    // 1 BTC at a 0.8 collateral factor against $40k of debt liquidates at
    // $50k. The dApp's Chainlink read says $50k; the Spoke values BTC at $75k.
    mockUsePrices.mockReturnValue({
      prices: { BTC: 50_000 },
      metadata: { BTC: { isStale: false, fetchFailed: false } },
    });
    setSpokeBtcPrice(75_000);
    mockUseVaultSplitParams.mockReturnValue({
      params: {
        THF: 1.1,
        expectedHF: 0.95,
        CF: 0.8,
        LB: 1.05,
        bonusCurve: FLAT_BONUS_CURVE,
        maxLB: 1.05,
      },
      isLoading: false,
    });
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 40_000,
      healthFactor: 1.5,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(mockUseAaveReservePrice).toHaveBeenCalledWith({
      spokeAddress: SPOKE,
      reserveId: VBTC_RESERVE_ID,
    });
    expect(result.current.params?.btcPrice).toBe(75_000);
    expect(result.current.reorderVerificationContext?.btcPrice).toBe(75_000);
    expect(
      result.current.result?.warnings.some((w) => w.type === "urgent"),
    ).toBe(false);
  });

  it("drops the calculator's urgent warning when a fresh live HF is outside the urgent band", () => {
    // The calculator's price puts this position exactly at its $50k
    // liquidation price, while the Spoke's newer read says health factor 1.5.
    setSpokeBtcPrice(50_000);
    mockUseVaultSplitParams.mockReturnValue({
      params: {
        THF: 1.1,
        expectedHF: 0.95,
        CF: 0.8,
        LB: 1.05,
        bonusCurve: FLAT_BONUS_CURVE,
        maxLB: 1.05,
      },
      isLoading: false,
    });
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 40_000,
      healthFactor: 1.5,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.result?.warnings.map((w) => w.type)).toEqual([
      "cliff",
    ]);
  });

  // At $90,000 the calculator has both vaults going in a gapped first event. The
  // Spoke's reading can be higher while a newly added vault waits to be indexed.
  describe("a gapped first event", () => {
    function setGappedPosition(healthFactor: number) {
      setSpokeBtcPrice(90_000);
      mockUseVaultSplitParams.mockReturnValue({
        params: {
          THF: 1.1,
          expectedHF: 0.95,
          CF: 0.75,
          LB: 1.05,
          bonusCurve: FLAT_BONUS_CURVE,
          maxLB: 1.05,
        },
        isLoading: false,
      });
      setDashboardState({
        collateralVaults: [
          makeVault(VAULT_A, 0.3, 0),
          makeVault(VAULT_B, 0.7, 1),
        ],
        debtValueUsd: 100_000,
        healthFactor,
      });
    }

    it("stays priced at its trigger when a fresh live HF outside the urgent band overrules it", () => {
      setGappedPosition(1.5);

      const { result } = renderHook(() => usePositionNotifications(USER));

      const first = result.current.result?.groups[0];
      expect(first?.executionPrice).toBe(first?.liquidationPrice);
      expect(first?.debtRepaid).toBe(100_000);
    });

    it("stays priced at its trigger when a fresh live HF inside the urgent band overrules it", () => {
      setGappedPosition(1.02);

      const { result } = renderHook(() => usePositionNotifications(USER));

      const first = result.current.result?.groups[0];
      expect(first?.executionPrice).toBe(first?.liquidationPrice);
    });

    it("gives the live warning and the trigger-priced advice when a fresh live HF inside the urgent band overrules it", () => {
      setGappedPosition(1.02);

      const { result } = renderHook(() => usePositionNotifications(USER));

      const warnings = result.current.result?.warnings;
      expect(warnings?.map((w) => w.type)).toEqual(["urgent", "reorder"]);
      expect(warnings?.[0]).toBe(result.current.liveUrgentWarning);
    });

    // The state where the banner used to go empty: the reorder card is back, and
    // with it how the last reorder ended.
    it("offers the better order when a fresh live HF outside the urgent band overrules it", () => {
      setGappedPosition(1.5);

      const { result } = renderHook(() => usePositionNotifications(USER));

      const state = deriveBannerState(result.current.result!);
      expect(state.severity).toBe("soft");
      expect(state.primaryWarning?.type).toBe("reorder");
      expect(state.suggestReorder).toBe(true);
    });

    it("stays priced at the market when the live HF read is too old to overrule it", () => {
      vi.setSystemTime(STALE_NOW);
      setGappedPosition(1.5);

      const { result } = renderHook(() => usePositionNotifications(USER));

      expect(result.current.result?.groups[0].executionPrice).toBe(90_000);
      expect(result.current.result?.warnings.map((w) => w.type)).toEqual([
        "urgent",
        "cliff",
      ]);
    });

    it("stays priced at the market when the live HF also reads below 1", () => {
      setGappedPosition(0.9);

      const { result } = renderHook(() => usePositionNotifications(USER));

      expect(result.current.result?.groups[0].executionPrice).toBe(90_000);
    });

    it("stays priced at its trigger on a single vault when a fresh live HF overrules it", () => {
      setGappedPosition(1.5);
      setDashboardState({
        collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
        debtValueUsd: 100_000,
        healthFactor: 1.5,
      });

      const { result } = renderHook(() => usePositionNotifications(USER));

      const first = result.current.result?.groups[0];
      expect(first?.executionPrice).toBe(first?.liquidationPrice);
      expect(result.current.result?.warnings.map((w) => w.type)).toEqual([
        "cliff",
      ]);
    });
  });

  it("keeps the calculator's urgent warning when the live HF read is older than the staleness threshold", () => {
    vi.setSystemTime(STALE_NOW);
    setSpokeBtcPrice(50_000);
    mockUseVaultSplitParams.mockReturnValue({
      params: {
        THF: 1.1,
        expectedHF: 0.95,
        CF: 0.8,
        LB: 1.05,
        bonusCurve: FLAT_BONUS_CURVE,
        maxLB: 1.05,
      },
      isLoading: false,
    });
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 40_000,
      healthFactor: 1.5,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    const urgentTitles = result.current.result?.warnings
      .filter((w) => w.type === "urgent")
      .map((w) => w.title);
    expect(urgentTitles).toEqual([
      COPY.liquidationWarnings.urgent.liquidatableTitle,
    ]);
  });

  it("keeps the calculator's urgent warning when the last position refetch failed", () => {
    setSpokeBtcPrice(50_000);
    mockUseVaultSplitParams.mockReturnValue({
      params: {
        THF: 1.1,
        expectedHF: 0.95,
        CF: 0.8,
        LB: 1.05,
        bonusCurve: FLAT_BONUS_CURVE,
        maxLB: 1.05,
      },
      isLoading: false,
    });
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 40_000,
      healthFactor: 1.5,
      positionError: new Error("RPC failure"),
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    const urgentTitles = result.current.result?.warnings
      .filter((w) => w.type === "urgent")
      .map((w) => w.title);
    expect(urgentTitles).toEqual([
      COPY.liquidationWarnings.urgent.liquidatableTitle,
    ]);
  });

  it("keeps the calculator's urgent warning while a refocused tab refetches its hour-old live HF", () => {
    // Back from a hidden tab, the Spoke price has landed at $50k while the
    // position refetch is still in flight: the cached health factor of 1.5
    // was read an hour earlier.
    setSpokeBtcPrice(50_000);
    mockUseVaultSplitParams.mockReturnValue({
      params: {
        THF: 1.1,
        expectedHF: 0.95,
        CF: 0.8,
        LB: 1.05,
        bonusCurve: FLAT_BONUS_CURVE,
        maxLB: 1.05,
      },
      isLoading: false,
    });
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 40_000,
      healthFactor: 1.5,
      healthFactorReceivedAt: SPOKE_PRICE_CHANGED_AT - 3_600_000,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    const urgentTitles = result.current.result?.warnings
      .filter((w) => w.type === "urgent")
      .map((w) => w.title);
    expect(urgentTitles).toEqual([
      COPY.liquidationWarnings.urgent.liquidatableTitle,
    ]);
  });

  it("keeps the calculator's urgent warning when the live HF was read before the Spoke price last changed", () => {
    // Positions poll every 30s and the price every minute: a health factor
    // read 20s before the price moved is not stale, but is older.
    setSpokeBtcPrice(50_000);
    mockUseVaultSplitParams.mockReturnValue({
      params: {
        THF: 1.1,
        expectedHF: 0.95,
        CF: 0.8,
        LB: 1.05,
        bonusCurve: FLAT_BONUS_CURVE,
        maxLB: 1.05,
      },
      isLoading: false,
    });
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 40_000,
      healthFactor: 1.5,
      healthFactorReceivedAt: SPOKE_PRICE_CHANGED_AT - 20_000,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    const urgentTitles = result.current.result?.warnings
      .filter((w) => w.type === "urgent")
      .map((w) => w.title);
    expect(urgentTitles).toEqual([
      COPY.liquidationWarnings.urgent.liquidatableTitle,
    ]);
  });

  it("drops the calculator's urgent warning from a dust position when a fresh live HF is outside the urgent band", () => {
    // 0.01 BTC against $350 of debt at a 0.7 collateral factor liquidates at
    // $50k, the calculator's price. A dust position only shows with an urgent
    // warning, so dropping it hides the banner.
    setSpokeBtcPrice(50_000);
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 0.01, 0)],
      debtValueUsd: 350,
      healthFactor: 1.5,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.result?.warnings.map((w) => w.type)).toEqual([
      "dust",
    ]);
  });

  it("replaces the calculator's liquidatable warning with the live warning when a fresh live HF is at or above 1.0", () => {
    // $43k of debt against 1 BTC at a 0.7 collateral factor is past its
    // ~$61.4k liquidation price at $60k, while the Spoke reads 1.02 and
    // cannot liquidate yet.
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 43_000,
      healthFactor: 1.02,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    const warnings = result.current.result?.warnings;
    expect(warnings?.map((w) => w.type)).toEqual(["urgent", "cliff"]);
    expect(warnings?.[0]).toBe(result.current.liveUrgentWarning);
  });

  it("keeps the calculator's liquidatable warning when the live HF at or above 1.0 is stale", () => {
    vi.setSystemTime(STALE_NOW);
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 43_000,
      healthFactor: 1.02,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    const urgentTitles = result.current.result?.warnings
      .filter((w) => w.type === "urgent")
      .map((w) => w.title);
    expect(urgentTitles).toEqual([
      COPY.liquidationWarnings.urgent.liquidatableTitle,
    ]);
  });

  it("still adds the live warning from a stale live HF read", () => {
    vi.setSystemTime(STALE_NOW);
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 100,
      healthFactor: 0.95,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.result?.warnings[0]).toBe(
      result.current.liveUrgentWarning,
    );
  });

  it("reports stale-price when the Spoke oracle price read fails while Chainlink is healthy", () => {
    setDashboardState();
    mockUseAaveReservePrice.mockReturnValue({
      priceUsd: null,
      isLoading: false,
      isPriceStale: false,
      error: new Error("execution reverted"),
      priceChangedAt: 0,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("stale-price");
    expect(result.current.result).toBeNull();
    expect(result.current.params).toBeNull();
    expect(result.current.reorderVerificationContext).toBeNull();
  });

  it("stays loading while the Spoke oracle price is loading", () => {
    setDashboardState();
    mockUseAaveReservePrice.mockReturnValue({
      priceUsd: null,
      isLoading: true,
      isPriceStale: false,
      error: null,
      priceChangedAt: 0,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("loading");
    expect(result.current.result).toBeNull();
  });

  it("stays loading while the Spoke oracle price is a carried-over placeholder", () => {
    setDashboardState();
    mockUseAaveReservePrice.mockReturnValue({
      priceUsd: 58_000,
      isLoading: false,
      isPriceStale: true,
      error: null,
      priceChangedAt: 0,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("loading");
    expect(result.current.result).toBeNull();
  });

  it("exposes the Spoke BTC price, not the Chainlink one, for a depositor with no active vaults", () => {
    mockUsePrices.mockReturnValue({
      prices: { BTC: 50_000 },
      metadata: { BTC: { isStale: false, fetchFailed: false } },
    });
    setDashboardState({ collateralVaults: [], debtValueUsd: 0 });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("no-vaults");
    expect(result.current.btcPriceUsd).toBe(60_000);
  });

  it("withholds the Spoke BTC price while the Chainlink round is stale", () => {
    setDashboardState({ collateralVaults: [], debtValueUsd: 0 });
    mockUsePrices.mockReturnValue({
      prices: { BTC: 60_000 },
      metadata: { BTC: { isStale: true, fetchFailed: false } },
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.btcPriceUsd).toBeNull();
  });
});

describe("usePositionNotifications — position unavailable", () => {
  // A cached position is only ever unavailable with its last read failed.
  const CACHED_READ_FAILING = {
    isPositionUnavailable: true,
    positionError: new Error("RPC failure"),
  };

  // 1 BTC against $40k of debt at a 0.8 collateral factor liquidates at $50k,
  // the Spoke's price, while the cached health factor still reads 1.5.
  function setCalculatorUrgentPosition(
    overrides: DashboardStateOverrides = {},
  ) {
    setSpokeBtcPrice(50_000);
    mockUseVaultSplitParams.mockReturnValue({
      params: {
        THF: 1.1,
        expectedHF: 0.95,
        CF: 0.8,
        LB: 1.05,
        bonusCurve: FLAT_BONUS_CURVE,
        maxLB: 1.05,
      },
      isLoading: false,
    });
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 40_000,
      healthFactor: 1.5,
      ...overrides,
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    setHappyPrices();
    setSpokeBtcPrice(60_000);
    setHappySplitParams();
    setPegInConfig();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports position-unavailable, not no-vaults, when the first read failed", () => {
    setDashboardState({
      collateralVaults: [],
      debtValueUsd: 0,
      healthFactor: null,
      isPositionUnavailable: true,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("position-unavailable");
    expect(result.current.result).toBeNull();
    expect(result.current.liveUrgentWarning).toBeNull();
  });

  it("reports position-unavailable, not loading, while the next poll retries that read", () => {
    setDashboardState({
      collateralVaults: [],
      debtValueUsd: 0,
      healthFactor: null,
      isLoading: true,
      isPositionUnavailable: true,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("position-unavailable");
  });

  it("reports position-unavailable, not stale-price, when the price read fails too", () => {
    setDashboardState(CACHED_READ_FAILING);
    mockUsePrices.mockReturnValue({
      prices: { BTC: 60_000 },
      metadata: { BTC: { isStale: false, fetchFailed: true } },
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("position-unavailable");
    expect(result.current.result).toBeNull();
  });

  it("withholds a cached position's advice and everything built on its debt", () => {
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
    });
    const { result, rerender } = renderHook(() =>
      usePositionNotifications(USER),
    );
    expect(result.current.status).toBe("ready");
    expect(result.current.result?.warnings.map((w) => w.type)).toEqual([
      "cliff",
    ]);
    expect(result.current.params).not.toBeNull();
    expect(result.current.reorderVerificationContext).not.toBeNull();

    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      ...CACHED_READ_FAILING,
    });
    rerender();

    expect(result.current.status).toBe("position-unavailable");
    expect(result.current.result).toBeNull();
    expect(result.current.params).toBeNull();
    expect(result.current.reorderVerificationContext).toBeNull();
  });

  it("keeps only the calculator's urgent warning from a cached position", () => {
    setCalculatorUrgentPosition(CACHED_READ_FAILING);

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("position-unavailable");
    expect(result.current.result?.warnings.map((w) => w.title)).toEqual([
      COPY.liquidationWarnings.urgent.liquidatableTitle,
    ]);
    // The top banner reads the first group's distance.
    expect(result.current.result?.groups.length).toBeGreaterThan(0);
    expect(result.current.params).toBeNull();
    expect(result.current.reorderVerificationContext).toBeNull();
  });

  it("offers no reorder alongside an urgent warning from a cached position", () => {
    // A smaller vault ahead of a larger one has a safer order to suggest.
    const vaults = [makeVault(VAULT_A, 0.35, 0), makeVault(VAULT_B, 0.65, 1)];
    setCalculatorUrgentPosition({ collateralVaults: vaults });
    const { result, rerender } = renderHook(() =>
      usePositionNotifications(USER),
    );
    expect(result.current.result?.optimalVaultOrder).not.toBeNull();

    setCalculatorUrgentPosition({
      collateralVaults: vaults,
      ...CACHED_READ_FAILING,
    });
    rerender();

    expect(result.current.result?.warnings.map((w) => w.type)).toEqual([
      "urgent",
    ]);
    expect(result.current.result?.optimalVaultOrder).toBeNull();
  });

  it("keeps the live warning from a cached position as the same object", () => {
    setDashboardState({
      collateralVaults: [makeVault(VAULT_A, 1.0, 0)],
      debtValueUsd: 100,
      healthFactor: 0.95,
      ...CACHED_READ_FAILING,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("position-unavailable");
    expect(result.current.result?.warnings).toEqual([
      result.current.liveUrgentWarning,
    ]);
    expect(result.current.result?.warnings[0]).toBe(
      result.current.liveUrgentWarning,
    );
  });

  it("keeps the live warning when nothing else can be calculated", () => {
    setDashboardState({
      debtValueUsd: 30_000,
      borrowedAssets: [],
      healthFactor: 1.02,
      ...CACHED_READ_FAILING,
    });
    mockUsePrices.mockReturnValue({
      prices: { BTC: 60_000 },
      metadata: { BTC: { isStale: true, fetchFailed: false } },
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("position-unavailable");
    expect(result.current.result).toBeNull();
    expect(result.current.liveUrgentWarning?.title).toBe(
      COPY.liquidationWarnings.liveHealthFactor.title("1.02"),
    );
  });

  it("returns to ready once a read succeeds", () => {
    setDashboardState(CACHED_READ_FAILING);
    const { result, rerender } = renderHook(() =>
      usePositionNotifications(USER),
    );
    expect(result.current.status).toBe("position-unavailable");

    setDashboardState();
    rerender();

    expect(result.current.status).toBe("ready");
    expect(result.current.params).not.toBeNull();
    expect(result.current.reorderVerificationContext).not.toBeNull();
  });
});

describe("usePositionNotifications — price-free orderParams", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setDashboardState();
    setHappyPrices();
    setSpokeBtcPrice(60_000);
    setHappySplitParams();
    setPegInConfig();
  });

  it("exposes orderParams under stale-price even though cascade params are null", () => {
    setDashboardState({
      collateralVaults: [
        makeVault(VAULT_A, 0.0143, 0),
        makeVault(VAULT_B, 0.0357, 1),
      ],
      debtValueUsd: 0,
    });
    mockUsePrices.mockReturnValue({
      prices: { BTC: 60_000 },
      metadata: { BTC: { isStale: true, fetchFailed: false } },
    });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("stale-price");
    expect(result.current.params).toBeNull();
    expect(result.current.orderParams).toEqual({
      vaults: [
        { id: VAULT_A, btc: 0.0143, name: "Vault 1" },
        { id: VAULT_B, btc: 0.0357, name: "Vault 2" },
      ],
      CF: 0.7,
      THF: 1.1,
      LB: 1.05,
      expectedHF: 0.95,
      totalDebtUsd: 0,
    });
  });

  it("exposes orderParams while BTC price and peg-in config are still loading", () => {
    setDashboardState({
      collateralVaults: [
        makeVault(VAULT_A, 0.0143, 0),
        makeVault(VAULT_B, 0.0357, 1),
      ],
      debtValueUsd: 0,
    });
    mockUseAaveReservePrice.mockReturnValue({
      priceUsd: null,
      isLoading: true,
      isPriceStale: true,
      error: null,
      priceChangedAt: SPOKE_PRICE_CHANGED_AT,
    });
    mockUseQuery.mockReturnValue({ data: undefined, isLoading: true });

    const { result } = renderHook(() => usePositionNotifications(USER));

    expect(result.current.status).toBe("loading");
    expect(result.current.params).toBeNull();
    expect(result.current.orderParams?.vaults).toHaveLength(2);
  });

  it("withholds orderParams when the position read is unavailable", () => {
    setDashboardState({
      collateralVaults: [
        makeVault(VAULT_A, 0.0143, 0),
        makeVault(VAULT_B, 0.0357, 1),
      ],
      isPositionUnavailable: true,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));
    expect(result.current.orderParams).toBeNull();
  });

  it("withholds orderParams when split risk LB is missing", () => {
    setDashboardState({
      collateralVaults: [
        makeVault(VAULT_A, 0.0143, 0),
        makeVault(VAULT_B, 0.0357, 1),
      ],
    });
    mockUseVaultSplitParams.mockReturnValue({
      params: {
        CF: 0.7,
        THF: 1.1,
        LB: null,
        bonusCurve: null,
        expectedHF: 0.95,
      },
      isLoading: false,
      error: null,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));
    expect(result.current.orderParams).toBeNull();
  });

  it("withholds orderParams when indexerError is present", () => {
    setDashboardState({
      collateralVaults: [
        makeVault(VAULT_A, 0.0143, 0),
        makeVault(VAULT_B, 0.0357, 1),
      ],
      indexerError: new Error("indexer unavailable"),
    });

    const { result } = renderHook(() => usePositionNotifications(USER));
    expect(result.current.orderParams).toBeNull();
  });

  it("withholds orderParams while dashboard state is loading", () => {
    setDashboardState({
      collateralVaults: [
        makeVault(VAULT_A, 0.0143, 0),
        makeVault(VAULT_B, 0.0357, 1),
      ],
      isLoading: true,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));
    expect(result.current.orderParams).toBeNull();
  });

  it("withholds orderParams while split risk parameters are loading", () => {
    setDashboardState({
      collateralVaults: [
        makeVault(VAULT_A, 0.0143, 0),
        makeVault(VAULT_B, 0.0357, 1),
      ],
    });
    mockUseVaultSplitParams.mockReturnValue({
      params: {
        THF: 1.1,
        expectedHF: 0.95,
        CF: 0.7,
        LB: 1.05,
        bonusCurve: FLAT_BONUS_CURVE,
        maxLB: 1.05,
      },
      isLoading: true,
    });

    const { result } = renderHook(() => usePositionNotifications(USER));
    expect(result.current.orderParams).toBeNull();
  });

  it("withholds orderParams when no wallet is connected", () => {
    setDashboardState({
      collateralVaults: [
        makeVault(VAULT_A, 0.0143, 0),
        makeVault(VAULT_B, 0.0357, 1),
      ],
    });

    const { result } = renderHook(() => usePositionNotifications(undefined));
    expect(result.current.orderParams).toBeNull();
  });

  it("excludes non-active vaults from orderParams", () => {
    const activatingVault = {
      ...makeVault(VAULT_B, 0.0357, Number.MAX_SAFE_INTEGER),
      lifecycle: "activating" as const,
    };
    const withdrawingVault = {
      ...makeVault(
        "0xcccc000000000000000000000000000000000000000000000000000000000003" as Hex,
        0.01,
        1,
      ),
      lifecycle: "withdrawing" as const,
    };
    setDashboardState({
      collateralVaults: [
        makeVault(VAULT_A, 0.0143, 0),
        activatingVault,
        withdrawingVault,
      ],
    });

    const { result } = renderHook(() => usePositionNotifications(USER));
    expect(result.current.orderParams?.vaults).toEqual([
      { id: VAULT_A, btc: 0.0143, name: "Vault 1" },
    ]);
  });

  it("returns null orderParams when no vaults are active", () => {
    const activatingVault = {
      ...makeVault(VAULT_B, 0.0357, Number.MAX_SAFE_INTEGER),
      lifecycle: "activating" as const,
    };
    const withdrawingVault = {
      ...makeVault(
        "0xcccc000000000000000000000000000000000000000000000000000000000003" as Hex,
        0.01,
        1,
      ),
      lifecycle: "withdrawing" as const,
    };
    setDashboardState({
      collateralVaults: [activatingVault, withdrawingVault],
    });

    const { result } = renderHook(() => usePositionNotifications(USER));
    expect(result.current.orderParams).toBeNull();
  });

  it("forwards live debtValueUsd on orderParams and updates it when debt changes", () => {
    const vaults = [
      makeVault(VAULT_A, 0.0143, 0),
      makeVault(VAULT_B, 0.0357, 1),
    ];
    setDashboardState({ collateralVaults: vaults, debtValueUsd: 1200 });

    const { result, rerender } = renderHook(() =>
      usePositionNotifications(USER),
    );
    expect(result.current.orderParams?.totalDebtUsd).toBe(1200);

    setDashboardState({ collateralVaults: vaults, debtValueUsd: 25_000 });
    rerender();
    expect(result.current.orderParams?.totalDebtUsd).toBe(25_000);
  });
});
