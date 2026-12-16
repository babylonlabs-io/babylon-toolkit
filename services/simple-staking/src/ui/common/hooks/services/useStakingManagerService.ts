import { BabylonBtcStakingManager } from "@babylonlabs-io/btc-staking-ts";
import { useChainConnector } from "@babylonlabs-io/wallet-connector";
import { useCallback, useMemo } from "react";

import { getNetworkConfigBBN } from "@/ui/common/config/network/bbn";
import { STAKING_DISABLED } from "@/ui/common/constants";
import { useBTCWallet } from "@/ui/common/context/wallet/BTCWalletProvider";
import { useCosmosWallet } from "@/ui/common/context/wallet/CosmosWalletProvider";
import { useBbnTransaction } from "@/ui/common/hooks/client/rpc/mutation/useBbnTransaction";
import { useBbnQuery } from "@/ui/common/hooks/client/rpc/queries/useBbnQuery";
import { useEventBus } from "@/ui/common/hooks/useEventBus";
import { useLogger } from "@/ui/common/hooks/useLogger";
import { useAppState } from "@/ui/common/state";
import { getTxHex } from "@/ui/common/utils/mempool_api";
import {
  isLedgerBtcWallet,
  withLedgerExitOnlySigning,
  withStakingSunsetSigning,
} from "@/ui/common/utils/wallet/ledgerExitOnly";

export const useStakingManagerService = () => {
  const { networkInfo } = useAppState();
  const { signBbnTx } = useBbnTransaction();
  const {
    babyTipQuery: { data: bbnHeight = 0 },
  } = useBbnQuery();
  const logger = useLogger();
  const eventBus = useEventBus();

  const { connected: cosmosConnected } = useCosmosWallet();
  const btcConnector = useChainConnector("BTC");
  const {
    network: btcNetwork,
    connected: btcConnected,
    signPsbt,
    signMessage,
  } = useBTCWallet();

  const versionedParams = networkInfo?.params.bbnStakingParams?.versions;

  const networkUpgrade = useMemo(() => {
    const popUpgrade = networkInfo?.networkUpgrade?.pop?.[0];
    return popUpgrade
      ? {
          pop: {
            upgradeHeight: popUpgrade.height,
            version: popUpgrade.version,
          },
        }
      : undefined;
  }, [networkInfo?.networkUpgrade]);

  const { chainId } = getNetworkConfigBBN();

  // The BTC provider stored by BTCWalletProvider can outlive its connector: a
  // route change rebuilds the connectors and reconnects, and a failed
  // reconnect leaves the old provider in place. Without a connected wallet on
  // the connector we cannot tell whether that provider is a Ledger.
  const isLoading =
    !btcConnector?.connectedWallet ||
    !btcNetwork ||
    !cosmosConnected ||
    !btcConnected ||
    !signPsbt ||
    !signMessage ||
    !signBbnTx ||
    !versionedParams ||
    versionedParams.length === 0;

  const createBtcStakingManager = useCallback(() => {
    // Read when the manager is built, not at render: the Ledger decision below
    // must see the same wallet this check does.
    const btcWallet = btcConnector?.connectedWallet;

    if (isLoading || !btcWallet) {
      logger.info("createBtcStakingManager", {
        btcWallet: Boolean(btcWallet),
        cosmosConnected,
        btcConnected,
        btcNetwork: Boolean(btcNetwork),
        signPsbt: Boolean(signPsbt),
        signMessage: Boolean(signMessage),
        signBbnTx: Boolean(signBbnTx),
        versionedParams: Boolean(versionedParams),
      });

      return null;
    }

    const walletSigner = {
      signPsbt,
      signMessage,
      getTransactionHex: getTxHex,
    };
    // Enforce exit-only signing for every screen, including verified stakes.
    const btcProvider = STAKING_DISABLED
      ? withStakingSunsetSigning(walletSigner)
      : isLedgerBtcWallet(btcWallet.id)
        ? withLedgerExitOnlySigning(walletSigner)
        : walletSigner;

    const bbnProvider = {
      signTransaction: signBbnTx,
      getCurrentHeight: async () => {
        return bbnHeight;
      },
      getChainId: async () => chainId,
    };

    return new BabylonBtcStakingManager(
      btcNetwork,
      versionedParams,
      btcProvider,
      bbnProvider,
      eventBus,
      networkUpgrade,
    );
  }, [
    isLoading,
    btcNetwork,
    versionedParams,
    networkUpgrade,
    bbnHeight,
    logger,
    cosmosConnected,
    btcConnected,
    btcConnector,
    eventBus,
    signPsbt,
    signMessage,
    signBbnTx,
    chainId,
  ]);

  return {
    isLoading,
    createBtcStakingManager,
  };
};
