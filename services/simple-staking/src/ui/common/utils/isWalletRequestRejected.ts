import { isUserRejectionMessage } from "@babylonlabs-io/wallet-connector";

/**
 * Message a Keplr-compatible Cosmos signer throws when the user rejects or
 * closes a signing prompt. The signer is called directly by cosmjs, so the
 * wallet connector does not wrap this message.
 */
const COSMOS_REQUEST_REJECTED_MESSAGE = "request rejected";

/**
 * Returns true when the error message says the user declined a wallet prompt.
 * This is the single definition for the claim flow: it decides the result
 * label and whether the failure is reported.
 */
export function isWalletRequestRejected(message: string | undefined): boolean {
  if (!message) return false;

  return (
    message.toLowerCase().includes(COSMOS_REQUEST_REJECTED_MESSAGE) ||
    isUserRejectionMessage(message)
  );
}
