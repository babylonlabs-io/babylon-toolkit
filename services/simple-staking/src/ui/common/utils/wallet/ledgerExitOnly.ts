import type {
  BtcProvider,
  SignPsbtOptions,
} from "@babylonlabs-io/btc-staking-ts";

import { ClientError, ERROR_CODES } from "@/ui/common/errors";

/**
 * Connector ids of the wallet-connector providers that drive the Babylon BTC
 * Staking app on a Ledger device (v1 and v2). That app signs through the same
 * code as Ledger's Bitcoin app, which before 2.6.0 took every Taproot
 * (BIP-340) nonce straight from the device RNG; enough public signatures from
 * one key can leak it. Which Babylon app release carries the fix is not
 * verified, so a connected Ledger may only exit existing stakes.
 */
const LEDGER_BTC_WALLET_IDS: readonly string[] = [
  "ledger_btc",
  "ledger_btc_v2",
];

/**
 * A btc-staking-ts signing action name as a string. The package declares the
 * `ActionName` enum but does not export it, so the type is read off
 * `SignPsbtOptions`; a literal that is not one of its values fails to compile.
 */
type SigningActionName = `${SignPsbtOptions["action"]["name"]}`;

/**
 * Unbonding and withdrawal transactions move BTC out of staking, unbonding
 * and slashing outputs.
 */
const EXIT_ACTION_NAMES: readonly SigningActionName[] = [
  "sign-btc-unbonding-transaction",
  "sign-btc-withdraw-transaction",
];

export const isLedgerBtcWallet = (walletId: string | undefined): boolean =>
  walletId !== undefined && LEDGER_BTC_WALLET_IDS.includes(walletId);

/**
 * Wraps a BTC provider so it signs only unbonding and withdrawal transactions.
 * Every other PSBT (staking, stake expansion, slashing, unbonding slashing, or
 * one with no action name) and every message (the proof of possession) is
 * refused before the device is prompted.
 */
const withExitOnlySigning = (
  provider: BtcProvider,
  reason?: string,
): BtcProvider => ({
  getTransactionHex: (txid: string) => provider.getTransactionHex(txid),
  signPsbt: async (psbtHex: string, options?: SignPsbtOptions) => {
    const actionName = options?.action?.name;
    if (!actionName || !EXIT_ACTION_NAMES.includes(actionName)) {
      const prefix =
        reason ?? "Ledger can only sign unbonding and withdrawal transactions.";
      throw new ClientError(
        ERROR_CODES.WALLET_CONFIGURATION_ERROR,
        `${prefix} Refused signing request: ${actionName ?? "no action name"}.`,
      );
    }
    return provider.signPsbt(psbtHex, options);
  },
  signMessage: async () => {
    throw new ClientError(
      ERROR_CODES.WALLET_CONFIGURATION_ERROR,
      reason ??
        "Ledger can't sign a proof of possession: new stakes, stake extensions and Phase-1 registrations are unavailable with Ledger.",
    );
  },
});

export const withLedgerExitOnlySigning = (provider: BtcProvider) =>
  withExitOnlySigning(provider);

export const withStakingSunsetSigning = (provider: BtcProvider) =>
  withExitOnlySigning(
    provider,
    "New BTC staking has ended. You can only unbond or withdraw.",
  );
