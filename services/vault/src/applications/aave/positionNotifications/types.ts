import type {
  CascadeVault,
  LiquidationBonusCurve,
} from "@babylonlabs-io/ts-sdk/tbv/integrations/aave";

export interface Vault extends CascadeVault {
  name: string;
}

export interface LiquidationGroup {
  index: number;
  vaults: Vault[];
  combinedBtc: number;
  /** The price at which the group's position reaches health factor 1. */
  liquidationPrice: number;
  /**
   * The trigger price, or the live price for a group below its trigger.
   */
  executionPrice: number;
  /**
   * The BTC price for the estimates on a path group: the trigger for a full
   * seizure, or the price at the expected health factor for a partial one.
   * Absent on a group below its trigger, which uses `executionPrice`.
   */
  valuationPrice?: number;
  distancePct: number;
  targetSeizureBtc: number;
  overSeizureBtc: number;
  /**
   * Every remaining vault is seized. The Spoke writes off any debt that the
   * seized BTC cannot cover.
   */
  isFullLiquidation: boolean;
  /**
   * The part of the repayment that the target seizure covers. On a full path
   * group this is the whole repayment.
   */
  debtToRepay: number;
  liquidatorProfitUsd: number;
  /** Total debt cleared this group */
  debtRepaid: number;
  /** The part of `debtRepaid` that over-seizure paid for. 0 on a full path group. */
  fairnessDebtRepay: number;
  /** Fairness payment to the borrower in USD, when the debt clears first */
  fairnessPaymentUsd: number;
  debtRemainingAfter: number;
  btcRemainingAfter: number;
}

export type WarningType =
  | "urgent"
  | "wbtc-debt"
  | "cliff"
  | "reorder"
  | "dust"
  | "weird-params"
  | "too-many-vaults";

export interface Warning {
  type: WarningType;
  title: string;
  detail: string;
  suggestion?: string;
  /**
   * "soft" = advisory. The banner renders these in a muted gray tone instead of
   * the default severity styling. Omit for standard severity.
   */
  tone?: "soft";
}

/**
 * Inputs the vault-order optimizer needs to judge a candidate queue order.
 * Independent of BTC price; carries live `totalDebtUsd` when available so
 * active-debt cascades match `calculate()` across `MIN_DEBT_THRESHOLD`, while
 * zero or dust debt falls back to a positive reference debt.
 */
export interface VaultOrderParams {
  vaults: Vault[];
  CF: number;
  /** Split target health factor (`VaultSplitParams.THF`) */
  THF: number;
  /** Liquidation bonus at `expectedHF` (`VaultSplitParams.LB`) */
  LB: number;
  /** Expected health factor at liquidation (`VaultSplitParams.expectedHF`) */
  expectedHF: number;
  /**
   * Live debt in USD when known. Values at or above the dust threshold are
   * passed to `simulateCascade` so long cascades match `calculate()`; zero,
   * dust, or omitted values use the positive reference debt instead.
   */
  totalDebtUsd?: number;
}

export interface CalculatorParams {
  /**
   * The market price now. A group whose trigger is above it is seized at this
   * price, since that liquidation can no longer execute any higher.
   */
  btcPrice: number;
  totalDebtUsd: number;
  hasWbtcDebt?: boolean;
  vaults: Vault[];
  CF: number;
  /** Split target health factor (`VaultSplitParams.THF`) */
  THF: number;
  /** Liquidation bonus at `expectedHF` (`VaultSplitParams.LB`) */
  LB: number;
  /**
   * The Spoke's bonus curve (`VaultSplitParams.bonusCurve`). A seizure below
   * its trigger reads the bonus here, at the health factor before that seizure.
   */
  bonusCurve: LiquidationBonusCurve;
  /** Expected health factor at liquidation (`VaultSplitParams.expectedHF`) */
  expectedHF: number;
  /**
   * Protocol minimum peg-in, in BTC. A suggested new vault is never smaller,
   * so the deposit form accepts the amount the banner pre-fills. `null` when
   * the peg-in configuration could not be read: suggestions are then not
   * floored, and every warning still renders.
   */
  minPeginBtc: number | null;
}

export interface CalculatorResult {
  groups: LiquidationGroup[];
  currentHF: number;
  collateralValue: number;
  targetSeizureBtc: number;
  warnings: Warning[];
  /**
   * The liquidation-optimal vault order the calculator settled on, or `null`
   * when no reorder strictly helps (or under invalid/dust params). Surfaced in
   * the reorder notification as the optimal-order chips and the "Apply Optimal
   * Order" action, unless the first event is already below its trigger, where
   * the contract would refuse the reorder. Re-derived by
   * `assertOptimalOrderMatchesOnChain` at every price.
   * (The reference calculator calls this `suggestedVaultOrder`.)
   */
  optimalVaultOrder: Vault[] | null;
  /**
   * Single-vault cliff only: exact size of a sacrificial vault to add at
   * position 1 so the existing vault becomes protected. Accounts for the new
   * vault increasing total BTC (and therefore target seizure). `null` when not
   * actionable (extreme params, or the amount would exceed the position).
   */
  suggestedNewVaultBtc: number | null;
}
