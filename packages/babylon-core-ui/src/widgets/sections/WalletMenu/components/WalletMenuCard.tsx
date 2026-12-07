import React from 'react';
import { WalletIcon } from '../../../../components/Avatar';
import { Text } from '../../../../components/Text';
import { DisplayHash } from '../../../../components/DisplayHash';
import { CopyIcon } from '../../../../components/Icons';
import { Loader } from '../../../../components/Loader';
import { twJoin } from 'tailwind-merge';

/**
 * Balance data structure for wallet display
 */
export interface WalletBalanceData {
  /** Available balance (stakable for BTC, total for BBN) */
  available?: number;
  /** Amount currently staked (BTC only) */
  staked?: number;
  /** Amount available for staking (BTC only) */
  stakable?: number;
  /** Total balance including inscriptions (BTC only) */
  total?: number;
  /** Amount locked in inscriptions (BTC only) */
  inscriptions?: number;
}

const LAYOUT_STYLES = {
  card: {
    container: "bg-[#F9F9F9] dark:bg-[#2F2F2F] rounded-[4px] p-3 flex-1 md:p-4",
    header: "gap-2.5 mb-2 md:mb-3",
    icon: "w-8 h-8 md:w-10 md:h-10",
    addressRow: "gap-1",
    copyButton: "p-1 rounded hover:bg-[#d7e1e7] dark:hover:bg-[#252525] transition-colors h-6 w-6 hover:opacity-80",
  },
  row: {
    container: "",
    header: "gap-4",
    icon: "",
    addressRow: "gap-1.5 min-h-6",
    copyButton: "h-6 hover:opacity-80",
  },
} as const;

/** Wallet names often already end in "Wallet" (e.g. "Rabby Wallet"). */
const toWalletTitle = (name: string) => (/wallet$/i.test(name) ? name : `${name} Wallet`);

export interface WalletMenuCardProps {
  /** `row` is the phone dropdown row: no card fill, wallet name as the title. */
  layout?: keyof typeof LAYOUT_STYLES;
  walletType: 'Bitcoin' | 'Babylon' | 'Ethereum';
  walletName?: string;
  walletIcon?: string;
  /** Brand fill for single-colour wallet marks. See `IWallet.iconBackground`. */
  walletIconBackground?: string;
  /** Same-origin icon shown if `walletIcon` fails to load. */
  walletFallbackIcon?: string;
  address: string;
  isCopied: boolean;
  onCopy: () => void;
  className?: string;
  /** Disconnects this wallet alone. Omit to render no per-wallet control. */
  onDisconnect?: () => void;
  /** Accessible name for the per-wallet disconnect control. */
  disconnectLabel?: string;

  // Balance-related props
  balances?: WalletBalanceData;
  coinSymbol?: string;
  isBalanceLoading?: boolean;
  hasUnconfirmedTransactions?: boolean;
  formatBalance?: (amount: number) => string;
}

export const WalletMenuCard: React.FC<WalletMenuCardProps> = ({
  layout = "card",
  walletType,
  walletName,
  walletIcon,
  walletIconBackground,
  walletFallbackIcon,
  address,
  isCopied,
  onCopy,
  className,
  onDisconnect,
  disconnectLabel,
  balances,
  coinSymbol,
  isBalanceLoading: loading = false,
  hasUnconfirmedTransactions = false,
  formatBalance,
}) => {
  // Simple fallback formatter (consumers should provide their own formatBalance)
  const defaultFormatBalance = (amount: number): string => {
    if (!coinSymbol) return amount.toString();
    return `${amount.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 8,
    })} ${coinSymbol}`;
  };

  const formatBalanceFn = formatBalance || defaultFormatBalance;

  // Render balance value with loading state
  const renderBalanceValue = (value?: number, showLoader = false) => {
    if (loading || showLoader) {
      return <Loader size={20} className="text-accent-primary" />;
    }

    if (value === undefined) {
      return <Text className="text-accent-secondary text-sm">N/A</Text>;
    }

    return (
      <Text variant="body1" className="text-accent-primary !text-sm">
        {formatBalanceFn(value)}
      </Text>
    );
  };

  // Render Bitcoin-specific balance sections
  const renderBitcoinBalances = () => (
    <>
      {/* Staked Balance */}
      {balances?.staked !== undefined && (
        <div className="flex flex-col mb-1">
          <Text
            variant="body1"
            className="text-accent-secondary font-medium !text-xs"
          >
            Staked Balance
          </Text>
          <div data-testid="staked-balance">
            {renderBalanceValue(balances.staked)}
          </div>
        </div>
      )}

      {/* Stakable Balance */}
      {balances?.stakable !== undefined && (
        <div className="flex flex-col">
          <Text
            variant="body1"
            className="text-accent-secondary font-medium !text-xs"
          >
            Stakable Balance
          </Text>
          <div className="flex items-center gap-2" data-testid="stakable-balance">
            {renderBalanceValue(balances.stakable, loading || hasUnconfirmedTransactions)}
          </div>
        </div>
      )}
    </>
  );

  // Render Babylon-specific balance sections
  const renderBabylonBalances = () => (
    <>
      {/* Available Balance */}
      {balances?.available !== undefined && (
        <div className="flex flex-col">
          <Text
            variant="body1"
            className="text-accent-secondary font-medium !text-xs"
          >
            Balance
          </Text>
          <div data-testid="babylon-balance">
            {renderBalanceValue(balances.available)}
          </div>
        </div>
      )}
    </>
  );

  const renderEthereumBalances = () => (
    <>
      {balances?.available !== undefined && (
        <div className="flex flex-col">
          <Text
            variant="body1"
            className="text-accent-secondary font-medium !text-xs"
          >
            Balance
          </Text>
          <div data-testid="ethereum-balance">
            {renderBalanceValue(balances.available)}
          </div>
        </div>
      )}
    </>
  );

  const styles = LAYOUT_STYLES[layout];
  const isRow = layout === "row";

  return (
    <div className={twJoin(styles.container, className)}>
      <div className="flex flex-col w-full">
        <div className={twJoin("flex items-center", styles.header)}>
          <WalletIcon
            alt={walletName || walletType}
            url={walletIcon || ''}
            fallbackUrl={walletFallbackIcon}
            background={walletIconBackground}
            className={twJoin(styles.icon, "flex-shrink-0")}
          />

          <div className="flex flex-1 flex-col items-start min-w-0">
            {isRow ? (
              <Text variant="caption" className="text-accent-primary leading-[1.66]">
                {walletName ? toWalletTitle(walletName) : `${walletType} Wallet`}
              </Text>
            ) : (
              <Text
                variant="body1"
                className="text-accent-primary font-medium text-xs"
              >
                {walletType} Wallet
              </Text>
            )}
            <div className={twJoin("flex items-center", styles.addressRow)}>
              {isCopied ? (
                <Text className={twJoin("text-accent-secondary text-xs", isRow && "tracking-0.4 leading-[1.66]")}>
                  Copied ✓
                </Text>
              ) : (
                <DisplayHash
                  className={twJoin("text-accent-secondary text-xs", isRow && "leading-[1.66]")}
                  size={isRow ? "caption" : undefined}
                  value={address}
                  symbols={isRow ? 5 : 6}
                />
              )}
              <button
                onClick={onCopy}
                aria-label={`Copy ${walletType} wallet address`}
                className={twJoin(
                  "relative flex flex-shrink-0 items-center justify-center before:absolute before:left-1/2 before:top-1/2 before:size-10 before:-translate-x-1/2 before:-translate-y-1/2",
                  styles.copyButton,
                )}
              >
                {isRow ? (
                  <CopyIcon size={10} variant="secondary" />
                ) : (
                  <CopyIcon size={14} className="md:w-4 md:h-4" />
                )}
              </button>
            </div>
          </div>

          {onDisconnect && (
            <button
              type="button"
              onClick={onDisconnect}
              aria-label={disconnectLabel ?? `Disconnect ${walletType} wallet`}
              className="flex-shrink-0 self-start text-xs font-medium text-error-main transition-opacity hover:opacity-80"
            >
              Disconnect
            </button>
          )}
        </div>

        {/* Balance Sections - only show if balances are provided */}
        {balances && coinSymbol && (
          <div className="space-y-2">
            {walletType === 'Bitcoin' && renderBitcoinBalances()}
            {walletType === 'Babylon' && renderBabylonBalances()}
            {walletType === 'Ethereum' && renderEthereumBalances()}
          </div>
        )}
      </div>
    </div>
  );
};