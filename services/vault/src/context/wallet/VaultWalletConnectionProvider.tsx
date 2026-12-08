import { StandardSettingsMenu, isTouchFirstNow } from "@babylonlabs-io/core-ui";
import {
  APPKIT_BTC_CONNECTOR_ID,
  BTCWalletProvider,
  ETHWalletProvider,
  WalletProvider,
  createWalletConfig,
  useChainConnector,
  useWalletConnect,
  useWidgetState,
  type IChain,
} from "@babylonlabs-io/wallet-connector/btc-eth";
import { useTheme } from "next-themes";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type PropsWithChildren,
} from "react";

import { ConnectNotice } from "@/components/Wallet/ConnectNotice";
import { getNetworkConfigBTC } from "@/config";
import featureFlags from "@/config/featureFlags";
import { getNetworkConfigETH } from "@/config/network";
import { COPY } from "@/copy";
import { isSpeculosTransportArmed } from "@/e2e/speculosTransportBootstrap";
import { hasUsableBtcSigner } from "@/hooks/useBtcSignerUnavailable";
import { logger } from "@/infrastructure";
import {
  forgetBtcConnection,
  markUserConfirmation,
  reportBtcConnected,
} from "@/infrastructure/analytics";
import { isUserCancellation } from "@/utils/errors/userCancellation";

import { LEDGER_VAULT_WALLET_ID } from "./ledgerVaultConnector";

// Built once: the connect screen is memoized, so a fresh element each render
// would re-render it for nothing.
const CONNECT_NOTICE = <ConnectNotice />;

// Vault deposits need the BTC wallet's `deriveContextHash`.
// ALWAYS_DISABLED_WALLETS keeps non-conforming adapters (appkit/injectable/ledger) permanently out
// of the connect UI. Every other wallet is on by default; which ones are hidden per environment —
// experimental wallets not yet ready for production (onekey, utila) and any wallet we need to pull
// during an incident — is controlled entirely by NEXT_PUBLIC_TBV_DISABLED_BTC_WALLETS, so no code
// change or redeploy is needed to toggle one. The one exception is `ledger_btc_vault`, which has
// its own two-term gate below.
const ALWAYS_DISABLED_WALLETS: string[] = [
  APPKIT_BTC_CONNECTOR_ID,
  "injectable",
  "ledger_btc",
  "ledger_btc_v2",
];

// `ledger_btc_vault` (DMK-based vault provider, #2109) is opt-in via the feature
// flag while Ledger's firmware is still in review — the env disable list defaults
// to empty, so a new provider would otherwise show wherever nobody listed it.
// The flag is necessary but not sufficient: the DMK needs a transport that can
// actually reach a device — WebHID (`navigator.hid` — desktop Chromium only,
// secure context), or the E2E Speculos override once it is genuinely ARMED
// (#2110; `main.tsx` arms before render, so a render-time read is never early,
// and a configured-but-failed arm keeps the row hidden). Without either, the
// entry would render clickable and only fail on connect, so hide it up front.
// `in` check because TS's DOM lib does not declare `Navigator.hid`.
function canReachLedgerDevice(): boolean {
  return "hid" in navigator || isSpeculosTransportArmed();
}

/** Computed per render (cheap), not at module scope: the Speculos arm state does not exist yet when this module evaluates. */
export function computeDisabledWallets(): string[] {
  return [
    ...ALWAYS_DISABLED_WALLETS,
    ...(featureFlags.isLedgerVaultWalletEnabled && canReachLedgerDevice()
      ? []
      : [LEDGER_VAULT_WALLET_ID]),
    ...featureFlags.disabledBtcWallets,
  ];
}

const context = typeof window !== "undefined" ? window : {};

// Only Ethereum gates the session; Bitcoin is asked for when an action needs it.
const REQUIRED_CHAINS = ["ETH"] as const;

const isBtcChainHiddenOnTouch = (chain: IChain) =>
  chain.id === "BTC" && isTouchFirstNow() && !hasUsableBtcSigner(chain.wallets);

// The wallet dialog is a full-viewport overlay, so its close/settings buttons
// position with `fixed left`/`right`, not inside the page's 1080px content
// box. These match that box's edge (per Figma: both inset 236px on the 1512px
// reference frame — (1512-1080)/2 + 20px) so the buttons line up with the
// rest of the page on desktop.
const WALLET_DIALOG_LEFT_INSET_CLASS =
  "md:!left-[max(20px,calc((100vw-1080px)/2+20px))]";
const WALLET_DIALOG_RIGHT_INSET_CLASS =
  "md:!right-[max(20px,calc((100vw-1080px)/2+20px))]";

// Allow a slow extension to reconnect before clearing its Bitcoin session.
// A 1500 ms delay was shorter than the UniSat restore handshake.
const BTC_DISCONNECT_DEBOUNCE_MS = 3000;

// A phone user who reopens the tab within this window skips the confirm step.
const WALLET_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Analytics tells a session the user confirms in the dialog from one the app
// restores (see infrastructure/analytics/walletConnections.ts).
const LIFECYCLE_HOOKS = { onConfirm: markUserConfirmation };

/**
 * Component that provides wallet-specific providers with cross-disconnect logic
 */
function WalletProviders({ children }: PropsWithChildren) {
  const { disconnect: disconnectAll } = useWalletConnect();
  const btcConnector = useChainConnector("BTC");
  // Whether the connect modal is open. While it is, the user is actively
  // managing wallets, so a single-wallet disconnect must NOT cascade into the
  // full both-wallets teardown (which also closes the modal).
  const { visible: connectModalVisible } = useWidgetState();
  const connectModalVisibleRef = useRef(connectModalVisible);
  useEffect(() => {
    connectModalVisibleRef.current = connectModalVisible;
  }, [connectModalVisible]);
  // Guard against re-entrancy when disconnectAll triggers disconnect events
  const isDisconnectingRef = useRef(false);
  // A disconnect before the first connection must not clear a saved session.
  const hasBtcConnectedRef = useRef(false);
  // Pending debounced BTC reset (see BTC_DISCONNECT_DEBOUNCE_MS).
  const pendingBtcResetRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  // Reset both wallets after an account change or an Ethereum session loss.
  // Analytics forgets the Bitcoin connection once the reset has settled, so
  // a reconnect the reset itself provokes is not kept as the user's.
  const runWalletReset = useCallback(async () => {
    if (isDisconnectingRef.current) return;
    isDisconnectingRef.current = true;
    try {
      await disconnectAll?.();
    } finally {
      forgetBtcConnection();
      isDisconnectingRef.current = false;
    }
  }, [disconnectAll]);

  // A reconnect cancels Bitcoin cleanup. Ignore events from a full reset.
  const scheduleBtcReset = useCallback(() => {
    if (isDisconnectingRef.current) return;
    if (!hasBtcConnectedRef.current) return;
    if (pendingBtcResetRef.current !== undefined)
      clearTimeout(pendingBtcResetRef.current);
    pendingBtcResetRef.current = setTimeout(() => {
      pendingBtcResetRef.current = undefined;
      // A full reset may have started while the timer ran. Let it finish alone.
      if (isDisconnectingRef.current) return;
      // Prevent the cleanup event from starting another timer. The local scope
      // clears Bitcoin selection and storage without disconnecting Ethereum.
      hasBtcConnectedRef.current = false;
      forgetBtcConnection();
      // An extension-initiated disconnect tears down BTCWalletProvider without
      // calling connector.disconnect(), so connectedWallet stays stale-set.
      // That is why this call still clears the persisted session, and why it
      // must not be gated on connectedWallet.
      logger.info("Clearing the Bitcoin session after a sustained disconnect", {
        category: "Wallet connection",
      });
      void btcConnector?.disconnect("local");
    }, BTC_DISCONNECT_DEBOUNCE_MS);
  }, [btcConnector]);

  // BTC (re)connected. Mark the session as having connected at least once, and
  // if a reset is pending, the preceding disconnect was a transient blip —
  // cancel it and keep both wallets connected.
  const cancelBtcReset = useCallback(() => {
    hasBtcConnectedRef.current = true;
    if (pendingBtcResetRef.current === undefined) return;
    clearTimeout(pendingBtcResetRef.current);
    pendingBtcResetRef.current = undefined;
    logger.info(
      "Suppressed transient BTC disconnect (reconnect arrived within debounce)",
      {
        category: "Wallet connection",
      },
    );
  }, []);

  useEffect(
    () => () => {
      if (pendingBtcResetRef.current !== undefined)
        clearTimeout(pendingBtcResetRef.current);
    },
    [],
  );

  // A connection with the dialog closed is one the provider restored without
  // the user. A BTC account change sets the new address first, so the
  // provider re-runs its connect for the session the reset is tearing down.
  // That connect lands during the reset, or after it has cleared the
  // connector's wallet; analytics counts neither.
  const handleBtcConnect = useCallback(
    (address: string) => {
      cancelBtcReset();
      if (isDisconnectingRef.current || !btcConnector?.connectedWallet) return;
      reportBtcConnected(address, !connectModalVisibleRef.current);
    },
    [cancelBtcReset, btcConnector],
  );

  // BTC: debounce disconnect (blip-tolerant), cancel on reconnect, but reset
  // immediately on a real account switch (onAddressChange only fires for a
  // genuinely different address).
  const btcCallbacks = useMemo(
    () => ({
      onConnect: handleBtcConnect,
      onDisconnect: scheduleBtcReset,
      onAddressChange: runWalletReset,
    }),
    [handleBtcConnect, scheduleBtcReset, runWalletReset],
  );

  // ETH disconnect. When the connect modal is open the user is intentionally
  // managing wallets: the connector's own disconnect handler (already invoked by
  // ETHWalletProvider before this callback) clears ETH from the widget and keeps
  // the modal on the chain list, so we only need to SUPPRESS the full
  // both-wallets reset here. We must not call connector.disconnect() ourselves —
  // that re-enters the in-flight disconnect path and emits duplicate events.
  // Outside the modal, an ETH disconnect is a real session drop → full reset.
  const handleEthDisconnect = useCallback(() => {
    if (connectModalVisibleRef.current) return;
    void runWalletReset();
  }, [runWalletReset]);

  // The connector already waits out a brief empty-account reading, so react
  // immediately. Keeping the cancel per-chain also avoids a BTC reconnect
  // wrongly cancelling an ETH disconnect.
  const ethCallbacks = useMemo(
    () => ({
      onDisconnect: handleEthDisconnect,
      onAddressChange: runWalletReset,
    }),
    [handleEthDisconnect, runWalletReset],
  );

  return (
    <BTCWalletProvider callbacks={btcCallbacks}>
      <ETHWalletProvider callbacks={ethCallbacks}>{children}</ETHWalletProvider>
    </BTCWalletProvider>
  );
}

/**
 * WalletConnectionProvider
 *
 * NOTE: AppKit modal initialization is now handled in @/config/wagmi.ts
 * to ensure wagmi config is created before the app renders.
 */
export const WalletConnectionProvider = ({ children }: PropsWithChildren) => {
  const { theme, setTheme } = useTheme();

  const config = useMemo(
    () =>
      createWalletConfig({
        chains: ["ETH", "BTC"],
        networkConfigs: {
          BTC: getNetworkConfigBTC(),
          ETH: getNetworkConfigETH(),
        },
      }),
    [],
  );

  const onError = useCallback((error: Error) => {
    // Declining or dismissing a wallet prompt is routine drop-off, not a fault.
    if (isUserCancellation(error)) {
      return;
    }
    logger.error(error, { data: { context: "Wallet connection error" } });
  }, []);

  const disabledWallets = useMemo(() => computeDisabledWallets(), []);

  return (
    <WalletProvider
      persistent
      ttl={WALLET_SESSION_TTL_MS}
      lifecycleHooks={LIFECYCLE_HOOKS}
      config={config}
      context={context}
      onError={onError}
      disabledWallets={disabledWallets}
      requiredChains={REQUIRED_CHAINS}
      dialogActions={
        <StandardSettingsMenu
          theme={theme}
          setTheme={setTheme}
          mobileMode="popover"
        />
      }
      dialogCloseButtonClassName={WALLET_DIALOG_LEFT_INSET_CLASS}
      dialogActionsClassName={WALLET_DIALOG_RIGHT_INSET_CLASS}
      chainDescriptions={COPY.wallet.chainDescriptions}
      connectNotice={CONNECT_NOTICE}
      isChainHidden={isBtcChainHiddenOnTouch}
    >
      <WalletProviders>{children}</WalletProviders>
    </WalletProvider>
  );
};
