import { useChainConnector } from "@babylonlabs-io/wallet-connector";

import { useBTCWallet } from "@/ui/common/context/wallet/BTCWalletProvider";
import { isLedgerBtcWallet } from "@/ui/common/utils/wallet/ledgerExitOnly";

/**
 * Whether the connected BTC wallet is a Ledger, which may only unbond and
 * withdraw. The connector reports the Ledger as soon as the device connects;
 * `connected` keeps this false until the BTC wallet context has finished
 * connecting and once it has cleared its state on disconnect.
 */
export function useIsLedgerExitOnly(): boolean {
  const { connected } = useBTCWallet();
  const btcConnector = useChainConnector("BTC");

  return connected && isLedgerBtcWallet(btcConnector?.connectedWallet?.id);
}
