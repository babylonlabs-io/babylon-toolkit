import {
  AmountSlider,
  Card,
  Hint,
  InfoIcon,
  useIsTouchFirst,
} from "@babylonlabs-io/core-ui";
import { useMemo, useState } from "react";
import { IoInformationCircle } from "react-icons/io5";

import { DepositButton } from "@/components/shared";
import { getNetworkConfigBTC } from "@/config";
import { TWO_VAULT_SPLIT_DOCS_URL } from "@/constants";
import { COPY } from "@/copy";
import { depositService } from "@/services/deposit";
import type { DepositSplitUnavailableReason } from "@/services/deposit/vaultCap";
import type { VaultProviderListItem } from "@/types/vaultProvider";

import { CollateralFactorRow } from "./CollateralFactorRow";
import { DepositFeesBreakdown } from "./DepositFeesBreakdown";
import { FeesSection, type FeeRow } from "./FeesSection";
import { snapToSplitMinimum } from "./snapToSplitMinimum";
import { SuggestedDepositContainer } from "./SuggestedDepositContainer";
import {
  UtxoSplitSelectorV3,
  type TwoVaultSplitProps,
} from "./UtxoSplitSelectorV3";
import {
  VaultProviderSelectorV3,
  type VaultProviderSelectorProps,
} from "./VaultProviderSelectorV3";

const btcConfig = getNetworkConfigBTC();

// Deposit CTA: accent-primary (#CE6533) enabled, stroke-primary (#5A5A5A)
// disabled, 8px radius. core-ui's contained/primary button is slate blue with a
// 30%-opacity disabled state, so both states are overridden here rather than in
// the shared component.
const V3_CTA_CLASSES =
  "!rounded-lg !bg-secondary-main disabled:!bg-secondary-strokeDark disabled:!opacity-100";

export interface DepositAmountState {
  amount: string;
  amountSats: bigint;
  btcBalance: bigint;
  /** Total value of unconfirmed (in-mempool) UTXOs in satoshis. Display-only. */
  unconfirmedBalance: bigint;
  minDeposit: bigint;
  maxDeposit?: bigint;
  /**
   * Fee-adjusted maximum depositable amount in satoshis: the wallet balance
   * minus the BTC network fee (and the depositor claim value once a provider
   * is selected). The slider and the "Max" field cap at this value so the user
   * cannot select an amount that leaves no room for fees. Null while UTXOs or
   * fee rates are still loading.
   */
  maxDepositSats?: bigint | null;
  /**
   * Remaining application supply cap in satoshis (null = no cap or still
   * loading). Surfaced so the CTA mirrors `validateForm`'s capacity rejection
   * instead of silently no-op'ing on click.
   */
  effectiveRemaining: bigint | null;
  /** True when the supply-cap read errored — CTA must reflect this. */
  capUnavailable: boolean;
  suggestedAmountSats?: bigint | null;
}

export interface DepositFeeState {
  /**
   * Exact per-HTLC PegIn (activation) tx fee in satoshis. Null while the
   * WASM query is loading. The CTA must block submission while this is
   * null so the inflated-Max display window can't be submitted.
   */
  minPeginFee: bigint | null;
  /**
   * Terminal failure from the `computeMinPeginFee` WASM query. CTA surfaces
   * this as "Fee estimate unavailable" instead of an indefinite loading
   * state. Null while the query is healthy.
   */
  minPeginFeeError: Error | null;
  /** Terminal: the active protocol version isn't buildable by this app build. */
  appVersionUnsupported: boolean;
  /** Per-vault P2A anchor value; null while loading (CTA waits on it). */
  p2aAnchorValueSats: bigint | null;
  /**
   * BTC/USD price for the BTC-priced USD values on this form: the amount, max
   * to borrow and the BTC fee lines. Null when no usable price is available
   * (loading, stale round, failed fetch); max to borrow then shows `--`, and
   * the amount's USD value and the BTC fee-line USD suffixes are omitted. The
   * deposit fee's USD value is ETH-priced and unaffected.
   */
  btcPriceUsd: number | null;
  estimatedFeeSats: bigint | null;
  estimatedFeeRate: number;
  isLoadingFee: boolean;
  feeError: string | null;
  depositorClaimValue?: bigint;
  /**
   * Per-vault deposit amounts the protocol charges commission on. Used by
   * the fee breakdown so split deposits floor commission per vault.
   * `undefined` while a feasible split's per-vault amounts are loading.
   */
  commissionBaseValues?: readonly bigint[];
  /**
   * Terminal failure from the `computeMinClaimValue` WASM query. CTA surfaces
   * this as "Fee estimate unavailable" instead of an indefinite loading
   * state. Null while the query is healthy.
   */
  depositorClaimValueError: Error | null;
  /**
   * Total Ethereum registration (pegin) fee in wei for the selected provider.
   * Null while the read is loading or after it failed; the CTA waits on it.
   */
  protocolFeeWei: bigint | null;
  protocolFeeAmount?: string;
  protocolFeePrice?: string;
  protocolFeeIsError?: boolean;
  ethBalanceBlocked?: boolean;
  ethBalanceMessage?: string | null;
  onRefreshEthBalance?: () => void;
  feeRows?: FeeRow[];
}

export interface DepositProviderState {
  providers: VaultProviderListItem[];
  isLoadingProviders: boolean;
  selectedProvider: string;
  onProviderSelect: (providerId: string) => void;
}

export interface DepositWalletState {
  isWalletConnected: boolean;
  /**
   * True when the session is confirmed and Bitcoin is absent. Keeps the CTA
   * enabled so the click opens the Bitcoin prompt.
   */
  canConnectBtcWallet?: boolean;
  /**
   * True when the click-time wallet-liveness probe (or a prior reconnect
   * attempt) failed. Promotes the CTA from "Deposit" to "Reconnect Wallet";
   * the click handler upstream branches to the reconnect flow, or, with
   * `needsPageReload`, to a page reload.
   */
  hasWalletConnectionError?: boolean;
  /** True when the wallet extension stopped answering this page; the CTA becomes a page reload. */
  needsPageReload?: boolean;
  /**
   * Detail string for the current wallet connection error. Rendered inline
   * above the CTA so the user sees the underlying cause (locked extension,
   * permission revoked, account changed) instead of just the generic
   * "Reconnect Wallet" button label.
   */
  walletConnectionErrorMessage?: string | null;
  /**
   * True when the silent lock poll flagged the BTC wallet as locked. The CTA is
   * already promoted to a recovery action via `hasWalletConnectionError`; this
   * relabels it "Unlock Wallet to Deposit" (vs "Reconnect Wallet" for a
   * liveness failure) so the button matches what the user must do.
   */
  isWalletLocked?: boolean;
  /**
   * True while the click-time wallet liveness probe is running. Used to
   * disable the Deposit button so the user cannot double-trigger the check.
   */
  isVerifyingWallet?: boolean;
  /**
   * True while a reconnect attempt is in flight. Disables the CTA and
   * swaps its label to a progress indicator.
   */
  isReconnectingWallet?: boolean;
}

export interface DepositGatingState {
  isDepositDisabled: boolean;
  isGeoBlocked: boolean;
  isAddressBlocked: boolean;
  /** True if the address block comes only from a failed screening request. */
  isAddressScreeningUnavailable: boolean;
  /**
   * True when the chain says the connected Ethereum account is not on the
   * application's depositor allow-list, so the registration would revert —
   * disables the deposit CTA.
   */
  isDepositorNotAllowListed?: boolean;
  /**
   * True while the inscription (ordinals) check is still in flight. Blocks
   * submission so the user cannot deposit before the spendable set has been
   * filtered against inscriptions.
   */
  ordinalsCheckPending?: boolean;
  /**
   * True when even a single new vault would exceed the on-chain per-position
   * BTC Vault cap — disables the deposit CTA.
   */
  isVaultCapReached?: boolean;
  /**
   * True when the vault-count cap read terminally failed — fail closed (block
   * the CTA) so an at-cap user can't lock BTC only for activation to redeem it.
   */
  vaultCountCapUnavailable?: boolean;
  /**
   * True when no protocol-wide live-vault slot is free, so the registration
   * would revert — disables the deposit CTA.
   */
  isLiveVaultCapReached?: boolean;
  /**
   * Set when a single vault still fits but a 2-vault split is not on offer:
   * it would exceed a cap, or the split sizing rules refuse it
   * (`"split-sizing"`). The deposit proceeds as a single vault and we surface
   * the inline "split unavailable" hint. The reason picks which hint: only
   * the per-position cap can quote usage figures.
   */
  splitUnavailableReason?: DepositSplitUnavailableReason | null;
  /** Vault usage (used / cap), set only for the per-position reason. */
  vaultCapUsage?: { used: number; cap: number };
}

interface DepositFormProps {
  amountState: DepositAmountState;
  feeState: DepositFeeState;
  providerState: DepositProviderState;
  walletState: DepositWalletState;
  gatingState: DepositGatingState;
  /** CF at the reserve's current key, the one `borrow()` applies; null hides Max to Borrow. */
  collateralFactor?: number | null;
  twoVaultSplit?: TwoVaultSplitProps;
  fundingInputCapExceeded?: boolean;
  maxFundingInputCount: number;
  onAmountChange: (value: string) => void;
  onMaxClick: () => void;
  onDeposit: () => void;
}

export function DepositForm({
  amountState,
  feeState,
  providerState,
  walletState,
  gatingState,
  collateralFactor = null,
  twoVaultSplit,
  fundingInputCapExceeded = false,
  maxFundingInputCount,
  onAmountChange,
  onMaxClick,
  onDeposit,
}: DepositFormProps) {
  const {
    amount,
    amountSats,
    btcBalance,
    unconfirmedBalance,
    minDeposit,
    maxDeposit,
    maxDepositSats,
    effectiveRemaining,
    capUnavailable,
    suggestedAmountSats,
  } = amountState;
  const {
    minPeginFee,
    minPeginFeeError,
    appVersionUnsupported,
    p2aAnchorValueSats,
    btcPriceUsd,
    estimatedFeeSats,
    estimatedFeeRate,
    isLoadingFee,
    feeError,
    depositorClaimValue,
    commissionBaseValues,
    depositorClaimValueError,
    protocolFeeWei,
    protocolFeeAmount = "--",
    protocolFeePrice = "",
    protocolFeeIsError = false,
    ethBalanceBlocked = false,
    ethBalanceMessage = null,
    onRefreshEthBalance,
    feeRows,
  } = feeState;
  const { providers, isLoadingProviders, selectedProvider, onProviderSelect } =
    providerState;
  const {
    isWalletConnected,
    canConnectBtcWallet = false,
    hasWalletConnectionError = false,
    needsPageReload = false,
    walletConnectionErrorMessage = null,
    isWalletLocked = false,
    isVerifyingWallet = false,
    isReconnectingWallet = false,
  } = walletState;
  const {
    isDepositDisabled,
    isGeoBlocked,
    isAddressBlocked,
    isAddressScreeningUnavailable,
    isDepositorNotAllowListed = false,
    ordinalsCheckPending = false,
    isVaultCapReached = false,
    vaultCountCapUnavailable = false,
    isLiveVaultCapReached = false,
    splitUnavailableReason = null,
    vaultCapUsage,
  } = gatingState;
  const [openPanel, setOpenPanel] = useState<"split" | "provider" | null>(null);
  const touchFirst = useIsTouchFirst();
  const setPanelExpanded =
    (panel: "split" | "provider") => (expanded: boolean) =>
      setOpenPanel(expanded ? panel : null);
  const providerSelectorProps: VaultProviderSelectorProps = {
    providers,
    isLoadingProviders,
    selectedProvider,
    onProviderSelect,
    expanded: openPanel === "provider",
    onExpandedChange: setPanelExpanded("provider"),
  };
  // The depositable max is unknown until the fee estimate, UTXOs, and the
  // on-chain supply cap resolve. Until then we never fall back to the raw
  // balance, which would let the user select an amount above the real cap that
  // then strands above the max once it resolves.
  const isMaxResolved = maxDepositSats != null;
  const maxDepositLabel = !isMaxResolved
    ? `-- ${btcConfig.coinSymbol}`
    : `${Number(depositService.formatSatoshisToBtc(maxDepositSats))} ${btcConfig.coinSymbol}`;

  // The slider (not the amount input or Max button) is draggable whenever a
  // positive max has resolved. A max at or below the protocol minimum keeps
  // the slider interactive — every reachable amount is sub-minimum, but the
  // CTA already blocks those deposits, so the slider just mirrors manual
  // entry. Only the states with nothing to drag disable it: max still
  // loading (null) or cap-reached at 0.
  const hasDraggableRange = maxDepositSats != null && maxDepositSats > 0n;
  const sliderDisabled = !hasDraggableRange;

  // The slider operates in satoshis (integer values, 1-sat step) so the thumb
  // can land exactly on the max. When the max clears the protocol minimum,
  // start the slider at the minimum so dragging can never produce a
  // sub-minimum amount; when it doesn't, open the full 0..max range (the CTA
  // enforces the minimum). Fall back to 0 while disabled so the range stays
  // well-defined.
  const sliderMinSats =
    maxDepositSats != null && maxDepositSats > minDeposit
      ? Number(minDeposit)
      : 0;
  // Whenever the slider is enabled the rendered max equals the real max — no
  // synthetic over-shoot. The `+ 1` floor is purely a `(value - min) /
  // (max - min)` divide-by-zero guard for the disabled (min = 0, max ≤ 0)
  // states, where the slider isn't interactive anyway.
  const sliderMaxSats = Math.max(
    sliderMinSats + 1,
    Number(maxDepositSats ?? 0n),
  );
  const sliderValueSats = Number(amountSats);
  const minDepositForSplit = twoVaultSplit?.minDepositForSplit ?? 0n;
  const hasTwoVaultSplit = twoVaultSplit != null;
  const sliderSteps = useMemo(
    () =>
      hasTwoVaultSplit
        ? [
            {
              value: Number(minDepositForSplit),
              label: (
                <Hint
                  attachToChildren
                  title={COPY.deposit.form.splitSliderStepLabel}
                  tooltip={
                    <>
                      {COPY.deposit.form.splitTooLowTooltip}{" "}
                      <a
                        href={TWO_VAULT_SPLIT_DOCS_URL}
                        target={touchFirst ? undefined : "_blank"}
                        rel="noopener noreferrer"
                        className="text-secondary-main underline"
                        onClick={(event) => event.stopPropagation()}
                      >
                        {COPY.deposit.form.learnMore}
                      </a>
                    </>
                  }
                >
                  {COPY.deposit.form.splitSliderStepLabel}
                </Hint>
              ),
            },
          ]
        : [],
    [hasTwoVaultSplit, minDepositForSplit, touchFirst],
  );

  const handleSliderChange = (sats: number) => {
    const value = snapToSplitMinimum(sats, {
      splitMinSats: Number(minDepositForSplit),
      sliderMinSats,
      sliderMaxSats,
      currentSats: sliderValueSats,
    });
    onAmountChange(
      depositService.formatSatoshisToBtc(BigInt(Math.round(value))),
    );
  };

  const usdValue = useMemo(() => {
    if (btcPriceUsd === null || !amount || amount === "0") return "";
    const btcNum = parseFloat(amount);
    if (isNaN(btcNum)) return "";
    return `$${(btcNum * btcPriceUsd).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} USD`;
  }, [amount, btcPriceUsd]);

  const pendingConfirmationNotice =
    unconfirmedBalance > 0n ? (
      <span className="inline-flex items-center gap-1 text-accent-secondary">
        {COPY.deposit.form.pendingConfirmationNotice(
          `${depositService.formatSatoshisToBtc(unconfirmedBalance)} ${btcConfig.coinSymbol}`,
        )}
        <Hint
          tooltip={COPY.deposit.form.pendingConfirmationTooltip}
          icon={<InfoIcon size={16} className="text-accent-secondary" />}
        />
      </span>
    ) : null;

  // Commission (bps) shown for the selected provider. Drives the fee breakdown
  // and gates the CTA: a selected provider whose commission hasn't loaded
  // cannot be quoted, so the deposit must wait for it.
  const selectedProviderCommissionBps = providers.find(
    (provider) => provider.id === selectedProvider,
  )?.commissionBps;
  const commissionUnavailable =
    !!selectedProvider && selectedProviderCommissionBps === undefined;
  const pegInFeeUnavailable = !!selectedProvider && protocolFeeWei === null;

  const hasAmount = !!amount && amount !== "0";
  const isFeeError = hasAmount && !isLoadingFee && !!feeError;
  const feeDisabled =
    isLoadingFee ||
    estimatedFeeRate <= 0 ||
    !hasAmount ||
    !!feeError ||
    estimatedFeeSats === null;

  const cta = depositService.getDepositCtaState({
    amountSats,
    minDeposit,
    maxDeposit,
    maxDepositSats: maxDepositSats ?? null,
    effectiveRemaining,
    capUnavailable,
    isLiveVaultCapReached,
    minPeginFee,
    minPeginFeeError,
    appVersionUnsupported,
    p2aAnchorValueSats,
    depositorClaimValueError,
    btcBalance,
    estimatedFeeSats: estimatedFeeSats ?? undefined,
    depositorClaimValue,
    isDepositDisabled,
    isGeoBlocked,
    isAddressBlocked,
    isAddressScreeningUnavailable,
    isDepositorNotAllowListed,
    isWalletConnected,
    canConnectBtcWallet,
    hasProvider: !!selectedProvider,
    commissionUnavailable,
    pegInFeeUnavailable,
    isPegInFeeError: protocolFeeIsError,
    isFeeError,
    feeError,
    feeDisabled,
    ordinalsCheckPending,
    hasWalletConnectionError,
    needsPageReload,
    isReconnectingWallet,
    isWalletLocked,
    fundingInputCapExceeded,
  });

  return (
    <div className="flex w-full flex-col gap-4">
      <Card
        variant="filled"
        className="flex flex-col gap-4 !rounded-lg !border-0"
      >
        {/* Amount input with slider */}
        <AmountSlider
          amount={amount}
          currencyIcon={btcConfig.icon}
          currencyName={btcConfig.name}
          onAmountChange={(e) => onAmountChange(e.target.value)}
          sliderValue={sliderValueSats}
          sliderMin={sliderMinSats}
          sliderMax={sliderMaxSats}
          sliderStep={1}
          sliderSteps={sliderSteps}
          sliderSnapToSteps={false}
          sliderDisabled={sliderDisabled}
          onSliderChange={handleSliderChange}
          sliderVariant="primary"
          // Figma row: USD value on the left, balance + Max pill on the right.
          leftField={{
            value: !hasAmount ? COPY.common.zeroUsdValue : usdValue,
          }}
          rightField={{
            label: COPY.deposit.form.balanceLabel,
            value: maxDepositLabel,
          }}
          maxPosition="right"
          onMaxClick={onMaxClick}
          // Figma 10060:44801: the Max pill carries the contrast fill in both
          // themes so it reads as a button, not as text.
          maxButtonClassName="bg-background-contrast dark:bg-background-contrast"
          inputClassName="h-10 w-auto rounded-lg bg-background-contrast px-4 text-lg md:text-xl leading-[1.6] tracking-0.15 [field-sizing:content] focus:ring-1 focus:ring-accent-primary"
        />
        <div
          className={pendingConfirmationNotice ? "text-sm" : "sr-only"}
          role="status"
          aria-live="polite"
        >
          {pendingConfirmationNotice}
        </div>
        <CollateralFactorRow
          collateralFactor={collateralFactor}
          amountBtc={amount}
          btcPriceUsd={btcPriceUsd}
        />
        {fundingInputCapExceeded && (
          <div
            role="status"
            aria-live="polite"
            className="flex w-full items-center gap-2 rounded-lg border border-secondary-strokeLight px-4 py-2"
          >
            <IoInformationCircle
              size={18}
              className="shrink-0 text-secondary-contrast"
            />
            <span className="min-w-0 text-sm text-accent-secondary">
              {COPY.deposit.fundingInputCap.noticeBefore}
              <span className="text-accent-contrast">
                {COPY.deposit.fundingInputCap.noticeEmphasis(
                  maxFundingInputCount,
                )}
              </span>
              {COPY.deposit.fundingInputCap.noticeAfter}
            </span>
          </div>
        )}
        {suggestedAmountSats != null && (
          <SuggestedDepositContainer
            suggestedAmountLabel={`${Number(depositService.formatSatoshisToBtc(suggestedAmountSats))} ${btcConfig.coinSymbol}`}
            isSelected={amountSats === suggestedAmountSats}
            onSelect={() =>
              onAmountChange(
                depositService.formatSatoshisToBtc(suggestedAmountSats),
              )
            }
          />
        )}
        {/* A split is not on offer, so the deposit proceeds as a single
            BTCVault. Three unrelated caps, an unreadable split-parameter read,
            or the split sizing rules can cause this, and they need different
            explanations — the per-position cap can quote usage, the protocol
            caps apply even to an empty position. */}
        {splitUnavailableReason !== null && (
          <div
            role="status"
            aria-live="polite"
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-secondary-strokeLight px-3 py-2 text-center"
          >
            <IoInformationCircle
              size={18}
              className="mt-px shrink-0 text-accent-primary"
            />
            <span className="min-w-0 text-sm text-accent-secondary">
              {splitUnavailableReason === "split-params-unavailable"
                ? COPY.deposit.splitSizing.paramsUnavailable
                : splitUnavailableReason === "split-sizing"
                  ? COPY.deposit.splitSizing.unavailable
                  : splitUnavailableReason === "per-position" && vaultCapUsage
                    ? COPY.deposit.maxVaultsReached.splitUnavailable(
                        vaultCapUsage.used,
                        vaultCapUsage.cap,
                      )
                    : splitUnavailableReason === "live-vault-cap"
                      ? COPY.deposit.liveVaultCapReached.splitUnavailable
                      : COPY.deposit.maxVaultsReached
                          .splitUnavailableProtocolLimit}
            </span>
          </div>
        )}
      </Card>

      {twoVaultSplit && (
        <UtxoSplitSelectorV3
          twoVaultSplit={twoVaultSplit}
          expanded={openPanel === "split"}
          onExpandedChange={setPanelExpanded("split")}
        />
      )}

      <VaultProviderSelectorV3 {...providerSelectorProps} />

      {/* CTA button. A locked wallet shows no inline message — the relabeled CTA
          ("Unlock Wallet to Deposit") is the affordance. A liveness failure
          still surfaces its detail string so the user sees the underlying
          cause. */}
      {hasWalletConnectionError &&
        !isWalletLocked &&
        walletConnectionErrorMessage && (
          <p className="text-sm text-error-main" role="alert">
            {walletConnectionErrorMessage}
          </p>
        )}
      {ethBalanceMessage && (
        <p className="text-sm text-accent-secondary" role="status">
          {ethBalanceMessage}
          {ethBalanceBlocked && onRefreshEthBalance && (
            <button
              type="button"
              className="ml-2 underline"
              onClick={onRefreshEthBalance}
            >
              {COPY.deposit.form.refreshEthBalance}
            </button>
          )}
        </p>
      )}
      <DepositButton
        variant="contained"
        color="primary"
        size="large"
        fluid
        className={V3_CTA_CLASSES}
        disabled={
          cta.disabled ||
          (isWalletConnected &&
            !hasWalletConnectionError &&
            ethBalanceBlocked) ||
          isVerifyingWallet ||
          isVaultCapReached ||
          vaultCountCapUnavailable
        }
        onClick={onDeposit}
      >
        {/* An account off the allow-list is refused whatever its position holds, so its own reason
            stays on the button ahead of the vault-cap labels: freeing a slot cannot help it. */}
        {isDepositorNotAllowListed
          ? cta.label
          : isVaultCapReached
            ? COPY.deposit.maxVaultsReached.cta
            : vaultCountCapUnavailable
              ? COPY.deposit.maxVaultsReached.unavailableCta
              : isVerifyingWallet
                ? COPY.deposit.checkingWalletCta
                : cta.label}
      </DepositButton>

      {/* Fee breakdown */}
      <DepositFeesBreakdown
        depositorClaimValue={depositorClaimValue}
        btcPriceUsd={btcPriceUsd}
        protocolFeeAmount={protocolFeeAmount}
        protocolFeePrice={protocolFeePrice}
        protocolFeeIsError={protocolFeeIsError}
        amountSats={amountSats}
        commissionBps={selectedProviderCommissionBps}
        commissionBaseValues={commissionBaseValues}
        networkFeeRate={estimatedFeeRate}
        networkFeeSats={estimatedFeeSats}
      />

      {/* Protocol & risk parameters */}
      {feeRows && feeRows.length > 0 && <FeesSection rows={feeRows} />}
    </div>
  );
}
