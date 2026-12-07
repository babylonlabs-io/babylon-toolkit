import { Hint, SubSection, Toggle } from "@babylonlabs-io/core-ui";

import {
  getHealthFactorColor,
  getHealthFactorStatusFromValue,
} from "@/applications/aave/utils";
import { HeartIcon } from "@/components/shared";
import { COPY } from "@/copy";
import type { HubIdentity } from "@/services/aave/hubRegistry";

import { MIN_HEALTH_FACTOR_FOR_BORROW } from "../../../../constants";
import { HubLabel } from "../../../HubLabel";

interface BorrowMetricsCardProps {
  /** Hub the selected reserve belongs to. */
  hub: HubIdentity;
  /** Formatted current available liquidity, or "–". */
  availableLiquidity: string;
  /**
   * Formatted post-borrow available liquidity. When set, the row shows
   * `current → projected`; omit it to show the current value alone.
   */
  availableLiquidityProjected?: string;
  /** Formatted current borrow APR, charges included, or "–". */
  borrowApr: string;
  /**
   * Formatted post-borrow borrow APR. When set, the row shows
   * `current → projected`; omit it to show the current value alone.
   */
  borrowAprProjected?: string;
  /** Formatted utilization percentage (borrowed / supplied), or "–". */
  utilization: string;
  healthFactor: string;
  healthFactorValue: number;
  healthFactorOriginal?: string;
  safeMode: boolean;
  safeModeDisabled?: boolean;
  onSafeModeChange: (enabled: boolean) => void;
}

const ROW_CLASS = "flex w-full items-center justify-between text-sm";
const DIVIDER_CLASS = "h-px w-full bg-secondary-strokeLight";

/**
 * Borrow metrics card. Available liquidity and Utilization show live values read
 * from the Aave Hub for the selected reserve, Borrow APR adds the charges a
 * borrower pays to the Hub's live rate, Health factor uses its real projected
 * value, and Safe mode sits beneath Health factor to control the borrow health
 * factor floor. Once an amount is entered, the Borrow APR and Available
 * liquidity rows render `current → projected` (the new borrow raises the
 * reserve's utilization), as does Health factor. Each figure falls back to the
 * empty placeholder ("–") while its read is loading or unavailable rather than
 * rendering a fabricated value. The Hub row names which hub's market these
 * figures describe, since one token can be borrowed from several.
 */
export function BorrowMetricsCard({
  hub,
  availableLiquidity,
  availableLiquidityProjected,
  borrowApr,
  borrowAprProjected,
  utilization,
  healthFactor,
  healthFactorValue,
  healthFactorOriginal,
  safeMode,
  safeModeDisabled = false,
  onSafeModeChange,
}: BorrowMetricsCardProps) {
  const status = getHealthFactorStatusFromValue(healthFactorValue);
  const color = getHealthFactorColor(status);

  return (
    <SubSection className="flex-col gap-4 !bg-secondary-highlight">
      <div className={ROW_CLASS}>
        <span className="text-accent-secondary">
          {COPY.loans.availableLiquidityLabel}
        </span>
        {availableLiquidityProjected ? (
          <span className="flex items-center gap-2 text-accent-primary">
            <span className="text-accent-secondary">{availableLiquidity}</span>
            <span className="text-accent-secondary">
              {COPY.common.valueTransitionArrow}
            </span>
            <span>{availableLiquidityProjected}</span>
          </span>
        ) : (
          <span className="text-accent-primary">{availableLiquidity}</span>
        )}
      </div>

      <div className={ROW_CLASS}>
        <span className="text-accent-secondary">{COPY.loans.hub.label}</span>
        <HubLabel hub={hub} className="text-accent-primary" />
      </div>

      <div className={DIVIDER_CLASS} />

      <div className={ROW_CLASS}>
        <div className="flex items-center gap-1 text-accent-secondary">
          {COPY.loans.borrowRateLabel}
          <Hint
            tooltip={COPY.loans.borrowAprTooltip}
            title={COPY.loans.borrowRateLabel}
          />
        </div>
        {borrowAprProjected ? (
          <span className="flex items-center gap-2 text-accent-primary">
            <span className="text-accent-secondary">{borrowApr}</span>
            <span className="text-accent-secondary">
              {COPY.common.valueTransitionArrow}
            </span>
            <span>{borrowAprProjected}</span>
          </span>
        ) : (
          <span className="text-accent-primary">{borrowApr}</span>
        )}
      </div>

      <div className={ROW_CLASS}>
        <div className="flex items-center gap-1 text-accent-secondary">
          {COPY.loans.utilizationLabel}
          <Hint
            tooltip={COPY.loans.utilizationTooltip}
            title={COPY.loans.utilizationLabel}
          />
        </div>
        <span className="text-accent-primary">{utilization}</span>
      </div>

      <div className={DIVIDER_CLASS} />

      <div className={ROW_CLASS}>
        <div className="flex items-center gap-1 text-accent-secondary">
          {COPY.loans.healthFactorLabel}
          <Hint
            tooltip={COPY.tooltips.healthFactor}
            title={COPY.loans.healthFactorLabel}
          />
        </div>
        <span className="flex items-center gap-2 text-accent-primary">
          {healthFactorOriginal ? (
            // Figma 10088:50958: the outgoing value reads as secondary text
            // and only the projected value carries the status colour and the
            // one heart.
            <span className="flex items-center gap-1">
              <span className="text-accent-secondary">
                {healthFactorOriginal}
              </span>
              <span className="text-accent-secondary">
                {COPY.common.valueTransitionArrow}
              </span>
              <span style={{ color }}>{healthFactor}</span>
              <HeartIcon color={color} className="size-[18px]" />
            </span>
          ) : (
            <span className="flex items-center gap-1">
              {healthFactor}
              <HeartIcon color={color} />
            </span>
          )}
        </span>
      </div>

      <div className={ROW_CLASS}>
        <div className="flex items-center gap-1 text-accent-secondary">
          {COPY.loans.borrow.safeMode}
          <Hint
            tooltip={COPY.loans.borrow.safeModeTooltip(
              MIN_HEALTH_FACTOR_FOR_BORROW,
            )}
            title={COPY.loans.borrow.safeMode}
          />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-accent-secondary">
            {safeMode
              ? COPY.loans.borrow.safeModeOn
              : COPY.loans.borrow.safeModeOff}
          </span>
          <Toggle
            aria-label={COPY.loans.borrow.safeModeToggle}
            value={safeMode}
            disabled={safeModeDisabled}
            onChange={onSafeModeChange}
          />
        </div>
      </div>
    </SubSection>
  );
}
