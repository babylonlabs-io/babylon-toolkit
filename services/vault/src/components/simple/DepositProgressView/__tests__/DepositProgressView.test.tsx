import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { COPY } from "@/copy";
import { DepositFlowStep } from "@/hooks/deposit/depositFlowSteps/types";

import { DepositProgressView } from "../DepositProgressView";
import { getVisualStep } from "../steps";

// The detail panel fetches confirmations and protocol params of its own;
// this suite covers only whether DepositProgressView mounts it per step.
vi.mock("../BtcConfirmationDetailContainer", () => ({
  BtcConfirmationDetailContainer: () => (
    <div data-testid="btc-confirmation-detail" />
  ),
}));

vi.mock("../ProviderWaitDetailContainer", () => ({
  ProviderWaitDetailContainer: ({ depositId }: { depositId: string }) => (
    <div data-testid="provider-verification-id">{depositId}</div>
  ),
}));

// DepositCardShell derives the header estimate from the on-chain confirmation
// depth; the estimate itself is covered in DepositCardShell.test.tsx.
vi.mock("@/context/ProtocolParamsContext", () => ({
  useProtocolParamsContext: () => ({
    config: { offchainParams: { minPrepeginDepth: 6 } },
    getOffchainParamsByVersion: () => undefined,
  }),
}));

// DepositProgressView self-sources the BTC wallet-lock state to render its
// unlock notice and pre-sign unlock CTA. Drive it through a mutable mock;
// default unlocked.
const mockBtcWalletState = vi.hoisted(() => ({ locked: false }));
vi.mock("@/context/wallet", () => ({
  useBTCWallet: () => mockBtcWalletState,
}));

// The pre-sign unlock CTA and the lock notice's own action both delegate to
// useBtcWalletUnlock; mock it so this suite stays focused on
// DepositProgressView's rendering. `isUnlocking: false` drives the steady
// "Unlock wallet" label; the hook's reconnect/logging behavior is its own
// concern.
const mockUnlock = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useBtcWalletUnlock", () => ({
  useBtcWalletUnlock: () => ({ unlock: mockUnlock, isUnlocking: false }),
}));

// The Ledger device state (wallet id, app wait, reconnect) is its own hook;
// default to a non-Ledger wallet so every other test renders as before.
const mockLedgerDevice = vi.hoisted(() => ({
  isLedgerVault: false,
  appWait: { status: "ready" } as
    | { status: "ready" }
    | { status: "awaiting-app"; expectedAppName: string },
  cancelAppWait: vi.fn(),
  reconnect: vi.fn(async () => {}),
}));
vi.mock("@/hooks/useLedgerVaultDevice", () => ({
  useLedgerVaultDevice: () => mockLedgerDevice,
}));

afterEach(() => {
  mockBtcWalletState.locked = false;
  mockUnlock.mockClear();
  mockLedgerDevice.isLedgerVault = false;
  mockLedgerDevice.appWait = { status: "ready" };
  mockLedgerDevice.cancelAppWait.mockClear();
  mockLedgerDevice.reconnect.mockClear();
});

const baseProps = {
  error: null,
  isComplete: false,
  isProcessing: false,
  canClose: true,
  canContinueInBackground: false,
  payoutSigningProgress: null,
  peginSigningProgress: null,
  onClose: vi.fn(),
};

describe("DepositProgressView", () => {
  it("uses each lane's vault id for provider verification progress", () => {
    render(
      <DepositProgressView
        {...baseProps}
        currentStep={DepositFlowStep.AWAIT_VP_VERIFICATION}
        vaultCount={2}
        vaultIds={["vault-1", "vault-2"]}
        currentVaultIndex={1}
        perVaultSteps={[
          DepositFlowStep.AWAIT_VP_VERIFICATION,
          DepositFlowStep.AWAIT_VP_VERIFICATION,
        ]}
      />,
    );
    expect(
      screen
        .getAllByTestId("provider-verification-id")
        .map((node) => node.textContent),
    ).toEqual(["vault-1", "vault-2"]);
  });

  describe("grouped sections", () => {
    it("renders only the group holding the current step", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.groups.registerDeposit),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.groups.signWots),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.groups.signPayout),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.groups.activateVault),
      ).not.toBeInTheDocument();
    });

    it("expands only the section containing the current step", () => {
      // SUBMIT_WOTS_KEYS lives in the "Set up claim" group.
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_WOTS_KEYS}
        />,
      );

      // Active group's sub-step is shown.
      expect(
        screen.getByText(COPY.deposit.steps.submitWotsKey),
      ).toBeInTheDocument();

      // A completed group's sub-step stays collapsed.
      expect(
        screen.queryByText(COPY.deposit.steps.generateSecret),
      ).not.toBeInTheDocument();

      // An upcoming group's sub-step stays collapsed.
      expect(
        screen.queryByText(COPY.deposit.steps.signPayouts),
      ).not.toBeInTheDocument();

      // The finished "Register deposit" group is hidden (folds into the pill).
      expect(
        screen.queryByText(COPY.deposit.groups.registerDeposit),
      ).not.toBeInTheDocument();
    });
  });

  describe("pre-sign state (first step)", () => {
    it("expands the first group and hides the overall progress bar", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
        />,
      );

      // First group (steps 1-6) is expanded.
      expect(
        screen.getByText(COPY.deposit.steps.generateSecret),
      ).toBeInTheDocument();
      expect(
        screen.getByText(COPY.deposit.steps.confirmingDeposit),
      ).toBeInTheDocument();

      // Later groups' sub-steps are collapsed.
      expect(
        screen.queryByText(COPY.deposit.steps.submitWotsKey),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.steps.retrieveSecret),
      ).not.toBeInTheDocument();

      expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    });

    it("shows the Sign CTA", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
        />,
      );

      expect(screen.getByRole("button", { name: "Sign" })).toBeInTheDocument();
    });
  });

  describe("pre-entry state (started=false)", () => {
    it("keeps completed work visible when entering un-started mid-flow at the WOTS step", () => {
      // A WOTS re-offer (suppression TTL lapsed) enters here with the whole
      // "Register deposit" group genuinely done — Pre-PegIn broadcast and
      // confirmed. That work must not read as zero progress.
      render(
        <DepositProgressView
          {...baseProps}
          started={false}
          onSign={vi.fn()}
          currentStep={DepositFlowStep.SUBMIT_WOTS_KEYS}
        />,
      );

      // The finished first group folds into the pill, same as mid-flow.
      expect(
        screen.getByText(COPY.deposit.progress.stepsCompleted(1, 4)),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.groups.registerDeposit),
      ).not.toBeInTheDocument();

      // SUBMIT_WOTS_KEYS is visual step 7 → 6 of 15 completed → 40%.
      expect(screen.getByRole("progressbar")).toHaveAttribute(
        "aria-valuenow",
        "40",
      );
    });

    it("expands no group before the user clicks, so no step reads as in progress", () => {
      render(
        <DepositProgressView
          {...baseProps}
          started={false}
          onSign={vi.fn()}
          currentStep={DepositFlowStep.SUBMIT_WOTS_KEYS}
          wotsApprovalHint={COPY.deposit.resume.wotsWalletApprovalHint}
        />,
      );

      // The current group renders as a collapsed header above the CTA: its
      // title gives the CTA context, but no sub-step row exists to spin
      // while the flow is idle awaiting the click.
      expect(
        screen.getByText(COPY.deposit.groups.signWots),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.steps.submitWotsKey),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.resume.wotsWalletApprovalHint),
      ).not.toBeInTheDocument();

      // Nothing announces "In progress" — the current group has no finished
      // sub-step, so it reads not-started until the click, visually and to a
      // screen reader.
      expect(
        screen.queryByLabelText(COPY.deposit.a11y.groupStatus.active),
      ).not.toBeInTheDocument();

      expect(
        screen.getByRole("button", {
          name: COPY.deposit.progress.buttons.signTransaction,
        }),
      ).toBeInTheDocument();
    });

    it("keeps the step-1 entry fully collapsed with no progress affordances", () => {
      // DepositSignContent's entry state: nothing is completed, so the
      // pre-entry render shows the current group's collapsed header alone —
      // no bar, no pill, no expanded sub-steps.
      render(
        <DepositProgressView
          {...baseProps}
          started={false}
          onSign={vi.fn()}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.groups.registerDeposit),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.steps.generateSecret),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
      expect(screen.queryByText(/steps completed/)).not.toBeInTheDocument();

      // The one rendered group reads not-started — its flow position is
      // "current" but its work has not begun.
      expect(
        screen.getAllByLabelText(COPY.deposit.a11y.groupStatus.upcoming),
      ).toHaveLength(1);
    });

    it("renders the fee selector under the Pre-PegIn step inside the Register deposit card", () => {
      // The rate pays for the Pre-PegIn broadcast, so the entry screen opens
      // that group and hangs the selector off that one step — not off the CTA.
      render(
        <DepositProgressView
          {...baseProps}
          started={false}
          onSign={vi.fn()}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
          preSignFeeSelector={<div>fee selector</div>}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.groups.registerDeposit),
      ).toBeInTheDocument();
      expect(
        screen.getByText(COPY.deposit.steps.signAndBroadcastPrePegin),
      ).toBeInTheDocument();
      const selector = screen.getByText("fee selector");
      expect(selector).toBeInTheDocument();

      // The selector renders as a sibling of the Pre-PegIn step row, not
      // nested in its indented detail column.
      const stepRow = screen
        .getByText(COPY.deposit.steps.signAndBroadcastPrePegin)
        .closest("div.flex.gap-3");
      expect(selector.parentElement).toBe(stepRow?.parentElement);

      // Only the Pre-PegIn row opens — the rest of the group stays folded.
      expect(
        screen.queryByText(COPY.deposit.steps.generateSecret),
      ).not.toBeInTheDocument();
    });

    it("renders the fee selector once on a split deposit's shared trunk", () => {
      // One Pre-PegIn transaction, one rate — however many vaults.
      render(
        <DepositProgressView
          {...baseProps}
          started={false}
          onSign={vi.fn()}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
          vaultCount={2}
          preSignFeeSelector={<div>fee selector</div>}
        />,
      );

      expect(screen.getAllByText("fee selector")).toHaveLength(1);
    });

    it("drops the fee selector once signing has started", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.BROADCAST_PRE_PEGIN}
          preSignFeeSelector={<div>fee selector</div>}
        />,
      );

      expect(screen.queryByText("fee selector")).not.toBeInTheDocument();
    });

    it("keeps a sibling vault's live progress expanded on a split re-offer", () => {
      // The gate is about the flow's own un-started action. A sibling lane
      // sitting on a different step is driven by its own polled state — its
      // wait is genuinely running and must not collapse behind this modal's
      // idle entry state.
      render(
        <DepositProgressView
          {...baseProps}
          started={false}
          onSign={vi.fn()}
          currentStep={DepositFlowStep.SUBMIT_WOTS_KEYS}
          vaultCount={2}
          currentVaultIndex={0}
          perVaultSteps={[
            DepositFlowStep.SUBMIT_WOTS_KEYS,
            DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS,
          ]}
        />,
      );

      // The sibling's expanded WOTS group shows its active await row.
      expect(
        screen.getByText(COPY.deposit.steps.awaitPayoutTransactions),
      ).toBeInTheDocument();
    });
  });

  describe("mid-flow progress bar", () => {
    it("renders the overall 'X of N steps completed' pill once a group is done", () => {
      // SUBMIT_WOTS_KEYS lives in the second group, so the first group
      // ("Register deposit") is fully complete -> 1 of 4 groups done.
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_WOTS_KEYS}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.progress.stepsCompleted(1, 4)),
      ).toBeInTheDocument();
    });

    it("hides the overall pill while the first group is still active", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.AWAIT_BTC_CONFIRMATION}
        />,
      );

      expect(screen.queryByText(/steps completed/)).not.toBeInTheDocument();
    });

    it("hides the overall pill before any step is completed", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
        />,
      );

      expect(screen.queryByText(/steps completed/)).not.toBeInTheDocument();
    });

    it("renders the progress bar with the correct fill ratio", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.AWAIT_BTC_CONFIRMATION}
        />,
      );

      // AWAIT_BTC_CONFIRMATION is visual step 6 → 5 of 15 completed → 33%.
      const bar = screen.getByRole("progressbar");
      expect(bar).toHaveAttribute("aria-valuenow", "33");
      expect(bar).toHaveAttribute("aria-valuemax", "100");
    });

    it("uses the laggard per-vault step for split aggregate progress", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.AWAIT_VP_VERIFICATION}
          vaultCount={2}
          currentVaultIndex={1}
          perVaultSteps={[
            DepositFlowStep.SUBMIT_WOTS_KEYS,
            DepositFlowStep.AWAIT_VP_VERIFICATION,
          ]}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.progress.stepsCompleted(1, 4)),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.progress.stepsCompleted(2, 4)),
      ).not.toBeInTheDocument();
      expect(screen.getByRole("progressbar")).toHaveAttribute(
        "aria-valuenow",
        "40",
      );
    });

    it("fills the bar fully on the final awaiting-confirmation step", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.AWAIT_ACTIVATION_CONFIRMATION}
        />,
      );

      expect(screen.getByRole("progressbar")).toHaveAttribute(
        "aria-valuenow",
        "100",
      );
    });
  });

  describe("active-group sub-steps", () => {
    it("shows completed sub-steps of the active group with their labels", () => {
      // Step 6 -> "Register deposit" group active; steps 1-5 already done.
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.AWAIT_BTC_CONFIRMATION}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.steps.generateSecret),
      ).toBeInTheDocument();
      expect(
        screen.getByText(COPY.deposit.steps.confirmingDeposit),
      ).toBeInTheDocument();
      // Steps in other (collapsed) groups remain hidden.
      expect(
        screen.queryByText(COPY.deposit.steps.submitWotsKey),
      ).not.toBeInTheDocument();
    });

    it("renders pending sub-steps as label-only (no descriptions)", () => {
      // Step 9 -> "Sign payout" group active; step 10 (Sign payouts) is pending.
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_AUTH_ANCHOR}
          payoutSigningProgress={{ phase: "claimers", completed: 0, total: 3 }}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.steps.signPayouts),
      ).toBeInTheDocument();
      expect(screen.queryByText("(0 of 3)")).not.toBeInTheDocument();
    });

    it("renders a status detail panel for the verifying-deposit wait step", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.AWAIT_VP_VERIFICATION}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.steps.awaitVpVerification),
      ).toBeInTheDocument();
      expect(screen.getByText("Status:")).toBeInTheDocument();
      expect(
        screen.getByText(COPY.deposit.waitDetails.verifyingDeposit),
      ).toBeInTheDocument();
    });

    it("falls back to the generic wait panel at AWAIT_PAYOUT_TRANSACTIONS when no btcConfirmationDetail (resume flow)", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.waitDetails.awaitingBtcDepthAndVpSetup),
      ).toBeInTheDocument();
    });
  });

  describe("peg-in signing sub-counter", () => {
    it("shows the (x of n) counter on the active peg-in step for a split deposit", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
          peginSigningProgress={{ completed: 0, total: 2 }}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.steps.signPeginBtc),
      ).toBeInTheDocument();
      expect(screen.getByText("(0 of 2)")).toBeInTheDocument();
    });

    it("renders (1 of 2) for an in-flight split deposit", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
          peginSigningProgress={{ completed: 1, total: 2 }}
        />,
      );

      expect(screen.getByText("(1 of 2)")).toBeInTheDocument();
    });

    it("shows (0 of 1) for a single-vault deposit while its signature is pending", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
          peginSigningProgress={{ completed: 0, total: 1 }}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.steps.signPeginBtc),
      ).toBeInTheDocument();
      expect(screen.getByText("(0 of 1)")).toBeInTheDocument();
    });

    it("omits the counter when no peg-in progress is set", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
          peginSigningProgress={null}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.steps.signPeginBtc),
      ).toBeInTheDocument();
      expect(screen.queryByText(/^\(\d+ of \d+\)$/)).not.toBeInTheDocument();
    });
  });

  describe("CTA copy", () => {
    it("flips to the wait-state copy when canContinueInBackground is true", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.AWAIT_BTC_CONFIRMATION}
          canContinueInBackground
        />,
      );

      expect(
        screen.getByRole("button", {
          name: "Close & track on the Vaults page",
        }),
      ).toBeInTheDocument();
    });

    it("shows Done when complete", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.ACTIVATE_VAULT}
          isComplete
        />,
      );

      expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
    });
  });

  describe("error CTA", () => {
    it("labels the button Retry and runs onRetry, not onClose, on a retryable error", () => {
      const onRetry = vi.fn();
      const onClose = vi.fn();
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
          error={{ title: "Signing device locked", body: "boom" }}
          onRetry={onRetry}
          onClose={onClose}
        />,
      );

      const button = screen.getByRole("button", {
        name: COPY.deposit.progress.buttons.retry,
      });
      expect(button).toBeEnabled();
      fireEvent.click(button);
      expect(onRetry).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalled();
    });

    it("labels the button Close and runs onClose when the error has no retry", () => {
      const onClose = vi.fn();
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
          error={{ title: "Transaction failed", body: "boom" }}
          onClose={onClose}
        />,
      );

      const button = screen.getByRole("button", {
        name: COPY.deposit.progress.buttons.close,
      });
      expect(button).toBeEnabled();
      fireEvent.click(button);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("marks the current step failed under an error", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
          error={{ title: "Transaction failed", body: "boom" }}
        />,
      );

      expect(
        screen.getByLabelText(COPY.deposit.a11y.groupStatus.failed),
      ).toBeInTheDocument();
    });

    it("marks the current step unknown, neither failed nor running, under a status-unknown warning", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.ACTIVATE_VAULT}
          error={COPY.deposit.errors.sendOutcomeUnknown}
          errorVariant="warning"
        />,
      );
      const activateStep = getVisualStep(DepositFlowStep.ACTIVATE_VAULT);

      expect(
        screen.getByText(COPY.deposit.errors.sendOutcomeUnknown.title),
      ).toBeInTheDocument();
      // Callout gives the error variant role alert; the warning is a status.
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(
        screen.getByLabelText(COPY.deposit.a11y.stepUnknown(activateStep)),
      ).toBeInTheDocument();
      expect(
        screen.queryByLabelText(COPY.deposit.a11y.stepActive(activateStep)),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByLabelText(COPY.deposit.a11y.groupStatus.failed),
      ).not.toBeInTheDocument();
    });
  });

  describe("error secondary action", () => {
    const secondary = (overrides: { disabled?: boolean } = {}) => ({
      label: "Withdraw",
      explanation: "Withdrawing cancels this deposit.",
      onClick: vi.fn(),
      disabled: overrides.disabled ?? false,
    });

    it("renders only Retry when no secondary action is given", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.ACTIVATE_VAULT}
          error={{ title: "Activation failed", body: "boom" }}
          onRetry={vi.fn()}
        />,
      );

      expect(
        screen.queryByRole("button", { name: "Withdraw" }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", {
          name: COPY.deposit.progress.buttons.retry,
        }),
      ).toBeInTheDocument();
    });

    it("places the secondary action before Retry, with its explanation describing it", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.ACTIVATE_VAULT}
          error={{ title: "Activation failed", body: "boom" }}
          onRetry={vi.fn()}
          errorSecondaryAction={secondary()}
        />,
      );

      const secondaryButton = screen.getByRole("button", { name: "Withdraw" });
      const retry = screen.getByRole("button", {
        name: COPY.deposit.progress.buttons.retry,
      });
      expect(secondaryButton).toHaveTextContent("Withdraw");
      expect(
        secondaryButton.compareDocumentPosition(retry) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(secondaryButton).toHaveAccessibleDescription(
        "Withdrawing cancels this deposit.",
      );
    });

    it("runs only the secondary handler when the secondary action is clicked", () => {
      const onRetry = vi.fn();
      const onClose = vi.fn();
      const action = secondary();
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.ACTIVATE_VAULT}
          error={{ title: "Activation failed", body: "boom" }}
          onRetry={onRetry}
          onClose={onClose}
          errorSecondaryAction={action}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

      expect(action.onClick).toHaveBeenCalledTimes(1);
      expect(onRetry).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });

    it("disables both the secondary action and Retry while either is in flight", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.ACTIVATE_VAULT}
          error={{ title: "Activation failed", body: "boom" }}
          onRetry={vi.fn()}
          errorSecondaryAction={secondary({ disabled: true })}
        />,
      );

      expect(screen.getByRole("button", { name: "Withdraw" })).toBeDisabled();
      expect(
        screen.getByRole("button", {
          name: COPY.deposit.progress.buttons.retry,
        }),
      ).toBeDisabled();
    });

    it("ignores the secondary action without an error", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.ACTIVATE_VAULT}
          onRetry={vi.fn()}
          errorSecondaryAction={secondary()}
        />,
      );

      expect(
        screen.queryByRole("button", { name: "Withdraw" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText("Withdrawing cancels this deposit."),
      ).not.toBeInTheDocument();
    });

    it("ignores the secondary action when the error has no retry", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.ACTIVATE_VAULT}
          error={{ title: "Activation failed", body: "boom" }}
          errorSecondaryAction={secondary()}
        />,
      );

      expect(
        screen.queryByRole("button", { name: "Withdraw" }),
      ).not.toBeInTheDocument();
    });

    it("ignores the secondary action on a device-disconnected error, which offers Reconnect", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.ACTIVATE_VAULT}
          error={COPY.deposit.errors.deviceDisconnected}
          onRetry={vi.fn()}
          errorSecondaryAction={secondary()}
        />,
      );

      expect(
        screen.queryByRole("button", { name: "Withdraw" }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", {
          name: COPY.deposit.ledger.reconnectButton,
        }),
      ).toBeInTheDocument();
    });

    it("ignores the secondary action before the flow has started", () => {
      render(
        <DepositProgressView
          {...baseProps}
          started={false}
          onSign={vi.fn()}
          currentStep={DepositFlowStep.ACTIVATE_VAULT}
          error={{ title: "Activation failed", body: "boom" }}
          onRetry={vi.fn()}
          errorSecondaryAction={secondary()}
        />,
      );

      expect(
        screen.queryByRole("button", { name: "Withdraw" }),
      ).not.toBeInTheDocument();
    });
  });

  describe("complete state", () => {
    it("hides all groups and fills the progress bar on completion", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.ACTIVATE_VAULT}
          isComplete
        />,
      );

      // Completed groups fold into the pill — no group headers or sub-steps remain.
      expect(
        screen.queryByText(COPY.deposit.groups.registerDeposit),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.groups.activateVault),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.steps.revealSecret),
      ).not.toBeInTheDocument();
      expect(screen.getByRole("progressbar")).toHaveAttribute(
        "aria-valuenow",
        "100",
      );
    });

    it("reports complete when currentStep is COMPLETED", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.COMPLETED}
          isComplete
        />,
      );

      // All four groups are done → the pill reports "4 of 4 steps completed".
      expect(
        screen.getByText(COPY.deposit.progress.stepsCompleted(4, 4)),
      ).toBeInTheDocument();
      expect(screen.getByRole("progressbar")).toHaveAttribute(
        "aria-valuenow",
        "100",
      );
    });
  });

  describe("BTC confirmation detail panel", () => {
    const PRE_PEGIN_TXID =
      "1b2c3d4e5f00000000000000000000000000000000000000000000000000000000";

    it("renders the confirmation detail when the active step is AWAIT_PAYOUT_TRANSACTIONS", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS}
          btcConfirmationDetail={{
            prePeginTxid: PRE_PEGIN_TXID,
            requiredDepth: 6,
            depositIds: ["0xvault"],
          }}
        />,
      );

      expect(screen.getByTestId("btc-confirmation-detail")).toBeInTheDocument();
    });

    it("does not render the detail panel at AWAIT_BTC_CONFIRMATION (1-conf gate, no counter)", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.AWAIT_BTC_CONFIRMATION}
          btcConfirmationDetail={{
            prePeginTxid: PRE_PEGIN_TXID,
            requiredDepth: 6,
            depositIds: ["0xvault"],
          }}
        />,
      );

      expect(
        screen.queryByTestId("btc-confirmation-detail"),
      ).not.toBeInTheDocument();
    });

    it("does not render the detail panel for steps other than AWAIT_PAYOUT_TRANSACTIONS", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_WOTS_KEYS}
          btcConfirmationDetail={{
            prePeginTxid: PRE_PEGIN_TXID,
            requiredDepth: 6,
            depositIds: ["0xvault"],
          }}
        />,
      );

      expect(
        screen.queryByTestId("btc-confirmation-detail"),
      ).not.toBeInTheDocument();
    });

    it("does not render the detail panel when btcConfirmationDetail is null", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS}
          btcConfirmationDetail={null}
        />,
      );

      expect(
        screen.queryByTestId("btc-confirmation-detail"),
      ).not.toBeInTheDocument();
    });
  });

  describe("peg-in fee warning", () => {
    it("warns about the high fee while the peg-in signing step is active", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.steps.peginFeeWarning),
      ).toBeInTheDocument();
    });

    it("does not show the fee warning on other steps", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_WOTS_KEYS}
        />,
      );

      expect(
        screen.queryByText(COPY.deposit.steps.peginFeeWarning),
      ).not.toBeInTheDocument();
    });
  });

  describe("terminal success milestone (terminalMessage)", () => {
    it("shows the terminal message and a Done button without completing the flow", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.RETRIEVE_SECRET}
          canClose={false}
          terminalMessage="Ready to activate."
        />,
      );

      expect(screen.getByText("Ready to activate.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
      // Not the final state: the progress bar is not full.
      expect(screen.getByRole("progressbar")).not.toHaveAttribute(
        "aria-valuenow",
        "100",
      );
    });

    it("enables the Done button even when canClose is false", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.RETRIEVE_SECRET}
          canClose={false}
          terminalMessage="Ready to activate."
        />,
      );

      expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
    });

    it("suppresses the terminal banner when there is an error", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.RETRIEVE_SECRET}
          error={{ title: "Transaction failed", body: "boom" }}
          terminalMessage="Ready to activate."
        />,
      );

      expect(screen.queryByText("Ready to activate.")).not.toBeInTheDocument();
    });

    it("prefers the final success banner over the terminal message when complete", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.COMPLETED}
          isComplete
          terminalMessage="Ready to activate."
        />,
      );

      expect(screen.queryByText("Ready to activate.")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
    });
  });

  describe("wallet-locked notice", () => {
    it("surfaces the lock title and description when the BTC wallet is locked", () => {
      mockBtcWalletState.locked = true;
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
        />,
      );

      expect(screen.getByText("Bitcoin wallet is locked")).toBeInTheDocument();
      expect(
        screen.getByText(COPY.wallet.locked.description),
      ).toBeInTheDocument();
    });

    it("announces the lock notice as an alert and marks it with the padlock", () => {
      mockBtcWalletState.locked = true;
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
        />,
      );

      const notice = screen
        .getByText(COPY.wallet.locked.title)
        .closest('[role="alert"]');

      expect(notice).toBeInTheDocument();
      expect(notice?.querySelector("svg path")?.getAttribute("d")).toMatch(
        /^M18 8H17V6/,
      );
    });

    it("does not show the lock notice when the BTC wallet is unlocked", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
        />,
      );

      expect(
        screen.queryByText(COPY.wallet.locked.title),
      ).not.toBeInTheDocument();
    });

    it("suppresses the lock notice on a completed deposit so it never stacks on the success banner", () => {
      mockBtcWalletState.locked = true;
      render(
        <DepositProgressView
          {...baseProps}
          isComplete
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
        />,
      );

      expect(
        screen.queryByText(COPY.wallet.locked.title),
      ).not.toBeInTheDocument();
    });

    it("suppresses the lock notice at a terminal success milestone so it never stacks on the success banner", () => {
      mockBtcWalletState.locked = true;
      render(
        <DepositProgressView
          {...baseProps}
          terminalMessage="Ready to activate."
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
        />,
      );

      expect(
        screen.queryByText(COPY.wallet.locked.title),
      ).not.toBeInTheDocument();
    });

    it("relabels the pre-sign CTA to an unlock action when the wallet is locked", () => {
      mockBtcWalletState.locked = true;
      render(
        <DepositProgressView
          {...baseProps}
          started={false}
          onSign={vi.fn()}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
        />,
      );

      expect(
        screen.getByRole("button", { name: COPY.wallet.locked.unlockButton }),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.progress.buttons.signTransaction),
      ).not.toBeInTheDocument();
    });

    it("runs the unlock action and not the sign flow when the locked pre-sign CTA is clicked", () => {
      mockBtcWalletState.locked = true;
      const onSign = vi.fn();
      render(
        <DepositProgressView
          {...baseProps}
          started={false}
          onSign={onSign}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
        />,
      );

      fireEvent.click(
        screen.getByRole("button", { name: COPY.wallet.locked.unlockButton }),
      );

      expect(mockUnlock).toHaveBeenCalledTimes(1);
      expect(onSign).not.toHaveBeenCalled();
    });

    it("offers an Unlock wallet action on the lock notice once signing has started", () => {
      mockBtcWalletState.locked = true;
      render(
        <DepositProgressView
          {...baseProps}
          isProcessing
          currentStep={DepositFlowStep.SIGN_PAYOUTS}
        />,
      );

      const notice = screen
        .getByText("Bitcoin wallet is locked")
        .closest('[role="alert"]') as HTMLElement;
      expect(
        within(notice).getByRole("button", { name: "Unlock wallet" }),
      ).toBeEnabled();
    });
  });

  describe("WOTS wallet-approval hint", () => {
    it("renders the hint under the active WOTS step when provided", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_WOTS_KEYS}
          wotsApprovalHint={COPY.deposit.resume.wotsWalletApprovalHint}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.resume.wotsWalletApprovalHint),
      ).toBeInTheDocument();
    });

    it("does not render the hint at a non-WOTS step", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PEGIN_BTC}
          wotsApprovalHint={COPY.deposit.resume.wotsWalletApprovalHint}
        />,
      );

      expect(
        screen.queryByText(COPY.deposit.resume.wotsWalletApprovalHint),
      ).not.toBeInTheDocument();
    });

    it("does not render the hint when the WOTS step failed", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_WOTS_KEYS}
          error={{ title: "Transaction failed", body: "boom" }}
          wotsApprovalHint={COPY.deposit.resume.wotsWalletApprovalHint}
        />,
      );

      expect(
        screen.queryByText(COPY.deposit.resume.wotsWalletApprovalHint),
      ).not.toBeInTheDocument();
    });

    it("shows the hint only under the active vault's lane in a split deposit", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_WOTS_KEYS}
          vaultCount={2}
          currentVaultIndex={0}
          perVaultSteps={[
            DepositFlowStep.SUBMIT_WOTS_KEYS,
            DepositFlowStep.SUBMIT_WOTS_KEYS,
          ]}
          wotsApprovalHint={COPY.deposit.resume.wotsWalletApprovalHint}
        />,
      );

      expect(
        screen.getAllByText(COPY.deposit.resume.wotsWalletApprovalHint),
      ).toHaveLength(1);
    });
  });

  describe("error diagnostics", () => {
    it("copies the raw error when the callout's copy action is used", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, { clipboard: { writeText } });

      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
          error={{
            title: "Transaction failed",
            body: "An unknown RPC error occurred. header not found",
            diagnostics: "TransactionExecutionError: ... data: 0x68d177ac",
          }}
        />,
      );

      fireEvent.click(
        screen.getByRole("button", {
          name: COPY.deposit.errors.copyDiagnostics,
        }),
      );

      expect(writeText).toHaveBeenCalledWith(
        "TransactionExecutionError: ... data: 0x68d177ac",
      );
      expect(
        await screen.findByRole("button", {
          name: COPY.deposit.errors.diagnosticsCopied,
        }),
      ).toBeInTheDocument();
    });

    it("says so instead of claiming success when the clipboard refuses", async () => {
      // Denied permission or an insecure context: a false "Copied" would send
      // the reporter off to paste nothing.
      const writeText = vi.fn().mockRejectedValue(new Error("denied"));
      Object.assign(navigator, { clipboard: { writeText } });

      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
          error={{
            title: "Transaction failed",
            body: "An unknown RPC error occurred.",
            diagnostics: "TransactionExecutionError: ...",
          }}
        />,
      );

      fireEvent.click(
        screen.getByRole("button", {
          name: COPY.deposit.errors.copyDiagnostics,
        }),
      );

      expect(
        await screen.findByRole("button", {
          name: COPY.deposit.errors.diagnosticsCopyFailed,
        }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", {
          name: COPY.deposit.errors.diagnosticsCopied,
        }),
      ).not.toBeInTheDocument();
      // "copy manually" is only actionable if the text is actually on screen.
      expect(
        screen.getByText("TransactionExecutionError: ..."),
      ).toBeInTheDocument();
    });

    it("keeps the raw diagnostics out of the callout until a copy fails", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
          error={{
            title: "Transaction failed",
            body: "An unknown RPC error occurred.",
            diagnostics: "TransactionExecutionError: ... data: 0x68d177ac",
          }}
        />,
      );

      expect(screen.queryByText(/0x68d177ac/)).not.toBeInTheDocument();
    });

    it("reports failure when the clipboard API is unavailable", async () => {
      Object.assign(navigator, { clipboard: undefined });

      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
          error={{
            title: "Transaction failed",
            body: "An unknown RPC error occurred.",
            diagnostics: "TransactionExecutionError: ...",
          }}
        />,
      );

      fireEvent.click(
        screen.getByRole("button", {
          name: COPY.deposit.errors.copyDiagnostics,
        }),
      );

      expect(
        await screen.findByRole("button", {
          name: COPY.deposit.errors.diagnosticsCopyFailed,
        }),
      ).toBeInTheDocument();
    });

    it("offers no copy action when the error carries no diagnostics", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
          error={{ title: "Transaction rejected", body: "You declined." }}
        />,
      );

      expect(
        screen.queryByRole("button", {
          name: COPY.deposit.errors.copyDiagnostics,
        }),
      ).not.toBeInTheDocument();
    });
  });
  describe("device signing cancellation", () => {
    it("keeps the processing button disabled with the signing label when cancellation is unavailable", () => {
      // Pin: without canCancelSigning the processing state renders exactly as
      // it always has — no cancel affordance, button disabled.
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_DEPOSITOR_GRAPH}
          isProcessing
          canClose={false}
        />,
      );

      expect(
        screen.getByRole("button", {
          name: COPY.deposit.progress.buttons.sign,
        }),
      ).toBeDisabled();
      expect(
        screen.queryByText(COPY.deposit.progress.buttons.cancelSigning),
      ).not.toBeInTheDocument();
    });

    it("enables a Cancel signing button while processing when cancellation is available", () => {
      const onCancelSigning = vi.fn();
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_DEPOSITOR_GRAPH}
          isProcessing
          canClose={false}
          canCancelSigning
          onCancelSigning={onCancelSigning}
        />,
      );

      const button = screen.getByRole("button", {
        name: COPY.deposit.progress.buttons.cancelSigning,
      });
      expect(button).toBeEnabled();
      // No notice until the user actually requests the cancel.
      expect(
        screen.queryByText(COPY.deposit.progress.cancelRequestedNotice),
      ).not.toBeInTheDocument();

      fireEvent.click(button);
      expect(onCancelSigning).toHaveBeenCalledTimes(1);
    });

    it("disables the button and shows the finish-on-device notice once cancellation is requested", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_DEPOSITOR_GRAPH}
          isProcessing
          canClose={false}
          canCancelSigning
          cancelSigningRequested
          onCancelSigning={vi.fn()}
        />,
      );

      expect(
        screen.getByRole("button", {
          name: COPY.deposit.progress.buttons.cancelSigning,
        }),
      ).toBeDisabled();
      expect(
        screen.getByText(COPY.deposit.progress.cancelRequestedNotice),
      ).toBeInTheDocument();
    });

    it("offers no cancel affordance outside the processing state", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_DEPOSITOR_GRAPH}
          canCancelSigning
          onCancelSigning={vi.fn()}
        />,
      );

      expect(
        screen.getByRole("button", {
          name: COPY.deposit.progress.buttons.sign,
        }),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.progress.buttons.cancelSigning),
      ).not.toBeInTheDocument();
    });
  });

  describe("Ethereum confirmation panel", () => {
    it("renders the live counter under the ETH registration step while the gate holds", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_PEGIN}
          ethConfirmationDetail={{ confirmations: 3, required: 8 }}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.ethConfirmation.rationale),
      ).toBeInTheDocument();
      expect(screen.getAllByText("3 of 8").length).toBeGreaterThan(0);
    });

    it("renders nothing extra on the ETH step before the gate starts counting", () => {
      // Step 4 also covers the wallet popup and the receipt wait.
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_PEGIN}
        />,
      );

      expect(
        screen.queryByText(COPY.deposit.ethConfirmation.rationale),
      ).not.toBeInTheDocument();
    });

    it("does not render the panel on unrelated steps", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_POP}
          ethConfirmationDetail={{ confirmations: 3, required: 8 }}
        />,
      );

      expect(
        screen.queryByText(COPY.deposit.ethConfirmation.rationale),
      ).not.toBeInTheDocument();
    });
  });

  describe("Ledger device", () => {
    it("asks for the Ethereum app on the registration step for a Ledger wallet", () => {
      mockLedgerDevice.isLedgerVault = true;
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_PEGIN}
          isProcessing
        />,
      );

      expect(
        screen.getByText(COPY.deposit.ledger.ethAppHint),
      ).toBeInTheDocument();
    });

    it("replaces the Ethereum app hint with the confirmation wait once the registration is broadcast", () => {
      mockLedgerDevice.isLedgerVault = true;
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_PEGIN}
          registrationWait="pending"
          isProcessing
        />,
      );

      expect(
        screen.getByText(COPY.deposit.steps.registrationPending),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.ledger.ethAppHint),
      ).not.toBeInTheDocument();
    });

    it("says a slow registration continues on its own", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_PEGIN}
          registrationWait="slow"
          isProcessing
        />,
      );

      expect(
        screen.getByText(COPY.deposit.steps.registrationSlow),
      ).toBeInTheDocument();
    });

    it("shows the registration wait in place of the Ethereum app hint on a split deposit", () => {
      mockLedgerDevice.isLedgerVault = true;
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_PEGIN}
          vaultCount={2}
          registrationWait="pending"
          isProcessing
        />,
      );

      expect(
        screen.getByText(COPY.deposit.steps.registrationPending),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.ledger.ethAppHint),
      ).not.toBeInTheDocument();
    });

    it("shows no Ledger hint on the registration step for another wallet", () => {
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_PEGIN}
          isProcessing
        />,
      );

      expect(
        screen.queryByText(COPY.deposit.ledger.ethAppHint),
      ).not.toBeInTheDocument();
    });

    it("tells a Ledger user to switch back under the Ethereum confirmation counter", () => {
      mockLedgerDevice.isLedgerVault = true;
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SUBMIT_PEGIN}
          ethConfirmationDetail={{ confirmations: 1, required: 8 }}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.ethConfirmation.rationale),
      ).toBeInTheDocument();
      expect(
        screen.getByText(COPY.deposit.ledger.switchBackHint),
      ).toBeInTheDocument();
    });

    it("says it is safe to leave during the vault provider wait on a Ledger", () => {
      mockLedgerDevice.isLedgerVault = true;
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.AWAIT_VP_VERIFICATION}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.ledger.longWait),
      ).toBeInTheDocument();
    });

    it("names the Ledger ceremony on the session step", () => {
      mockLedgerDevice.isLedgerVault = true;
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_AUTH_ANCHOR}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.ledger.authenticateSession),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(COPY.deposit.steps.authenticateSession),
      ).not.toBeInTheDocument();
    });

    it("states the approval budget up front for a Ledger wallet only", () => {
      mockLedgerDevice.isLedgerVault = true;
      const { unmount } = render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
        />,
      );
      expect(
        screen.getByText(COPY.deposit.ledger.approvalBudget),
      ).toBeInTheDocument();
      unmount();

      mockLedgerDevice.isLedgerVault = false;
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
        />,
      );
      expect(
        screen.queryByText(COPY.deposit.ledger.approvalBudget),
      ).not.toBeInTheDocument();
    });

    it("shows the app wait with the re-approval notice on the Pre-PegIn step, and cancels it", () => {
      mockLedgerDevice.isLedgerVault = true;
      mockLedgerDevice.appWait = {
        status: "awaiting-app",
        expectedAppName: "Babylon Vault Testnet",
      };
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.BROADCAST_PRE_PEGIN}
          isProcessing
          canClose={false}
        />,
      );

      expect(
        screen.getByText(
          COPY.deposit.ledger.waitingForApp.title("Babylon Vault Testnet"),
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText(COPY.deposit.ledger.reapproveNotice),
      ).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole("button", {
          name: COPY.deposit.ledger.waitingForApp.cancel,
        }),
      );
      expect(mockLedgerDevice.cancelAppWait).toHaveBeenCalledTimes(1);
    });

    it("reconnects the device before retrying a lost-session error", async () => {
      mockLedgerDevice.isLedgerVault = true;
      const onRetry = vi.fn();
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.BROADCAST_PRE_PEGIN}
          error={COPY.deposit.errors.deviceDisconnected}
          onRetry={onRetry}
        />,
      );

      fireEvent.click(
        screen.getByRole("button", {
          name: COPY.deposit.ledger.reconnectButton,
        }),
      );

      await waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1));
      expect(mockLedgerDevice.reconnect).toHaveBeenCalledTimes(1);
    });

    it("does not retry when the reconnect fails", async () => {
      mockLedgerDevice.isLedgerVault = true;
      mockLedgerDevice.reconnect.mockRejectedValueOnce(
        new Error("No selected device"),
      );
      const onRetry = vi.fn();
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.BROADCAST_PRE_PEGIN}
          error={COPY.deposit.errors.deviceDisconnected}
          onRetry={onRetry}
        />,
      );

      fireEvent.click(
        screen.getByRole("button", {
          name: COPY.deposit.ledger.reconnectButton,
        }),
      );

      await waitFor(() =>
        expect(mockLedgerDevice.reconnect).toHaveBeenCalledTimes(1),
      );
      expect(onRetry).not.toHaveBeenCalled();
      expect(
        screen.getByText(COPY.deposit.errors.deviceDisconnected.title),
      ).toBeInTheDocument();
      expect(
        screen.getByText(COPY.deposit.ledger.reconnectFailed),
      ).toBeInTheDocument();
    });

    it("keeps the reconnect-failed notice when the view receives an equal, rebuilt error object", async () => {
      // The payout view rebuilds its error object on every render.
      mockLedgerDevice.isLedgerVault = true;
      mockLedgerDevice.reconnect.mockRejectedValueOnce(
        new Error("No selected device"),
      );
      const payoutError = () => ({
        title: COPY.deposit.payoutSignatureErrors.deviceDisconnected.title,
        body: COPY.deposit.payoutSignatureErrors.deviceDisconnected.message,
      });
      const { rerender } = render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PAYOUTS}
          error={payoutError()}
          onRetry={vi.fn()}
        />,
      );
      fireEvent.click(
        screen.getByRole("button", {
          name: COPY.deposit.ledger.reconnectButton,
        }),
      );
      await screen.findByText(COPY.deposit.ledger.reconnectFailed);

      rerender(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_PAYOUTS}
          error={payoutError()}
          onRetry={vi.fn()}
        />,
      );

      expect(
        screen.getByText(COPY.deposit.ledger.reconnectFailed),
      ).toBeInTheDocument();
    });

    it("tells the owning flow when the depositor cancels the app wait", () => {
      mockLedgerDevice.isLedgerVault = true;
      mockLedgerDevice.appWait = {
        status: "awaiting-app",
        expectedAppName: "Babylon Vault Testnet",
      };
      const onAppWaitCanceled = vi.fn();
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.SIGN_AUTH_ANCHOR}
          isProcessing
          canClose={false}
          onAppWaitCanceled={onAppWaitCanceled}
        />,
      );

      fireEvent.click(
        screen.getByRole("button", {
          name: COPY.deposit.ledger.waitingForApp.cancel,
        }),
      );

      expect(onAppWaitCanceled).toHaveBeenCalledTimes(1);
      expect(mockLedgerDevice.cancelAppWait).toHaveBeenCalledTimes(1);
    });

    it("warns a Ledger user on the Pre-PegIn step that the deposit may need approving again", () => {
      mockLedgerDevice.isLedgerVault = true;
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.BROADCAST_PRE_PEGIN}
          isProcessing
        />,
      );

      expect(
        screen.getByText(COPY.deposit.ledger.reapproveNotice),
      ).toBeInTheDocument();
    });

    it("offers the reconnect with no retry, then closes so the depositor starts again", async () => {
      // Before the registration there is nothing to resume.
      mockLedgerDevice.isLedgerVault = true;
      const onClose = vi.fn();
      render(
        <DepositProgressView
          {...baseProps}
          onClose={onClose}
          currentStep={DepositFlowStep.DERIVE_VAULT_SECRET}
          error={COPY.deposit.errors.deviceDisconnected}
        />,
      );

      fireEvent.click(
        screen.getByRole("button", {
          name: COPY.deposit.ledger.reconnectButton,
        }),
      );

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(mockLedgerDevice.reconnect).toHaveBeenCalledTimes(1);
    });

    it("labels the activation signature and names the action in its hint", () => {
      const onContinue = vi.fn();
      render(
        <DepositProgressView
          {...baseProps}
          currentStep={DepositFlowStep.ACTIVATE_VAULT}
          canClose={false}
          continuePrompt={{
            hint: COPY.deposit.ledger.activationPause.hint,
            ctaLabel: COPY.deposit.ledger.activationPause.continue,
            onContinue,
          }}
        />,
      );

      expect(
        screen.getByText(
          "Secret retrieved. If your Ethereum account is on this Ledger, open the Ethereum app on it now, then select Continue.",
        ),
      ).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole("button", {
          name: "Continue",
        }),
      );
      expect(onContinue).toHaveBeenCalledTimes(1);
    });
  });
});
