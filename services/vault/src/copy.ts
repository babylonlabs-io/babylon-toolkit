/**
 * Centralized user-facing copy for the vault dApp.
 *
 * All user-visible text (labels, status messages, button text, step
 * descriptions, modal copy) lives here. Components and hooks should import
 * strings from this file rather than inlining them.
 *
 * Why a single file:
 * - One place to audit for English correctness and tone.
 * - Eliminates capitalization / phrasing drift across screens.
 * - Easier to wire up future i18n without hunting strings across the tree.
 *
 * Contract / on-chain error messages live in
 * `src/utils/errors/errorMessages.ts` because they are keyed by ABI error
 * name. Treat that file as part of "copy" for editing purposes.
 *
 * Style rules used here:
 * - "Pre-Pegin" (proper-noun form) for the broadcast phase / transaction.
 * - "peg-in" (lowercase, hyphenated) in regular prose.
 * - "vault provider" lowercase mid-sentence; capitalized only when
 *   sentence-leading.
 * - "BTCVault" (capitalized, one word) when naming the product or a
 *   depositor's vault; never bare "vault". The "vault provider" /
 *   "vault keeper" role terms are the only exception.
 * - Status labels use sentence case (e.g. "Signing required").
 * - Past-tense broadcast statements use "has been broadcast", never bare
 *   "broadcast" as a participle.
 * - American English spelling (e.g. "acknowledgments", not
 *   "acknowledgements").
 * - Button labels use sentence case, primary CTAs included (e.g.
 *   "Submit WOTS key", "Activate", "Do not split").
 */

// Direct file import (not the barrel) so we don't pull errorMessages' siblings
// that import this file back. errorMessages.ts is import-free, so this is safe.
import type { ActivityType } from "@/types/activityLog";
import { CONTRACT_ERROR_MESSAGES } from "@/utils/errors/errorMessages";

// Shared strings that legitimately appear in multiple places. Hoisting them
// here prevents wording drift if one site is later reworded but the other is
// missed.
const PRE_PEGIN_BROADCAST_CONFIRMATION_MESSAGE =
  "Your Bitcoin transaction has been broadcast to the network and is waiting for the required Bitcoin confirmations.";
const SOMETHING_WENT_WRONG_HEADING = "Something went wrong";
const PCT_TO_LIQUIDATION_LABEL = "% to liquidation";
const REGION_UNAVAILABLE_TEXT = "Not available in your region";
const TRY_AGAIN_LABEL = "Try again";
const MAX_VAULTS_REACHED_TEXT = "Maximum BTCVaults reached";
const BORROW_APR_LABEL = "Borrow APR";
const LIQUIDATION_PRICE_LABEL = "Liquidation price";
const VP_COMMISSION_LABEL = "Vault provider commission";
const HEALTH_FACTOR_LABEL = "Health factor";
const CONTINUE_LABEL = "Continue";
const FEE_RATE_UNIT = "sat/vB";
const EMPTY_VALUE_DASH = "–";
const ETH_WALLET_NOT_CONNECTED_MESSAGE = "Ethereum wallet is not connected";
const BTC_WALLET_NOT_CONNECTED_MESSAGE = "Bitcoin wallet not connected.";
const UTILIZATION_TOOLTIP =
  "Share of the liquidity supplied to this market that is currently borrowed.";
const LEDGER_SECRET_RETRIEVED_HINT =
  "Secret retrieved. If your Ethereum account is on this Ledger, open the Ethereum app on it now, then select Continue.";
const MISSING_PROVIDER_SIGNING_MESSAGE =
  "The vault provider for this deposit can't be found and may no longer be registered, so signing can't continue. If the deposit expires, you can refund your BTC once its Bitcoin timelock opens.";
const vaultCannotCompleteMessage = (vaultNumber: number) =>
  `BTCVault ${vaultNumber}: the vault provider reported that this BTCVault can't be completed. Your BTC has been sent; once the BTCVault expires you can refund it after its Bitcoin timelock opens.`;
// Disconnected empty state on every v3 tab (Vaults / Loans / Activity). One
// builder so the three can't drift apart.
const connectToView = (subject: string) =>
  `Connect your wallet to view your ${subject}`;
// Names a loan asset by its token and hub. One token can be borrowed from
// several Aave hubs, each a separate market, so sentences naming a loan asset
// go through this builder. The one exception is a body that emphasizes the
// amount and token on their own (repay success), which splits the same
// "<token> on <hub>" wording across segments.
const tokenOnHub = (symbol: string, hub: string) => `${symbol} on ${hub}`;
// Names the spoke's borrow-reserve cap. Both Borrowed asset tooltips open with
// it, so one builder keeps their singular and plural forms from drifting.
const borrowAssetsPerPosition = (limit: number) =>
  limit === 1
    ? "One borrow asset per position"
    : `${limit} borrow assets per position`;
// Shared by every "Available liquidity" label: hub picker, markets table,
// market stats bar, and the loans list and borrow metrics card.
const AVAILABLE_LIQUIDITY_COLUMN = "Available liquidity";
// Generic deposit-failure title; shared so per-bucket titles can't drift.
const TRANSACTION_FAILED_TITLE = "Transaction failed";
// The wallet refused a send as "nonce too low" but may have broadcast it.
// Shown on the loan forms and the deposit screens alike, so it lives in one
// place. It points away from the wallet: the wallet's own record is the failed
// send, so it would read "failed" for a transaction that went through. It names
// no position either: a redeem changes none, and the redeem screens show this
// text too. Must not contain "transaction failed": the real-wallet E2E fails on
// that text at once.
const SEND_OUTCOME_UNKNOWN =
  "Your wallet reported an error, but this transaction may still have gone through. Check a block explorer before trying again.";
// The reassurance every pre-signing abort carries. It is the load-bearing half
// of those messages — it is what distinguishes them from the post-registration
// failures, which have spent an Ethereum fee — so it lives in one place.
const NOTHING_SIGNED_OR_SPENT = "Nothing was signed and no funds were spent";
// What the depositor-claim reserve is for; the sentence every variant of the
// reserve tooltip opens with.
const RESERVE_PURPOSE =
  "An extra amount, on top of your deposit, is set aside in a separate output to pay for a future protocol claim transaction.";
// The two refusals of the PegIn proof on the expired-BTCVault redeem, which
// reveals the HTLC secret after the peg-in swept the deposit. Both are
// retryable: a lagging or wrong mempool API is not a final state. The first
// covers a failed read of either transaction the proof needs.
const PEGIN_PROOF_UNAVAILABLE =
  "This deposit's Bitcoin transactions could not be read to confirm the peg-in transaction already revealed your HTLC secret. Nothing was submitted. Please try again.";
const PEGIN_PROOF_FAILED =
  "Bitcoin data did not confirm that the peg-in transaction already revealed your HTLC secret, so it was not revealed here. Nothing was submitted. Please try again later.";
// Shared between the resume WOTS error string and the mapped callout body so
// the wording stays in one place.
// Shared by the mined-deadline notice and the terminal callout that carries it.
const DEADLINE_REVERTED_SECRET_PUBLIC =
  "Because the transaction was mined, your HTLC secret is now public. If the peg-in transaction then appears on Bitcoin, redeem the expired BTCVault from its row before its grace window closes.";
// What a depositor whose secret is public does once the BTCVault has expired.
const EXPIRED_SECRET_PUBLIC_STEPS =
  "If the peg-in transaction then appears on Bitcoin, redeem the expired BTCVault from its row before its grace window closes. Otherwise, refund your BTC once the refund timelock has passed.";
// Reuses the ABI-keyed message so the callout can't drift from the contract-error string.
const ACTIVATION_DEADLINE_PASSED_TITLE = "Activation deadline passed";
const ACTIVATION_DEADLINE_PASSED_BODY = `${CONTRACT_ERROR_MESSAGES.ActivationDeadlineExpired} Check this BTCVault on the Vaults page: you can refund your BTC once its Bitcoin timelock opens, or redeem it if the peg-in transaction has already moved your BTC.`;

const WRONG_WALLET_BODY =
  "This deposit belongs to a different Bitcoin wallet or account. Connect the Bitcoin wallet and account that created the deposit to resume.";
// Shared by formatPayoutSignatureError's Error and non-Error fallbacks so the
// generic payout-signing title can't drift between the two.
const PAYOUT_SIGNING_ERROR_TITLE = "Payout signing error";
// Device-state copy shared by deposit.errors and payoutSignatureErrors so the
// two can't drift; wording warns that retry re-runs the device approval screens.
const DEVICE_CEREMONY_INVALID_TITLE = "Device approval needed again";
const DEVICE_CEREMONY_INVALID_BODY =
  "Your signing device no longer holds this deposit's approval. Try again to restart from the device approval screens.";
const DEVICE_LOCKED_TITLE = "Signing device locked";
const DEVICE_LOCKED_BODY =
  "Your signing device is locked. Unlock it with your PIN and try again.";
const DEVICE_BUSY_TITLE = "Signing device busy";
const DEVICE_BUSY_BODY =
  "Your Ledger is still finishing a previous action. Finish or dismiss it on the device, then try again.";
const DEVICE_WRONG_APP_TITLE = "Wrong app on device";
// Network-agnostic on purpose: the app is named "Babylon Vault" on mainnet
// and "Babylon Vault Testnet" on test networks.
const DEVICE_WRONG_APP_BODY =
  "A different app is open on your signing device. Open the Babylon Vault app for this network and try again.";
const DEVICE_DISCONNECTED_TITLE = "Signing device disconnected";
const DEVICE_DISCONNECTED_BODY =
  "Your signing device disconnected. Plug it in, unlock it, open the Babylon Vault app for this network, then reconnect it to continue.";
// Action-required labels shared between the in-app badges
// (`pegin.actionRequiredBadges`) and the browser-notification titles so the two
// surfaces can't drift.
const KEY_REQUIRED_LABEL = "Key required";
const SIGNING_REQUIRED_LABEL = "Signing required";
const BROADCAST_REQUIRED_LABEL = "Broadcast required";
const ACTIVATION_REQUIRED_LABEL = "Activation required";
const WITHDRAW_REQUIRED_LABEL = "Withdraw required";
const REDEEM_REQUIRED_LABEL = "Redeem required";
// Row action labels and step names, shared with the resume start card so the
// card names the same operation the row and the stepper do.
const SUBMIT_WOTS_KEY_ACTION = "Submit WOTS key";
const SIGN_PAYOUTS_ACTION = "Sign payouts";
const BROADCAST_PRE_PEGIN_ACTION = "Broadcast Pre-Pegin";
const SIGN_AND_BROADCAST_PRE_PEGIN_STEP =
  "Sign and broadcast BTC Pre-Pegin transaction";
const SUBMIT_WOTS_KEY_STEP = "Set up Winternitz One-Time Signature (WOTS)";
const SIGN_PAYOUTS_STEP = "Sign payout transactions";
// Depositor-facing name for the multi-vault deposit option. Shared between the
// split-option title and the "deposit too low" hint so the two never drift.
const TWO_VAULT_SPLIT_NAME = "Two-vault split";
// In-place cancel action for an in-flight artifact download, shared by the
// artifact-download and activate-confirmation dialog footers so the two
// can't drift.
const CANCEL_DOWNLOAD_LABEL = "Cancel download";
// A vault row and the download dialog both offer a repeat after a saved kit.
const DOWNLOAD_AGAIN_LABEL = "Download again";
// Wallet-signature action/status label, shared by the deposit-stepper button
// and the recovery-artifacts card status so the two can't drift.
const SIGN_TRANSACTION_LABEL = "Sign transaction";
// Downloaded-state heading/body of the artifact dialogs, shared by the
// standalone download dialog and the activate-confirmation dialog so the
// two can't drift.
const ARTIFACTS_DOWNLOADED_TITLE = "Artifacts downloaded";
const ARTIFACTS_DOWNLOADED_BODY =
  "The file is saved on this device only and was not uploaded. Keep a copy for as long as this BTCVault exists.";

/**
 * A run of modal body text. `emphasis` segments render in the primary text
 * color (e.g. a repaid amount or a key instruction), the rest in secondary —
 * so a single line can mix muted prose with highlighted phrases.
 */
export interface EmphasisBodySegment {
  text: string;
  emphasis: boolean;
}

export const COPY = {
  // Tooltips whose concept appears on more than one screen. One key per
  // concept, referenced from every surface, so the screens can't drift apart.
  tooltips: {
    // Risk card, markets collateral card, protocol parameters (LTV), landing
    // stat chip.
    collateralFactor:
      "The share of your collateral's value you can borrow against. If your debt grows past this share, your health factor falls below 1.0 and your position can be liquidated.",
    // Overview position cards, risk card body, borrow / repay detail cards.
    healthFactor:
      "Shows how close your position is to liquidation. If it falls below 1.0, your position may be liquidated.",
  },
  pegin: {
    labels: {
      PENDING: "Pending",
      SIGNING_REQUIRED: "Signing required",
      AWAITING_KEY: "Awaiting key",
      PROCESSING: "Processing",
      READY_TO_ACTIVATE: "Ready to activate",
      AWAITING_ACTIVATION_WINDOW: "Awaiting activation window",
      AWAITING_EARLIER_VAULT: "Awaiting earlier BTCVault",
      ACTIVATION_INCOMPLETE: "Activation incomplete",
      AVAILABLE: "Available",
      IN_USE: "In use",
      REDEEM_IN_PROGRESS: "Redeem in progress",
      REDEEMED: "Redeemed",
      CLAIMED_BY_KEEPER: "Claimed by vault keeper",
      LIQUIDATED: "Liquidated",
      EXPIRED: "Expired",
      REFUNDING: "Refunding",
      REFUNDED: "Refunded",
      FAILED: "Failed",
      INVALID: "Invalid",
      UNKNOWN: "Unknown",
    },
    txHash: {
      // Row label for the dual Pegin / Pre-Pegin hash row on deposit and
      // collateral cards.
      label: "Transaction hash",
      // Inline prefixes for each hash in the dual row.
      pegin: "Peg-in:",
      prePegin: "Pre-Pegin:",
    },
    // Shown if activation is attempted while the protocol is paused — surfaced
    // as the activation error so the spinner clears and the user understands
    // it's a governance pause (not a failed secret). Activation resumes on unpause.
    activationPaused:
      "Activation is paused. Nothing has been moved from your BTCVault. Activation will resume once the pause is lifted.",
    // Same shape for the activate-and-redeem escape hatch, which is gated only
    // by a protocol-scope pause (an application pause never blocks it).
    activateAndRedeemPaused:
      "Withdrawal is paused. Nothing has been moved from your BTCVault. Withdrawal will resume once the pause is lifted.",
    // Same pause gate as activate-and-redeem, but the expired BTCVault's grace
    // window keeps running while paused, so the copy cannot promise the action
    // is still there afterwards — it says so, and asks for prompt action.
    claimExpiredPaused:
      "Redeeming is paused. The grace window to redeem this BTCVault keeps running while paused, so redeem as soon as the pause is lifted.",
    messages: {
      payoutSignaturesSubmitted:
        "Payout signatures submitted. Vault provider is verifying and collecting acknowledgments...",
      awaitingWotsKey:
        "Vault provider is waiting for your WOTS public key. Click 'Submit WOTS key' to continue.",
      broadcastMayHaveFailed:
        "Vault provider has not detected your deposit. The Pre-Pegin transaction may not have been broadcast. Click 'Broadcast Pre-Pegin' to retry.",
      payoutsReadyForSigning:
        "Vault provider has prepared payout transactions. Click 'Sign payouts' to pre-authorize your Bitcoin claim transactions.",
      prePeginBroadcast:
        "Pre-Pegin transaction has been broadcast. Waiting for Bitcoin confirmation.",
      prePeginIngesting:
        "Pre-Pegin transaction confirmed. Waiting for vault provider to ingest your deposit.",
      waitingForDetection: "Waiting for vault provider to detect your deposit.",
      waitingForPayoutPrep:
        "Waiting for vault provider to prepare claim and payout transactions...",
      activationSubmitted:
        "BTCVault activation submitted. Waiting for on-chain confirmation...",
      // The activation landed but the registry redeemed the BTCVault for the
      // depositor instead of adding it to the position. Shown until the
      // indexer reports it REDEEMED, when the same row reads
      // `redemptionInProgress`; the second sentence is that text, so the row
      // does not change its story at the flip. No day count, for the reason
      // given at `deposit.emergencyWithdraw.bodyStuck`.
      activationReturned:
        "This BTCVault could not be added to your position, so it was redeemed instead of activated. The vault provider claims the BTC on Bitcoin and pays it to your payout address, minus its commission.",
      // The depositor's own Withdraw landed. Shown until the indexer reports
      // REDEEMED; the second sentence is `redemptionInProgress`, as above.
      withdrawSubmitted:
        "You withdrew this BTCVault without activating it. The vault provider claims the BTC on Bitcoin and pays it to your payout address, minus its commission.",
      readyToActivate:
        "Bitcoin transaction confirmed. Activate the BTCVault to finish your deposit. Activation reveals your secret and cannot be undone.",
      // Deliberately reassuring: this state looks alarming but the BTC is
      // recoverable. Lead with that before explaining what happened.
      activationIncomplete:
        "The peg-in was completed on Bitcoin, but the BTCVault was never activated. Click 'Withdraw' and the vault provider claims the BTC on Bitcoin and pays it to your payout address, minus its commission. Do this before the activation deadline.",
      // Always-visible one-liner under the amount; same reassuring tone. The
      // full sentence above is tooltip-only, and the /vaults pending row no
      // longer renders that tooltip.
      activationIncompleteSubtext:
        "Not activated: withdraw before the activation deadline",
      // The expired counterpart. The refund is gone, but redeeming the
      // BTCVault (`claimExpiredVault`) recovers the BTC within the grace
      // window, so the copy leads with that, like the stuck state above.
      // The PegIn may have swept the HTLC before or after the deadline, so the
      // copy names the state, not the order of events. It also shows while
      // that spend is still unconfirmed, so it claims no confirmation.
      peginSweptWhileExpired:
        "The peg-in transaction spent this deposit on Bitcoin, but this BTCVault expired before it was activated, so a refund is no longer possible. You can still redeem this BTCVault before its grace window closes: the vault provider then claims the BTC on Bitcoin and pays it to your payout address, minus its commission.",
      // Compact form under the amount. The remaining time is an estimate from
      // Ethereum slot time, rounded down so it never overstates the window.
      peginSweptWhileExpiredSubtext: (remaining: string) =>
        `Refund unavailable: redeem within ${remaining}`,
      // The window could not be read. The action stays offered — the contract
      // enforces the window and the confirm step re-reads it — so the subtext
      // still asks for action rather than hiding the only exit.
      peginSweptWhileExpiredSubtextUnknown:
        "Refund unavailable: redeem before the grace window closes",
      peginSweptWindowClosed:
        "The peg-in transaction spent this deposit on Bitcoin, but this BTCVault expired before it was activated, and the grace window to redeem it has closed. It can no longer be redeemed from here.",
      peginSweptWindowClosedSubtext: "Grace window to redeem has closed",
      // Past the deadline, but nobody has reported the expiry on Ethereum. The
      // redeem reverts until someone does. The grace window starts at that
      // report, so no deadline is quoted.
      peginSweptExpiryUnreported:
        "The peg-in transaction spent this deposit on Bitcoin, but this BTCVault expired before it was activated, so a refund is no longer possible. Your BTC is not lost: once the expiry is recorded on Ethereum, you can redeem this BTCVault, and the vault provider claims the BTC on Bitcoin and pays it to your payout address, minus its commission. The grace window to redeem starts when the expiry is recorded.",
      peginSweptExpiryUnreportedSubtext:
        "Refund unavailable: redeem opens once the expiry is recorded",
      // Approximate remaining grace window, interpolated into the subtext and
      // the redeem modal.
      claimWindowRemaining: {
        days: (days: number) => `~${days} ${days === 1 ? "day" : "days"}`,
        hours: (hours: number) => `~${hours}h`,
        underAnHour: "less than an hour",
      },
      // Activation floor. Blocks lead because they are the fact the contract
      // checks; the minutes figure is an estimate derived from slot time, so it
      // is bracketed as approximate.
      activationWindowOpening: (blocks: number, minutes: number) =>
        `Your BTCVault is verified. Activation opens in ${blocks} Ethereum ${
          blocks === 1 ? "block" : "blocks"
        } (~${minutes} min).`,
      activationWindowTooltip:
        "Activation opens a short time after verification. This is a protocol requirement.",
      // Compact form for the always-visible slot under the amount. The full
      // sentence stays in `message`, which the /vaults pending row no longer
      // surfaces, so this is the only form a depositor sees there.
      activationWindowSubtext: (blocks: number, minutes: number) =>
        `Opens in ${blocks} ${blocks === 1 ? "block" : "blocks"} (~${minutes} min)`,
      activationWindowSubtextUnknown: "Waiting for the activation window",
      // Error-slot framing of the same wait. `activationWindowOpening` leads
      // with "Your BTCVault is verified", which reads as a status line rather
      // than a failure when it lands in the red error callout after a click.
      activationWindowNotOpen: (blocks: number, minutes: number) =>
        `Activation is not open yet: ${blocks} Ethereum ${
          blocks === 1 ? "block" : "blocks"
        } to go (~${minutes} min). You can try again once the window opens.`,
      // The closing end of the window. Activation puts the HTLC secret in
      // calldata, so too little time to be mined is a reason to send nothing
      // at all: a late transaction reverts and publishes the secret anyway.
      // Terminal — waiting only makes it worse, so the copy does not invite a
      // retry. It names the exit instead: the secret stays private, so the
      // BTCVault expires and the refund path opens once its timelock passes.
      activationWindowClosing:
        "Too little time remains to activate this BTCVault safely. Nothing was submitted. Activating now would reveal your secret without completing the deposit. Your secret stays private: once this BTCVault expires and its Bitcoin timelock passes, you can refund your BTC.",
      // Withdraw's own refusal inside the same margin. Terminal. It makes no
      // claim about the secret, which an earlier mined revert may have published.
      withdrawWindowClosing:
        "Too little time remains to withdraw this BTCVault before its activation deadline, so nothing was submitted. This BTCVault will expire. If the peg-in transaction then appears on Bitcoin, redeem the expired BTCVault before its grace window closes. Otherwise, refund your BTC once the refund timelock has passed.",
      // The same margin, but the Bitcoin check that would lift it could not
      // be read. Retryable: a later read may show the peg-in transaction.
      withdrawWindowClosingUnchecked:
        "Too little time remains to withdraw this BTCVault before its activation deadline, unless the peg-in transaction already spent this deposit, and this deposit's Bitcoin transactions could not be read to check. Nothing was submitted. Please try again.",
      // The window state could not be read at all. Distinct from the countdown
      // above: we cannot say how long, only that we will not reveal the secret
      // against an unverifiable gate.
      activationWindowUnavailable:
        "Could not confirm the BTCVault activation window. Nothing was submitted. Please try again in a moment.",
      // Split-deposit activation order. The earlier (sacrificial) BTCVault must
      // join the liquidation queue before the later one.
      activationOrderWaiting:
        "This split deposit activates in order. Activate the earlier BTCVault first, so it is liquidated before this one. If the earlier BTCVault has expired or been refunded, this one can activate once its expiry is recorded on Ethereum.",
      activationOrderSubtext: "Waiting on the earlier BTCVault",
      activationOrderBlocked:
        "Activate the earlier BTCVault in this split deposit first. Nothing was submitted. The split's liquidation order must match its construction order.",
      activationOrderUnavailable:
        "Could not confirm this split deposit's activation order. Nothing was submitted. Reload the page and try again.",
      // Terminal: the registry data itself is inconsistent, so a retry reads
      // the same records and fails the same way.
      activationOrderInconsistent:
        "This split deposit's on-chain records are inconsistent, so its activation order cannot be confirmed. Nothing was submitted. Contact support.",
      inUseCannotRedeem:
        "This BTCVault is collateral for your debt. You can withdraw it if your health factor stays above 1.0 afterwards, or after you repay your debt.",
      // Every REDEEMED BTCVault: the Aave withdrawal, the activation the
      // registry redeemed instead, the activate-and-redeem escape hatch and
      // the expired redeem all end here, so this names the mechanism and not
      // the cause. Same words as `deposit.claimExpired.body` and the withdraw
      // bodies. States what the vault provider does, with the commission, and
      // promises nothing: a keeper claim (#2717) or a blocked claim means it
      // never pays. No day count, for the reason given at
      // `deposit.emergencyWithdraw.bodyStuck`.
      redemptionInProgress:
        "This BTCVault was redeemed. The vault provider claims the BTC on Bitcoin and pays it to your payout address, minus its commission.",
      liquidated:
        "This BTCVault was liquidated. The collateral was seized to cover unpaid debt.",
      refundBroadcast:
        "Refund transaction has been broadcast to Bitcoin. Waiting for on-chain confirmation...",
      // A vault reading in flight again that this device refunded, with no
      // refund spend on Bitcoin to point at. It may have been evicted, so no
      // confirmation is promised.
      refundUnsettled:
        "A refund was broadcast from this device, and it has not confirmed on Bitcoin.",
      refundComplete:
        "Your refund has been confirmed on Bitcoin. The locked BTC has returned to your wallet.",
      // Sub-line under the amount. "Available": the depositor still has to
      // press Withdraw.
      refundAvailableIn: (duration: string) =>
        `Refund available in ~${duration}`,
      // Appended to the expired tooltip: the block count the label rounds.
      refundOpensInBlocks: (blocks: number) =>
        `Your refund opens in ${blocks} Bitcoin ${blocks === 1 ? "block" : "blocks"}.`,
      refundMaturingUnknown: "Checking when your refund will be available...",
      prePeginNotFound:
        "Pre-Pegin transaction not found on this Bitcoin network.",
      invalid:
        "This BTCVault is invalid. The BTC UTXOs were spent in a different transaction. Check your Bitcoin wallet.",
      redemptionComplete:
        "Redemption complete. Your BTC payout has been sent to your payout address.",
      // A redeemed BTCVault whose BTC a vault keeper claimed on Bitcoin, a
      // claim no challenger blocked (#2717). The vault provider never pays;
      // the reserve reclaim, when any, is the row's own action.
      claimedByKeeper:
        "This BTCVault was redeemed, but a vault keeper claimed its BTC on Bitcoin instead of the vault provider paying it to your payout address. Please contact support.",
    },
    statusErrors: {
      expired:
        "The vault provider reports this deposit as expired. Once the BTCVault expires on Ethereum, you can refund your BTC after its Bitcoin timelock.",
      expiredCleanedUp:
        "The vault provider has stopped processing this expired deposit. If your Pre-Pegin transaction was broadcast, you can refund your BTC after its Bitcoin timelock.",
      expiredInClaim: "Deposit expired; claim transaction has been broadcast",
      invalidSigInContract:
        "Vault provider posted an invalid peg-in signature on-chain; this deposit cannot proceed. If your Pre-Pegin transaction was broadcast, you can refund your BTC after this BTCVault expires and its Bitcoin timelock passes.",
      amlRejected:
        "AML screening rejected this deposit, so it cannot be activated. If your Pre-Pegin transaction was broadcast, you can refund your BTC after this BTCVault expires and its Bitcoin timelock passes.",
      ingestionRejected:
        "The vault provider could not ingest this deposit; it cannot proceed. If your Pre-Pegin transaction was broadcast, you can refund your BTC after this BTCVault expires and its Bitcoin timelock passes.",
      babeSetupFailed:
        "The vault provider could not complete setup for this deposit; it cannot proceed. If your Pre-Pegin transaction was broadcast, you can refund your BTC after this BTCVault expires and its Bitcoin timelock passes.",
      unrecognizedStatus:
        "The vault provider reported a status this app does not recognize. Please contact support.",
    },
    primaryAction: {
      SUBMIT_WOTS_KEY: SUBMIT_WOTS_KEY_ACTION,
      SIGN_PAYOUT_TRANSACTIONS: SIGN_PAYOUTS_ACTION,
      SIGN_AND_BROADCAST_TO_BITCOIN: BROADCAST_PRE_PEGIN_ACTION,
      ACTIVATE_VAULT: "Activate",
      ACTIVATE_AND_REDEEM: "Withdraw",
      REFUND_HTLC: "Refund",
      CLAIM_EXPIRED_VAULT: "Redeem",
    },
    actionRequiredBadges: {
      SUBMIT_WOTS_KEY: KEY_REQUIRED_LABEL,
      SIGN_PAYOUT_TRANSACTIONS: SIGNING_REQUIRED_LABEL,
      SIGN_AND_BROADCAST_TO_BITCOIN: BROADCAST_REQUIRED_LABEL,
      ACTIVATE_VAULT: ACTIVATION_REQUIRED_LABEL,
      ACTIVATE_AND_REDEEM: WITHDRAW_REQUIRED_LABEL,
      REFUND_HTLC: "Refund available",
      CLAIM_EXPIRED_VAULT: REDEEM_REQUIRED_LABEL,
    },
    expiration: {
      reasons: {
        // The acknowledgment window can lapse because the depositor never
        // finished their side (for example, never signed the payouts), not
        // only because the vault provider was late. Naming a cause would
        // often be wrong, so these vaults show the heading alone.
        ack_timeout: null,
        proof_timeout: "The inclusion proof was not submitted in time",
        activation_timeout: "The BTCVault was not activated in time",
      },
      heading: "This BTCVault has expired.",
      timeAgo: {
        justNow: "just now",
        prefix: "Expired",
      },
    },
    warnings: {
      walletOwnershipMismatch: (truncatedPubkey: string) =>
        `This BTCVault was created with a different BTC public key (${truncatedPubkey}). Switch to that wallet to manage it.`,
    },
  },
  deposit: {
    disabled: {
      title: "Deposits temporarily unavailable",
      description: "Deposits are currently disabled. Please try again later.",
      bannerMessage:
        "New deposits are currently unavailable. Please try again later.",
    },
    maxVaultsReached: {
      cta: MAX_VAULTS_REACHED_TEXT,
      unavailableCta: "Unable to verify BTCVault count. Please try again",
      splitUnavailable: (used: number, cap: number) =>
        `${used} of ${cap} BTCVaults used. BTCVault split unavailable.`,
      // The protocol's own cap on BTCVaults per transaction, which is a
      // separate limit from the per-position one above. It quotes no usage
      // figures: it can apply with an empty position, where "0 of 10 used"
      // would name a cause that is not the reason.
      splitUnavailableProtocolLimit:
        "The protocol currently allows one BTCVault per transaction. BTCVault split unavailable.",
    },
    // The protocol-wide cap on live BTCVaults, a third limit separate from
    // both above. A slot frees up only when another BTCVault is redeemed or
    // expires, so the depositor can only wait.
    liveVaultCapReached: {
      cta: "Protocol BTCVault limit reached, try again later",
      splitUnavailable:
        "The protocol is near its BTCVault limit. BTCVault split unavailable.",
    },
    // The application's depositor allow-list does not include the connected
    // Ethereum account. Only the Ethereum account is checked, so the label
    // names it: switching the BTC wallet cannot help.
    allowList: {
      cta: "Ethereum wallet not on the allow list",
    },
    // The deposit CTA while the click-time BTC wallet liveness probe runs.
    checkingWalletCta: "Checking wallet...",
    // Split sizing and the deposit flow's pre-sign vault-amount checks: the
    // form hint when the SDK's `findSplitSizingViolation` refuses a split,
    // and the errors when submitted vault amounts are out of order or do not
    // add up to the deposit amount.
    splitSizing: {
      unavailable:
        "The current protocol parameters don't allow splitting a deposit into two BTCVaults. Your deposit will use a single BTCVault.",
      // The split params read (CF and the liquidation bonus curve) failed, so
      // no split can be sized at all.
      paramsUnavailable:
        "We couldn't read the protocol's risk parameters, so the BTCVault split is unavailable. Your deposit will use a single BTCVault.",
      sacrificialNotSmaller:
        "The first BTCVault of a split deposit must be smaller than the second. Close this window and start the deposit again.",
      amountsDoNotMatchDeposit:
        "The BTCVault amounts don't add up to your deposit amount. Close this window and start the deposit again.",
    },
    fundingInputCap: {
      noticeBefore: "You ",
      noticeEmphasis: (max: number) => `can use up to ${max} UTXOs`,
      noticeAfter: " per deposit. Please combine your UTXOs to proceed.",
      cta: "Consolidate your UTXOs to proceed",
    },
    steps: {
      generateSecret: "Generate secret for the deposit",
      signPeginBtc: "Sign the peg-in BTC transaction",
      signLinkProofs: "Sign proof to link your Bitcoin and Ethereum addresses",
      signAndBroadcastEth: "Sign and broadcast ETH registration",
      registrationPending:
        "Your ETH registration has been submitted. Waiting for it to confirm on Ethereum.",
      registrationSlow:
        "This is taking longer than usual. If your wallet still needs approvals, such as other Safe signers, complete them there. Keep this window open to continue here once the registration confirms. If it takes much longer, you can finish the deposit from your dashboard.",
      signAndBroadcastPrePegin: SIGN_AND_BROADCAST_PRE_PEGIN_STEP,
      confirmingDeposit:
        "Awaiting first Bitcoin confirmation (1 block · ~10 min)",
      submitWotsKey: SUBMIT_WOTS_KEY_STEP,
      awaitPayoutTransactions: "Prepare claim and payout transactions",
      authenticateSession: "Authenticate session with vault provider",
      signPayouts: SIGN_PAYOUTS_STEP,
      signRecoveryTxs: "Sign recovery transactions",
      awaitVpVerification: "Awaiting vault provider verification",
      retrieveSecret: "Retrieve secret",
      revealSecret: "Sign and broadcast ETH activation transaction",
      awaitActivationConfirmation: "Awaiting BTCVault activation confirmation",
      peginFeeWarning:
        "Your wallet may show a high network fee. It includes the fee for the later activation transaction, which the protocol requires at a fixed minimum rate.",
      signingCounter: (completed: number, total: number) =>
        `(${completed} of ${total})`,
    },
    // Browser (desktop) notifications fired when a deposit needs the depositor
    // to sign or act while the tab is in the background. `title` is the bold
    // heading; `body` is the line beneath it. Titles reuse the same constants as
    // the in-app action badges (`pegin.actionRequiredBadges`) so the two
    // surfaces can't drift. Bodies are kept short because the OS truncates long
    // notification text.
    notifications: {
      deriveVaultSecret: {
        title: SIGNING_REQUIRED_LABEL,
        body: "Approve the request in your wallet to generate your deposit secret.",
      },
      signPeginBtc: {
        title: SIGNING_REQUIRED_LABEL,
        body: "Approve the peg-in transaction in your wallet to continue your deposit.",
      },
      signPop: {
        title: SIGNING_REQUIRED_LABEL,
        body: "Sign the ownership proof in your wallet to continue your deposit.",
      },
      submitPegin: {
        title: SIGNING_REQUIRED_LABEL,
        body: "Confirm the registration in your wallet to continue your deposit.",
      },
      submitWotsKey: {
        title: KEY_REQUIRED_LABEL,
        body: "Your deposit is ready - submit your WOTS key to continue.",
      },
      signPayouts: {
        title: SIGNING_REQUIRED_LABEL,
        body: "Your vault provider has prepared your payout transactions - sign them to continue.",
      },
      signAndBroadcast: {
        title: BROADCAST_REQUIRED_LABEL,
        body: "Your deposit is registered - broadcast the Pre-Pegin transaction to continue.",
      },
      activateVault: {
        title: ACTIVATION_REQUIRED_LABEL,
        body: "Your Bitcoin is confirmed - activate your BTCVault to finish your deposit.",
      },
      activateAndRedeem: {
        title: WITHDRAW_REQUIRED_LABEL,
        body: "Your BTCVault could not be activated. Open the app to withdraw it without activating.",
      },
      claimExpiredVault: {
        title: REDEEM_REQUIRED_LABEL,
        body: "Your BTCVault expired and the peg-in spent your deposit - redeem it before its grace window closes to recover your BTC.",
      },
      // In-flow prompt nudging the depositor to allow browser notifications so
      // we can ping them when a deposit needs a signature.
      prompt: {
        title: "Stay notified",
        message:
          "Turn on browser notifications to get a reminder when your deposit needs you to sign. Reminders only work while this app stays open in a browser tab, and can fail, so check your deposit's status in the app as well.",
        enable: "Enable notifications",
        dismiss: "No thanks",
      },
    },
    groups: {
      registerDeposit: "Register deposit",
      signWots: "Set up claim",
      signPayout: "Sign payout",
      activateVault: "Activate BTCVault",
      stepCounter: (completed: number, total: number) =>
        `${completed}/${total}`,
    },
    // Screen-reader-only labels: the step/section status is otherwise conveyed
    // purely visually (spinner, checkmark, hollow circle).
    a11y: {
      stepActive: (number: number) => `Step ${number} active`,
      stepPending: (number: number) => `Step ${number} not started`,
      stepFailed: (number: number) => `Step ${number} failed`,
      stepUnknown: (number: number) => `Step ${number} status unknown`,
      groupStatus: {
        completed: "Completed",
        active: "In progress",
        upcoming: "Not started",
        failed: "Failed",
      },
    },
    progress: {
      heading: "Deposit progress",
      // Pre-sign summary card shown before the flow starts: an estimated total
      // duration suffixed to the heading (derived from the on-chain
      // confirmation depth) plus a short explanation of the grouped counts.
      summary: {
        estimate: (duration: string) => `~${duration}`,
        description:
          "Some steps need a signature in your wallet and others wait for Bitcoin or the vault provider. The counter shows how many signatures are done. You can borrow against your BTCVault only after it is activated.",
      },
      stepsCompleted: (completed: number, total: number) =>
        `${completed} of ${total} steps completed`,
      defaultSuccessMessage: PRE_PEGIN_BROADCAST_CONFIRMATION_MESSAGE,
      splitVaultLabel: (vaultNumber: number) => `BTCVault ${vaultNumber}`,
      buttons: {
        closeAndTrack: "Close & track on the Vaults page",
        retry: "Retry",
        close: "Close",
        done: "Done",
        sign: "Sign",
        signTransaction: SIGN_TRANSACTION_LABEL,
        // Hardware-wallet flows only: shown while an in-flight device signing
        // ceremony can be cancelled.
        cancelSigning: "Cancel signing",
      },
      // Cancelling is a request, not an immediate stop: the device settles the
      // in-flight signature only once the user acts on it.
      cancelRequestedNotice:
        "Cancellation requested. Finish or reject the request on your signing device to continue.",
      closeAndTrackHint:
        "No need to wait here. If a step needs you, reopen this window from the Vaults page before its deadline.",
      // Shown above Withdraw when it is offered beside Retry after a failed
      // activation. No figures: none are read from chain on this screen.
      withdrawExplanation:
        "Withdrawing cancels this deposit and cannot be undone. The vault provider then claims the BTC on Bitcoin and pays it to your payout address, minus its commission.",
    },
    btcConfirmation: {
      estRemaining: "Est. remaining",
      estRemainingValue: (minutes: number, blocksLeft: number) =>
        `~${minutes} min (${blocksLeft} BTC ${
          blocksLeft === 1 ? "block" : "blocks"
        })`,
      finalizing: "Finalizing...",
      waitingForPayoutPrep:
        "Waiting for vault provider to prepare claim and payout transactions...",
      bitcoinTx: "Pre-Pegin Bitcoin transaction",
    },
    ethConfirmation: {
      confirmations: "Confirmations",
      confirmationsValue: (confirmed: number, required: number) =>
        `${confirmed} of ${required}`,
      estRemaining: "Est. remaining",
      estRemainingValue: (seconds: number, blocksLeft: number) =>
        `~${seconds} sec (${blocksLeft} Ethereum ${
          blocksLeft === 1 ? "block" : "blocks"
        })`,
      finalizing: "Finalizing...",
      // Explains why the flow pauses here rather than moving straight to the
      // Bitcoin signature the user is expecting next.
      rationale:
        "Waiting for your Ethereum registration to be confirmed before broadcasting to Bitcoin. This lowers the risk to your deposit if the Ethereum network reorganizes.",
    },
    waitDetails: {
      status: "Status",
      // Fallback status used at the AWAIT_PAYOUT_TRANSACTIONS step on the
      // resume path, when the live BTC confirmation counter is not wired in.
      // The active deposit flow shows the counter panel instead of this.
      awaitingBtcDepthAndVpSetup:
        "Awaiting Bitcoin confirmations and vault provider setup",
      verifyingDeposit: "Verifying signatures and collecting acknowledgments",
      collectingAcknowledgments: (completed: number, total: number) =>
        `Collecting acknowledgments: ${completed} of ${total}`,
      providerStuck:
        "The vault provider is not responding. Your funds are not affected.",
      confirmingActivation: "Confirming activation",
    },
    // Ledger vault wallet only. One Ledger can hold both the
    // depositor's Bitcoin key (Babylon Vault app) and, through a wallet such as
    // MetaMask, their Ethereum account (Ethereum app). The device runs one app
    // at a time, so these tell the depositor when to switch. The dApp cannot
    // see whether the Ethereum account is on the same Ledger, so every
    // Ethereum-side hint is conditional. Network-agnostic like
    // DEVICE_WRONG_APP_BODY, except where the provider supplies the app name.
    ledger: {
      waitingForApp: {
        title: (appName: string) => `Open the ${appName} app on your Ledger`,
        body: "Unlock your Ledger if it is locked. This continues automatically once the app is open.",
        cancel: "Cancel",
      },
      reapproveNotice:
        "If you switched apps, your Ledger will ask you to approve this deposit again before signing.",
      ethAppHint:
        "If your Ethereum account is on this Ledger, open the Ethereum app on it to confirm this transaction.",
      switchBackHint:
        "A Bitcoin signature comes next. If you switched to the Ethereum app, open the Babylon Vault app on your Ledger again.",
      authenticateSession: "Approve the vault provider session on your Ledger",
      approvalBudget:
        "With a Ledger, you approve several requests in the Babylon Vault app. If your Ethereum account is on the same Ledger, you also confirm the Ethereum transactions in the Ethereum app: the registration, and each BTCVault's activation.",
      longWait:
        "You can close this window and continue later. When you come back, plug in and unlock your Ledger and open the Babylon Vault app.",
      activationPause: {
        hint: LEDGER_SECRET_RETRIEVED_HINT,
        continue: CONTINUE_LABEL,
      },
      recoveryActivationPause: {
        hint: LEDGER_SECRET_RETRIEVED_HINT,
        continue: CONTINUE_LABEL,
      },
      reconnectButton: "Reconnect Ledger",
      reconnectFailed:
        "Couldn't reconnect your Ledger. Plug it in, unlock it and open the Babylon Vault app. Update the app in Ledger Wallet if it is out of date, then choose your Ledger when your browser asks and try again.",
      secretNotHeld:
        "The retrieved secret is no longer available. Try again to retrieve it from your Ledger.",
    },
    refundSuccess: {
      heading: "Refund broadcast",
      body: "The refund transaction for your expired BTCVault has been broadcast. Your BTC returns to your wallet once it confirms.",
      doneButton: "Done",
      doNotSpendWarning: (symbol: string) =>
        `Do not spend the ${symbol} used for this deposit until the transactions are confirmed.`,
    },
    refundNotBroadcast: {
      heading: "Nothing to refund",
      body: "Your Pre-Pegin transaction was never broadcast to Bitcoin. No BTC was locked, so there is nothing to refund.",
      doneButton: "Close",
      // Surfaced when the broadcast-time re-probe finds the Pre-PegIn
      // missing (preview was stale, mempool evicted the tx between
      // preview and confirm, etc.) — keeps the user from signing a
      // refund that would only fail at broadcast.
      broadcastGuardError:
        "Your Pre-Pegin transaction is no longer on Bitcoin. There is nothing to refund.",
    },
    // Refund error when Bitcoin rejects the refund because its timelock
    // (BIP68 relative locktime) has not opened yet.
    refundTimelockNotOpen:
      "The Bitcoin timelock has not opened yet. Your refund becomes available once enough Bitcoin blocks have passed since the deposit transaction. Please try again later.",
    refundReview: {
      heading: "Review refund",
      refundAmount: "Refund amount",
      networkFeeRate: "Network fee rate",
      recommendedFeeRate: (rate: number) => `Estimated: ${rate} sat/vB`,
      recommendationUnavailable: "Estimate unavailable",
      btcNetworkFee: "BTC network fee",
      youReceive: "You'll receive",
      fallbackFeeWarning:
        "Could not fetch the mempool fee rate. The minimum relay fee may not get your refund confirmed. Set a fee rate above to continue.",
      dustError:
        "Network fee is too high: your refund would be below the Bitcoin dust limit. Lower the fee rate to continue.",
      feeRateCapError: (maxRateSatsVb: number) =>
        `Network fee rate exceeds the safety cap of ${maxRateSatsVb} sat/vB. Lower the fee rate to continue.`,
      // The cap is a percentage of the vault deposit (the SDK's basis), not of
      // the larger refund amount shown above — so frame it as the safety cap
      // rather than "% of the refund amount", which would contradict the
      // displayed figure.
      feeFractionCapError: (percent: number) =>
        `Network fee exceeds the ${percent}% refund safety cap. Lower the fee rate to continue.`,
      retryButton: "Retry",
      confirmButton: "Confirm",
      // Failures surfaced on the review screen's error callout. Kept here
      // rather than inline in the execution hook, like `reclaim.errors`.
      errors: {
        walletNotConnected: "Bitcoin wallet not connected",
        missingVaultId: "Missing BTCVault ID",
        ethWalletNotConnected: "Ethereum wallet not connected",
        invalidFeeRate: "Fee rate must be a positive number",
      },
    },
    // The tier hints are static: they name the confirmation target of the
    // mempool.space field each tile reads (hourFee / halfHourFee / fastestFee),
    // not a live estimate of the current queue. simple-staking's FeeModal does
    // the same ("Next Block" / "Estimated 30mins" / "Estimated 60mins"). On a
    // quiet signet all three fields return the 1 sat/vB floor, so one rate ends
    // up wearing three different time promises. Follow-up: port staking's
    // per-tile `warning={tierRate < defaultFeeRate}` flag, which marks the tiles
    // that are genuinely too cheap instead of hiding the hints.
    feeSelector: {
      title: "Network fee rate",
      headerUnit: FEE_RATE_UNIT,
      slowLabel: "Slow",
      slowHint: "~1 hour",
      avgLabel: "Avg",
      avgHint: "~30 min",
      fastLabel: "Fast",
      fastHint: "~10 min",
      customLabel: "Custom",
      cardUnit: FEE_RATE_UNIT,
      customInputSuffix: FEE_RATE_UNIT,
      clearCustomAria: "Clear custom fee rate",
      lowFeeWarning: "Fees are low; inclusion is not guaranteed",
    },
    activateConfirmation: {
      title: "Download BTCVault artifacts",
      // The download instruction is emphasized (primary text color) per the
      // design; the surrounding prose stays secondary.
      body: [
        { text: "Before activating, ", emphasis: false },
        { text: "download your BTCVault's recovery artifacts", emphasis: true },
        {
          text: ". If your vault provider becomes unavailable, these files are needed to claim your BTC yourself with a separate recovery tool. Activation cannot be undone.",
          emphasis: false,
        },
      ] satisfies EmphasisBodySegment[],
      // Shown once the artifacts are on disk (the download just finished, or
      // the modal opened for a vault whose artifacts were saved earlier);
      // pairs with the green-card layout.
      titleDownloaded: ARTIFACTS_DOWNLOADED_TITLE,
      bodyDownloaded: ARTIFACTS_DOWNLOADED_BODY,
      // Shown in place of the activation copy while the artifacts stream.
      downloadingTitle: "Downloading BTCVault artifacts",
      downloadingBody:
        "This may take a few minutes depending on your connection.",
      riskAcknowledgement:
        "I understand that without the artifacts I may not be able to recover my BTC if the vault provider becomes unavailable.",
      activateButton: "Activate BTCVault",
      cancelButton: "Cancel",
      cancelDownloadButton: CANCEL_DOWNLOAD_LABEL,
      // Stays a literal, not a shared constant: the visual e2e harness reads
      // this key's text from this file (`checkedOutCopy` in e2e/visual/targets.ts).
      downloadButton: "Download artifacts",
      continueWithoutButton: "Continue without",
      confirmSkipTitle: "Are you sure?",
      confirmSkipBody:
        "Continuing without downloading the recovery artifacts may put your funds at risk if your vault provider becomes unavailable.",
      // Shown under the body while the modal asks the vault provider one
      // status question before offering the skip or activation.
      probingVaultProvider:
        "Checking that your vault provider is responding...",
      // No result came back. The app cannot tell a dead provider from a proxy
      // that refused the question, so it says "could not confirm", not "down".
      vpUnconfirmedTitle: "Could not confirm your vault provider",
      vpUnconfirmedBody:
        "We could not confirm that your vault provider is responding. Do not activate this BTCVault until it can be confirmed: once activated, getting your BTC back depends on the vault provider. Nothing was submitted and your secret stays private. If it stays unreachable, do nothing: the BTCVault expires when its activation window closes, and Refund appears on this row once the Bitcoin timelock opens.",
      // Artifacts are on disk, so activation stays possible (decision D2); the
      // user still learns the provider is silent before choosing.
      vpUnconfirmedBodyDownloaded:
        "We could not confirm that your vault provider is responding. Your artifacts were saved earlier, so you can still activate; check that the file is still where you saved it. If the vault provider stays offline, this app cannot yet recover your BTC without it, so if in doubt wait: the BTCVault expires when its activation window closes, and Refund then appears on this row.",
      // The proxy or the network failed, not the provider.
      proxyUnreachableTitle: "Cannot reach the vault provider service",
      proxyUnreachableBody:
        "The app could not reach the service that connects to vault providers. Check your connection and retry. Nothing was submitted.",
      // The deposit record lacks its provider address, peg-in txid or depositor
      // key, so neither the probe nor the download can run (decision D3).
      dataIncompleteTitle: "Deposit details incomplete",
      dataIncompleteBody:
        "This deposit's vault provider or peg-in details are missing, so it cannot be checked and its artifacts cannot be downloaded. Refresh and try again. Do not activate until it can be checked.",
      // "Check again", not "Retry": the progress view's transaction Retry
      // (deposit.progress.buttons.retry) and the real-wallet E2E's generic
      // Retry handler (RETRY_BUTTON_RX in e2e/real/actions/stepMachine.ts)
      // both match the word "Retry".
      checkAgainButton: "Check again",
    },
    // Activate-and-redeem escape hatch: reveals the HTLC secret and redeems
    // the BTCVault in one transaction, skipping application activation.
    // Two cases: proven stuck (the peg-in transaction, fetched from Bitcoin,
    // validly spends the deposit) and not proven (after a failed activation).
    emergencyWithdraw: {
      title: "Withdraw without activating",
      // Reassurance first: the stuck state looks like lost funds but is
      // fully recoverable through this flow.
      // The body states the wait before the acknowledgement, not only on the
      // success screen: the BTC comes back through the vault provider's normal
      // claim pipeline, so a depositor who expects funds within the hour would
      // be committing to the reveal on a false premise. Deliberately no figure
      // — the real wait is the vault's `timelockAssert`, a protocol parameter
      // this screen does not resolve, and a hardcoded one would be a guess.
      bodyStuck:
        "The peg-in was completed on Bitcoin, but the BTCVault was never activated. Withdrawing redeems the BTCVault. The vault provider then claims the BTC on Bitcoin and pays it to your payout address, minus its commission. This takes several days.",
      // Not proven stuck: the deposit may still be refundable, so this names
      // what withdrawing costs and gives up. No figure, as for `bodyStuck`.
      // The refund sentence is conditional: the app keeps no record of a mined
      // reveal, so it cannot tell that the secret is still private.
      bodyNotProven:
        "Withdrawing cancels this deposit instead of activating it. The vault provider must then claim the BTC on Bitcoin and pay it to your payout address, minus its commission, which takes several days. The peg-in fee you already paid is not refunded. Unless a mined transaction has already made your HTLC secret public, you also give up the refund that depends on no one else: waiting for the BTCVault to expire and refunding it yourself.",
      // Not proven stuck, opened right after a mined reveal: the secret is
      // public, so the refund is no longer the depositor's alone to give up.
      bodyNotProvenSecretPublic:
        "Withdrawing cancels this deposit instead of activating it. The vault provider must then claim the BTC on Bitcoin and pay it to your payout address, minus its commission, which takes several days. The peg-in fee you already paid is not refunded. Your HTLC secret is already public, so waiting for the BTCVault to expire no longer gives you a refund that depends on no one else: anyone can broadcast the peg-in transaction first.",
      // Not-proven dialogs only, when this is the first BTCVault of a split
      // deposit and a later one can still activate.
      splitProtectionWarning:
        "This is the first BTCVault of a split deposit. Withdrawing it removes the split's liquidation protection for the remaining BTCVault.",
      // True for every body: the secret may already be public elsewhere.
      riskAcknowledgement:
        "I understand that withdrawing publishes my HTLC secret on Ethereum and cannot be undone.",
      confirmButton: "Withdraw without activating",
      retryButton: "Retry",
      cancelButton: "Cancel",
      // Pre-flight failures surfaced in the modal's error callout, so single
      // lines rather than the {title, body} shape the error modals use.
      errors: {
        btcWalletNotConnected: "Bitcoin wallet is not connected",
        ethWalletNotConnected: ETH_WALLET_NOT_CONNECTED_MESSAGE,
        withdrawFailed: "Failed to withdraw BTCVault",
        // The transaction confirmed but the receipt does not show the redeem.
        withdrawUnconfirmed:
          "Your withdrawal transaction was confirmed, but it does not show that this BTCVault was redeemed. Check this BTCVault's status before trying again. If it was not redeemed, close this window and open it again to retry.",
      },
      success: {
        heading: "Withdrawal submitted",
        body: "Your BTCVault has been redeemed. The vault provider claims the BTC on Bitcoin and pays it to your payout address, minus its commission. This takes several days.",
        doneButton: "Done",
      },
    },
    // Refund modal, when the PegIn — not a refund — already spent the deposit.
    // Names the way out instead of a retry: the refund can never land. Two
    // stages, because the spend can be found before the wallet signs or only
    // when the signed refund is rejected at broadcast. The redeem pointer is
    // conditional: the row offers no Redeem until the expiry is recorded, which
    // is what opens the grace window, or once that window closes.
    refundSweptByPegin: {
      beforeSigning:
        "The peg-in transaction already spent this deposit on Bitcoin, so it can no longer be refunded. Nothing was signed. If this BTCVault's grace window is still open, redeem it from its row instead.",
      afterSigning:
        "The peg-in transaction spent this deposit on Bitcoin before your refund could be broadcast, so it can no longer be refunded. The signed refund was not broadcast. If this BTCVault's grace window is still open, redeem it from its row instead.",
    },
    // The deposit is spent but the spending transaction was not reported, so
    // it can be neither recorded as a refund nor attributed to the peg-in.
    // Retryable: a later probe can identify it.
    refundSpenderUnknown: {
      beforeSigning:
        "This deposit was already spent on Bitcoin, but the spending transaction could not be identified. Nothing was signed. Please try again in a moment.",
      afterSigning:
        "This deposit was spent on Bitcoin before your refund could be broadcast, but the spending transaction could not be identified. The signed refund was not broadcast. Please try again in a moment.",
    },
    // Redeem an expired BTCVault whose deposit the peg-in transaction spent
    // (`claimExpiredVault`). No risk acknowledgment, unlike the stuck-state
    // withdraw: the peg-in's Bitcoin witness has already published the secret,
    // so revealing it on Ethereum gives nothing away. The body states the wait
    // and the commission before the confirm, for the same reason the withdraw
    // body does — the BTC returns through the vault provider's claim pipeline.
    claimExpired: {
      title: "Redeem expired BTCVault",
      body: "The peg-in transaction spent this deposit on Bitcoin and the BTCVault expired before it was activated, so it can no longer be refunded. Redeeming reveals your HTLC secret on Ethereum. The vault provider then claims the BTC on Bitcoin and pays it to your payout address, minus its commission. This takes several days.",
      deadline: (remaining: string) =>
        `The grace window closes in ${remaining}. After that, this BTCVault can no longer be redeemed.`,
      deadlineUnknown:
        "This BTCVault must be redeemed before its grace window closes. The deadline could not be loaded. It is checked again when you confirm.",
      windowClosedNotice:
        "The grace window to redeem this BTCVault has closed, so it can no longer be redeemed.",
      confirmButton: "Redeem",
      retryButton: "Retry",
      cancelButton: "Cancel",
      // Pre-flight failures surfaced in the modal's error callout. Every one
      // that stops before the transaction says nothing was submitted.
      errors: {
        btcWalletNotConnected: "Bitcoin wallet is not connected",
        ethWalletNotConnected: ETH_WALLET_NOT_CONNECTED_MESSAGE,
        claimFailed: "Failed to redeem BTCVault",
        hashlockMissing:
          "This BTCVault has no hashlock on chain, so it cannot be redeemed. Nothing was submitted.",
        alreadyRedeemed:
          "This BTCVault has already been redeemed. The vault provider is processing the BTC payout.",
        notRedeemable:
          "This BTCVault cannot be redeemed in its current state. Nothing was submitted.",
        vaultRecordUnavailable:
          "This BTCVault's record hasn't appeared on the node we're reading from yet. Nothing was submitted. Please try again in a moment.",
        notVerified:
          "Only a BTCVault that expired after verification can be redeemed. Nothing was submitted.",
        windowClosed:
          "The grace window to redeem this BTCVault has closed. Nothing was submitted.",
        windowUnavailable:
          "The grace window could not be checked against the current Ethereum block. Nothing was submitted. Please try again.",
        peginProofUnavailable: PEGIN_PROOF_UNAVAILABLE,
        peginProofFailed: PEGIN_PROOF_FAILED,
        // The only exit after the peg-in spends the deposit, and the wrong one
        // before: revealing the secret while the deposit is unspent lets anyone
        // broadcast the peg-in ahead of the depositor's own refund.
        notSpentByPegin:
          "The peg-in transaction has not spent this deposit on Bitcoin, so nothing was submitted. While the deposit is unspent, refund it instead once its timelock passes.",
        spentByOther:
          "This deposit was spent on Bitcoin by a transaction other than the peg-in, so there is nothing to redeem. Nothing was submitted.",
        // Not final: an unconfirmed competing spend can still lose to the
        // peg-in, and a spend whose transaction is not reported cannot be
        // attributed at all. Both leave Retry available.
        spentByOtherUnconfirmed:
          "A transaction other than the peg-in is spending this deposit on Bitcoin and has not confirmed yet. Nothing was submitted. Try again once it settles.",
        spenderUnknown:
          "This deposit was spent on Bitcoin, but the spending transaction could not be identified. Nothing was submitted. Please try again in a moment.",
        // The secret is derived from the BTC wallet, never typed, so the
        // realistic cause of a mismatch is the wrong wallet being connected.
        secretMismatch:
          "The secret derived from the connected Bitcoin wallet does not match this BTCVault. Connect the Bitcoin wallet you deposited with and try again. Nothing was submitted.",
        spendUnavailable:
          "Could not confirm on Bitcoin that the peg-in transaction spent this deposit. Nothing was submitted. Please try again in a moment.",
      },
      success: {
        heading: "Redemption submitted",
        body: "Your BTCVault has been redeemed. The vault provider claims the BTC on Bitcoin and pays it to your payout address, minus its commission. This takes several days.",
        doneButton: "Done",
      },
    },
    artifactDownload: {
      title: "Download BTCVault artifacts",
      body: "Download your BTCVault artifacts. If your vault provider becomes unavailable, these files are needed to claim your BTC yourself with a separate process.",
      // Link after the body, to the docs page that explains the artifacts.
      learnMore: "Learn more",
      // Shown after the download completes (third copy bucket for the
      // same modal); the green-card layout pairs with this title.
      titleDownloaded: ARTIFACTS_DOWNLOADED_TITLE,
      bodyDownloaded: ARTIFACTS_DOWNLOADED_BODY,
      cancelButton: "Cancel",
      cancelDownloadButton: CANCEL_DOWNLOAD_LABEL,
      // Right footer button in the downloaded state. This dialog only
      // confirms the artifacts are on disk (collateral list); it doesn't
      // perform activation, so the label simply dismisses it.
      doneButton: "Done",
      // Left footer button in the downloaded state: the saved file may since
      // be lost, so the dialog can fetch it again.
      downloadAgainButton: DOWNLOAD_AGAIN_LABEL,
      // Variants of the recoveryArtifacts messages that speak about
      // activation, the risk acknowledgement, or the artifact warning, for a
      // vault that is active or expired after Verified, where those clauses
      // do not apply.
      fallbackSaveHint:
        "This browser must hold the entire file in memory and may run out on a smaller device. It also cannot confirm the file was saved. For a reliable download, use a Chromium-based browser such as Chrome or Brave.",
      unverifiedSaveNotice:
        "Check your downloads folder for the file. This browser does not report whether the save completed. For a confirmed save, download again using a Chromium-based browser such as Chrome or Brave.",
      uncheckedGraphNotice:
        "This browser has no record of the transactions you signed for this deposit, so the file could not be compared with them.",
      signedGraphMismatch:
        "These artifacts do not match the transactions you signed, so they were not saved. Contact support.",
    },
    vaultActivatedSuccess: {
      heading: "BTCVault activated",
      body: "Your BTCVault is active and has been added to your position as collateral.",
      goToDashboard: "Go to Overview",
    },
    // Replaces the activated screen when an activation landed but the registry
    // redeemed a BTCVault for the depositor instead of adding it to the
    // position (an application cap was exceeded, or the application rejected
    // it). `full` when every BTCVault of the deposit was returned, and on the
    // per-vault activation screen, which knows only its own BTCVault;
    // `partial` when only some were, whatever became of the others (active,
    // or since withdrawn or liquidated), so it says nothing about them.
    // Neither names a count, so each reads for one BTCVault or several. No day
    // count, for the reason given at `emergencyWithdraw.bodyStuck`.
    vaultReturnedSuccess: {
      full: {
        heading: "Collateral not added to your position",
        body: "Your deposit could not be added to your position, so it was redeemed instead of activated. The vault provider claims the BTC on Bitcoin and pays it to your payout address, minus its commission. This takes several days.",
      },
      partial: {
        heading: "Part of your collateral was not added to your position",
        body: "Not every BTCVault in this deposit could be added to your position. Any that could not were redeemed instead of activated, and the vault provider claims their BTC on Bitcoin and pays it to your payout address, minus its commission. This takes several days.",
      },
      // Same label as the activated screen: the real-wallet E2E
      // (e2e/real/actions/stepMachine.ts) detects the end of a deposit by it.
      goToDashboard: "Go to Overview",
    },
    // The same screen after the depositor's own Withdraw. `full` when every
    // BTCVault of the deposit was withdrawn; `partial` says nothing of the rest.
    vaultWithdrawnSuccess: {
      full: {
        heading: "Your deposit was withdrawn",
        body: "You withdrew this deposit without activating it. The vault provider claims the BTC on Bitcoin and pays it to your payout address, minus its commission, which takes several days.",
      },
      partial: {
        heading: "Part of your deposit was withdrawn",
        body: "You withdrew part of this deposit without activating it. The vault provider claims that BTC on Bitcoin and pays it to your payout address, minus its commission, which takes several days.",
      },
    },
    recoveryArtifacts: {
      cardTitle: "Recovery artifacts",
      cardSubtitle: "Recovery file for this BTCVault",
      cardSize: "Up to ~1 GB",
      // Size variant rendered once the download has completed.
      cardSizeDownloaded: "~1 GB",
      downloadingButton: "Downloading...",
      cancelConfirmation: {
        title: "Cancel artifact download?",
        body: "If you cancel, you must start the download again.",
        keepButton: "Keep downloading",
        cancelButton: "Yes, cancel download",
      },
      // Caption under the progress bar while bytes are streaming.
      doNotCloseHint: "Do not close this window while downloading.",
      cannotAuthenticate:
        "Cannot authenticate with the vault provider. Please refresh and try again.",
      phoneReminder: {
        title: "Save your recovery artifacts",
        subtitle: "Computer required ~1 GB",
        body: "Artifacts can't be downloaded on a phone. They can only be checked in the browser you signed with, so downloading on a computer will ask you to accept that they are unchecked.",
      },
      // The deposit's vault provider address could not be turned into a
      // proxy URL (malformed address or missing proxy configuration).
      vaultProviderUnreachable:
        "Cannot reach the vault provider for this deposit. Please refresh and try again.",
      // Progress/status lines surfaced in the card while the download hook
      // works through its fetch / re-auth / wait-for-provider states.
      // The signature status shows while the cold-cache auth prime waits on
      // the BTC wallet's signature prompt.
      signTransaction: SIGN_TRANSACTION_LABEL,
      fetchingArtifacts: "Fetching artifacts from vault provider...",
      reauthenticating: "Re-authenticating with vault provider...",
      // Covers ARTIFACTS_NOT_READY and INVALID_STATE; the provider names no cause.
      waitingForProvider:
        "Waiting for the vault provider to make the artifacts available...",
      notAvailable:
        "The vault provider still does not serve the artifacts. Check the vault status, then try again.",
      // Error fallbacks shown when a thrown error carries no usable message.
      authenticationFailed: "Authentication failed",
      reauthenticationFailed: "Re-authentication failed",
      downloadFailed: "Download failed",
      downloadLimitReached:
        "Too many artifact download requests. Wait and try again later.",
      // An HTTP status the download does not handle; `name` is the vault
      // provider's error_name when its body carried one, else empty.
      downloadFailedHttp: (status: number, name: string) =>
        `Download failed: HTTP ${status}${name ? ` ${name}` : ""}`,
      // Every transfer attempt for one request, the manifest or a session,
      // failed on the network.
      transferRetriesExhausted: (attempts: number) =>
        `The download failed after ${attempts} attempts. Check your connection and try again.`,
      // The vault id the indexer gave the card does not derive from the
      // deposit's pegin txid and depositor address. Retrying the download
      // cannot help; a refresh re-reads the vault id.
      vaultIdMismatch:
        "This BTCVault's identity does not match the deposit it was requested for. Refresh and try again; contact support if it persists.",
      // A size or key-set assertion failed while the kit was being written.
      kitLengthMismatch:
        "The recovery kit could not be assembled. Try the download again.",
      // Shown while the browser's save-location dialog is open. The picker is
      // opened before the wallet prompt, so this is the first status a user
      // sees after pressing Download.
      choosingSaveLocation: "Choose where to save your artifacts...",
      savePickerDescription: "BTCVault recovery artifacts",
      // The browser refused the chosen location, or the write failed partway
      // through (permission revoked, disk full).
      fileAccessDenied:
        "Could not write to the selected location. Choose a different folder and try again.",
      // Browsers without the File System Access API must hold the whole file
      // in memory, which a full-size bundle does not survive.
      tooLargeForBrowser:
        "This browser cannot save a file this large. Please use a Chromium-based browser, such as Chrome or Brave, to download your artifacts.",
      // Rendered on those same browsers before the download starts, so the
      // limits are not a surprise partway through a long transfer. This path
      // must hold the whole ~700 MB file in memory, and the browser reports
      // nothing back about whether it was saved.
      fallbackSaveHint:
        "This browser must hold the entire file in memory and may run out on a smaller device. It also cannot confirm the file was saved, so your BTCVault will keep showing the artifact warning. For a reliable download, use a Chromium-based browser such as Chrome or Brave.",
      // Shown after that same fallback path finishes. The transfer is done and
      // the file was handed to the browser, but a blocked or dismissed save
      // looks identical to a successful one from here, so this state stops
      // short of claiming the download succeeded — the risk acknowledgement
      // stays required and the vault keeps warning.
      unverifiedSaveTitle: "Download finished, but we cannot confirm it saved",
      unverifiedSaveNotice:
        "Check your downloads folder for the file. Because this browser does not report whether the save completed, your BTCVault will keep showing the artifact warning. To clear it, download again using a Chromium-based browser such as Chrome or Brave.",
      // pegin.md §5.9 check (a). The artifacts are compared with a record of
      // the transactions this browser signed. With no readable record (signed
      // on another device, browser data cleared or unreadable, or signed before
      // the record existed) the file is still saved, but does not count as checked.
      uncheckedGraphTitle: "Downloaded, but not checked",
      uncheckedGraphNotice:
        "This browser has no record of the transactions you signed for this deposit, so the file could not be compared with them. The risk acknowledgment stays required.",
      // An unchecked file saved through the fallback path. A confirmed save
      // would not make it checked, so this promises nothing clears.
      uncheckedUnverifiedSaveNotice:
        "Check your downloads folder for the file. This browser does not report whether the save completed.",
      // With no record to compare with, the served graph still has to be
      // well formed. Nothing is saved; nothing here contradicts a signature.
      servedGraphUnreadable:
        "The vault provider returned artifacts that could not be read, so nothing was saved. Try again later, or contact support if it continues.",
      // Without the Ethereum account there is no record to look up.
      signedGraphWalletNotConnected:
        "Connect the Ethereum wallet you deposited with, so the artifacts can be checked against what you signed, then try again.",
      // The vault provider served a graph other than the one signed. Nothing
      // is saved; retrying cannot help, so this points at support.
      signedGraphMismatch:
        "These artifacts do not match the transactions you signed, so they were not saved. Do not activate this BTCVault. Contact support.",
    },
    form: {
      // Deposit CTA labels set by getDepositButtonState
      // (services/deposit/validations.ts).
      ctaGeoBlocked: REGION_UNAVAILABLE_TEXT,
      ctaReconnectWallet: "Reconnect wallet",
      ctaReconnectingWallet: "Reconnecting wallet...",
      providerSelectOne: "Select one vault provider",
      computingAllocation: "Computing allocation...",
      ethBalanceChecking:
        "Checking your ETH balance and the Ethereum deposit fee...",
      refreshEthBalance: "Refresh ETH balance",
      registrationGasCheckedLater:
        "Your ETH balance covers the Ethereum deposit fee. Network gas is checked before Ethereum registration. Activation gas is separate.",
      transactionReserveLabel: "Depositor claim output",
      transactionReserveTooltip: `${RESERVE_PURPOSE} If it goes unused, you can reclaim it once your BTCVault has settled.`,
      // Labeled "Available", not "Balance": the field shows the depositable
      // maximum — the wallet balance net of the fee buffer, inscription UTXOs
      // and the supply cap — not the raw wallet balance.
      balanceLabel: "Available",
      pendingConfirmationNotice: (amount: string) =>
        `${amount} pending confirmation`,
      pendingConfirmationTooltip:
        "Only balances confirmed in a Bitcoin block are shown here. This amount is still waiting to confirm.",
      doNotSplit: "Do not split",
      selectVaultProvider: "Select vault provider",
      providerSelectDescription: "Choose a vault provider for your BTCVault",
      // v3 picker intro. The docs clause + link is appended only when a vault
      // provider docs URL is configured (see VAULT_PROVIDER_DOCS_URL); the
      // lead-in sentence stands alone otherwise.
      providerSelectDescriptionV3:
        "Choose a vault provider to help maintain your BTCVault. You can't change it after you deposit.",
      providerSelectDescriptionDocs:
        " For more information about vault providers or to create your own, ",
      providerSelectDescriptionLink: "please go here.",
      // Sub-line under the v3 intro, describing the picker's ordering.
      providerSortNote: "Sorted by most recent deposit",
      // Replaces the sort note while a vault provider link pins its provider
      // above the sorted list.
      providerSortNotePinned:
        "The vault provider from your link is listed first. Others are sorted by most recent deposit.",
      providerSelectEmpty: "No vault providers are available right now.",
      providerStatusUnavailable: "Unavailable",
      // Tooltip on a provider the picker shows as unavailable
      // (utils/vaultProviderStatus.ts).
      providerUnavailableReason:
        "This vault provider is unavailable right now. Choose another provider.",
      // Deposit form error after the Reconnect button fails.
      reconnectWalletFailed:
        "Could not reconnect your Bitcoin wallet. Check that it is unlocked and connected, then try again.",
      // Status label for a vault provider that has recently been unreachable
      // per the health proxy. It stays selectable (health can recover).
      providerStatusUnhealthy: "Recently unreachable",
      // Per-provider metric labels shown in the picker.
      providerCommissionLabel: "Commission",
      // v3 picker column labels + healthy-provider status line. The v3 rows
      // are a metric table, so the labels sit under their values instead of
      // reading as a sentence.
      providerActiveBtcLabel: "Active BTC",
      providerLastDepositLabel: "Last deposit",
      providerStatusActive: "Active",
      // Fee-breakdown lines (DepositFeesBreakdown) shown before the user
      // submits. The commission label appends the percent, e.g. "Vault
      // Provider commission (2.50%)"; net payout is the deposit minus that
      // commission.
      networkFeeRateLabel: "Network fee rate",
      networkFeeRateTooltip:
        "Bitcoin network fee rate for your Pre-Pegin funding transaction. Raise it during congestion so the transaction confirms sooner.",
      btcNetworkFeeLabel: "BTC network fee",
      btcNetworkFeeTooltip:
        "Estimated Bitcoin miner fee for the Pre-Pegin funding transaction at the selected fee rate.",
      vpCommissionLabel: VP_COMMISSION_LABEL,
      vpCommissionTooltip:
        "The vault provider's fee, deducted from your payout when you redeem. Set by the vault provider, shown here before you deposit, and fixed once you deposit.",
      netPayoutLabel: "Net payout",
      netPayoutTooltip:
        "What you receive at payout: your deposit minus the vault provider's commission.",
      // Placeholder while a metric (commission, active BTC) is loading or
      // could not be fetched.
      providerMetricPlaceholder: EMPTY_VALUE_DASH,
      // Accessible label / tooltip for the per-provider explorer link.
      providerExplorerLinkLabel: "View vault provider on explorer",
      // Accessible label / tooltip for the per-provider copy button. It copies
      // a link that opens the app with this vault provider preselected.
      providerCopyLinkLabel: (providerName: string) =>
        `Copy link to deposit with ${providerName}`,
      // Split-option title. "Two-vault split" (not "UTXO split") because the
      // UTXO concept is never introduced to the depositor; the ratio (e.g.
      // "26/74") shows how the deposit is divided across the two BTCVaults.
      splitOptionLabel: (splitRatioLabel: string | null) =>
        splitRatioLabel
          ? `${TWO_VAULT_SPLIT_NAME} - ${splitRatioLabel}`
          : TWO_VAULT_SPLIT_NAME,
      splitOptionRecommended: "(Enables partial liquidation)",
      splitSliderStepLabel: "Partial liquidation",
      // Shown inside the expanded split selector, under the two-vault option,
      // when the deposit is below the minimum needed to split across two
      // vaults; that option stays visible but disabled. `minBtc` already
      // carries the network coin symbol (e.g. "0.4 BTC"). The split name and
      // minimum are emphasized (primary text) by the component; the rest stays
      // secondary. The component joins these fragments with explicit `{" "}`
      // separators.
      splitTooLowTooltip:
        "Deposits below this amount may be fully liquidated in a single event.",
      // `announcement` is the same sentence unsplit, for the off-screen live
      // region that reads it out. Assembled from the fragments rather than
      // written twice: two copies of one sentence drift, and the one nobody
      // can see is the one that drifts unnoticed.
      splitTooLowHint: (minBtc: string) => {
        const prefix = "To use";
        const splitName = TWO_VAULT_SPLIT_NAME;
        const middle = ", increase your deposit to";
        const minimum = `at least ${minBtc}`;
        return {
          prefix,
          splitName,
          middle,
          minimum,
          announcement: `${prefix} ${splitName}${middle} ${minimum}`,
        };
      },
      splitOptionDescription:
        "Split your BTC into two BTCVaults so a first liquidation can seize less BTC. It does not prevent liquidation. The smaller BTCVault is seized first. Each BTCVault has its own fees, activation and recovery file.",
      noSplitOptionDescription:
        "Your BTC will be deposited into a single BTCVault.",
      // "Learn more here." link appended to the split-option description in
      // UtxoSplitSelector and to the deposit slider's split-minimum marker
      // tooltip, pointing at the partial-liquidation docs.
      learnMore: "Learn more here.",
      // CollateralFactorRow: leads with the max-borrowable USD, CF in parens.
      maxToBorrowLabel: "Max to borrow:",
      cfParenthetical: (percent: string) => `(CF=${percent})`,
      // CollateralFactorRow tooltip: why the figure sits below value × CF.
      maxToBorrowTooltip: (minHealthFactor: number) =>
        `Your deposit's value times the collateral factor, less a buffer that keeps your health factor above ${minHealthFactor} if you have no other debt. Existing debt, a market's available liquidity or its borrow limit can lower the amount you can actually borrow. This is the Safe mode limit. With Safe mode off, the Borrow form allows more.`,
      // DepositFeesBreakdown: "Protocol Fee" line renamed to "Deposit fee".
      depositFeeLabel: "Deposit fee",
      depositFeeTooltip:
        "A one-time fee set by the protocol, paid in ETH for each BTCVault. It is refunded if setup does not finish in time, but not if you do not activate in time.",
      suggestedDepositLabel: "BTCVault size for partial liquidation:",
    },
    resume: {
      broadcastSuccessMessage: PRE_PEGIN_BROADCAST_CONFIRMATION_MESSAGE,
      readyToActivateMessage:
        "Your payout transactions are signed and verified. Your BTCVault is ready to activate.",
      wotsMismatchError: WRONG_WALLET_BODY,
      // Resume preflight guards (rendered via mapDepositError's pass-through,
      // same pattern as wotsMismatchError above). walletNotConnected is shared
      // by the WOTS and HTLC-secret-recovery submit handlers.
      walletNotConnected: "Bitcoin wallet is not connected",
      secretRecoveryMissingPrePegin:
        "The Pre-Pegin transaction is missing, so your secret can't be recovered.",
      // Resume's cold path fires a wallet approval the WOTS step copy doesn't
      // mention, and some extensions queue it without surfacing a popup.
      wotsWalletApprovalHint:
        "You may be asked to approve a request in your Bitcoin wallet. If no approval window appears, open your wallet extension.",
      // The card a resumed deposit shows before its wallet prompt, unless the
      // depositor opened it from the row button naming this same action.
      start: {
        broadcast: {
          heading: SIGN_AND_BROADCAST_PRE_PEGIN_STEP,
          body: "Your wallet will ask you to sign the Pre-Pegin transaction, which is broadcast to the Bitcoin network right after.",
          button: BROADCAST_PRE_PEGIN_ACTION,
        },
        wots: {
          heading: SUBMIT_WOTS_KEY_STEP,
          body: "Your wallet will ask to derive a key that sets up this BTCVault's one-time signatures.",
          button: SUBMIT_WOTS_KEY_ACTION,
        },
        payout: {
          heading: SIGN_PAYOUTS_STEP,
          body: "Your wallet may first ask you to approve a sign-in key for the vault provider, then ask you to sign the Payout and NoPayout transactions. The vault provider gets no signature until all of them are signed.",
          button: SIGN_PAYOUTS_ACTION,
        },
      },
    },
    warnings: {
      depositRecordNotSaved:
        "Your deposit was registered on-chain, but this browser couldn't save a local copy. Free up browser storage or exit private browsing so it shows up here for tracking.",
      overlapCheckUnavailable:
        "Saved deposit records in this browser couldn't be read, so we couldn't check whether this deposit uses Bitcoin reserved by another pending deposit. Check the Vaults page for pending deposits before you continue.",
      reusesReservedUtxos: (count: number) =>
        count <= 1
          ? "This deposit uses the same Bitcoin as another of your pending deposits. If you continue, that deposit can't be completed and will expire on its own. No BTC was sent for it."
          : `This deposit uses the same Bitcoin as ${count} of your other pending deposits. If you continue, those deposits can't be completed and will expire on their own. No BTC was sent for them.`,
      wotsReadinessTimeout: (vaultNumber: number) =>
        `BTCVault ${vaultNumber}: the vault provider wasn't ready for the next step yet. Your BTC has been sent. Finish this step from the Vaults page before the setup deadline, or the deposit expires and you can only refund your BTC after its Bitcoin timelock.`,
      wotsReadinessTerminal: vaultCannotCompleteMessage,
      payoutReadinessTerminal: vaultCannotCompleteMessage,
      wotsSubmissionFailed: (vaultNumber: number, error: string) =>
        `BTCVault ${vaultNumber}: WOTS key submission failed - ${error}`,
      payoutSigningFailed: (vaultNumber: number, error: string) =>
        `BTCVault ${vaultNumber}: Payout signing failed - ${error}`,
      // Self-requested device cancel: the loop stops here, so later vaults
      // are left unattempted (no warning) rather than marked failed.
      payoutSigningCanceled: (vaultNumber: number) =>
        `BTCVault ${vaultNumber}: Payout signing canceled - you can finish signing when you're ready`,
      dismissReusesReservedUtxos: "Dismiss",
    },
    errors: {
      invalidSecret:
        "The secret derived from your Bitcoin wallet doesn't match this BTCVault, so nothing was submitted. Connect the Bitcoin wallet and account that created this deposit, then try again.",
      // The pre-send check found the registry would redeem this BTCVault
      // instead of adding it to the position, at the gas search ceiling or at
      // the planned limit. Nothing is sent. The registry redeems when a cap
      // (total or per-address) is exceeded or the application's activateVault
      // reverts, and the planned-limit re-check can also trip on gas, so the
      // cause is hedged. The retry is bounded by the activation window, which
      // closes 25 blocks before the deadline, not by "later".
      activationWouldRedeem:
        "Activation was checked before sending. This BTCVault would have been redeemed instead of added to your position, so nothing was submitted. This usually means the Aave integration is not accepting it right now, for example because it is paused or a deposit cap has been reached. You can retry while the activation window is open. If it keeps happening, contact support.",
      // The configured RPC does not serve eth_simulateV1, so the pre-send
      // check cannot run and nothing is sent. Retrying cannot help.
      activationCheckUnsupported:
        "The network connection can't run the safety check needed before activation, so nothing was submitted. Contact support before the activation deadline. If the BTCVault expires, you can refund your BTC once its Bitcoin timelock opens.",
      // The registry holds no hashlock for this BTCVault: neither reveal can run.
      activationHashlockMissing:
        "BTCVault hashlock not found. The BTCVault may not support activation.",
      // Fallback when an activation fails with nothing readable to show.
      activationFailed: "Failed to activate BTCVault",
      // Replaces calldata and the HTLC secret in an activation error.
      redactedHex: "[HEX_REDACTED]",
      // Appended only when the revert was mined, which made the secret public.
      activationRevertedSecretPublic:
        "This transaction was confirmed but failed, and it published your deposit secret. Activate again as soon as you can, before the activation deadline. If activation is not possible, use Withdraw without activating once it is offered. If the BTCVault expires after the peg-in has moved your BTC, you can only redeem it, not refund it.",
      // The same, for a mined Withdraw revert: Withdraw is the action that failed.
      withdrawRevertedSecretPublic: `The withdrawal did not go through and your BTCVault is unchanged. Because the transaction was mined, your HTLC secret is now public. Retry now, before the activation deadline. If the deadline passes, the BTCVault expires. ${EXPIRED_SECRET_PUBLIC_STEPS}`,
      // The same, for a mined revert of either reveal that the other reveal
      // would hit too: an immediate retry may not land, so it names none.
      revertedSecretPublicCheckStatus: `Because the transaction was mined, your HTLC secret is now public. Check this BTCVault's status before trying again. If its status has not changed when the activation deadline passes, the BTCVault expires. ${EXPIRED_SECRET_PUBLIC_STEPS}`,
      // The same, when the mined revert was the passed deadline: no retry can land.
      deadlineRevertedSecretPublic: DEADLINE_REVERTED_SECRET_PUBLIC,
      // Surfaced if deposit execution is reached while the protocol is frozen or
      // paused — aborted up front, before the on-chain registration and the BTC
      // broadcast, so no funds are locked and the user can retry once it resumes.
      protocolPaused:
        "New deposits are disabled while the protocol is paused or frozen. No Bitcoin was sent. Try again once the pause is lifted.",
      supplyCapUnavailable: "Unable to verify supply cap. Please try again",
      supplyCapReached:
        "Supply cap reached. New deposits can't be accepted until there is room.",
      capBelowMinimum: (remainingBtc: string, minBtc: string) =>
        `Deposit cap almost reached: only ${remainingBtc} BTC can still be deposited, below the minimum deposit of ${minBtc} BTC`,
      exceedsCap: (remainingBtc: string) =>
        `Deposit cap almost reached: only ${remainingBtc} BTC can still be deposited`,
      cannotActivateInState: (state: string) =>
        `Cannot activate: BTCVault is in ${state} state. Activation is only valid when VERIFIED.`,
      // Must never contain the mapper's full broadcast-stage label
      // ("Failed to broadcast Pre-Pegin transaction"): that would show
      // retryable broadcast copy for a terminal state.
      cannotBroadcastInState: (state: string) =>
        `Cannot continue: BTCVault is in ${state} state. This step is only valid while the BTCVault is PENDING.`,
      cannotBroadcastInOnChainState: (state: string) =>
        `Cannot continue: on-chain BTCVault is in ${state} state. This step is only valid while the vault is PENDING.`,
      // Resume refuses a vault record with no depositor Bitcoin key. A wallet
      // reconnect cannot fix a malformed record, so this is not a mismatch.
      depositorBtcKeyMissing:
        "This BTCVault has no registered Bitcoin key on-chain, so it cannot be resumed. Please contact support.",
      // ----------------------------------------------------------------------
      // Deposit-flow error callout copy (title + body). Consumed by
      // `mapDepositError` (utils/errors/depositErrors.ts). `defaultTitle` is the
      // generic fallback title shown in the error Callout; `genericBody` is the
      // fallback body only when the raw error is unrecognized and unsafe to show.
      // ----------------------------------------------------------------------
      defaultTitle: TRANSACTION_FAILED_TITLE,
      genericBody:
        "Something went wrong during your deposit. Please try again.",
      // Action on the error callout: puts the full raw error on the clipboard
      // so a report carries the whole thing, not a screenshot of part of it.
      copyDiagnostics: "Copy error details",
      diagnosticsCopied: "Copied",
      diagnosticsCopyFailed: "Couldn't copy. Select and copy manually",
      // A send the wallet may have broadcast despite refusing it: not a
      // failure, so it does not take the failure title. The deposit screens
      // show it without Retry, so the body says how to try again.
      sendOutcomeUnknown: {
        title: "Transaction status unknown",
        body: `${SEND_OUTCOME_UNKNOWN} If it did not go through, close this window and open it again to retry.`,
      },
      // Ethereum finality gate (see services/vault/ethConfirmationGate.ts).
      // Both fire before the Pre-PegIn broadcast, so no Bitcoin has moved —
      // say that first, because stopping right after an on-chain registration
      // reads as alarming and is not.
      ethRegistrationNotFinal: {
        title: "Ethereum confirmation timed out",
        body: "Your Ethereum registration was submitted but hasn't been confirmed deeply enough yet. No Bitcoin has been broadcast. Resume this deposit from the Vaults page once the network settles.",
      },
      storageUnreadable: {
        title: "Saved deposit records could not be read",
        body: "This browser's saved deposit records could not be read, so a new deposit cannot be saved here. Reload the page and try again. Nothing was deleted.",
      },
      ethRegistrationMissing: {
        title: TRANSACTION_FAILED_TITLE,
        body: "Your Ethereum registration is no longer visible on-chain, so the deposit was stopped before any Bitcoin was broadcast. Please start a new deposit.",
      },
      // An empty vault record read back from the registry. The raw SDK message
      // says "not found on-chain", which reads as data loss; the overwhelmingly
      // likely cause is an RPC node that has not caught up to the block the
      // registration was mined into, so the copy says "still confirming" and
      // points at the resume path. Never say "not found" for a vault we just
      // registered. See utils/errors/depositErrors.ts.
      vaultRegistrationNotYetVisible: {
        title: "Registration still confirming",
        body: "Your Ethereum registration hasn't appeared on the node we're reading from yet. This usually settles within a minute. Resume this deposit from the Vaults page shortly.",
      },
      insufficientEthForGas: {
        title: TRANSACTION_FAILED_TITLE,
        body: "Your wallet does not have enough ETH for the Ethereum deposit fee and network gas. Add ETH on this network and try again.",
        amounts: (required: string, balance: string, shortfall: string) =>
          `Your wallet needs at least ${required} ETH and has ${balance} ETH. Add at least ${shortfall} ETH, then try again. Network gas can increase the amount needed.`,
      },
      depositChanged: {
        title: "Deposit changed",
        body: "Your wallet, provider or amount changed. Close this screen and start the deposit again.",
      },
      ethBalanceUnavailable: {
        title: "ETH balance check unavailable",
        body: "We could not check your ETH balance or the Ethereum deposit fee. Try again before you sign.",
      },
      // Fail-closed preflight: the protocol (or a resumed deposit's stamped
      // version) requires a transaction format this app build cannot
      // construct. Shown as the disabled deposit CTA label (title) and as
      // the error body on resume actions (broadcast / sign / refund) and in
      // the defense-in-depth error mapping. No funds move.
      appVersionUnsupported: {
        title: "App update required",
        body: "This deposit requires a newer version of the app. Please refresh the page and try again. If the issue persists, contact support.",
      },
      activationDeadlinePassed: {
        title: ACTIVATION_DEADLINE_PASSED_TITLE,
        body: ACTIVATION_DEADLINE_PASSED_BODY,
      },
      // The same callout when the deadline revert was mined: the secret is public.
      activationDeadlinePassedSecretPublic: {
        title: ACTIVATION_DEADLINE_PASSED_TITLE,
        body: `${ACTIVATION_DEADLINE_PASSED_BODY} ${DEADLINE_REVERTED_SECRET_PUBLIC}`,
      },
      signingRejected: {
        title: "Signing rejected",
        body: "You rejected the request in your wallet. Try again to approve it and continue.",
      },
      // Self-requested cancel (the in-app "Cancel signing" affordance), as
      // opposed to a rejection on the wallet/device itself. Names no button:
      // this surface renders only Close. Pre-registration windows only —
      // "did not continue" is true there because nothing is on-chain yet.
      signingCanceled: {
        title: "Signing canceled",
        body: "You canceled the signature request, so the deposit did not continue. No Bitcoin was spent.",
      },
      // A cancel settling after the Ethereum registration is mined: gas is
      // spent and the vaults await the Pre-PegIn, so point at the in-modal
      // Retry and the dashboard resume instead of implying nothing happened.
      // No Bitcoin has moved.
      signingCanceledAfterRegistration: {
        title: "Signing canceled",
        body: "You canceled the signature request. Your deposit is already registered on Ethereum. Retry to continue signing, or resume it later from the Vaults page. If you don't finish, the registration expires on its own; if your Bitcoin was already sent for this deposit, you can refund it once its Bitcoin timelock opens.",
      },
      // The wallet took the registration (an EOA's broadcast or a Safe
      // proposal), but the flow stopped waiting before it confirmed: the wait
      // timed out, or an inconclusive answer ended it. It can still confirm,
      // and a second deposit would pay the registration fee again. No Bitcoin
      // has moved: the Pre-PegIn follows the registration.
      registrationUnconfirmed: {
        title: "Registration not confirmed yet",
        body: "Your ETH registration has been submitted but hasn't confirmed yet, and it may still confirm. Don't start another deposit for now. Once it confirms, continue this deposit from your dashboard. If it doesn't appear there, check the transaction in your wallet before you deposit again. No Bitcoin has been spent.",
      },
      // Also covers the integrity checks on the wallet's returned PSBT, so
      // the lock is offered as a possibility, not stated as the cause.
      signingFailed: {
        title: "Signing failed",
        body: "Your Bitcoin wallet couldn't sign the transaction. If it's locked, unlock it and try again. No Bitcoin has been broadcast.",
      },
      // Shown on the dashboard resume (its usual producer) and in the fresh
      // flow, which offers no Retry; "from your dashboard" is true on both.
      preparationFailed: {
        title: "Preparation failed",
        body: "We couldn't prepare your Bitcoin transaction for signing. No Bitcoin has been broadcast. You can try again from the Vaults page.",
      },
      walletNotConnected: {
        title: "Wallet not connected",
        body: "Please reconnect your Bitcoin and Ethereum wallets, then try again.",
      },
      // Resume's Ethereum-account check. mapDepositError matches
      // "wallet is not connected", so keep that phrase.
      ethWalletNotConnected: ETH_WALLET_NOT_CONNECTED_MESSAGE,
      walletAccountChanged: {
        title: "Wallet account or network changed",
        body: "Your wallet's account or network changed during the deposit. Please restart the deposit with the original account and network.",
      },
      utxosUnavailable: {
        title: "Bitcoin funds unavailable",
        body: "We couldn't confirm your Bitcoin funds are available. They may be in use by another deposit. Please try again in a moment.",
      },
      // Post-registration only: a Pre-Pegin input was not found unspent. One
      // mempool read decides this, so point at the dashboard, not at a
      // new deposit; the registration expires on its own if it stays true.
      inputSpentAfterRegistration: {
        title: "Bitcoin funds no longer available",
        body: "A Bitcoin input for this deposit is no longer available, so the Pre-Pegin can't be broadcast from here. The Ethereum registration will expire on its own; check the Vaults page for the deposit's current status.",
      },
      broadcastFailed: {
        title: "Broadcast failed",
        body: "We couldn't broadcast your Bitcoin transaction to the network. Please try again.",
      },
      // Resume refused because a vault in the batch left PENDING: terminal, so
      // no retry advice.
      // A batch member may be VERIFIED, i.e. the shared Pre-Pegin is already
      // on Bitcoin, so this makes no claim about what was sent.
      batchNoLongerPending: {
        title: "Deposit can't be resumed",
        body: "A BTCVault in this deposit is no longer awaiting its Bitcoin transaction, so the deposit can't be broadcast from here. Check the Vaults page for its current status.",
      },
      // Broadcast refused because the BTCVault's acknowledgment deadline is
      // too close for the Pre-Pegin to confirm and be acknowledged in time —
      // or already past. A policy estimate, not a proven timeout: the
      // on-chain window may still be open, and a broadcast made from another
      // device may yet be acknowledged (confirmation polling covers that
      // case), so the copy claims only what this attempt did and does not
      // predict expiry. The title holds whether blocks remain or none do.
      broadcastAckWindowElapsed: {
        title: "Deposit can't be completed in time",
        body: "Too little time is left for this deposit's Bitcoin transaction to confirm before the setup deadline, so it was not sent. No BTC was sent or locked by this attempt. This deposit will show as expired once the deadline passes. You can start a new deposit.",
      },
      // The same gate could not read the chain (head unreadable, or a
      // parameter read failed), so it refused without a verdict. Nothing was
      // sent; a later read can succeed, so the modal offers Retry. One cause
      // is persistent — a device clock that is off makes every head read fail
      // — so the copy names it for the depositor who keeps seeing this. The
      // broadcast twin of `pegin.messages.activationWindowUnavailable`.
      broadcastAckWindowUnavailable: {
        title: "Couldn't check the deposit window",
        body: "Could not confirm the BTCVault's acknowledgment window. Nothing was broadcast. Please try again in a moment. If this keeps happening, check that this device's date and time are correct.",
      },
      // A new deposit's registration, or a new or resumed Pre-Pegin broadcast,
      // refused because the application says the depositor's position cannot
      // take this batch on top of the depositor's other registered, not yet
      // activated BTCVaults: activating would fail and redeem the BTCVaults
      // instead. Refused before the registration, or before the Pre-Pegin is
      // signed for broadcast, so this attempt broadcast nothing. Stage-neutral
      // on purpose: the re-check just before registration runs after the
      // derive and PoP prompts, so the body never says nothing was signed. It
      // does not say the BTC has not moved: on resume the check runs while the
      // vault reads PENDING on chain, which includes a Pre-Pegin already
      // broadcast from another device and not yet acknowledged, which has
      // already sent the BTC to the HTLC.
      // Not "has reached its limit": a lowered limit can be exceeded by this
      // deposit alone. Recoverable by the depositor (free a slot or BTC
      // headroom), by a limit change, or by an unfinished deposit expiring:
      // an unfinished deposit keeps its room until it expires, and finishing
      // it frees nothing, because an activated BTCVault counts too. After
      // registration both the new-deposit and the resume modal offer Retry;
      // before it the flow ends and the depositor starts again from the form.
      positionCapacityExceeded: {
        title: "Not enough room in your position",
        body: "Your Aave position doesn't have room for this deposit under its BTCVault count or BTC limit. BTCVaults from deposits that are still in progress count toward that limit. This attempt didn't broadcast anything. Free up room in your position, for example by withdrawing a BTCVault, or wait for an unfinished deposit to expire or for the limit to change, then try again.",
      },
      // The same check had no verdict, so it refused rather than assume room:
      // a chain read failed (the depositor's registered BTCVaults, their
      // status, or the application's answer), a registered BTCVault is in a
      // state the check does not model, the position is full only once a
      // later deposit the mempool API could not answer for is counted, or not
      // every BTCVault this deposit funds could be found on chain yet (the
      // deposit list can lag). This
      // attempt broadcast nothing, with the same limit on what that says as
      // the entry above; a later attempt can succeed.
      positionCapacityUnavailable: {
        title: "Couldn't check your position",
        body: "We couldn't confirm that your Aave position has room for this deposit. This attempt didn't broadcast anything. Please try again in a few minutes.",
      },
      // A new deposit's registration refused because the connected Ethereum
      // account is not on the application's depositor allow-list: either the
      // check before the first signing prompt or before the registration read
      // it from chain, or the registration's gas estimate reverted with
      // `DepositNotAllowed`. Always before the registration, so this attempt
      // broadcast nothing. Stage-neutral on purpose, like the entry above: the
      // check before registration runs after the derive and PoP prompts.
      depositorNotAllowListed: {
        title: "Wallet not on the allow list",
        body: "Deposits are open only to Ethereum wallets on the allow list, and the connected wallet isn't on it. This attempt didn't broadcast anything. Connect an allow-listed Ethereum wallet to deposit.",
      },
      // A BTCVault the indexer lists under this Pre-Pegin is registered on
      // Ethereum to a different Pre-Pegin, depositor or application, so the
      // listing cannot be trusted to name the batch this broadcast funds.
      // Refused before any wallet prompt, so this attempt broadcast nothing.
      // The resume modal offers Retry on every error, and a refresh does not
      // fix a mis-grouped listing, so the body does not promise one.
      batchSiblingMismatch: {
        title: "Deposit batch doesn't match Ethereum",
        body: "A BTCVault listed with this deposit is registered on Ethereum to a different Pre-Pegin, depositor or application, so the batch this broadcast would fund can't be confirmed. This attempt didn't broadcast anything. If this keeps happening, contact support.",
      },
      hashMismatch: (computedHash: string, chainHash: string) =>
        `The Pre-Pegin transaction doesn't match the hash recorded on-chain (computed ${computedHash}, on-chain ${chainHash}), so this step was stopped. Refresh and try again; if it keeps happening, contact support.`,
      // Neither Bitcoin nor the registration log answered with the vault's
      // Pre-Pegin, so there is nothing to build the refund from.
      refundPrePeginTxUnavailable: (prePeginTxHash: string) =>
        `Couldn't get Pre-Pegin transaction ${prePeginTxHash} from Bitcoin or Ethereum, so the refund can't be built. Nothing has been signed. Try again shortly.`,
      // The refund template places each sibling's HTLC by position, so a gap
      // in the vout vector refuses the refund before anything is signed.
      refundSiblingVectorNonContiguous: (
        prePeginTxHash: string,
        lastExpectedVout: number,
        observedVouts: string,
      ) =>
        `Sibling BTCVault discovery produced a non-contiguous HTLC vector for prePeginTxHash ${prePeginTxHash}: expected vouts [0..${lastExpectedVout}], observed [${observedVouts}]. Refund refused. Sibling set incomplete or indexer out of sync.`,
      // The registry's list at the pinned block lacks the vault being refunded
      // or resumed. Keeps "not found on-chain" so `isVaultRecordEmptyError`
      // shows resume the still-confirming copy; a refund shows this as written.
      vaultMissingFromDepositorList: (vaultId: string, blockNumber: bigint) =>
        `BTCVault ${vaultId} not found on-chain among the depositor's registered BTCVaults at block ${blockNumber}. The node we're reading from may be behind. Try again shortly.`,
      vaultProviderMismatch: (
        vaultId: string,
        requested: string,
        onChain: string,
      ) =>
        `The vault provider doesn't match the one registered on-chain for BTCVault ${vaultId} (requested ${requested}, on-chain ${onChain}), so this step was stopped. Refresh and try again; if it keeps happening, contact support.`,
      vaultNotFound: "BTCVault not found. Please try again.",
      prePeginIndexerTxMismatch:
        "The transaction returned for this deposit differs from the copy stored in this browser, so this step was stopped. Refresh and try again; if it keeps happening, contact support.",
      prePeginIntegrityMismatch:
        "The Pre-Pegin transaction does not match the hash stored on-chain, so this step was stopped. Refresh and try again; if it keeps happening, contact support.",
      prePeginSigningCanceled:
        "Signing canceled - the signed Pre-Pegin was not broadcast",
      payoutSigningCanceled:
        "Signing canceled - the payout signatures were not sent to the vault provider",
      // Stage labels broadcastPrePeginTransaction wraps failures under;
      // depositErrors.ts matches each one to pick the callout.
      prePeginStageFailed: {
        prepare: "Failed to prepare Pre-Pegin transaction",
        sign: "Failed to sign Pre-Pegin transaction",
        broadcast: "Failed to broadcast Pre-Pegin transaction",
      },
      providerNotFound: {
        title: "Vault provider not found",
        body: "This vault provider is no longer available. Refresh and choose another provider.",
      },
      // Post-registration: the ETH vault is already on-chain and its fee is
      // spent, so this is the expensive version of "parameters moved". Keep it
      // distinct from the two pre-signing cases below, which cost nothing.
      versionMismatch: {
        title: "Protocol parameters changed",
        body: "The protocol parameters changed after your deposit was registered on Ethereum, so it can't continue. Your Pre-Pegin was not broadcast and no Bitcoin was spent. The registered BTCVault will time out on its own. Please start a new deposit.",
      },
      // Pre-signing: caught before the build, so nothing has been signed,
      // broadcast or paid. Says so, rather than sharing the copy above and
      // leaving the depositor to wonder what it cost them. "No funds", not "no
      // Bitcoin" as in participantKeyDrift below — that one has already spent
      // the Ethereum fee, and this one has spent nothing on either chain.
      versionMismatchBeforeSigning: {
        title: "Protocol parameters changed",
        body: `The protocol parameters changed while we were preparing your deposit. ${NOTHING_SIGNED_OR_SPENT}. Please start the deposit again.`,
      },
      // Pre-signing, and specifically the deposit bounds moved, so the amount
      // itself is what needs to change. Reopening the form shows the new range.
      depositLimitsChanged: {
        title: "Deposit limits changed",
        body: `The minimum or maximum deposit changed while we were preparing your deposit, and your amount is now outside the allowed range. ${NOTHING_SIGNED_OR_SPENT}. Please start the deposit again with an amount in the new range.`,
      },
      // Pre-signing, and the cap on BTCVaults per transaction dropped below
      // what this deposit asked for. Splitting is the thing to change here, not
      // the amount, so this cannot share the copy above.
      vaultCountLimitChanged: {
        title: "BTCVault limit changed",
        body: `The number of BTCVaults allowed in a single transaction changed while we were preparing your deposit, and this deposit asks for more than the new limit. ${NOTHING_SIGNED_OR_SPENT}. Please start the deposit again without splitting across BTCVaults.`,
      },
      participantKeyDrift: {
        title: "Vault operator keys changed",
        body: "A vault operator rotated its Bitcoin key while your deposit was being registered, so the registered BTCVault no longer matches the transaction we prepared. Your Pre-Pegin was not broadcast and no Bitcoin was spent. The registered BTCVault will time out on its own. Please start a new deposit.",
      },
      // Refused before a resumed broadcast, and terminal: the transaction and
      // the vault's frozen keys cannot change, so a retry would refuse again.
      resumeScriptMismatch: {
        title: "Deposit does not match its BTCVault",
        body: "This deposit's Bitcoin transaction does not match the keys and settings registered for its BTCVault, so a refund in this app would not work. Your Pre-Pegin has not been broadcast and no Bitcoin was spent. The registered BTCVault will time out on its own. Please start a new deposit.",
      },
      // Refused before a resumed broadcast, and terminal: the transaction cannot
      // change, so a retry would refuse again.
      resumeMissingAnchor: {
        title: "Deposit cannot be broadcast",
        body: "This deposit's Bitcoin transaction doesn't have the data this app needs, in the form it needs, to confirm it. Your Pre-Pegin has not been broadcast and no Bitcoin was spent. The registered BTCVault will time out on its own. Please start a new deposit.",
      },
      // Refused before broadcast, and terminal: the payout script is frozen at
      // the vault's key epochs, so a retry would refuse again.
      unsupportedPayoutScript: {
        title: "Vault operator payout not supported",
        body: "A vault operator registered a payout destination this app cannot verify, so your deposit cannot be completed. Your Pre-Pegin was not broadcast and no Bitcoin was spent. The registered BTCVault will time out on its own.",
      },
      // The contract's own fingerprint check. It sits between the two cases
      // around it: unlike the pre-signing aborts it cannot claim
      // NOTHING_SIGNED_OR_SPENT, because the depositor has already approved the
      // peg-in signatures by this point; unlike participantKeyDrift there is no
      // stranded vault to explain.
      //
      // Every claim below has to hold on BOTH paths this revert takes — the gas
      // estimate, where nothing was sent, and a rotation landing between that
      // estimate and inclusion, which mines and so costs gas. Only the mapped
      // estimate path reaches this copy today (see #2498), but wording it for
      // one path would leave a false statement behind the moment the other is
      // routed here. So: no "before it was submitted", and no "no fee was
      // paid". What does hold either way is that the Pre-Pegin has not been
      // broadcast and no Bitcoin has moved — registration precedes broadcast —
      // and that is the reassurance that matters, since the Bitcoin is the
      // depositor's principal and the gas is noise beside it.
      //
      // The two fingerprints go to diagnostics, never to the depositor.
      peginFingerprintChanged: {
        title: "Protocol configuration changed",
        body: "The protocol configuration changed while your deposit was being prepared, so the contract rejected the registration. Your Pre-Pegin has not been broadcast and no Bitcoin was spent, but the signatures you just approved no longer match the protocol and cannot be reused. Please start the deposit again.",
      },
      wrongWalletAccount: {
        title: "Wrong wallet account",
        body: WRONG_WALLET_BODY,
      },
      // Typed DepositorWalletMismatchError (Ethereum account only). The WOTS
      // guard above and wrongDepositorBtcWallet below cover the BTC wallet.
      wrongDepositorWallet: {
        title: "Wrong wallet connected",
        body: "This deposit belongs to a different Ethereum account. Connect the wallet that created the deposit to resume.",
      },
      // Typed DepositorBtcKeyMismatchError. The Pre-PegIn broadcast service,
      // the resume, payout signing and terms rebuild checks throw it when the
      // connected Bitcoin wallet's key is not the one the BTCVault registered.
      wrongDepositorBtcWallet: {
        title: "Wrong Bitcoin wallet connected",
        body: "This deposit belongs to a different Bitcoin wallet. Connect the Bitcoin wallet that created the deposit to resume.",
      },
      commissionChanged: {
        title: "Commission changed",
        body: "The vault provider raised its commission since you selected it. Please refresh to see the new commission and start the deposit again.",
      },
      commissionUnavailable: {
        title: "Commission unavailable",
        body: "We couldn't confirm the vault provider's commission. Please refresh and try again before depositing.",
      },
      peginFeeChanged: {
        title: "Deposit fee changed",
        body: "The Ethereum deposit fee increased since it was quoted. Please refresh to see the new fee and start the deposit again.",
      },
      peginFeeUnavailable: {
        title: "Deposit fee unavailable",
        body: "We couldn't confirm the Ethereum deposit fee. Please refresh and try again before depositing.",
      },
      // Device-envelope rejection of the deposit terms. Can be terminal for
      // this deposit (terms outside the signing device's acceptable range can
      // never be approved), so no "try again" — support and, once BTC has
      // moved, the refund path.
      depositTermsRejected: {
        title: "Deposit terms not approved",
        body: "Your signing device cannot approve this deposit's terms, so the deposit cannot continue with the connected wallet. Please contact support. If your Bitcoin has already been sent, you can use the refund flow once its timelock opens.",
      },
      walletMethodNotSupported: {
        title: "Wallet action not supported",
        body: "Your connected wallet can't perform an action this deposit requires. Please reconnect with a supported wallet and try again.",
      },
      walletAccountNotSupported: {
        title: "Account can't be used",
        body: "The account selected in your wallet can't create the deposit secret. Switch to an account created from a recovery phrase or a private key, then try again.",
      },
      // Typed device-state codes from the hardware-wallet provider; wording
      // shared with payoutSignatureErrors via the DEVICE_* constants above.
      deviceCeremonyInvalid: {
        title: DEVICE_CEREMONY_INVALID_TITLE,
        body: DEVICE_CEREMONY_INVALID_BODY,
      },
      deviceLocked: {
        title: DEVICE_LOCKED_TITLE,
        body: DEVICE_LOCKED_BODY,
      },
      deviceBusy: {
        title: DEVICE_BUSY_TITLE,
        body: DEVICE_BUSY_BODY,
      },
      deviceWrongApp: {
        title: DEVICE_WRONG_APP_TITLE,
        body: DEVICE_WRONG_APP_BODY,
      },
      deviceDisconnected: {
        title: DEVICE_DISCONNECTED_TITLE,
        body: DEVICE_DISCONNECTED_BODY,
      },
      // Vault-provider JSON-RPC error copy, consumed by `mapVpRpcError`
      // (utils/errors/formatting.ts). Title + message are both user-facing.
      vp: {
        syncing: {
          title: "Vault provider syncing",
          message:
            "The vault provider hasn't registered your deposit yet. Please wait a moment and try again.",
        },
        requestTimeout: {
          title: "Request timeout",
          message:
            "The vault provider took too long to respond. Please try again.",
        },
        providerNotFound: {
          title: "Vault provider not found",
          message: MISSING_PROVIDER_SIGNING_MESSAGE,
        },
        connectionFailed: {
          title: "Connection failed",
          message:
            "Unable to connect to the vault provider. Please check your connection and try again.",
        },
        sessionExpired: {
          title: "Session expired",
          message:
            "Your session with the vault provider is no longer valid and could not be renewed automatically. Please reload the page and try again.",
        },
        providerTimeout: {
          title: "Vault provider timeout",
          message:
            "The vault provider took too long to respond. Please try again later.",
        },
        providerUnavailable: {
          title: "Vault provider unavailable",
          message:
            "The vault provider is temporarily unreachable. Please try again later.",
        },
        rejected: {
          title: "Signature submission failed",
          message: (code: number) =>
            `The vault provider rejected the request (error code: ${code}). Please try again or contact support.`,
        },
      },
    },
    payoutSigningGuards: {
      missingPayoutAddress: {
        title: "Missing payout address",
        message:
          "Depositor payout address isn't available yet. Wait a few minutes and try again.",
      },
      walletAddressUnavailable: {
        title: "Wallet address unavailable",
        message:
          "Connect the Bitcoin wallet you used at deposit to verify the payout address before signing.",
      },
      walletAddressError: {
        title: "Wallet address error",
        message:
          "Could not read your Bitcoin wallet address. Please reconnect the wallet and make sure it is on the correct Bitcoin network.",
      },
      payoutAddressMismatch: {
        title: "Payout address mismatch",
        message:
          "The payout address on record for this deposit doesn't match your connected Bitcoin wallet, so nothing was signed. Connect the Bitcoin wallet you used for this deposit and try again. If it still doesn't match, don't sign; contact support.",
      },
      providerNotAssigned: {
        title: "Vault provider not assigned",
        message:
          "No vault provider is linked to this deposit yet. Wait a few minutes and try again.",
      },
      providerNotFound: {
        title: "Vault provider not found",
        message: MISSING_PROVIDER_SIGNING_MESSAGE,
      },
      providerLookupUnavailable: {
        title: "Vault provider lookup unavailable",
        message:
          "Could not load the vault provider. Check your connection and try again.",
      },
      walletNotConnected: {
        title: "Wallet not connected",
        message: BTC_WALLET_NOT_CONNECTED_MESSAGE,
      },
      missingPeginTransaction: {
        title: "Missing peg-in transaction",
        message:
          "Peg-in transaction hash isn't available yet. Wait a few minutes and try again.",
      },
      missingPrePeginTransaction: {
        title: "Missing Pre-Pegin transaction",
        message:
          "The original Pre-Pegin transaction is not available yet, and payout signing cannot start without it. Please try again later.",
      },
    },
    // ----------------------------------------------------------------------
    // Payout-signing failure copy (title + message). Consumed by
    // `formatPayoutSignatureError` (utils/errors/formatting.ts).
    // ----------------------------------------------------------------------
    payoutSignatureErrors: {
      signingRejected: {
        title: "Signing rejected",
        message:
          "You rejected the signing request in your wallet. Approve the request to continue, or click Retry to try again.",
      },
      providerNotFound: {
        title: "Vault provider not found",
        message:
          "The vault provider for this deposit can't be found and may no longer be registered, so signing can't continue. If the deposit expires, you can refund your BTC once its Bitcoin timelock opens. Contact support if this persists.",
      },
      walletNotConnected: {
        title: "Wallet not connected",
        message: "Please reconnect your Bitcoin wallet to continue.",
      },
      contractCallFailed: {
        title: "Contract call failed",
        message:
          "A contract call failed during payout signing. The on-chain BTCVault data may be unavailable. Please try again or contact support.",
      },
      // Presign lifecycle refusals (typed VaultLifecycleStateError). Timing
      // out awaiting acknowledgments is routine for a stalled deposit, so the
      // copy leads with the refund path rather than a retry.
      ackWindowElapsed: {
        title: "Deposit timed out",
        message:
          "This deposit timed out while awaiting acknowledgments, so payout signatures are no longer needed. You can use the refund flow once its timelock opens.",
      },
      signaturesNoLongerNeeded: {
        title: "No signatures needed",
        message:
          "This deposit has already moved past payout signing, so no further signatures are needed. Check the Vaults page for its current status.",
      },
      // Typed DepositorWalletMismatchError from the terms rebuild: the deposit
      // is bound to the Ethereum account that registered it.
      wrongDepositorWallet: {
        title: "Wrong wallet connected",
        message:
          "This deposit belongs to a different Ethereum account. Connect the wallet that created the deposit to continue signing.",
      },
      // Typed DepositorBtcKeyMismatchError: the deposit is bound to the Bitcoin
      // key that registered it.
      wrongDepositorBtcWallet: {
        title: "Wrong Bitcoin wallet connected",
        message:
          "This deposit belongs to a different Bitcoin wallet. Connect the Bitcoin wallet that created the deposit to continue signing.",
      },
      // Resume-specific variant of deposit.errors.walletMethodNotSupported: an
      // in-flight deposit is bound to the wallet that derived its secrets, so
      // "reconnect with a supported wallet" is not a recovery path here.
      walletMethodNotSupported: {
        title: "Wallet action not supported",
        message:
          "Your connected wallet can't perform an action this deposit requires, and the deposit can only continue with the wallet that created it. Try again after updating the app or that wallet, or contact support.",
      },
      walletAccountNotSupported: {
        title: "Account can't be used",
        message:
          "The account selected in your wallet can't create the deposit secret. Select the account that created this deposit, in the wallet you used to create it, then try again.",
      },
      // Resume-specific variant of deposit.errors.walletAccountChanged: the
      // deposit already exists, so the recovery is to switch back, not restart.
      walletAccountChanged: {
        title: "Wallet account or network changed",
        message:
          "The account or network selected in your wallet changed while the deposit secret was being created. Select the account and network that created this deposit, then try again.",
      },
      // Typed device-state codes from the hardware-wallet provider; wording
      // shared with deposit.errors via the DEVICE_* constants above.
      deviceCeremonyInvalid: {
        title: DEVICE_CEREMONY_INVALID_TITLE,
        message: DEVICE_CEREMONY_INVALID_BODY,
      },
      deviceLocked: {
        title: DEVICE_LOCKED_TITLE,
        message: DEVICE_LOCKED_BODY,
      },
      deviceBusy: {
        title: DEVICE_BUSY_TITLE,
        message: DEVICE_BUSY_BODY,
      },
      deviceWrongApp: {
        title: DEVICE_WRONG_APP_TITLE,
        message: DEVICE_WRONG_APP_BODY,
      },
      deviceDisconnected: {
        title: DEVICE_DISCONNECTED_TITLE,
        message: DEVICE_DISCONNECTED_BODY,
      },
      unexpected: {
        title: PAYOUT_SIGNING_ERROR_TITLE,
        message:
          "An unexpected error occurred while signing payouts. Please try again or contact support.",
      },
      // Non-Error throws (strings / plain objects) surface their own extracted
      // text; this pair is the fallback when none can be extracted.
      fallback: {
        title: PAYOUT_SIGNING_ERROR_TITLE,
        message: "An unexpected error occurred while signing payouts.",
      },
    },
  },
  common: {
    // Accessible label / tooltip for the copy button beside a shown hash or
    // address (`CopyableHash`), e.g. "Copy BTC transaction hash 1a2b…9z".
    copyHashLabel: (
      chain: string,
      kind: "tx" | "address",
      truncatedHash: string,
    ) =>
      `Copy ${chain} ${kind === "address" ? "address" : "transaction hash"} ${truncatedHash}`,
    // Accessible label for the BTC / ETH tag in front of a shown hash.
    chainBadgeLabel: (chain: string) => `${chain} chain`,
    zeroUsdValue: "$0.00 USD",
    // Retry button on the shared ErrorModal.
    tryAgain: TRY_AGAIN_LABEL,
    // Placeholder shown where a value is not yet available (e.g. an
    // oracle-priced figure still loading after an asset switch).
    emptyValue: EMPTY_VALUE_DASH,
    // Separator between a metric's current and projected value (before → after).
    valueTransitionArrow: "→",
    loading: "Loading...",
    // Accessible label for the shared v3 modal header close control.
    close: "Close",
    // Accessible label for the shared v3 modal header back control.
    back: "Back",
    confirming: "Confirming...",
    applying: "Applying...",
    checking: "Checking...",
    transactionFailedTitle: "Transaction failed",
    // A mined transaction that used nearly its whole gas limit. The limit is
    // chosen afresh on retry, by the wallet or, for activation, by the app.
    transactionOutOfGas: (used: string, limit: string) =>
      `Transaction ran out of gas (used ${used} of ${limit} limit). The network fee for this attempt was still charged. Try again.`,
    // A mined revert whose reason could not be recovered by replaying it.
    transactionRevertedReasonUnavailable: (hash: string) =>
      `Transaction reverted. Hash: ${hash}. Check the transaction on a block explorer for details.`,
    // A contract write was attempted with no wallet account connected.
    walletAccountUnavailable: "Wallet account not available",
    dismissNotification: "Dismiss notification",
    aaveWordmark: "Aave",
    somethingWentWrong: {
      heading: SOMETHING_WENT_WRONG_HEADING,
      body: "Please close this and try again in a moment.",
    },
    // Inline panel shown in place of a page when the Aave config fails to
    // load. Not a dialog, so unlike `somethingWentWrong` there is nothing to close.
    aaveConfigUnavailable: {
      heading: SOMETHING_WENT_WRONG_HEADING,
      body: "Please try again in a moment.",
      retryButton: "Retry",
    },
    globalError: {
      heading: SOMETHING_WENT_WRONG_HEADING,
      body: "An unexpected error occurred. Try again, or reload the page.",
      retryButton: TRY_AGAIN_LABEL,
      // Shown instead of the generic crash when the failure is a stale-deploy
      // chunk 404 (a newer app version was deployed); body reuses
      // `classifiedErrors.staleDeploy`.
      staleDeployHeading: "A new version is available",
      reloadButton: "Reload",
    },
    // Friendly copy for known viem / EIP-1193 / wallet-connector failure
    // categories. Consumed by `sanitizeErrorMessage` in
    // `src/utils/errors/formatting.ts` and by `mapViemErrorToContractError`
    // in `src/utils/errors/contract.ts`. Cross-feature surface (deposit,
    // refund, activation, Aave borrow/repay/withdraw) so lives under
    // `common` rather than `deposit`.
    classifiedErrors: {
      userRejection:
        "Transaction rejected in your wallet. No changes were made. Try again when you're ready.",
      insufficientFunds:
        "Not enough ETH to cover this transaction, including the network fee and any ETH it sends (such as the deposit fee). Add ETH to your wallet and try again.",
      walletDisconnected:
        "Your wallet was disconnected. Reconnect it and try again.",
      unauthorized:
        "This site isn't authorized in your wallet. Approve the connection and try again.",
      chainSwitchFailed:
        "Couldn't switch your wallet to the required network. Switch chains manually and try again.",
      receiptTimeout:
        "We couldn't confirm your transaction. Check your wallet or a block explorer for the latest status.",
      network: "Network error. Check your connection and try again.",
      rpcError:
        "We couldn't complete your request right now. Please wait a moment and try again.",
      alreadySubmitted:
        "This transaction was already submitted. Check your wallet or a block explorer for its status.",
      staleNonce:
        "Your wallet hadn't caught up with your last transaction yet. Check your wallet's activity, then try again.",
      sendOutcomeUnknown: SEND_OUTCOME_UNKNOWN,
      staleDeploy:
        "This page is out of date. A newer version of the app was deployed. Refresh the page and try again.",
    },
    // An Aave transaction that has been broadcast but has not confirmed within
    // the receipt wait. It may still confirm, so the loan and collateral forms
    // stay locked until its outcome is known. None of these may contain
    // "transaction failed": the real-wallet E2E fails on that text at once.
    unconfirmedTransaction: {
      title: "Waiting for confirmation",
      body: "Your transaction is taking longer than usual to confirm. New borrow, repay and collateral transactions stay paused until it confirms, so it isn't sent twice.",
      stopWaiting: "Stop waiting",
      stopWaitingHint:
        "Stopping doesn't cancel the transaction. If it confirms later, it still takes effect.",
      stopped:
        "You stopped waiting for this transaction. It may still confirm, so check your updated position before trying again.",
      inProgress:
        "A borrow, repay or collateral transaction from this wallet is still in progress. Wait for it to finish, then try again.",
      reverted:
        "Your transaction has been broadcast but was reverted on-chain, so it didn't go through. Check your position and try again.",
      replaced:
        "This transaction was canceled or replaced in your wallet, so it didn't go through.",
      replacedOutcomeUnknown:
        "This transaction may have been replaced in your wallet. Check your updated position to see whether it went through.",
    },
    // Refusal before signing: the app's RPC still sees a transaction from this
    // wallet waiting to be mined, which a new one would queue behind.
    transactionInFlight:
      "Your wallet has a transaction that hasn't confirmed yet. Wait for it to confirm, or speed it up or cancel it in your wallet, then try again.",
  },
  wallet: {
    // Banner shown when the connected Bitcoin address is not Taproot.
    addressTypeBanner: {
      title: "Taproot address required",
      body: "Deposits need a Taproot (P2TR) Bitcoin address. Switch your wallet to a Taproot address. BTC on other address types doesn't move with it, so you may need to send it to your Taproot address first.",
    },
    waitlist: {
      title: "This wallet doesn’t have access",
      beforeLaunch: "We’re in a ",
      launch: "closed mainnet launch",
      afterLaunch: ". Only approved wallets can participate.",
      switchWallet: "Select other Ethereum Wallet",
      description:
        "Complete the application form to request access. Submitting the form does not grant automatic access.",
      openForm: "Open application form",
      email: "Contact us by email",
    },
    // Not-connected message thrown by the click-time wallet-client helper
    // (clients/eth-contract/walletChain.ts), used by the Aave position hooks
    // and the deposit flow.
    connectToContinue: "Please connect your wallet to continue",
    // Connect wallets screen: the line under each wallet row that says why
    // the app needs that wallet.
    chainDescriptions: {
      BTC: "Used to deposit and manage your Bitcoin collateral.",
      ETH: "Used to manage your positions and transactions.",
    },
    // Legal notice under the Connect button on the Connect wallets screen.
    // Renders `COPY.nav.termsOfUse` and `COPY.nav.privacyPolicy` as links.
    connectNotice: {
      beforeTerms: "By clicking Connect you agree to the ",
      betweenLinks: " and acknowledge the ",
      after:
        ". You confirm you are 18 or older, are not a sanctioned person and are not in a restricted jurisdiction.",
    },
    btcAction: {
      heading: "Connect your Bitcoin wallet",
      body: "This action needs your Bitcoin wallet. Connect it, then try the action again.",
      // The wallet is connected, but the session dialog still waits for the
      // depositor to confirm it.
      confirmBody:
        "This action needs your Bitcoin wallet. Confirm the wallet connection, then try the action again.",
      // Shown while a saved wallet session is still being restored.
      resolving: "Checking your Bitcoin wallet...",
      // The inline error for handlers that run outside the prompt panel.
      error: BTC_WALLET_NOT_CONNECTED_MESSAGE,
      connect: "Connect Bitcoin wallet",
      retry: "Retry",
      cancel: "Cancel",
    },
    desktopOnly: {
      title: "Continue on desktop",
      body: "BTC deposits and withdrawals are available only on desktop. Connect your BTC wallet and manage your vault from your computer.",
      copyLink: "Copy link",
      linkCopied: "Link copied",
      goBack: "Go back",
    },
    menuTrigger: "Wallet menu",
    geoBlockedTooltip: REGION_UNAVAILABLE_TEXT,
    walletNotEligibleTooltip: "Wallet restricted",
    // The ineligible body renders `COPY.nav.termsOfUse` as a link.
    addressScreeningBanner: {
      ineligibleBefore:
        "This wallet can't be used on this interface. Please review the ",
      ineligibleAfter: " or contact support if you believe this is an error.",
      unavailableTitle: "Wallet screening unavailable",
      unavailableBody:
        "We couldn't complete the wallet check, so deposits are paused for now. Reload the page to try again.",
    },
    liveness: {
      errorTitle: "Wallet not responding",
      unresponsive:
        "Your Bitcoin wallet is not responding. Please open your wallet extension to confirm it is unlocked and connected, then try again.",
      extensionDisconnected:
        "Your Bitcoin wallet extension stopped responding to this page. Reload the page, then try again.",
      emptyAddress:
        "Your Bitcoin wallet did not return an address. Please reconnect your wallet and try again.",
      addressMismatch:
        "Your Bitcoin wallet account has changed. Please reconnect your wallet and try again.",
      checkFailed:
        "Bitcoin wallet check failed. Please reconnect your wallet and try again.",
    },
    locked: {
      title: "Bitcoin wallet is locked",
      description:
        "Unlock your Bitcoin wallet to continue. If no wallet window appears, open the wallet from your browser's toolbar.",
      // Notice body after an unlock attempt from the notice. None promises the
      // deposit continues: an unlock into another account resets it.
      pendingDescription:
        "Your Bitcoin wallet already has a request open. Finish it in the wallet window, or open the wallet from your browser's toolbar.",
      canceledDescription:
        "Unlock was canceled. Unlock your Bitcoin wallet, then try again.",
      failedDescription:
        "Your Bitcoin wallet could not be unlocked from here. Open it from your browser's toolbar, unlock it, then try again.",
      unlockButton: "Unlock wallet",
      // Deposit-form CTA: names the action the unlock unblocks, unlike the
      // wallet-menu entry and progress-modal button, which are just "Unlock wallet".
      unlockToDepositButton: "Unlock wallet to deposit",
      unlocking: "Unlocking wallet...",
    },
    publicKeyUnavailable:
      "Your Bitcoin wallet did not return a public key. Please reconnect your wallet and try again.",
    chainSwitch: {
      required: (network: string) =>
        `Please switch to ${network} in your wallet`,
      ethereumMainnet: "Ethereum Mainnet",
      sepoliaTestnet: "Ethereum Sepolia",
    },
  },
  collateral: {
    uncapped: "Uncapped",
    // Shown on an optimistic collateral row right after the activation ETH tx,
    // while the indexer catches up and the vault becomes "In use".
    activating: "Activating collateral...",
    empty: {
      title: "Deposit Bitcoin to get started",
      body: (symbol: string) =>
        `Add ${symbol} as collateral so you can begin borrowing assets.`,
    },
  },
  // Links to the Babylon BTCVault explorer (Xangle). Only rendered when
  // NEXT_PUBLIC_TBV_VP_EXPLORER_URL is set; icon links use these as the
  // accessible name + tooltip.
  explorer: {
    // Callout under the Protocol Cap section. `calloutLinkText` renders as the
    // anchor to the explorer home; `callout` is the plain lead-in.
    callout:
      "Explore BTCVault activity, liquidity metrics, and protocol statistics in the",
  },
  // Reclaim of the depositor-claim reserve — the ~33k sats every peg-in sets
  // aside to fund the depositor's own claim transaction. On the happy path the
  // vault provider claims from its own wallet and the reserve is never spent,
  // so it is swept back once the vault has terminally settled.
  //
  // "Reclaim", never "Withdraw": that word already means the peg-out, the
  // inactive-row refund, and ACTIVATE_AND_REDEEM. A fourth sense would make
  // the row labels unreadable.
  reclaim: {
    // Row action in the Inactive vaults section.
    rowButton: "Reclaim",
    // Reserve figure on the row. Whole sats rather than BTC — the reserve is
    // ~33,000 sats, which reads as "0.00033 BTC" and loses all shape.
    rowAmount: (amount: string) => `${amount} sats`,
    // Caption under the reclaimable amount on the row.
    rowMetricLabel: "reclaimable",
    // Status-cell label while a sweep is broadcast but not yet confirmed.
    // Replaces the vault's own "Redeemed" for the duration, the same way the
    // refund path shows "Refunding" before "Refunded".
    rowStatusReclaiming: "Reclaiming",
    review: {
      heading: "Review reclaim",
      description:
        "A small amount of BTC was reserved during peg-in as a fallback for the withdrawal. The reserve was not used and is now available to reclaim.",
      reclaimAmount: "Reclaim amount",
      networkFeeRate: "Network fee rate",
      btcNetworkFee: "BTC network fee",
      youReceive: "You'll receive",
      fallbackFeeWarning:
        "Could not fetch the mempool fee rate. The minimum relay fee may not get your reclaim confirmed. Set a fee rate above to continue.",
      dustError:
        "Network fee is too high: the reclaimed amount would be below the Bitcoin dust limit. Your reserve has not been moved; try again when fees are lower.",
      feeRateCapError: (maxRateSatsVb: number) =>
        `Network fee rate exceeds the safety cap of ${maxRateSatsVb} sat/vB. Lower the fee rate to continue.`,
      // The basis here is the reclaimed amount itself, unlike the refund's cap
      // which is a fraction of the much larger deposit. Say so plainly — the
      // percentage is of the figure shown directly above it.
      feeFractionCapError: (percent: number) =>
        `Network fee would take more than ${percent}% of the reclaimed amount. Your reserve has not been moved; try again when fees are lower.`,
      feeFractionWarning: (percent: number) =>
        `Network fee takes over ${percent}% of the reclaimed amount. You can continue, or wait for lower fees.`,
      retryButton: "Retry",
      confirmButton: "Confirm",
    },
    success: {
      heading: "Reclaim submitted",
      body: (amount: string) =>
        `Your ${amount} reclaim transaction has been submitted. It may take a few minutes to be confirmed on the Bitcoin network. You'll receive the funds once the transaction is confirmed.`,
      // Stands in for the amount when the chain read is unavailable at the
      // moment of success — the sweep still happened, we just can't name the
      // figure. Reads naturally in the body sentence above.
      amountFallback: "reserve",
      explorerButton: "View on block explorer",
      doneButton: "Done",
    },
    // Shown on a disabled row control, explaining why the reclaim is visible
    // but not performable right now.
    blocked: {
      protocolPaused:
        "Reclaim is paused while the protocol is under maintenance. Nothing has been moved from your reserve. You can reclaim it once the pause is lifted.",
      // The indexer already reports the BTCVault's BTC spent (paid out to the
      // depositor, or claimed by a vault keeper), but that spend is not yet
      // buried deeply enough on Bitcoin for the reserve to be safe to sweep
      // (models/reclaimEligibility.ts). The count is the gate's own constant,
      // passed in so the two cannot drift.
      payoutSettling: (confirmations: number) =>
        `Reclaim becomes available once the transaction that spent this BTCVault's BTC has ${confirmations} confirmations on Bitcoin. Your reserve has not been moved.`,
    },
    // Failures surfaced on the review screen's error callout. Kept here rather
    // than inline in the execution hook so the whole reclaim surface is
    // editable from one place.
    errors: {
      walletNotConnected: "Bitcoin wallet not connected",
      missingVaultId: "Missing BTCVault ID",
      invalidFeeRate: "Fee rate must be a positive number",
      // The pre-signing re-check found the spend of the BTCVault's BTC no longer
      // settled deeply enough on Bitcoin. Rare, and it clears on its own as
      // blocks arrive, so the copy says plainly that nothing is at risk and
      // retrying later works.
      payoutNotConfirmed:
        "The Bitcoin transaction that made this reserve reclaimable is no longer confirmed. Your reserve has not been moved. Try again once it settles.",
      // Fallback when the failure carries no message of its own.
      generic: "Reclaim transaction failed",
    },
    // Terminal state reached while the modal was open — the reserve turned out
    // to be spent already, typically from another device or session.
    alreadySettled: {
      heading: "Reserve already reclaimed",
      body: "This reserve has already been spent, so there is nothing left to reclaim.",
      doneButton: "Done",
    },
  },
  withdraw: {
    unexpectedError:
      "An unexpected error occurred while withdrawing collateral",
    // A withdrawal refused before signing: the registry's amount, status or
    // application for a selected BTCVault differs from what was reviewed.
    integrityError:
      "Collateral integrity check failed: the BTCVault details shown here don't match what's registered on-chain. Refresh and try again. If this persists, do not proceed.",
    // The registry read behind that check failed, so nothing was verified.
    verificationFailed:
      "Could not verify your BTCVaults on-chain. Try again in a moment.",
    // Shared labels (review + initiated screens).
    estimatedTimeLabel: "Estimated time until payout",
    nominatedAddressLabel: "Payout address",
    // Vault-selection step, the first screen of the withdraw flow
    // (Figma 13604-79261).
    select: {
      heading: "Withdraw",
      subtitle:
        "BTCVault order determines which collateral is liquidated first.",
      riskTitle: "Liquidation risk is high",
      riskBody: (healthFactor: string) =>
        `Your health factor will drop to ${healthFactor}, close to the liquidation threshold. To lower your liquidation risk, you can repay debt or withdraw less.`,
      continueAnyway:
        "I understand this withdrawal puts my position at risk of liquidation, which can seize a whole BTCVault.",
      button: (amount: string) => `Withdraw ${amount}`,
    },
    // Review withdrawal card (Figma 10088-38704). Row labels use sentence
    // case, like the sibling Review refund card.
    review: {
      heading: "Review withdrawal",
      withdrawAmountLabel: "Withdrawal amount",
      healthFactorLabel: HEALTH_FACTOR_LABEL,
      networkFeeRateLabel: "Network fee rate",
      vpCommissionLabel: VP_COMMISSION_LABEL,
      vpCommissionUnavailable: "Unavailable",
      // Reopening the dialog reads the commission again.
      vpCommissionError:
        "Could not read the vault provider commission for the selected BTCVaults. Close this window and try again.",
      confirmButton: "Confirm",
      processing: "Processing",
      // The withdrawal is mined and waiting to be deep enough on the chain, or
      // an Aave transaction from this wallet is unconfirmed.
      confirming: "Confirming",
      hfBlockTitle: "Withdrawal unavailable",
      hfBlockWarning: (threshold: string) =>
        `This withdrawal would drop your health factor below ${threshold} and be rejected on-chain. Reduce the selection or repay debt first.`,
      hfAtRiskWarning: (threshold: string) =>
        `Your position will be at risk of liquidation after this withdrawal (health factor below ${threshold}). You can withdraw less or repay debt to lower the risk.`,
      // The hub holding BTCVault collateral has stopped accepting withdrawals.
      collateralHubUnavailable: (hub: string) =>
        `${hub} isn't accepting BTCVault collateral withdrawals right now. Try again later.`,
    },
    initiated: {
      title: "Withdrawal initiated",
      // The claim -> challenge period -> payout path, in the words of
      // `pegin.messages.redemptionInProgress`: no promise and no day count.
      body: "Your withdrawal has been submitted. The vault provider claims the BTC on Bitcoin and, after a challenge period, pays it to your payout address, minus its commission.",
      reserveReminder:
        "Your deposit set aside a small amount of BTC to fund a backup claim. If it isn't used, you can reclaim it from Inactive vaults once the payout has 6 confirmations on Bitcoin. The payout itself comes after the challenge period, which takes several days.",
      doneButton: "Done",
    },
  },
  loans: {
    heading: "Loans",
    // Per-row action on an already-borrowed asset (Active Loans list) — the
    // user has a position here, so it borrows *more* of this asset.
    borrowMoreButton: "Borrow more",
    repayButton: "Repay",
    // v3 Loans page: "Active Loans (N)" section heading.
    activeLoansHeading: (count: number) => `Active Loans (${count})`,
    // v3 Loans page empty state (connected, no debt).
    // The body is split so the middle clause can carry the design's emphasis.
    // `bodyNoCap` is what the same state says on a spoke that caps nothing:
    // there is no asset to be tied to, so the tied-position sentence would be
    // a restriction the protocol is not imposing.
    noActiveLoans: {
      title: "No active loans",
      bodyNoCap: "You haven't borrowed any assets yet",
      body: (limit: number) => ({
        lead: "Once you choose an asset, ",
        emphasis:
          limit === 1
            ? "your position is tied to it"
            : `this position can borrow ${limit} assets`,
        rest:
          limit === 1
            ? ". To borrow a different asset, fully repay this one first."
            : ". To borrow another asset after that, fully repay one of them first.",
      }),
    },
    // v3 Loans page empty state, disconnected — no position to describe yet,
    // so it's a title-only prompt like the Activity tab's.
    emptyDisconnected: connectToView("loans"),
    // What a borrower pays, no compounding applied: the Aave Hub's drawn rate,
    // plus the risk premium and the adapter's interest fee. An existing loan pays
    // its own stored premium and a new borrow the current one, so two figures
    // under this label can differ. The market page shows the drawn rate alone
    // under this label; the landing card shows it under its own heading.
    borrowRateLabel: BORROW_APR_LABEL,
    // Repay detail-card metric: outstanding debt for the selected reserve, in
    // token units (before → after the repayment).
    debtLabel: "Debt",
    healthFactorLabel: HEALTH_FACTOR_LABEL,
    availableLiquidityLabel: AVAILABLE_LIQUIDITY_COLUMN,
    utilizationLabel: "Utilization",
    availableLabel: "Available",
    // Repay amount slider: prefixes the user's wallet balance shown beside Max.
    balanceLabel: "Balance",
    atRiskOfLiquidation: "At risk of liquidation",
    // Borrow form and Select hub. A borrow reprices the whole position, so this
    // figure can differ from an existing loan's row.
    borrowAprTooltip:
      "What you pay to borrow on this market: the base rate plus the current risk premium and the interest fee. Borrowing applies the current risk premium to your whole position. Rates can change at any time.",
    activeLoanBorrowAprTooltip:
      "What you pay on this loan: the market's base rate plus your position's risk premium and the interest fee.",
    utilizationTooltip: UTILIZATION_TOOLTIP,
    borrowingUnavailable:
      "Borrowing is temporarily unavailable. Please check back later.",
    priceUnavailable:
      "Price data unavailable. Borrowing is temporarily disabled.",
    // Shown on the Repay tab when repay is blocked by a protocol pause (not a
    // technical/user error), so a user near liquidation knows it's governance,
    // not a bug. Repay is gated by a pause on either scope.
    repayingUnavailable:
      "Repaying is temporarily unavailable while the protocol is paused. Interest keeps accruing, and liquidations may still happen.",
    // Borrow tab — heading, action-button labels (validation labels are also
    // used as the status-callout title), and Safe mode copy.
    borrow: {
      action: "Borrow",
      safeMode: "Safe mode",
      safeModeToggle: "Toggle Safe mode",
      safeModeOn: "On",
      safeModeOff: "Off",
      safeModeTooltip: (minHealthFactor: number) =>
        `Limits new borrows to amounts that leave your projected health factor at ${minHealthFactor} or above, so a small price move or interest is less likely to trigger liquidation. Turn it off to borrow closer to the liquidation limit.`,
      safeModeOffWarning:
        "Safe mode is off. A small price move or interest can trigger liquidation.",
      safeModeLimitReached:
        "You have reached the Safe mode limit. Turn off Safe mode to borrow more, with a higher liquidation risk.",
      processing: "Processing...",
      unavailable: "Borrowing unavailable",
      enterAmount: "Enter an amount",
      refreshingPosition: "Refreshing position...",
      amountTooSmall: "Amount too small",
      amountExceedsMax: "Amount exceeds maximum",
      amountExceedsLiquidity: "Amount exceeds available liquidity",
      amountExceedsBorrowLimit: "Amount exceeds borrow limit",
      healthFactorTooLow: "Health factor too low",
    },
    // Borrow validation-error descriptions (the Callout title comes from the
    // action button label above, e.g. "Amount exceeds maximum").
    validation: {
      liquidationLimit:
        "Your health factor must stay above 1. Reduce the borrow amount and try again.",
      minBorrow: (min: string) =>
        `The minimum borrowable amount is ${min}. Enter a higher amount and try again.`,
      maxBorrow: (max: string, symbol: string, hub: string) =>
        `The maximum borrowable amount is ${max} ${tokenOnHub(symbol, hub)}. Enter a lower amount and try again.`,
      exceedsLiquidity: (available: string, symbol: string, hub: string) =>
        `Only ${available} ${tokenOnHub(symbol, hub)} is available to borrow right now. Enter a lower amount and try again.`,
      // A hub's draw cap on this market, named "borrow limit" for the user.
      exceedsBorrowLimit: (available: string, symbol: string, hub: string) =>
        `Only ${available} ${tokenOnHub(symbol, hub)} is left under this market's borrow limit. Enter a lower amount and try again.`,
      borrowLimitReached: (symbol: string, hub: string) =>
        `${tokenOnHub(symbol, hub)} has reached its borrow limit. Try again later or borrow from another hub.`,
      healthFactorTooLow: (min: number) =>
        `Borrowing this amount would drop your health factor below ${min}, risking liquidation. Reduce the amount and try again.`,
    },
    connectToManage: {
      title: "Connect to manage position",
      body: "Please connect your wallet to manage your position.",
    },
    reserveNotFound: "Reserve not found",
    // Shown for a token whose indexed symbol is an address (no `symbol()`).
    unknownTokenSymbol: "Unknown",
    // Aave caps how many reserves one position may borrow. Both pickers say so
    // before the choice is made, phrased from the cap the spoke reports.
    borrowLimit: {
      assetNoticeTitle: "Select the asset you want to borrow",
      assetNoticeBody: (limit: number) =>
        limit === 1
          ? `Each position can borrow at most ${limit} asset. To borrow a different asset, fully repay your existing debt first.`
          : `Each position can borrow at most ${limit} different assets. To borrow another asset, fully repay one of your existing debts first.`,
      // Figma I13786:66896;7899:81189 / 81191 verbatim at a cap of one.
      hubNoticeTitle: (limit: number) =>
        limit === 1
          ? "This position can borrow from one hub only"
          : `This position can borrow ${limit} assets in total`,
      hubNoticeBody: (limit: number) =>
        limit === 1
          ? "Your position will be tied to this hub. To switch hubs later, fully repay your debt on this hub first."
          : `Your position can be tied to ${limit} hubs. To switch hubs later, fully repay your debt on one of them first.`,
      learnMore: "Learn more",
      // Thrown at submit when the Spoke's cap could not be read, so there is
      // no way to tell whether the borrow would be accepted.
      capUnavailableError:
        "Couldn't load the borrow limit, so the borrow was stopped. Refresh the page and try again.",
      // Blocks the borrow pickers while the Spoke's cap could not be read.
      capLoadError: "Couldn't load the borrow limit. Please try again.",
    },
    borrowPositionUnavailable:
      "Could not verify your position. Refresh and try again.",
    borrowMarketDataUnavailable:
      "Could not read the current market data for this asset. Refresh and try again.",
    // A borrow refused because the indexer's reserve disagrees with the chain.
    borrowIntegrityError:
      "Asset integrity check failed: the borrowable asset shown here does not match what's registered on-chain. Refresh and try again. If this persists, do not proceed.",
    // A borrow refused at submit time because the refetched position projects
    // a health factor under the borrow minimum.
    borrowHealthFactorChangedError: (healthFactor: string, min: number) =>
      `Position data has changed. Projected health factor (${healthFactor}) would be below ${min}. Please reduce the borrow amount.`,
    assetSelection: {
      title: "Select asset",
      columnAsset: "Asset",
      columnDebt: "Debt",
      loading: "Loading assets...",
      emptyBorrow: "No borrowable assets available",
      emptyRepay: "No assets available",
    },
    // Multi-hub: the Select hub step, and the hub named on every per-reserve
    // surface. `services/aave/hubRegistry.ts` gives each hub the network
    // profile lists the label of its role below.
    hub: {
      label: "Hub",
      roleLabels: {
        aaveHub: "Babylon Hub",
        aaveHubStables: "Core Hub",
      },
      selectTitle: "Select hub",
      // Sentence case, matching the picker's other column headers.
      columnAvailable: AVAILABLE_LIQUIDITY_COLUMN,
      marketInfo: "Market info",
      marketInfoAriaLabel: (symbol: string, hub: string) =>
        `${tokenOnHub(symbol, hub)} market info`,
      empty: "This asset can't be borrowed from any hub right now",
      // Beside a hub this build doesn't know, which renders by its address.
      unknownHubWarning:
        "This hub isn't in the app's list of known hubs, so it is shown by its contract address.",
      tokenOnHub,
      // A hub that has stopped accepting this market's transactions. Existing
      // debt stays visible; the form explains why it can't be repaid. The
      // sentence already leads with the hub, so the token is named alone.
      halted: (symbol: string, hub: string) =>
        `${hub} has halted ${symbol}, so it can't be borrowed or repaid on this hub until the halt is lifted. Your debt remains outstanding and interest may keep accruing.`,
      inactive: (symbol: string, hub: string) =>
        `${hub} isn't accepting ${symbol} transactions right now, so it can't be borrowed or repaid on this hub. Your debt remains outstanding and interest may keep accruing.`,
      // Borrowing and withdrawing collateral also update your rate on every hub
      // where you have debt, so an inactive one blocks them.
      debtHubInactive: (hub: string) =>
        `${hub}, where you have debt, isn't accepting transactions right now, so borrowing and withdrawing collateral are unavailable until it is.`,
    },
    // A decoded hub revert, scaled for the reserve that was being borrowed.
    // Caps are whole tokens; the fixed-text fallbacks are in errorMessages.ts.
    revert: {
      drawCapExceeded: (cap: string, symbol: string, hub: string) =>
        `This amount would go over the borrow limit for ${tokenOnHub(symbol, hub)}, which is ${cap} ${symbol}. Enter a lower amount and try again.`,
    },
    borrowSuccess: {
      title: "Borrow successful",
      body: (
        amount: string,
        symbol: string,
        hub: string,
      ): EmphasisBodySegment[] => [
        {
          text: `You borrowed ${amount} ${tokenOnHub(symbol, hub)}. It was sent to your connected wallet. Interest accrues at a variable rate until you repay.`,
          emphasis: false,
        },
      ],
      doneButton: "Done",
    },
    repaySuccess: {
      title: "Repay successful",
      body: (
        amount: string,
        symbol: string,
        hub: string,
      ): EmphasisBodySegment[] => [
        { text: "You have repaid ", emphasis: false },
        { text: `${amount} ${symbol}`, emphasis: true },
        { text: ` on ${hub}`, emphasis: false },
      ],
      doneButton: "Done",
    },
    empty: {
      title: (symbol: string) => `Borrow assets using your ${symbol}`,
      body: (symbol: string) =>
        `Deposit ${symbol} as collateral to start borrowing.`,
    },
    // Repay tab — validation button labels and depositor-facing messages.
    repay: {
      action: "Repay",
      processing: "Processing...",
      // Action-button label when repay is blocked by a protocol pause.
      unavailable: "Repaying unavailable",
      enterAmount: "Enter an amount",
      amountTooSmall: "Amount too small",
      amountExceedsDebt: "Amount exceeds debt",
      insufficientBalance: "Insufficient balance",
      cannotExceedDebt: "You cannot repay more than your current debt.",
      minRepayable: (amount: string) => `Minimum repayable amount is ${amount}`,
      // `symbol` undefined → generic "tokens"; otherwise names the token.
      zeroBalance: (symbol: string | undefined, minAmount: string) =>
        symbol
          ? `Your ${symbol} balance is 0. Add more to this wallet to repay. Your debt is ${minAmount} ${symbol}.`
          : `Your balance is 0. Add tokens to this wallet to repay. Your debt is ${minAmount} tokens.`,
      shortfall: (
        balance: string,
        debt: string,
        residual: string,
        unit: string,
      ) =>
        `Your balance (${balance}) is less than your debt (${debt}). Repaying now will leave ${residual} in debt; you need more ${unit} to fully clear it.`,
      insufficientForFull: (balance: string, unit: string) =>
        `You only have ${balance} ${unit} available. You need more ${unit} to fully repay your debt.`,
      // Shown when the wallet balance query fails so the user isn't left with a
      // disabled repay button and no explanation.
      balanceLoadError: "Couldn't load your balance. Please try again.",
      // Post-approve verification failures. Wording must avoid the substrings
      // getEnhancedErrorMessage rewrites (see utils/errors/contract.ts).
      approvalNotConfirmed: (required: string, observed: string) =>
        `Token approval could not be confirmed on-chain (required ${required}, last read ${observed}). The network may be briefly out of sync. Please try again.`,
      approvalBelowRequired: (required: string, approved: string) =>
        `The wallet approved a lower amount than required (required ${required}, approved ${approved}). Please retry and approve the full amount.`,
      // The full-repay quote includes accrued interest + the adapter fee, so
      // it can exceed the displayed debt. Wording avoids the rewrite substrings.
      balanceBelowFullRepay: (required: string, balance: string) =>
        `Repaying in full needs ${required} (including accrued interest and fees), but your balance is ${balance}. Add a little more to your wallet and try again.`,
      // Submit-time backstop for a partial repay: the form blocks this, so it
      // only fires when the balance drops between render and submit.
      balanceBelowRepayAmount: (required: string, balance: string) =>
        `Repaying ${required} needs more than your balance of ${balance}. Lower the amount or add more to your wallet and try again.`,
      // Submit-time (Max intent) balance/debt refetch failure.
      refetchError: "Couldn't refresh balance/debt. Please try again.",
      // Shown when the indexer-supplied proxy contract disagrees with the
      // on-chain proxy resolved from the env-pinned adapter (fail closed).
      integrityError:
        "Position integrity check failed: your position details shown here don't match what's registered on-chain. Refresh and try again. If this persists, do not proceed.",
      // Shown when the indexer-supplied debt reserve disagrees with the
      // on-chain reserve (fail closed).
      assetIntegrityError:
        "Asset integrity check failed: the debt asset shown here does not match what's registered on-chain. Refresh and try again. If this persists, do not proceed.",
    },
    // Reserve detail overlay (applications/aave/components/Detail).
    // Reserve-identity states shared by the loan overlay's form step and the
    // borrowing markets data page. Loading / connect / not-found copy is the
    // flat `loans.*` set above; these are the audit-F7 additions.
    detail: {
      // Older links carried the token symbol (`?reserve=usdc`, `/markets/usdc`)
      // rather than the reserve's on-chain id. Those are blocked, never
      // resolved by symbol.
      reserveLinkOutdated:
        "This link uses an outdated format. Please select the asset again from Loans.",
      // The reserve's asset could not be confirmed on-chain. Deliberately
      // alarming, and offered without a retry: the result is deterministic, so
      // a retry button would only invite the user to click past the warning.
      identityBlockedTitle: "Asset could not be verified",
      identityBlockedDescription:
        "The asset shown for this market doesn't match what's registered on-chain. For your safety, this market can't be used here. Do not proceed. Return to Loans and select the asset again.",
      // Verification couldn't complete (network or RPC failure), as opposed to
      // completing and failing. Neutral, and retryable.
      identityUnavailableTitle: "Couldn't verify this asset",
      identityUnavailableDescription:
        "We couldn't confirm this market's asset on-chain. Check your connection and try again.",
      retry: "Retry",
      // Position load failure (hard-block) and the ancillary soft-warn, both in
      // Detail/PositionGate.tsx.
      positionLoadError: "Couldn't load your position. Please try again.",
      ancillaryLoadWarning:
        "Some data couldn't be loaded, so borrowing may be unavailable. You can still repay.",
    },
  },
  // Borrowing markets data page (Figma node 10088-60956).
  marketData: {
    pageTitle: "Borrowing markets data",
    phonePageTitle: "Markets",
    backToAssets: "Back to assets",
    subtitle: (symbol: string, hub: string) =>
      `Learn more about the ${tokenOnHub(symbol, hub)} borrow market`,
    borrowAction: "Borrow",
    // Shown instead of the metrics when a Hub or oracle read failed, so a
    // failed read is never mistaken for a metric that has no value.
    dataUnavailable:
      "Market data is unavailable right now. Please try again shortly.",
    // Stats bar above the fold. Sentence case; the design's "Utilisation"
    // is respelled to the American form this file mandates.
    stats: {
      availableLiquidity: AVAILABLE_LIQUIDITY_COLUMN,
      availableLiquidityTooltip: "Available liquidity to borrow on this market",
      borrowApr: BORROW_APR_LABEL,
      supplied: "Supplied",
      suppliedTooltip: "Provided liquidity on this market",
      totalBorrowed: "Total borrowed",
      totalBorrowedTooltip: "Borrowed liquidity on this market",
      marketUtilization: "Market utilization",
      // Deliberately not the charts' `utilizationRateTooltip`: that one
      // explains the interest-rate curve, this one the headline figure.
      marketUtilizationTooltip: UTILIZATION_TOOLTIP,
    },
    collateral: {
      assetLabel: "Collateral asset",
      // The protocol takes one collateral: BTC locked in a vault. Named for
      // what the depositor supplied, not for the vaultBTC reserve token.
      assetName: "Native BTC",
      factorLabel: "Collateral factor",
    },
    interestRateModel: {
      title: "Interest rate model",
      description:
        "Under Aave's interest rate model for this market, the more liquidity is borrowed, the higher the borrowing rate.",
    },
    borrowMarkets: {
      title: "Borrow markets",
      description: (symbol: string, hub: string) =>
        `Review this market's rates and risk before borrowing ${tokenOnHub(symbol, hub)}`,
      columns: {
        // The token column; the hub column reuses `loans.hub.label`.
        asset: "Asset",
        borrowApr: BORROW_APR_LABEL,
        available: AVAILABLE_LIQUIDITY_COLUMN,
        utilization: "Utilization",
        borrowed: "Borrowed",
        supplied: "Supplied",
      },
      empty: "No borrow markets available.",
    },
    // Shared by the stats bar and the rate history chart.
    baseBorrowAprTooltip:
      "This market's rate, before the risk premium and interest fee that borrowers also pay.",
    // Base borrow APR history + interest rate model charts (Figma node
    // 10088-61056). Labels follow this file's sentence-case rule;
    // "Utilisation" is respelled to the American form this file mandates.
    charts: {
      borrowAprLabel: BORROW_APR_LABEL,
      // Header caption and the IRM card's legend entry — one string so the
      // two can't drift apart in case.
      utilizationRateLabel: "Utilization rate",
      utilizationRateTooltip:
        "The share of supplied liquidity currently borrowed. Higher utilization moves the market up this curve, raising the borrow rate.",
      ranges: { d1: "1D", w1: "1W", m1: "1M", m6: "6M", y1: "1Y", all: "All" },
      rateRange: (min: string, max: string) => `${min} – ${max}`,
      currentCallout: (pct: string) => `Current ${pct}`,
      optimalCallout: (pct: string) => `Optimal (Kink) ${pct}`,
      // Stays short: the legend names the curve, and a wider box collides with
      // the kink's at the narrowest phone.
      calloutApr: (pct: string) => `APR ~ ${pct}`,
      historyAriaLabel: (symbol: string, hub: string) =>
        `${tokenOnHub(symbol, hub)} borrow APR history`,
      irmAriaLabel: (symbol: string, hub: string) =>
        `${tokenOnHub(symbol, hub)} borrow rate against utilization`,
      chartUnavailable:
        "Chart data is unavailable right now. Please try again shortly.",
      historyEmpty: "No rate history yet for this market.",
    },
  },
  nav: {
    overview: "Overview",
    vaults: "Vaults",
    loans: "Loans",
    activity: "Activity",
    liquidations: "Liquidations",
    explore: "Explore",
    pendingDeposits: (count: number) =>
      `${count} pending ${count === 1 ? "deposit" : "deposits"}`,
    pendingDepositsOverflow: (max: number) => `${max}+`,
    pendingDepositsProgress: (percent: number) =>
      `${percent}% average deposit progress`,
    termsOfUse: "Terms of Use",
    privacyPolicy: "Privacy Policy",
  },
  // v3 page-title header (services/vault/src/components/pages/RootLayout.tsx).
  header: {
    // Network indicator chip (components/shared/NetworkBadge.tsx), by
    // deployment kind: test and internal show one; production shows none.
    networkBadge: "Testnet",
    internalNetworkBadge: "Internal test",
  },
  // Entry-screen footer (components/shared/EntryFooter.tsx). The legal link
  // labels it renders are the shared `nav` ones.
  footer: {
    copyright: (year: number) =>
      `© ${year} Babylonia Technology Corp. All rights reserved.`,
    legalSeparator: " - ",
  },
  // Cookie consent banner (components/shared/CookieConsentBanner.tsx). The
  // body is draft wording, pending legal sign-off.
  cookieConsent: {
    regionLabel: "Cookie consent",
    body: "We use essential cookies to keep your wallet connected. With your consent, we also collect analytics to improve the app.",
    learnMore: "Learn more",
    acceptAll: "Accept all",
    essentialOnly: "Essential only",
    deny: "Deny",
  },
  // v3 Explore page (components/pages/Explore.tsx). Per-app names/descriptions
  // are dataset content and live in config/exploreApps.ts, not here.
  explore: {
    subtitle:
      "Third-party apps built around Bitcoin-backed lending. This interface does not operate, control or endorse them.",
    goToApp: "Go to app",
    empty: {
      title: "No apps to explore yet",
      description:
        "Check back soon for third-party apps and integrations built around Bitcoin-backed lending.",
    },
  },
  // v3 Liquidation Dashboard (components/pages/Liquidations).
  liquidations: {
    tour: {
      welcomeTitle: "Welcome to liquidation analysis",
      welcomeBody:
        "Take a quick tour of the tools for monitoring and managing your BTC collateral.",
      notNow: "Not now",
      start: "Take a tour",
      close: "Close",
      exit: "Exit",
      next: "Next",
      stepLabel: (step: number, total: number) => `Step ${step} of ${total}`,
      steps: {
        position: {
          title: "Position overview",
          body: "Track your BTC collateral, borrowed assets, and current health factor in one place.",
        },
        health: {
          title: "Monitor your health factor",
          body: "Your health factor shows how close your position is to liquidation. A lower value means higher liquidation risk. If it drops below 1, your position can be liquidated.",
        },
        simulation: {
          title: "Simulate BTC price changes",
          body: "Adjust the BTC price to see how price changes affect your position. The simulation shows the prices at which your collateral could be liquidated.",
        },
        events: {
          title: "Understand liquidation events",
          body: "If your health factor drops below 1, whole BTCVaults can be seized in your chosen order. Each event shows which BTCVaults would be seized and the estimated result.",
        },
        outcomes: {
          title: "Explore liquidation outcomes",
          body: "Review estimated debt repayment, remaining collateral, and your position after liquidation.",
        },
      },
    },
    heading: "Liquidation analysis",
    vaultsLiquidated: (liquidated: number, total: number) =>
      `${liquidated}/${total} BTCVaults liquidated`,
    simulationChip: "Simulation",
    seizedSummaryLabel: "Seized",
    collateralSummaryLabel: "Collateral",
    simulateLabel: "Simulate BTC price",
    simulatePriceEntryLabel: "Enter BTC price",
    simulateDescription:
      "Simulate a BTC price change and see how it affects your position.",
    simulationAssumption:
      "Upcoming events assume BTC falls gradually. The Liq Price shows when each event can start. Partial events use an estimate slightly below that price. A sudden drop can seize more BTCVaults at the live price.",
    exploreAction: "Explore",
    // The callout filling the price band above the first liquidation trigger.
    safeZone: {
      title: "Buffer zone",
      noEventsAbove: (price: string) =>
        `no liquidation projected above ${price}`,
      dropToFirstEvent: (percent: string) =>
        `${percent}% drop to first liquidation`,
    },
    empty: {
      noDepositTitle: "No deposit yet",
      noDepositDescription:
        "After you add collateral, you can borrow and see how BTC price changes affect your position.",
      noLoanTitle: "Deposit added, nothing borrowed yet",
      noLoanDescription:
        "Your liquidation levels and the price simulation appear here once you borrow against your BTC.",
      borrow: "Borrow",
      unavailableTitle: "Liquidation analysis unavailable",
      unavailableDescription:
        "The BTC price feed is unavailable or out of date, so we can't project your liquidation events right now. Your position details above are unaffected, and your position can still be liquidated.",
      positionUnavailableDescription:
        "We can't load your current position, so we can't project your liquidation events right now. Any position you hold can still be liquidated while this shows.",
    },
    reset: "Reset",
    eventTitle: (eventNumber: number) => `Liquidation event ${eventNumber}`,
    // Borrow-flow liquidation preview (applications/aave/components/LoanCard/
    // Borrow/LiquidationPreview.tsx). Its bands are wider than the dashboard's,
    // so they name the event in full and list the BTCVaults it seizes.
    preview: {
      title: "Liquidation preview",
      totalCollateralLabel: "Total collateral",
      totalCollateralValue: (collateral: string, vaults: number) =>
        `${collateral} (${vaults} ${vaults === 1 ? "BTCVault" : "BTCVaults"})`,
      bandLabel: (eventNumber: number, vaultAmounts: string) =>
        `Liquidation event ${eventNumber} | ${vaultAmounts} BTCVaults`,
      legendPrice: "Oracle BTC price",
      legendLiquidation: LIQUIDATION_PRICE_LABEL,
    },
    // Screen-reader-only. The band no longer draws this line, but the vault
    // names still belong in the focusable rect's accessible name.
    containVaults: (names: string) => `(contain ${names})`,
    cumulativeSeized: (percent: number) => `${percent}% seized`,
    popover: {
      atPrice: "At price",
      distance: PCT_TO_LIQUIDATION_LABEL,
      vaults: "Vaults",
      seizes: "Seizes",
    },
    // Replaces a liquidated band's vault list + BTC amount on the chart.
    liquidatedBandLabel: "Liquidated",
    events: {
      heading: "Liquidation events",
      subheading:
        "BTCVaults are seized in order. Each event shows the BTCVaults that would be seized together, by estimate. To change the order, open the Vaults page.",
      liquidatedInSimulation: "Liquidated in simulation",
      collateral: "Collateral",
      liqPrice: LIQUIDATION_PRICE_LABEL,
      distance: PCT_TO_LIQUIDATION_LABEL,
      seizedVaultsSection: "Seized BTCVaults",
      targetSeizure: "Target seizure",
      targetSeizureTooltip:
        "Estimated BTC that has to be seized to bring your health factor back up. Whole BTCVaults are seized, so the amount taken is usually larger.",
      overSeizure: "Over-seizure",
      overSeizureTooltip: "Extra BTC seized because a BTCVault can't be split.",
      estimatedLiquidationSection: "Estimated liquidation",
      collateralLiquidated: "BTCVault",
      estimatedAtPrice: "Estimated at BTC price",
      estimatedAtPriceTooltip:
        "The amounts below use this BTC price. For an upcoming partial event, this can be below the Liq Price. If the last BTCVault is seized, any unpaid debt is written off.",
      debtRepaid: "Debt Repaid",
      liquidatorProfit: "Liquidation cost (estimated)",
      fairnessDebtRepaid: "Fairness debt repaid",
      // Additional debt the liquidator repays because indivisible BTCVaults
      // forced an over-seizure; pairs with fairnessPaymentTooltip below.
      fairnessDebtRepaidTooltip:
        "Extra debt repaid on your behalf when more collateral is seized than needed.",
      fairnessPaymentWbtc: "Fairness payment (WBTC)",
      fairnessPaymentTooltip:
        "Estimated WBTC paid to your Ethereum address when the BTC seized is worth more than the debt it clears. It is WBTC on Ethereum, not BTC.",
      positionAfterSection: "Position after liquidation",
      btcRemaining: "BTC remaining",
      debtRemaining: "Debt remaining",
      hfAfterLiquidation: "HF after liquidation",
    },
    position: {
      heading: "Position overview",
      totalCollateralValue: "Total collateral value",
      totalBorrowed: "Total borrowed",
      healthFactor: HEALTH_FACTOR_LABEL,
      deposit: "Deposit",
      repay: "Repay",
    },
    // v3 Liquidation Dashboard, disconnected — title-only prompt, matching
    // the other v3 tabs' disconnected empty state.
    emptyDisconnected: connectToView("liquidation analysis"),
  },
  overview: {
    positionTitle: "Position",
    totalCollateralValueLabel: "Total collateral value",
    availableToBorrowLabel: "Available to borrow",
    availableToBorrowTooltip:
      "This amount is in USD and uses the Safe mode limit.",
    // Aave caps how many reserves one position may borrow, so the position bar
    // names the asset the position is tied to, next to its total debt.
    borrowedAssetLabel: "Borrowed asset",
    // Before the first borrow, when no asset is tied to the position yet.
    borrowedAssetEmpty: "Not selected",
    // Borrowed asset tooltip before the first borrow. Phrased from the cap the
    // Spoke reports, never a hardcoded 1 — Aave may raise it.
    borrowedAssetTooltipBefore: (limit: number) => ({
      title: borrowAssetsPerPosition(limit),
      body:
        limit === 1
          ? "Once you borrow, this position is tied to that asset until you fully repay it."
          : "Once you borrow, this position is tied to the assets you pick until you fully repay them.",
    }),
    // Borrowed asset tooltip below the cap with something already borrowed.
    // Distinct from the before-first-borrow copy: "choose carefully once you
    // borrow" contradicts a card that is already showing a borrowed asset.
    borrowedAssetTooltipRemaining: (limit: number, borrowed: number) => ({
      title: borrowAssetsPerPosition(limit),
      body:
        limit - borrowed === 1
          ? "One slot left. Repay a loan in full to free another."
          : `${limit - borrowed} slots left. Repay a loan in full to free another.`,
    }),
    // Borrowed asset tooltip once the position has used up its reserves.
    borrowedAssetTooltipAfter: (limit: number) =>
      limit === 1
        ? "To switch to another asset, fully repay your debt first. Then you can choose a different asset."
        : "To borrow a different asset, fully repay one of your current debts first. Then you can choose another.",
    depositAction: "Deposit",
    borrowAction: "Borrow",
    repayAction: "Repay",
    liquidationPriceLabel: LIQUIDATION_PRICE_LABEL,
    // Stays a literal, not PCT_TO_LIQUIDATION_LABEL: the visual e2e harness
    // reads this key's text from this file (`checkedOutCopy` in e2e/visual/targets.ts).
    pctToLiquidationLabel: "% to liquidation",
    disconnected: {
      // Only the dot of the first "i" in Bitcoin is orange. `dotless` (U+0131)
      // is the same glyph minus its tittle — the app paints it over `dotted` in
      // the heading color, leaving just the dot orange, which is how the Figma
      // headline was drawn. Both share one advance width, so nothing shifts.
      heroTitle: {
        lead: "Borrow against native ",
        accentWord: {
          before: "B",
          dotted: "i",
          dotless: "ı",
          after: "tcoin",
        },
        rest: " with Trustless Bitcoin Vaults.",
      },
      heroBody:
        "Powered by Babylon Trustless Bitcoin Vaults protocol, collateralize native Bitcoin and borrow supported assets directly from Aave V4.",
      connectButton: "Connect wallet",
      aprHeading: "Current Borrowing Rates",
      aprSuffix: "APR",
      aprLabels: {
        usdt: "USDT",
        usdc: "USDC",
        wbtc: "WBTC",
      },
      stats: {
        tvlLabel: "TVL:",
        capLabel: "Total deposit cap:",
        capValue: (deposited: string, total: string) =>
          `${deposited}/${total} BTC`,
        capUncapped: "Uncapped",
        collateralFactorLabel: "Collateral factor:",
      },
      features: {
        competitiveRates: {
          title: "Competitive borrowing rates",
          body: "Borrow from Aave V4 liquidity at market-based variable rates. Rates can change at any time.",
        },
        partialLiquidation: {
          title: "Partial liquidation supported",
          body: "Splitting a large enough deposit between two BTCVaults can reduce how much BTC a first liquidation seizes. It does not prevent liquidation.",
        },
        selfCustodial: {
          title: "Native, trustless, and self-custodial",
          body: "Your native Bitcoin stays on the Bitcoin network in a self-custodial BTCVault. It is never bridged, wrapped or pooled, and no single third party can move it on its own. If your position is liquidated, BTCVaults can be seized.",
        },
      },
    },
  },
  vaults: {
    // One sentence appended to the redeem explanation: why activation redeemed the BTCVault.
    redeemReason: {
      capExceeded:
        "This deposit most likely exceeded the application's deposit limit or your per-address limit when the activation ran.",
      appFailedWithoutReason:
        "The application's activation step failed without giving a reason.",
      appRejected: (errorName: string | null) =>
        errorName
          ? `The application rejected the BTCVault (${errorName}).`
          : "The application rejected the BTCVault.",
      depositorRedeemed:
        "You chose to withdraw this BTCVault without activating it.",
    },
    refundTransactionLabel: "Refund transaction",
    // Transaction-cell caption on a redeemed vault's row once the vault
    // provider has broadcast its claim; the cell then links that tx.
    claimTransactionLabel: "Claim transaction",
    // Sub-line under a redeemed vault's amount: where the payout goes. The
    // row truncates the address (start…end) and carries it whole as a title.
    payoutTo: (address: string) => `To ${address}`,
    empty: {
      title: "Your BTCVaults will appear here",
      description:
        "After you deposit BTC, you can use your BTCVault as collateral to borrow supported assets. Borrowing can lead to liquidation of your BTCVault, potentially in full.",
      // Disconnected: title-only prompt, matching the Loans and Activity tabs.
      disconnected: connectToView("BTCVaults"),
      depositAction: "Deposit",
    },
    // Sub-line under a pending row's amount: the machine-paced wait left
    // before the deposit activates.
    pendingActivationEstimate: (duration: string) =>
      `Activates in ~${duration}`,
    loadError:
      "We couldn't load your BTCVaults. Check your connection and try again.",
    storageReadError:
      "The stored deposit records in this browser could not be read. Nothing was deleted. Reload the page. Until the records read again, a new deposit cannot start from this browser.",
    partialLoadError: {
      title: "Some of your BTCVault data couldn't be loaded",
      body: "Totals or deposits shown may be incomplete. Refresh the page to try again.",
    },
    depositStepInterrupted: {
      title: "Wallet disconnected",
      body: "Any deposit step in progress may have stopped. Reconnect your wallet to check your deposit and continue.",
    },
    splitOrderWarning: {
      title: "BTCVault liquidation order needs attention",
      body: "This split deposit is no longer in its original order. Until the order is restored, a liquidation could seize the BTCVault meant to be seized last before the one meant to be seized first.",
      action: "Restore split order",
      unverifiedTitle: "Could not check BTCVault liquidation order",
      unverifiedBody:
        "Your BTCVault liquidation order could not be read from the chain, so a wrong order cannot be ruled out. Refresh the page to try again.",
    },
    // The indexed vault list failed to load or does not match the chain
    // position yet. Withdraw and Reorder stay disabled until it matches.
    collateralListIncomplete:
      "Your BTCVault list may be incomplete or out of date. Withdraw and Reorder are unavailable until it matches your on-chain position.",
    summary: {
      totalCollateralLabel: "Total collateral value",
      activeVaultsLabel: "Active vaults",
      healthFactorLabel: HEALTH_FACTOR_LABEL,
      vaultCount: (count: number) =>
        count === 1 ? "1 BTCVault" : `${count} BTCVaults`,
      // e.g. "Order: 0.6 → 0.2 → 0.4 sBTC" — liquidation order, seized-first
      // vault leading.
      liquidationOrder: (amounts: string[], coinSymbol: string) =>
        `Order: ${amounts.join(" → ")} ${coinSymbol}`,
      // Liquidation ordinal shown beside a vault amount, e.g. "(1st)".
      liquidationOrdinal: (ordinal: string) => `(${ordinal})`,
    },
    sections: {
      pendingDepositsTitle: "Pending deposit",
      // Heading over the vaults list before any vault is active — the count
      // is dropped while the section only holds the empty state.
      vaultsTitle: "Vaults",
      activeVaultsTitle: "Total collateral",
      inactiveVaultsTitle: "Inactive vaults",
      count: (count: number) => `(${count})`,
    },
    progressPercent: (percent: number) => `${percent}%`,
    actions: {
      reorder: "Reorder",
      downloadArtifacts: "Download artifacts",
      // Shown in place of downloadArtifacts once this browser saved the kit.
      downloadArtifactsAgain: DOWNLOAD_AGAIN_LABEL,
      withdraw: "Withdraw",
      redeem: "Redeem",
      viewDetails: "View details",
    },
    dismissPending: {
      rowLabel: "Remove this pending deposit",
      title: "Remove this pending deposit?",
      body: "This deposit's record is saved in this browser only. Removing it does not move or spend any Bitcoin, and your funds stay in your wallet.",
      warning:
        "You will lose the unsigned Pre-Pegin transaction this browser holds, so you can no longer broadcast it from here. This cannot be undone.",
      batchTitle: (count: number) => `Remove these ${count} pending deposits?`,
      batchBody: (count: number) =>
        `These ${count} deposits share one Pre-Pegin transaction, so they are removed together. Their records are saved in this browser only. Removing them does not move or spend any Bitcoin, and your funds stay in your wallet.`,
      batchWarning: (count: number) =>
        `You will lose the unsigned Pre-Pegin transaction this browser holds for all ${count} deposits, so you can no longer broadcast it from here. This cannot be undone.`,
      writeFailed:
        "Your browser blocked the change, so the deposit is still saved here. Check your privacy settings or free up local storage, then try again.",
      unreadable:
        "This browser's saved deposit records could not be read, so nothing was changed. Reload the page and try again.",
      noLongerRemovable:
        "This deposit can no longer be removed because its Pre-Pegin transaction has since been broadcast or found on-chain.",
      unavailable:
        "The deposit's status could not be verified right now. Try again in a moment.",
      confirmButton: "Remove",
      cancelButton: "Cancel",
    },
  },
  risk: {
    title: "Risk",
    healthFactorTitle: HEALTH_FACTOR_LABEL,
    healthFactorInfinity: "∞",
    status: {
      unavailable: "Unavailable",
      noPosition: "No position",
      verySafe: "Lowest liquidation risk",
      safe: "Low liquidation risk",
      moderate: "Moderate liquidation risk",
      risky: "High liquidation risk",
      liquidatable: "Liquidatable",
    },
    liquidationBtcPriceLabel: "Liquidation BTC price",
    currentBtcPriceLabel: "Current BTC price",
    collateralFactorLabel: "Collateral factor",
    chart: {
      pairLabel: "BTC/USD",
      liquidationPriceLabel: LIQUIDATION_PRICE_LABEL,
      currentPriceLabel: "Current price",
    },
  },
  activity: {
    filterAll: "Show all",
    searchPlaceholder: "Search tx hash or type of transaction",
    searchLabel: "Search activity",
    // Visible filter options in dropdown order. Redeem and Pending Deposit
    // have no option of their own on purpose: Redeem rows list under
    // Withdrawals and Pending Deposit rows under Deposits (see ActivityList).
    filterTypes: {
      Deposit: "Deposits",
      Withdraw: "Withdrawals",
      Repay: "Repaid",
      Borrow: "Borrowed",
      "Partially Liquidated": "Partially liquidated",
      "Fully Liquidated": "Fully liquidated",
    },
    // Row type labels — the row's primary label, with the asset symbol as its
    // sub-line. Pending Deposit reads as a normal "Deposit"; keep this
    // exhaustive with the ActivityType union.
    typeLabels: {
      Deposit: "Deposit",
      Withdraw: "Withdraw",
      Borrow: "Borrow",
      Repay: "Repay",
      Redeem: "Redeem",
      "Partially Liquidated": "Partially liquidated",
      "Fully Liquidated": "Fully liquidated",
      "Pending Deposit": "Deposit",
    } satisfies Record<ActivityType, string>,
    hashPending: "Pending...",
    // Label above the row's hash link. The name is derived from the explorer
    // the row actually links to (mempool for BTC, the chain explorer for ETH),
    // never hardcoded.
    explorerLabel: (explorerName: string) => `${explorerName} explorer:`,
    copyHashLabel: "Transaction hash:",
    timeLabel: "Time:",
    // Accessible name for the v3 row's hash link, which opens the explorer.
    viewTransaction: (chain: string, hash: string) =>
      `View ${chain} transaction ${hash} in explorer`,
    // Labels for the two child rows nested inside a LiquidationGroupRow.
    liquidation: {
      collateralLabel: "Liquidated",
      repaidLabel: "Debt repaid",
    },
    emptyDisconnected: connectToView("activity"),
    emptyFiltered: "No activity",
    // The empty state matches the shared EmptyState card. Rows carry no status
    // column: a pending row spins beside its type label.
    emptyV3Title: "No activity yet",
    emptyV3Body:
      "Your account activity will appear here after your first transaction",
    pendingLabel: "Pending",
    dateToday: "Today",
    dateYesterday: "Yesterday",
  },
  banner: {
    addCollateral: "Add collateral",
    // Cliff CTA. Carries the amount so it cannot collide with the urgent
    // "Add collateral" button when both warnings render together.
    addVaultOfSize: (btc: string) => `Add ${btc} BTC`,
    repayDebt: "Repay debt",
    applyOptimalOrder: "Apply this order",
  },
  // Blocking app-error screens built by services/health/healthCheckService.ts.
  appHealth: {
    serviceUnavailable: {
      title: "Service unavailable",
      message:
        "We can't reach this interface's data services right now. Check your connection and refresh the page. This doesn't affect anything you hold on-chain.",
    },
    walletConfigError: {
      title: "Wallet configuration error",
      message:
        "Failed to initialize wallet connections. Please refresh the page or contact support if the issue persists.",
    },
    configError: {
      title: "Configuration error",
      message:
        "This interface isn't set up correctly. Refresh the page later, or contact support.",
    },
  },
  geoBlock: {
    title: REGION_UNAVAILABLE_TEXT,
    body: "This interface is not available in your current region. This restriction applies only to this interface and does not move or freeze anything on-chain. Any BTCVault or debt you already hold stays open, keeps accruing interest and can still be liquidated.",
  },
  reorder: {
    modalTitle: "Reorder BTCVaults",
    modalSubtitle:
      "This is the liquidation order of your BTCVaults. Drag or use the arrows to change the order.",
    dragHandle: "Drag to reorder",
    moveUp: (ordinal: string) => `Move ${ordinal} BTCVault up`,
    moveDown: (ordinal: string) => `Move ${ordinal} BTCVault down`,
    infoText:
      "BTCVaults are liquidated in order, from first to last, one whole BTCVault at a time. The order decides which of your BTCVaults are seized first and how much BTC you keep.",
    networkFeeLabel: "Ethereum network fee",
    networkFeeEstimating: "Estimating...",
    // Shown when the gas estimate failed. Never a 0, which would claim the
    // reorder is free.
    networkFeeUnavailable: "-- ETH",
    // `amount` is pre-formatted and may read "< 0.000001" for a fee below
    // the shown precision (a Sepolia reorder can cost about 2e-12 ETH).
    networkFeeEth: (amount: string) => `${amount} ETH`,
    // `amount` is pre-formatted with its "$" and may read "< $0.01".
    networkFeeUsd: (amount: string) => `(${amount} USD)`,
    confirmButton: "Confirm",
    doneButton: "Done",
    successTitle: "BTCVault order updated",
    successText: "The liquidation order of your BTCVaults has been updated.",
    unexpectedError: "An unexpected error occurred while reordering BTCVaults",
    // Live on-chain order differs from the order the modal opened on.
    positionChanged:
      "Your collateral order changed since you opened this dialog. Close it, review the refreshed order, and try again.",
    // A BTCVault amount, status or application shown in the modal differs
    // from the registry. "details", because a non-ACTIVE status or a foreign
    // application maps here too.
    collateralAmountsChanged:
      "The BTCVault details shown do not match on-chain data. Close this dialog, refresh, and try again.",
    // The registry read failed, so the BTCVaults could not be verified.
    collateralVerificationFailed:
      "Could not verify your BTCVaults on-chain. Try again in a moment.",
    // The optimal-order guard was given no BTCVaults to check.
    emptySubmission:
      "There is no new order to sign. Choose an order and try again.",
  },
  protocolFees: {
    sectionTitle: "Protocol parameters",
    minDeposit: {
      label: "Min deposit",
      tooltip: "The minimum amount of BTC required to make a deposit.",
    },
    minForSplit: {
      label: "Effective minimum for partial liquidation",
      tooltip:
        "The minimum deposit that can be split into two BTCVaults for partial-position liquidation.",
    },
    ltv: {
      label: "Collateral factor",
    },
    splitTargetHealthFactor: {
      label: "Split target health factor",
      tooltip:
        "The health factor a split position returns to after its first BTCVault is liquidated. The first BTCVault is sized to reach it.",
    },
    maxLiquidationPenalty: {
      label: "Max liquidation penalty",
      tooltip:
        "The maximum penalty applied to seized collateral during liquidation. The actual penalty scales with how far the health factor has fallen.",
    },
  },
  // Operator-controlled protocol governance-status banners (Freeze / Pause). The
  // body may be overridden per incident via NEXT_PUBLIC_NOTICE_BANNER_MESSAGE;
  // these are the defaults.
  //
  // INTERIM copy: states only what the dApp currently *enforces* (new deposits
  // and borrows are disabled — see `isDepositBlocked` / `isBorrowBlocked`). The
  // wording deliberately does not claim the remaining ops are blocked yet; those
  // gates land with the Freeze (reorder) and Pause (withdraw/repay/activation/…)
  // follow-ups, and the final freeze/pause wording is owned by design.
  // Per-scope accuracy constraint: gating is per-scope, so the wording is
  // deliberately non-specific — an aave-only freeze leaves deposits working, so
  // naming specific actions would be inaccurate. Keyed by ProtocolStatus.
  protocolStatusV3: {
    frozen: {
      title: "Protocol is soft-paused",
      body: "Some new actions are temporarily restricted while the protocol is soft-paused. Unavailable actions are disabled. Repay stays available. Debt keeps accruing interest, and liquidations can still happen.",
    },
    paused: {
      title: "Protocol is paused",
      body: "Some actions are temporarily unavailable while the protocol is paused. Unavailable actions are disabled. Debt keeps accruing interest, and liquidations may still happen. Check official announcements for updates.",
    },
  },
  // Full-width critical banner rendered above the header when the position is at
  // imminent liquidation risk (red severity). The warning glyph is supplied via
  // the banner's icon slot, not the message string.
  topBanner: {
    critical: (distancePct: string) =>
      `Critical: a ${distancePct} BTC price drop can trigger liquidation`,
    liquidatable: "Critical: liquidation can trigger now",
  },
  // Liquidation-notification warnings. Mirrors the warning types produced by the
  // calculator: urgent / cliff / reorder / dust / weird-params / too-many-vaults.
  // All but dust are shown in the position banner. Wording is ported from the reference
  // liquidation calculator (the source of truth for this copy).
  liquidationWarnings: {
    wbtcDebt: {
      title: "WBTC debt",
      detail:
        "Your position uses BTC as collateral and WBTC as the borrowed asset. Since BTC and WBTC prices strongly correlate under normal market conditions, liquidation price estimation and simulation do not apply. However, your position may still be liquidated as interest continues to accrue on your WBTC debt.",
    },
    incompletePosition: "Indexed collateral data is incomplete",
    // Name of a BTCVault in the liquidation calculator, by liquidation order.
    vaultName: (position: number) => `BTCVault ${position}`,
    liveHealthFactor: {
      title: (healthFactor: string) =>
        `Critical - health factor ${healthFactor}`,
      detail: "The on-chain health factor shows a high risk of liquidation.",
    },
    urgent: {
      liquidatableTitle: "Liquidation can trigger now",
      liquidatableDetail: (liqPriceUsd: string) =>
        `BTC has dropped below your liquidation price ($${liqPriceUsd}). Anyone can liquidate your position at any moment.`,
      liquidatableSuggestion:
        "You can repay debt to bring your health factor back above 1.0. Adding BTC needs a new BTCVault, which takes hours to activate.",
      approachingTitle: (distancePct: string) =>
        `A ${distancePct}% BTC price drop can trigger liquidation`,
      approachingDetail: (liqPriceUsd: string) =>
        `At about $${liqPriceUsd}, your position can be liquidated.`,
      approachingSuggestion:
        "You can repay part of the debt or add collateral to reduce your liquidation risk. A new BTCVault takes hours to activate.",
    },
    // Standalone reorder suggestion (not a risk warning). Surfaced when the
    // engine finds a safer liquidation order than the current on-chain order,
    // unless BTC is already below the first event's liquidation price, where the contract
    // would refuse the reorder.
    // Single reorder notification (matches Figma 6502-111184). Emitted when the
    // calculator finds a strictly safer order than the current one, with the same
    // exception; the suggested order is rendered as chips from
    // `optimalVaultOrder`, not text.
    reorder: {
      title: "A different BTCVault order may reduce the BTC seized",
      detail:
        "Based on current estimates, a different BTCVault order would leave you with more BTC if your position is liquidated.",
      suggestedOrderLabel: "Suggested order",
      vaultChip: (name: string, amount: string) => `${name} · ${amount}`,
    },
    // Cliff: all vaults consolidate into one liquidation group, so partial
    // liquidation is no longer possible. One Figma title/body across every case
    // (CLIFF A 6502-110902, and the "Suggestion" block layout of 7064-77201);
    // only the suggestion varies by what action is feasible.
    cliff: {
      title: "First liquidation takes everything",
      body: "With your current BTCVaults, a single liquidation event would seize all your BTC collateral.",
      // Header shown above the suggestion text when there is no actionable CTA
      // (no affordable add, and the multi-vault cases). Rendered uppercase.
      suggestionLabel: "Suggestion",
      // Variant A (#1948): an affordable sacrificial vault buffers the existing
      // position. The amount lives here; the CTA label stays generic.
      addSacrificialSuggestion: (sacrificialBtc: string) =>
        `A new BTCVault of ${sacrificialBtc} BTC, placed first in your BTCVault order, could allow a partial liquidation. After it is active, move it to the top of the order.`,
      // No affordable add because of the parameters themselves: the seized
      // share is at least half, so the sacrificial vault would have to be the
      // larger of the two and splitting cannot protect the position at all.
      noSplitSuggestion:
        "Current protocol parameters do not allow BTCVault splitting as a protection strategy. Add collateral or repay part of the debt to keep this position safe.",
      // No affordable add because of the position's size: splitting works at
      // these parameters, but the smaller BTCVault would have to clear the
      // minimum peg-in, which is not smaller than what is already here.
      tooSmallToSplitSuggestion: (minimumBtc: string) =>
        `This position is too small to split: a second BTCVault would need at least ${minimumBtc} BTC, which is as large as or larger than your current BTCVault. You can add collateral or repay part of the debt to lower your liquidation risk.`,
      // 2-vault / 3+ cliffs share the title/body/severity but carry their own
      // structural suggestion (reorder, or how much a smaller first BTCVault
      // would need), since a position with several vaults has other fixes.
      twoVault: {
        enablePartial: (deficitBtc: string, largestName: string) =>
          `To allow a partial liquidation, you can add a BTCVault of at least ${deficitBtc} BTC and place it first, next to ${largestName}. `,
        suggestion: (targetSeizureBtc: string, enablePartialStr: string) =>
          `Neither of your two BTCVaults covers the estimated seizure (${targetSeizureBtc} BTC) on its own, so a first liquidation would take both. ${enablePartialStr}${enablePartialStr ? "You can also add" : "You can add"} collateral or repay part of the debt to lower your liquidation risk. Another option is to repay your debt, withdraw these BTCVaults and deposit again using the two-vault split; withdrawal takes several days.`,
      },
      // Several BTCVaults, with BTC already below the first event's liquidation price. The
      // contract refuses a reorder there, so the structural suggestions above and
      // below do not apply.
      gappedSuggestion: (nVaults: number) =>
        `All ${nVaults} BTCVaults go in the first liquidation event at this BTC price. Add collateral or repay part of the debt to keep this position safe.`,
      multiVault: {
        suggestion: (
          nVaults: number,
          hasReorderFix: boolean,
          orderStr: string,
        ) =>
          hasReorderFix
            ? `All ${nVaults} BTCVaults land in the first liquidation event. Reordering BTCVaults can change this. Suggested order: ${orderStr}.`
            : `All ${nVaults} BTCVaults land in the first liquidation event, and no other order changes this. You can add collateral or repay part of the debt to lower your liquidation risk.`,
      },
    },
    // Too many vaults: beyond the optimizer cap, ordering falls back to a
    // largest-first heuristic and the reorder suggestion is no longer optimal.
    // Copy matches Figma 7048-61969 (count + cap stay interpolated).
    tooManyVaults: {
      title: "Too many BTCVaults to optimize",
      detail: (nVaults: number, cap: number) =>
        `You have ${nVaults} BTCVaults. Beyond ${cap}, the suggested liquidation order may not be the best one, because a simpler largest-first method is used. Your liquidation risk figures are not affected.`,
      suggestion:
        "To have fewer BTCVaults, you would need to withdraw some and deposit again, which takes several days and costs fees. A liquidation seizes whole BTCVaults, so larger ones mean more BTC seized at a time.",
    },
    maxVaults: {
      // Figma v3 §9 verbatim: the title drops the "BTC" qualifier the body keeps.
      titleV3: MAX_VAULTS_REACHED_TEXT,
      detail: (cap: number) =>
        `This position already has the maximum number of BTCVaults (${cap}).`,
    },
    dust: {
      title: "Small position",
      detail:
        "Below $1,000 of debt or collateral, liquidation still follows BTCVault order. User notifications not available.",
    },
    // The BTC price is stale or unreadable, so no cascade is computed.
    stalePrice: {
      title: "Position notifications temporarily unavailable",
      detail:
        "BTC price data is stale or unavailable, so liquidation warnings can't be calculated. Your position can still be liquidated. Warnings will resume when fresh price data is available.",
    },
    // Groups exist, nothing warns and the order is already optimal.
    optimal: {
      title: "No better BTCVault order found",
      detail:
        "Based on current estimates, no other BTCVault order would seize less BTC. Your position can still be liquidated.",
    },
    // The Spoke risk-parameter read failed, so no cascade can be computed.
    // The live health-factor card is computed separately and still shows.
    paramsUnavailable: {
      title: "Liquidation warnings unavailable",
      detail:
        "We couldn't read the protocol's risk parameters, so liquidation warnings can't be calculated right now. Your BTCVaults and debt are unaffected, and your position can still be liquidated. Reload the page to try again, and contact support if this persists.",
    },
    // The position read failed, so the figures on the page can't be trusted.
    positionUnavailable: {
      title: "Position data unavailable",
      detail:
        "We can't load your current position, so your collateral, debt, health factor and liquidation warnings may be missing or out of date. Any position you hold can still be liquidated while this shows. This notice clears once your position loads.",
    },
    weirdParams: {
      title: "Liquidation estimates unavailable",
      causeLiqPenalty: (liqPenalty: string, thf: string) =>
        `The liquidation bonus times the collateral factor is ${liqPenalty}, but it must be less than the target health factor (${thf}). With these values the liquidation formula cannot be calculated.`,
      causeThfTooLow: (thf: string, expectedHf: string) =>
        `The target health factor (${thf}) must be higher than the expected health factor (${expectedHf}). Otherwise liquidation has no valid target.`,
      causeFractionOver: (fractionPct: string) =>
        `With the current parameters, the liquidation estimate comes out above 100% of your collateral (${fractionPct}%), so it can't be shown. Your position can still be liquidated.`,
      causeGeneric: (fractionPct: string) =>
        `The liquidation estimate (${fractionPct}%) is outside the valid range, so it can't be shown. Your position can still be liquidated.`,
    },
  },
  // God-mode panel labels (dev builds only).
  dev: {
    artifactScenarios: {
      valid: "Valid kit",
      truncated: "Truncated session (connection dropped)",
      "bad-manifest": "Manifest is not JSON",
      "provider-error": "Provider quota exhausted (429)",
      "corrupt-session": "Session bytes do not match the ETag",
      "wrong-vault": "Valid kit for a different deposit",
    },
  },
} as const;
