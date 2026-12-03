import { chainCarriesCode } from "./causeChain";

// Keep the wallet bundle out of this module. The drift test checks this code.
const WALLET_APPROVAL_PENDING_CODE = "APPROVAL_PENDING";

/**
 * True when the wallet refused a request because it already has an approval
 * open. The open approval is left in place, so this is an expected outcome,
 * not a failure.
 */
export function isWalletApprovalPending(error: unknown): boolean {
  return chainCarriesCode(error, WALLET_APPROVAL_PENDING_CODE);
}
