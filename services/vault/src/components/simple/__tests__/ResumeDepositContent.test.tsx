/**
 * Tests for ResumeDepositContent — focused on the trust boundary around
 * `activity.unsignedPrePeginTx`. Both ResumeWotsContent and ResumeActivationContent
 * must verify the indexer-supplied tx hex against the on-chain prePeginTxHash
 * BEFORE invoking the wallet's deriveContextHash; otherwise a compromised
 * indexer can ask the wallet to derive over attacker-chosen funding outpoints.
 */

import { useChainConnector } from "@babylonlabs-io/wallet-connector/btc-eth";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { cloneElement, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getVaultRegistryReader } from "@/clients/eth-contract/sdk-readers";
import type { WithdrawStuckProof } from "@/components/deposit/EmergencyWithdrawModal/stuckProof";
import { usePayoutSigningState } from "@/components/deposit/PayoutSignModal/usePayoutSigningState";
import {
  getOptimisticDepositState,
  markPayoutSignCanceled,
  markWotsSubmitted,
  resetOptimisticDepositState,
} from "@/context/deposit/optimisticDepositState";
import { COPY } from "@/copy";
import { useActivationState } from "@/hooks/deposit/useActivationState";
import { useBroadcastState } from "@/hooks/deposit/useBroadcastState";
import { useBtcPublicKey } from "@/hooks/useBtcPublicKey";
import { shortId } from "@/infrastructure/telemetryEvents";
import { ContractStatus, PeginAction } from "@/models/peginStateMachine";
import type { VaultActivity } from "@/types/activity";
import type { ActivationFailureKind } from "@/utils/errors";

import { PostDepositContinuationView } from "../PostDepositContinuationView";
import {
  ResumeActivationContent,
  ResumeBroadcastContent,
  ResumeSignContent,
  ResumeWotsContent,
} from "../ResumeDepositContent";

const mockCalculateBtcTxHash = vi.hoisted(() =>
  vi.fn(() => "0xmatching_pre_pegin_hash"),
);
const mockDeriveVaultRoot = vi.hoisted(() => vi.fn());
const mockParseFundingOutpointsFromTx = vi.hoisted(() => vi.fn(() => []));
const mockHandleActivation = vi.hoisted(() => vi.fn());
const mockSubmitWotsPublicKey = vi.hoisted(() => vi.fn());
const mockUseDepositPollingResult = vi.hoisted(() => vi.fn(() => undefined));
const mockGetPeginDisplayStep = vi.hoisted(() =>
  vi.fn<(state: unknown) => number | null>(() => null),
);
const mockLoggerError = vi.hoisted(() => vi.fn());

vi.mock("@babylonlabs-io/ts-sdk/tbv/core", () => ({
  computeWotsBlockPublicKeysHash: vi.fn(() => "0xwotshash"),
  deriveVaultRoot: mockDeriveVaultRoot,
  deriveWotsBlocksFromSeed: vi.fn(() => Promise.resolve([])),
  expandAuthAnchor: vi.fn(() => new Uint8Array(32)),
  expandHashlockSecret: vi.fn(() => new Uint8Array(32)),
  expandWotsSeed: vi.fn(() => new Uint8Array(32)),
  hexToUint8Array: vi.fn(() => new Uint8Array(32)),
  isDepositNotAllowedError: vi.fn(() => false),
  isDepositTermsRejectedError: vi.fn(() => false),
  isWotsMismatchError: vi.fn(() => false),
  isRegisteredVaultVersionMismatchError: vi.fn(() => false),
  isApplicationEntryPointMismatchError: vi.fn(() => false),
  isParticipantKeyDriftError: vi.fn(() => false),
  isUnsupportedPayoutScriptError: vi.fn(() => false),
  isPeginFingerprintChangedError: vi.fn(() => false),
  isPeginFingerprintInputError: vi.fn(() => false),
  isPeginRegistrationMissingError: vi.fn(() => false),
  isPeginRegistrationNotFinalError: vi.fn(() => false),
  parseFundingOutpointsFromTx: mockParseFundingOutpointsFromTx,
  processPublicKeyToXOnly: vi.fn((key: string) => key),
  stripHexPrefix: vi.fn((hex: string) => hex.replace(/^0x/, "")),
  uint8ArrayToHex: vi.fn(() => "00".repeat(32)),
  // Read at module load by the failure classifier, which this suite never calls.
  VAULT_ERROR_ABI: [],
}));

vi.mock("@babylonlabs-io/ts-sdk/tbv/core/clients", () => ({
  primeVpTokenRegistry: vi.fn(),
  // mapDepositError narrows on `instanceof JsonRpcError`; provide a real class
  // so the check is callable (these tests never throw a JsonRpcError).
  JsonRpcError: class JsonRpcError extends Error {},
}));

vi.mock("@babylonlabs-io/ts-sdk/tbv/core/utils", () => ({
  calculateBtcTxHash: mockCalculateBtcTxHash,
  UtxoNotAvailableError: class UtxoNotAvailableError extends Error {},
}));

const btcActionWallet = vi.hoisted(() => ({
  connected: true,
  confirmed: true,
  open: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(useActivationState).mockReset();
  btcActionWallet.connected = true;
  btcActionWallet.confirmed = true;
  btcActionWallet.open.mockClear();
});

vi.mock("@babylonlabs-io/wallet-connector/btc-eth", () => {
  const connector = {
    connectedWallet: {
      account: { address: "tb1test" },
      provider: {
        id: "btc-wallet",
        connectWallet: vi.fn().mockResolvedValue(undefined),
        getAddress: vi.fn().mockResolvedValue("tb1test"),
        getPublicKeyHex: vi.fn().mockResolvedValue("0xbtcpub"),
      },
    },
  };
  return {
    useWidgetState: () => ({ visible: false }),
    useBTCWallet: () => ({ connected: btcActionWallet.connected }),
    useWalletConnect: () => ({
      connected: btcActionWallet.confirmed,
      open: btcActionWallet.open,
    }),
    useChainConnector: vi.fn(() => connector),
  };
});

vi.mock("@/context/wallet", () => ({
  useBTCWallet: () => ({ connected: btcActionWallet.connected }),
}));

vi.mock("@/clients/eth-contract/sdk-readers", () => ({
  getVaultRegistryReader: vi.fn(),
}));

// Mirror the real derivation of `isProcessing`/`isComplete` from the
// (processing, isWaiting, error) inputs so the tests genuinely exercise how
// each Resume* view wires its state into DepositProgressView (a flat stub that
// always returns isProcessing:false would mask the spinner-vs-terminal split).
vi.mock("@/components/deposit/DepositSignModal/depositStepHelpers", () => ({
  computeDepositDerivedState: vi.fn(
    (
      currentStep: number,
      processing: boolean,
      isWaiting: boolean,
      error: string | null,
    ) => {
      const isComplete = currentStep === 16; // DepositFlowStep.COMPLETED
      return {
        isComplete,
        isProcessing: (processing || isWaiting) && !error && !isComplete,
        canClose: true,
        canContinueInBackground: isWaiting && !error,
      };
    },
  ),
}));

// Use the real numeric DepositFlowStep enum so ordered comparisons in
// production (`polledStep > SUBMIT_WOTS_KEYS`) behave as they do at runtime;
// a string-valued stub would make `9 > 8` compare as `"A" > "S"` and break
// the pastWots discriminator under test.
vi.mock("@/hooks/deposit/depositFlowSteps", async () => {
  const actual = await vi.importActual<
    typeof import("@/hooks/deposit/depositFlowSteps/types")
  >("@/hooks/deposit/depositFlowSteps/types");
  return {
    DepositFlowStep: actual.DepositFlowStep,
    payoutSigningStep: (phase: "auth" | "claimers" | "graph") =>
      phase === "auth"
        ? actual.DepositFlowStep.SIGN_AUTH_ANCHOR
        : phase === "graph"
          ? actual.DepositFlowStep.SIGN_DEPOSITOR_GRAPH
          : actual.DepositFlowStep.SIGN_PAYOUTS,
  };
});

vi.mock("@/components/deposit/PayoutSignModal/usePayoutSigningState", () => ({
  usePayoutSigningState: vi.fn(() => ({
    signing: false,
    progress: { phase: "claimers", completed: 0, total: 0 },
    error: null,
    errorTerminal: false,
    isComplete: false,
    providerLookupReady: true,
    handleSign: vi.fn(),
    canCancel: false,
    cancelRequested: false,
    handleCancel: vi.fn(),
  })),
}));

vi.mock("@/hooks/deposit/depositFlowSteps/wotsSubmission", () => ({
  submitWotsPublicKey: mockSubmitWotsPublicKey,
}));

vi.mock("@/hooks/deposit/useActivationState", () => ({
  useActivationState: vi.fn(() => ({
    activating: false,
    outcome: null,
    returnedReason: null,
    error: null,
    errorTerminal: false,
    errorOutcomeUnknown: false,
    errorKind: null,
    handleActivation: mockHandleActivation,
  })),
}));

vi.mock("@/hooks/deposit/useBroadcastState", () => ({
  useBroadcastState: vi.fn(() => ({
    broadcasting: false,
    error: null,
    handleBroadcast: vi.fn(),
  })),
}));

vi.mock("@/hooks/deposit/useReleaseVpTokenOnUnmount", () => ({
  useReleaseVpTokenOnUnmount: vi.fn(() => vi.fn()),
}));

vi.mock("@/infrastructure", () => ({
  logger: { warn: vi.fn(), error: mockLoggerError, info: vi.fn() },
}));

vi.mock("@/utils/rpc", () => ({
  getVpProxyUrl: vi.fn(() => "https://vp.example"),
}));

vi.mock("@/context/deposit/PeginPollingContext", () => ({
  useDepositPollingResult: mockUseDepositPollingResult,
  usePeginPolling: () => ({
    getPollingResult: mockUseDepositPollingResult,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/context/ProtocolParamsContext", () => ({
  useProtocolParamsContext: () => ({
    config: { offchainParams: { minPrepeginDepth: 6 } },
    getOffchainParamsByVersion: () => undefined,
  }),
}));

vi.mock("@/models/peginStateMachine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/models/peginStateMachine")>()),
  getPeginDisplayStep: mockGetPeginDisplayStep,
}));
vi.mock("../ActivationGate", () => ({
  ActivationGate: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("../DepositProgressView", () => ({
  DepositProgressView: ({
    currentStep,
    vaultIds,
    error,
    errorVariant,
    isComplete,
    isProcessing,
    terminalMessage,
    canContinueInBackground,
    onRetry,
    wotsApprovalHint,
    started,
    onSign,
    canCancelSigning,
    cancelSigningRequested,
    onCancelSigning,
    continuePrompt,
    errorSecondaryAction,
  }: {
    currentStep?: string;
    vaultIds?: string[];
    error?: { title: string; body: string } | null;
    errorVariant?: "error" | "warning";
    isComplete?: boolean;
    isProcessing?: boolean;
    terminalMessage?: string | null;
    canContinueInBackground?: boolean;
    onRetry?: () => void;
    wotsApprovalHint?: string | null;
    started?: boolean;
    onSign?: () => void;
    canCancelSigning?: boolean;
    cancelSigningRequested?: boolean;
    onCancelSigning?: () => void;
    continuePrompt?: { hint: string; onContinue: () => void } | null;
    errorSecondaryAction?: {
      label: string;
      explanation: string;
      onClick: () => void;
      disabled: boolean;
    };
  }) => (
    <div data-testid="progress-view">
      {/* Mirrors the real prop default so views that never pass it read as
          started, the same as they render today. */}
      <span data-testid="started">{String(started !== false)}</span>
      <button type="button" data-testid="sign" onClick={onSign}>
        sign
      </button>
      <button type="button" data-testid="retry" onClick={onRetry}>
        retry
      </button>
      <span data-testid="wots-hint">{wotsApprovalHint ?? ""}</span>
      <span data-testid="step">{String(currentStep)}</span>
      <span data-testid="vault-ids">{vaultIds?.join(",")}</span>
      <span data-testid="error">{error?.body ?? ""}</span>
      <span data-testid="error-title">{error?.title ?? ""}</span>
      {/* Mirrors the real prop default. */}
      <span data-testid="error-variant">{errorVariant ?? "error"}</span>
      <span data-testid="has-retry">{String(!!onRetry)}</span>
      <span data-testid="complete">{String(!!isComplete)}</span>
      <span data-testid="processing">{String(!!isProcessing)}</span>
      <span data-testid="terminal">{terminalMessage ?? ""}</span>
      <span data-testid="background">{String(!!canContinueInBackground)}</span>
      <span data-testid="can-cancel">{String(!!canCancelSigning)}</span>
      <span data-testid="cancel-requested">
        {String(!!cancelSigningRequested)}
      </span>
      <button
        type="button"
        data-testid="cancel-signing"
        onClick={onCancelSigning}
      >
        cancel
      </button>
      <span data-testid="continue-hint">{continuePrompt?.hint ?? ""}</span>
      <button
        type="button"
        data-testid="continue"
        onClick={continuePrompt?.onContinue}
      >
        continue
      </button>
      {errorSecondaryAction && (
        <button
          type="button"
          data-testid="secondary-action"
          disabled={errorSecondaryAction.disabled}
          onClick={errorSecondaryAction.onClick}
        >
          {errorSecondaryAction.label}
        </button>
      )}
    </div>
  ),
}));

vi.mock("../VaultActivatedView", () => ({
  VaultActivatedView: () => <div data-testid="vault-activated-view" />,
}));

vi.mock("../VaultReturnedView", () => ({
  VaultReturnedView: ({ outcome }: { outcome: string }) => (
    <div data-testid="vault-returned-view" data-outcome={outcome} />
  ),
}));

const mockGetVaultRegistryReader = vi.mocked(getVaultRegistryReader);

const ON_CHAIN_HASH = "0xmatching_pre_pegin_hash";
const ATTACKER_HASH = "0xattacker_chosen_hash";

const baseActivity: VaultActivity = {
  id: "0xvaultId" as never,
  collateral: { amount: "0.01", symbol: "BTC" },
  providers: [{ id: "0xprovider" }],
  displayLabel: "AwaitingDeposit" as never,
  peginTxHash: "0xpegintx" as never,
  unsignedPrePeginTx: "0xindexertx",
  depositorWotsPkHash: "0xwotshash",
};

function readerWith(prePeginTxHash: string) {
  return {
    getVaultData: vi.fn().mockResolvedValue({
      basic: { depositorBtcPubKey: "0xdepositorpub" },
      protocol: {
        htlcVout: 0,
        depositorWotsPkHash: "0xwotshash",
        prePeginTxHash,
      },
    }),
    getVaultProviderGenesisBtcPubKey: vi.fn().mockResolvedValue(null),
    getVaultKeyEpochs: vi.fn().mockResolvedValue({
      vpKeyEpoch: 0n,
      appKeeperKeyEpoch: 0n,
      ucKeyEpoch: 0n,
    }),
    getVaultProviderOperationBtcKeyAtEpoch: vi
      .fn()
      .mockResolvedValue("ab".repeat(32)),
    getVaultBasicInfo: vi.fn(),
    getVaultProtocolInfo: vi.fn(),
  } as unknown as ReturnType<typeof getVaultRegistryReader>;
}

// The optimistic store is module-scoped, so it outlives every render here. A
// leaked WOTS marker is not inert: `ResumeWotsContent` reads it at mount to
// decide whether it may auto-submit, so one block's marker would silently
// turn off the auto-submit every later block depends on. Reset for the whole
// file rather than per-describe.
beforeEach(() => {
  resetOptimisticDepositState();
});

describe("ResumeWotsContent — Pre-PegIn tx hash trust boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCalculateBtcTxHash.mockReturnValue(ON_CHAIN_HASH);
  });

  it("aborts before deriveVaultRoot when indexer tx hash does not match on-chain", async () => {
    mockCalculateBtcTxHash.mockReturnValue(ATTACKER_HASH);
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));

    const { getByTestId } = render(
      <ResumeWotsContent
        activity={baseActivity}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(getByTestId("progress-view").textContent).toContain(
        "doesn't match the hash recorded on-chain",
      );
    });

    expect(mockDeriveVaultRoot).not.toHaveBeenCalled();
    expect(mockParseFundingOutpointsFromTx).not.toHaveBeenCalled();
    expect(mockSubmitWotsPublicKey).not.toHaveBeenCalled();
  });

  it("captures a WOTS submission failure to Sentry with the activation.wots stage and scrubbed vaultId", async () => {
    mockCalculateBtcTxHash.mockReturnValue(ATTACKER_HASH);
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));

    render(
      <ResumeWotsContent
        activity={baseActivity}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockLoggerError).toHaveBeenCalledTimes(1);
    });
    const [err, ctx] = mockLoggerError.mock.calls[0];
    expect(err).toBeInstanceOf(Error);
    expect(ctx.tags.funnelStage).toBe("activation.wots");
    expect(ctx.tags.vaultId).toBe(shortId(baseActivity.id));
  });

  it("proceeds to deriveVaultRoot when the indexer tx hash matches on-chain", async () => {
    mockCalculateBtcTxHash.mockReturnValue(ON_CHAIN_HASH);
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));
    mockDeriveVaultRoot.mockResolvedValue(new Uint8Array(32));

    render(
      <ResumeWotsContent
        activity={baseActivity}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockDeriveVaultRoot).toHaveBeenCalledTimes(1);
    });
    expect(mockParseFundingOutpointsFromTx).toHaveBeenCalledWith("0xindexertx");
  });

  it("passes the wallet-approval hint to the progress view", async () => {
    mockCalculateBtcTxHash.mockReturnValue(ON_CHAIN_HASH);
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));
    mockDeriveVaultRoot.mockResolvedValue(new Uint8Array(32));

    const { getByTestId } = render(
      <ResumeWotsContent
        activity={baseActivity}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    expect(getByTestId("wots-hint").textContent).toBe(
      COPY.deposit.resume.wotsWalletApprovalHint,
    );

    await waitFor(() => {
      expect(mockDeriveVaultRoot).toHaveBeenCalledTimes(1);
    });
  });
});

describe("ResumeWotsContent — submission marker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSubmitWotsPublicKey.mockReset();
    mockCalculateBtcTxHash.mockReturnValue(ON_CHAIN_HASH);
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));
    mockDeriveVaultRoot.mockResolvedValue(new Uint8Array(32));
  });

  it("records the WOTS submission so the dashboard row stops offering the button", async () => {
    render(
      <ResumeWotsContent
        activity={baseActivity}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(
        getOptimisticDepositState().wotsSubmittedAt.has(baseActivity.id),
      ).toBe(true);
    });
  });

  it("does not record a submission that failed", async () => {
    mockSubmitWotsPublicKey.mockRejectedValue(new Error("VP rejected the key"));

    const { getByTestId } = render(
      <ResumeWotsContent
        activity={baseActivity}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(getByTestId("error").textContent).toContain("VP rejected the key");
    });
    expect(
      getOptimisticDepositState().wotsSubmittedAt.has(baseActivity.id),
    ).toBe(false);
  });

  it("submits automatically on a first visit", async () => {
    render(
      <ResumeWotsContent
        activity={baseActivity}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockSubmitWotsPublicKey).toHaveBeenCalledTimes(1);
    });
  });

  it("maps a coded wallet rejection to the signing-rejected callout", async () => {
    // The error state stores the caught value un-flattened, so the wallet
    // code (not just the message) reaches mapDepositError at the render seam.
    mockSubmitWotsPublicKey.mockRejectedValue(
      Object.assign(new Error("nope"), { code: "CONNECTION_REJECTED" }),
    );

    const { getByTestId } = render(
      <ResumeWotsContent
        activity={baseActivity}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(getByTestId("error-title").textContent).toBe(
        COPY.deposit.errors.signingRejected.title,
      );
    });
    expect(getByTestId("error").textContent).toBe(
      COPY.deposit.errors.signingRejected.body,
    );
  });

  it("shows the original-account guidance when WOTS secret recovery fails", async () => {
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));
    mockDeriveVaultRoot.mockRejectedValueOnce({
      code: "WALLET_ACCOUNT_NOT_SUPPORTED",
    });
    const { getByTestId } = render(
      <ResumeWotsContent
        activity={baseActivity}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(getByTestId("error").textContent).toBe(
        COPY.deposit.payoutSignatureErrors.walletAccountNotSupported.message,
      );
    });
    expect(mockSubmitWotsPublicKey).not.toHaveBeenCalled();
  });

  it("waits for a click instead of auto-submitting when the suppression lapsed", async () => {
    // The TTL expiring re-offers SUBMIT_WOTS_KEY, which remounts this
    // component. Auto-firing there would open a wallet prompt at a modal the
    // user left sitting open, with no gesture behind it.
    //
    // Record the marker 21 minutes in the past (fake timers only for the
    // write, real timers restored for the async render below) so the fixture
    // is the production scenario the title names: a marker that is present
    // but past the 20-minute TTL — not merely present.
    const lapsedStamp = Date.now() - 21 * 60 * 1000;
    vi.useFakeTimers();
    vi.setSystemTime(lapsedStamp);
    markWotsSubmitted(baseActivity.id);
    vi.useRealTimers();

    const { getByTestId } = render(
      <ResumeWotsContent
        activity={baseActivity}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    // `getVaultRegistryReader` is the first thing handleSubmit touches and it
    // runs synchronously, so it is a reliable "the submit path started" probe.
    // Asserting on `submitWotsPublicKey` here would not be: it sits behind
    // several awaits and reads as un-called whether or not the guard holds.
    expect(mockGetVaultRegistryReader).not.toHaveBeenCalled();
    expect(getByTestId("started").textContent).toBe("false");

    fireEvent.click(getByTestId("sign"));

    await waitFor(() => {
      expect(mockSubmitWotsPublicKey).toHaveBeenCalledTimes(1);
    });
    expect(getByTestId("started").textContent).toBe("true");
  });
});

describe("ResumeWotsContent — polled-status terminal", () => {
  // Real numeric enum values (mirrors DepositFlowStep): SUBMIT_WOTS_KEYS=7,
  // AWAIT_PAYOUT_TRANSACTIONS=8.
  const SUBMIT_WOTS_KEYS = 7;
  const AWAIT_PAYOUT_TRANSACTIONS = 8;

  beforeEach(() => {
    vi.clearAllMocks();
    mockCalculateBtcTxHash.mockReturnValue(ON_CHAIN_HASH);
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));
    mockDeriveVaultRoot.mockResolvedValue(new Uint8Array(32));
    mockSubmitWotsPublicKey.mockResolvedValue(undefined);
    mockUseDepositPollingResult.mockReturnValue(undefined);
    mockGetPeginDisplayStep.mockReturnValue(null);
  });

  function renderWots() {
    return render(
      <ResumeWotsContent
        activity={baseActivity}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );
  }

  it("advances to a closeable background wait once the VP is past WOTS", async () => {
    // VP has accepted the WOTS key and advanced; the modal moves off the WOTS
    // step to the next step as a "You can close and come back later" background wait —
    // no separate success banner.
    mockUseDepositPollingResult.mockReturnValue({
      peginState: { contractStatus: 0 },
    } as never);
    mockGetPeginDisplayStep.mockReturnValue(AWAIT_PAYOUT_TRANSACTIONS);

    const { getByTestId } = renderWots();

    await waitFor(() =>
      expect(getByTestId("step").textContent).toBe(
        String(AWAIT_PAYOUT_TRANSACTIONS),
      ),
    );
    // No success banner — the closeable background wait carries the state.
    expect(getByTestId("terminal").textContent).toBe("");
    expect(getByTestId("background").textContent).toBe("true");
    expect(getByTestId("error").textContent).toBe("");
  });

  it("advances to the closeable background wait after the local submit resolves, before the VP confirms", async () => {
    mockUseDepositPollingResult.mockReturnValue({
      peginState: { contractStatus: 0 },
    } as never);
    mockGetPeginDisplayStep.mockReturnValue(SUBMIT_WOTS_KEYS);

    const { getByTestId } = renderWots();

    // The submit auto-fires; once it resolves the modal advances to the next
    // step as a "You can close and come back later" background wait with no terminal
    // banner — even though the polled state has not yet confirmed acceptance.
    await waitFor(() =>
      expect(mockSubmitWotsPublicKey).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(getByTestId("step").textContent).toBe(
        String(AWAIT_PAYOUT_TRANSACTIONS),
      ),
    );
    expect(getByTestId("terminal").textContent).toBe("");
    expect(getByTestId("background").textContent).toBe("true");
    expect(getByTestId("processing").textContent).toBe("true");
  });

  it("shows the in-flight WOTS spinner with no terminal before any polled result", async () => {
    // No polling result yet (polledStep === null): pastWots must be false and
    // the in-flight submit shows the SUBMIT_WOTS_KEYS spinner.
    mockUseDepositPollingResult.mockReturnValue(undefined);
    // Keep the submit in flight so loading stays true on first render.
    mockSubmitWotsPublicKey.mockReturnValue(new Promise(() => {}));

    const { getByTestId } = renderWots();

    expect(getByTestId("step").textContent).toBe(String(SUBMIT_WOTS_KEYS));
    expect(getByTestId("terminal").textContent).toBe("");
    expect(getByTestId("processing").textContent).toBe("true");
  });
});

describe("ResumeActivationContent — Pre-PegIn tx hash trust boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCalculateBtcTxHash.mockReturnValue(ON_CHAIN_HASH);
  });

  it("aborts before deriveVaultRoot when indexer tx hash does not match on-chain", async () => {
    mockCalculateBtcTxHash.mockReturnValue(ATTACKER_HASH);
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));

    const { getByTestId } = render(
      <ResumeActivationContent
        activity={baseActivity}
        depositorEthAddress="0xdepositor"
        onClose={vi.fn()}
        onGoToDashboard={vi.fn()}
        onWithdraw={vi.fn()}
        withdrawOpen={false}
      />,
    );

    await waitFor(() => {
      expect(getByTestId("progress-view").textContent).toContain(
        "doesn't match the hash recorded on-chain",
      );
    });

    expect(mockDeriveVaultRoot).not.toHaveBeenCalled();
    expect(mockParseFundingOutpointsFromTx).not.toHaveBeenCalled();
    expect(mockHandleActivation).not.toHaveBeenCalled();
  });

  it("captures a secret-derivation failure to Sentry with the activation.secret stage and scrubbed vaultId", async () => {
    mockCalculateBtcTxHash.mockReturnValue(ATTACKER_HASH);
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));

    render(
      <ResumeActivationContent
        activity={baseActivity}
        depositorEthAddress="0xdepositor"
        onClose={vi.fn()}
        onGoToDashboard={vi.fn()}
        onWithdraw={vi.fn()}
        withdrawOpen={false}
      />,
    );

    await waitFor(() => {
      expect(mockLoggerError).toHaveBeenCalledTimes(1);
    });
    const [err, ctx] = mockLoggerError.mock.calls[0];
    expect(err).toBeInstanceOf(Error);
    expect(ctx.tags.funnelStage).toBe("activation.secret");
    expect(ctx.tags.vaultId).toBe(shortId(baseActivity.id));
  });

  it("proceeds to deriveVaultRoot when the indexer tx hash matches on-chain", async () => {
    mockCalculateBtcTxHash.mockReturnValue(ON_CHAIN_HASH);
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));
    mockDeriveVaultRoot.mockResolvedValue(new Uint8Array(32));

    render(
      <ResumeActivationContent
        activity={baseActivity}
        depositorEthAddress="0xdepositor"
        onClose={vi.fn()}
        onGoToDashboard={vi.fn()}
        onWithdraw={vi.fn()}
        withdrawOpen={false}
      />,
    );

    await waitFor(() => {
      expect(mockDeriveVaultRoot).toHaveBeenCalledTimes(1);
    });
    expect(mockParseFundingOutpointsFromTx).toHaveBeenCalledWith("0xindexertx");
    expect(mockHandleActivation).toHaveBeenCalledTimes(1);
  });

  it("on a Ledger, a freshly retrieved secret clears the previous activation failure so Continue shows", async () => {
    // The previous Continue was rejected on the Ethereum side; the activation
    // state keeps that error until the next hand-off.
    vi.mocked(useActivationState).mockReturnValue({
      activating: false,
      outcome: null,
      returnedReason: null,
      error: "User rejected the request.",
      errorTerminal: false,
      errorOutcomeUnknown: false,
      errorKind: null,
      handleActivation: mockHandleActivation,
    });
    const connector = vi.mocked(useChainConnector)("BTC");
    vi.mocked(useChainConnector).mockReturnValue({
      ...connector,
      connectedWallet: {
        ...connector!.connectedWallet!,
        id: "ledger_btc_vault",
      },
    } as ReturnType<typeof useChainConnector>);
    mockCalculateBtcTxHash.mockReturnValue(ON_CHAIN_HASH);
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));
    mockDeriveVaultRoot.mockResolvedValue(new Uint8Array(32));
    // Restored in finally: clearAllMocks keeps a return value across tests.
    try {
      const { getByTestId } = render(
        <ResumeActivationContent
          activity={baseActivity}
          depositorEthAddress="0xdepositor"
          onClose={vi.fn()}
          onGoToDashboard={vi.fn()}
          onWithdraw={vi.fn()}
          withdrawOpen={false}
        />,
      );

      await waitFor(() => {
        expect(getByTestId("continue-hint").textContent).toBe(
          COPY.deposit.ledger.activationPause.hint,
        );
      });
      expect(getByTestId("error").textContent).toBe("");
    } finally {
      vi.mocked(useChainConnector).mockReturnValue(connector);
      vi.mocked(useActivationState).mockReturnValue({
        activating: false,
        outcome: null,
        returnedReason: null,
        error: null,
        errorTerminal: false,
        errorOutcomeUnknown: false,
        errorKind: null,
        handleActivation: mockHandleActivation,
      });
    }
  });

  it("on a Ledger, retrieves the secret, then activates only after Continue", async () => {
    // The pause lets a depositor whose Ethereum account is on the same Ledger
    // switch from the Babylon Vault app to the Ethereum app.
    const connector = vi.mocked(useChainConnector)("BTC");
    vi.mocked(useChainConnector).mockReturnValue({
      ...connector,
      connectedWallet: {
        ...connector!.connectedWallet!,
        id: "ledger_btc_vault",
      },
    } as ReturnType<typeof useChainConnector>);
    // Restored in finally: clearAllMocks keeps a return value across tests.
    try {
      mockCalculateBtcTxHash.mockReturnValue(ON_CHAIN_HASH);
      mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));
      mockDeriveVaultRoot.mockResolvedValue(new Uint8Array(32));

      const { getByTestId } = render(
        <ResumeActivationContent
          activity={baseActivity}
          depositorEthAddress="0xdepositor"
          onClose={vi.fn()}
          onGoToDashboard={vi.fn()}
          onWithdraw={vi.fn()}
          withdrawOpen={false}
        />,
      );

      await waitFor(() => {
        expect(getByTestId("continue-hint").textContent).toBe(
          COPY.deposit.ledger.activationPause.hint,
        );
      });
      expect(mockDeriveVaultRoot).toHaveBeenCalledTimes(1);
      expect(mockHandleActivation).not.toHaveBeenCalled();

      fireEvent.click(getByTestId("continue"));

      await waitFor(() => {
        expect(mockHandleActivation).toHaveBeenCalledTimes(1);
      });
      expect(mockHandleActivation).toHaveBeenCalledWith(expect.any(String));
    } finally {
      vi.mocked(useChainConnector).mockReturnValue(connector);
    }
  });
});

describe("ResumeSignContent — reactive verification terminal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseDepositPollingResult.mockReturnValue(undefined);
    vi.mocked(usePayoutSigningState).mockReturnValue({
      signing: false,
      progress: { phase: "claimers", completed: 0, total: 0 },
      error: null,
      errorTerminal: false,
      isComplete: true,
      providerLookupReady: true,
      handleSign: vi.fn(),
      canCancel: false,
      cancelRequested: false,
      handleCancel: vi.fn(),
    });
  });

  function renderSign() {
    return render(
      <ResumeSignContent
        activity={baseActivity}
        btcPublicKey="0xbtcpub"
        depositorEthAddress={"0xdepositor" as never}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );
  }

  it("waits for provider metadata before auto-starting payout signing", async () => {
    const handleSign = vi.fn();
    const payoutState = {
      signing: false,
      progress: { phase: "auth" as const, completed: 0, total: 0 },
      error: null,
      errorTerminal: false,
      isComplete: false,
      providerLookupReady: false,
      handleSign,
      canCancel: false,
      cancelRequested: false,
      handleCancel: vi.fn(),
    };
    vi.mocked(usePayoutSigningState).mockReturnValue(payoutState);

    const view = renderSign();
    expect(handleSign).not.toHaveBeenCalled();

    vi.mocked(usePayoutSigningState).mockReturnValue({
      ...payoutState,
      providerLookupReady: true,
    });
    view.rerender(
      <ResumeSignContent
        activity={baseActivity}
        btcPublicKey="0xbtcpub"
        depositorEthAddress={"0xdepositor" as never}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    await waitFor(() => expect(handleSign).toHaveBeenCalledTimes(1));
  });

  it("uses the current vault for verification when sibling ids are absent", () => {
    mockUseDepositPollingResult.mockReturnValue({
      peginState: { contractStatus: 0 },
    } as never);

    const { getByTestId } = renderSign();

    // AWAIT_VP_VERIFICATION
    expect(getByTestId("step").textContent).toBe("12");
    expect(getByTestId("vault-ids").textContent).toBe(baseActivity.id);
    expect(getByTestId("terminal").textContent).toBe("");
  });

  it("advances to ready-to-activate once the contract is VERIFIED", () => {
    mockUseDepositPollingResult.mockReturnValue({
      peginState: { contractStatus: 1 },
    } as never);

    const { getByTestId } = renderSign();

    // RETRIEVE_SECRET
    expect(getByTestId("step").textContent).toBe("13");
    expect(getByTestId("terminal").textContent?.toLowerCase()).toContain(
      "ready to activate",
    );
  });

  it("marks the flow complete if the deposit advances to ACTIVE while parked", () => {
    mockUseDepositPollingResult.mockReturnValue({
      peginState: { contractStatus: 2 }, // ACTIVE — already activated elsewhere
    } as never);

    const { getByTestId } = renderSign();

    // COMPLETED — the whole flow is done, so no stale "ready to activate".
    expect(getByTestId("step").textContent).toBe("16");
    expect(getByTestId("terminal").textContent).toBe("");
  });

  it("suppresses Retry on a terminal signing refusal and keeps the hook's title/body", () => {
    vi.mocked(usePayoutSigningState).mockReturnValue({
      signing: false,
      progress: { phase: "auth", completed: 0, total: 0 },
      error: COPY.deposit.payoutSignatureErrors.ackWindowElapsed,
      errorTerminal: true,
      isComplete: false,
      providerLookupReady: true,
      handleSign: vi.fn(),
      canCancel: false,
      cancelRequested: false,
      handleCancel: vi.fn(),
    });

    const { getByTestId } = renderSign();

    expect(getByTestId("error-title").textContent).toBe(
      COPY.deposit.payoutSignatureErrors.ackWindowElapsed.title,
    );
    expect(getByTestId("has-retry").textContent).toBe("false");
  });

  it("keeps Retry for a non-terminal signing failure", () => {
    vi.mocked(usePayoutSigningState).mockReturnValue({
      signing: false,
      progress: { phase: "auth", completed: 0, total: 0 },
      error: COPY.deposit.payoutSignatureErrors.unexpected,
      errorTerminal: false,
      isComplete: false,
      providerLookupReady: true,
      handleSign: vi.fn(),
      canCancel: false,
      cancelRequested: false,
      handleCancel: vi.fn(),
    });

    const { getByTestId } = renderSign();

    expect(getByTestId("has-retry").textContent).toBe("true");
  });

  it("plumbs the hook's device-cancel seam into DepositProgressView", () => {
    const handleCancel = vi.fn();
    vi.mocked(usePayoutSigningState).mockReturnValue({
      signing: true,
      progress: { phase: "claimers", completed: 0, total: 3 },
      error: null,
      errorTerminal: false,
      isComplete: false,
      providerLookupReady: true,
      handleSign: vi.fn(),
      canCancel: true,
      cancelRequested: true,
      handleCancel,
    });

    const { getByTestId } = renderSign();

    expect(getByTestId("can-cancel").textContent).toBe("true");
    expect(getByTestId("cancel-requested").textContent).toBe("true");
    fireEvent.click(getByTestId("cancel-signing"));
    expect(handleCancel).toHaveBeenCalledTimes(1);
  });

  it("re-enters the pre-sign entry state after a self-requested cancel settles quietly", () => {
    // The hook's quiet reset (signing false, NO error) must not strand the
    // modal on a disabled Sign button: the view's pre-sign entry state is the
    // re-offer seam, and its CTA re-runs the full ceremony via handleSign.
    const handleSign = vi.fn();
    const midCancel = {
      signing: true,
      progress: { phase: "graph", completed: 0, total: 1 },
      error: null,
      errorTerminal: false,
      isComplete: false,
      providerLookupReady: true,
      handleSign,
      canCancel: true,
      cancelRequested: true,
      handleCancel: vi.fn(),
    } as const;
    vi.mocked(usePayoutSigningState).mockReturnValue({ ...midCancel });

    const { getByTestId, rerender } = renderSign();
    expect(getByTestId("started").textContent).toBe("true");

    // The cancel settles quietly: idle, no error, not complete.
    vi.mocked(usePayoutSigningState).mockReturnValue({
      ...midCancel,
      signing: false,
      canCancel: false,
      cancelRequested: false,
    });
    rerender(
      <ResumeSignContent
        activity={baseActivity}
        btcPublicKey="0xbtcpub"
        depositorEthAddress={"0xdepositor" as never}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    expect(getByTestId("started").textContent).toBe("false");
    // useRunOnce auto-fires handleSign at mount; the CTA must add a fresh run.
    const callsBeforeClick = handleSign.mock.calls.length;
    fireEvent.click(getByTestId("sign"));
    expect(handleSign.mock.calls.length).toBe(callsBeforeClick + 1);
  });

  it("keeps Sign unavailable after a cancel while provider metadata is loading", () => {
    const handleSign = vi.fn();
    const midCancel = {
      signing: true,
      progress: { phase: "graph", completed: 0, total: 1 },
      error: null,
      errorTerminal: false,
      isComplete: false,
      providerLookupReady: true,
      handleSign,
      canCancel: true,
      cancelRequested: true,
      handleCancel: vi.fn(),
    } as const;
    vi.mocked(usePayoutSigningState).mockReturnValue({ ...midCancel });
    const { getByTestId, rerender } = renderSign();

    // The cancel settles while the provider lookup is loading again.
    vi.mocked(usePayoutSigningState).mockReturnValue({
      ...midCancel,
      signing: false,
      canCancel: false,
      cancelRequested: false,
      providerLookupReady: false,
    });
    rerender(
      <ResumeSignContent
        activity={baseActivity}
        btcPublicKey="0xbtcpub"
        depositorEthAddress={"0xdepositor" as never}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    const callsBeforeClick = handleSign.mock.calls.length;
    fireEvent.click(getByTestId("sign"));
    // No silent no-op: nothing runs and the view is not marked started.
    expect(handleSign.mock.calls.length).toBe(callsBeforeClick);
    expect(getByTestId("started").textContent).toBe("false");
  });
});

describe("Action admission through the continuation", () => {
  const handleSign = vi.fn();
  const payout = {
    depositorBtcPubkey: "0xbtcpub",
    peginState: {
      contractStatus: 0,
      availableActions: [PeginAction.SIGN_PAYOUT_TRANSACTIONS],
    },
  };
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseDepositPollingResult.mockReturnValue(undefined);
    vi.mocked(usePayoutSigningState).mockReturnValue({
      signing: false,
      progress: { phase: "auth", completed: 0, total: 0 },
      error: null,
      errorTerminal: false,
      isComplete: false,
      providerLookupReady: true,
      handleSign,
      canCancel: false,
      cancelRequested: false,
      handleCancel: vi.fn(),
    });
  });
  // Wallet-admission tests use the deposit session's opener, which names every action.
  function content(
    btcPublicKey: string | undefined,
    autoStartAction: PeginAction | "any" | null = "any",
  ) {
    return (
      <MemoryRouter>
        <PostDepositContinuationView
          vaultIds={[baseActivity.id as never]}
          activities={[baseActivity]}
          btcPublicKey={btcPublicKey}
          depositorEthAddress="0xdepositor"
          autoStartAction={autoStartAction}
          onClose={vi.fn()}
          onWithdraw={vi.fn()}
          withdrawOpen={false}
        />
      </MemoryRouter>
    );
  }
  it("does not start payout when status arrives for an opener that named no action", () => {
    const view = render(content("0xbtcpub", null));
    mockUseDepositPollingResult.mockReturnValue(payout as never);
    view.rerender(content("0xbtcpub", null));
    expect(handleSign).not.toHaveBeenCalled();
    expect(view.queryByTestId("progress-view")).toBeNull();
    expect(
      view.getByText(COPY.deposit.resume.start.payout.heading),
    ).toBeInTheDocument();
    fireEvent.click(view.getByTestId("btc-action-start"));
    expect(handleSign).toHaveBeenCalledOnce();
  });
  it("names WOTS and waits for a click when the opener named no action", () => {
    mockUseDepositPollingResult.mockReturnValue({
      ...payout,
      peginState: {
        ...payout.peginState,
        availableActions: [PeginAction.SUBMIT_WOTS_KEY],
      },
    } as never);
    const view = render(content("0xbtcpub", null));
    expect(
      view.getByText(COPY.deposit.resume.start.wots.heading),
    ).toBeInTheDocument();
    expect(mockGetVaultRegistryReader).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("btc-action-start"));
    expect(mockGetVaultRegistryReader).toHaveBeenCalledOnce();
  });
  it("names the broadcast and waits for a click when the opener named no action", () => {
    mockUseDepositPollingResult.mockReturnValue({
      ...payout,
      peginState: {
        ...payout.peginState,
        availableActions: [PeginAction.SIGN_AND_BROADCAST_TO_BITCOIN],
      },
    } as never);
    const view = render(content("0xbtcpub", null));
    expect(
      view.getByText(COPY.deposit.resume.start.broadcast.heading),
    ).toBeInTheDocument();
    expect(useBroadcastState).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("btc-action-start"));
    expect(useBroadcastState).toHaveBeenCalled();
  });
  it("starts payout once when status arrives for an opener that named payout", () => {
    const view = render(
      content("0xbtcpub", PeginAction.SIGN_PAYOUT_TRANSACTIONS),
    );
    expect(handleSign).not.toHaveBeenCalled();
    mockUseDepositPollingResult.mockReturnValue(payout as never);
    view.rerender(content("0xbtcpub", PeginAction.SIGN_PAYOUT_TRANSACTIONS));
    expect(handleSign).toHaveBeenCalledOnce();
  });
  it("starts payout after the initial connected wallet key read", async () => {
    function ReadWalletKey() {
      const { publicKey } = useBtcPublicKey(btcActionWallet.connected);
      return content(publicKey);
    }
    mockUseDepositPollingResult.mockReturnValue(payout as never);
    const view = render(<ReadWalletKey />);
    expect(view.getByText(COPY.wallet.btcAction.resolving)).toBeInTheDocument();
    expect(view.queryByText(COPY.wallet.btcAction.heading)).toBeNull();
    expect(view.getByTestId("btc-action-cancel")).toBeEnabled();
    expect(handleSign).not.toHaveBeenCalled();
    await waitFor(() => expect(handleSign).toHaveBeenCalledOnce());
  });
  it("requires a named start when Bitcoin connects before payout status arrives", () => {
    btcActionWallet.connected = false;
    const view = render(content(undefined));
    btcActionWallet.connected = true;
    view.rerender(content(undefined));
    mockUseDepositPollingResult.mockReturnValue(payout as never);
    view.rerender(content("0xbtcpub"));
    expect(handleSign).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("btc-action-start"));
    expect(handleSign).toHaveBeenCalledOnce();
  });
  it("requires a named start after disconnect during the initial key read", () => {
    const view = render(content(undefined));
    btcActionWallet.connected = false;
    view.rerender(content(undefined));
    btcActionWallet.connected = true;
    mockUseDepositPollingResult.mockReturnValue(payout as never);
    view.rerender(content("0xbtcpub"));
    expect(handleSign).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("btc-action-start"));
    expect(handleSign).toHaveBeenCalledOnce();
  });
  it("requires a named start after session confirmation is lost", () => {
    const view = render(content("0xbtcpub"));
    btcActionWallet.confirmed = false;
    view.rerender(content("0xbtcpub"));
    btcActionWallet.confirmed = true;
    mockUseDepositPollingResult.mockReturnValue(payout as never);
    view.rerender(content("0xbtcpub"));
    expect(handleSign).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("btc-action-start"));
    expect(handleSign).toHaveBeenCalledOnce();
  });
  it("requires a named start after a previously available key is lost", () => {
    const view = render(content("0xbtcpub"));
    mockUseDepositPollingResult.mockReturnValue(payout as never);
    view.rerender(content(undefined));
    expect(view.getByText(COPY.wallet.btcAction.resolving)).toBeInTheDocument();
    view.rerender(content("0xbtcpub"));
    expect(handleSign).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("btc-action-start"));
    expect(handleSign).toHaveBeenCalledOnce();
  });
  it("keeps a recorded payout cancel after reconnect and a named start", () => {
    markPayoutSignCanceled(baseActivity.id);
    btcActionWallet.connected = false;
    const view = render(content(undefined));
    btcActionWallet.connected = true;
    mockUseDepositPollingResult.mockReturnValue(payout as never);
    view.rerender(content("0xbtcpub"));
    fireEvent.click(view.getByTestId("btc-action-start"));
    expect(handleSign).not.toHaveBeenCalled();
    expect(view.getByTestId("started").textContent).toBe("false");
    fireEvent.click(view.getByTestId("sign"));
    expect(handleSign).toHaveBeenCalledOnce();
  });
  it("requires a named start when WOTS status arrives after reconnect", () => {
    btcActionWallet.connected = false;
    const view = render(content(undefined));
    btcActionWallet.connected = true;
    view.rerender(content("0xbtcpub"));
    mockUseDepositPollingResult.mockReturnValue({
      ...payout,
      peginState: {
        ...payout.peginState,
        availableActions: [PeginAction.SUBMIT_WOTS_KEY],
      },
    } as never);
    view.rerender(content("0xbtcpub"));
    expect(mockGetVaultRegistryReader).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("btc-action-start"));
    expect(mockGetVaultRegistryReader).toHaveBeenCalledOnce();
  });
  it("requires a named start when broadcast status arrives after reconnect", () => {
    btcActionWallet.connected = false;
    const view = render(content(undefined));
    btcActionWallet.connected = true;
    view.rerender(content("0xbtcpub"));
    mockUseDepositPollingResult.mockReturnValue({
      ...payout,
      peginState: {
        ...payout.peginState,
        availableActions: [PeginAction.SIGN_AND_BROADCAST_TO_BITCOIN],
      },
    } as never);
    view.rerender(content("0xbtcpub"));
    expect(useBroadcastState).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("btc-action-start"));
    expect(useBroadcastState).toHaveBeenCalled();
  });
  it("keeps Cancel during wallet loss and offers Retry after an immediate abort", () => {
    mockUseDepositPollingResult.mockReturnValue(payout as never);
    const view = render(content("0xbtcpub"));
    const progress = view.getByTestId("progress-view");
    const state = vi.mocked(usePayoutSigningState).mock.results[0].value;
    vi.mocked(usePayoutSigningState).mockReturnValue({
      ...state,
      signing: true,
      canCancel: true,
      error: COPY.deposit.payoutSigningGuards.walletNotConnected,
    });
    btcActionWallet.connected = false;
    view.rerender(content(undefined));
    expect(view.getByTestId("progress-view")).toBe(progress);
    expect(view.getByTestId("can-cancel").textContent).toBe("true");
    expect(view.getByTestId("error-title").textContent).toBe("");
    fireEvent.click(view.getByTestId("cancel-signing"));
    expect(state.handleCancel).toHaveBeenCalledOnce();
    vi.mocked(usePayoutSigningState).mockReturnValue({
      ...state,
      error: COPY.deposit.payoutSigningGuards.walletNotConnected,
      errorTerminal: false,
    });
    btcActionWallet.connected = true;
    view.rerender(content(undefined));
    expect(view.getByTestId("has-retry").textContent).toBe("false");
    view.rerender(content("0xdepositorpub"));
    expect(usePayoutSigningState).toHaveBeenLastCalledWith(
      expect.objectContaining({
        btcPublicKey: "0xdepositorpub",
        walletKeyReady: true,
      }),
    );
    expect(handleSign).toHaveBeenCalledOnce();
    expect(view.getByTestId("has-retry").textContent).toBe("true");
    fireEvent.click(view.getByTestId("retry"));
    expect(handleSign).toHaveBeenCalledTimes(2);
  });
});

describe("ResumeActivationContent — activated success terminal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCalculateBtcTxHash.mockReturnValue(ON_CHAIN_HASH);
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));
    mockDeriveVaultRoot.mockResolvedValue(new Uint8Array(32));
    mockUseDepositPollingResult.mockReturnValue(undefined);
  });

  function renderActivation() {
    return render(
      <ResumeActivationContent
        activity={baseActivity}
        depositorEthAddress="0xdepositor"
        onClose={vi.fn()}
        onGoToDashboard={vi.fn()}
        onWithdraw={vi.fn()}
        withdrawOpen={false}
      />,
    );
  }

  it("shows the activated success screen (not the completed stepper) once activation is submitted", async () => {
    vi.mocked(useActivationState).mockReturnValue({
      activating: false,
      outcome: "activated",
      returnedReason: null,
      error: null,
      errorTerminal: false,
      errorOutcomeUnknown: false,
      errorKind: null,
      handleActivation: mockHandleActivation,
    });
    mockUseDepositPollingResult.mockReturnValue({
      peginState: { contractStatus: 1 }, // VERIFIED — broadcast landed, not yet ACTIVE
    } as never);

    const { getByTestId, queryByTestId } = renderActivation();

    await waitFor(() =>
      expect(getByTestId("vault-activated-view")).toBeTruthy(),
    );
    expect(queryByTestId("progress-view")).toBeNull();
  });

  it("shows the returned screen, not the activated one, when the activation returned the BTC", async () => {
    vi.mocked(useActivationState).mockReturnValue({
      activating: false,
      outcome: "returned",
      returnedReason: null,
      error: null,
      errorTerminal: false,
      errorOutcomeUnknown: false,
      errorKind: null,
      handleActivation: mockHandleActivation,
    });
    mockUseDepositPollingResult.mockReturnValue({
      peginState: { contractStatus: 1 }, // VERIFIED — indexer not caught up
    } as never);

    const { getByTestId, queryByTestId } = renderActivation();

    await waitFor(() =>
      expect(getByTestId("vault-returned-view")).toBeTruthy(),
    );
    expect(queryByTestId("vault-activated-view")).toBeNull();
    expect(queryByTestId("progress-view")).toBeNull();
  });

  it("shows the activated screen when the contract reports ACTIVE even though the receipt read as returned", async () => {
    // The chain outranks this session's reading of the receipt.
    vi.mocked(useActivationState).mockReturnValue({
      activating: false,
      outcome: "returned",
      returnedReason: null,
      error: null,
      errorTerminal: false,
      errorOutcomeUnknown: false,
      errorKind: null,
      handleActivation: mockHandleActivation,
    });
    mockUseDepositPollingResult.mockReturnValue({
      peginState: { contractStatus: 2 }, // ACTIVE
    } as never);

    const { getByTestId, queryByTestId } = renderActivation();

    await waitFor(() =>
      expect(getByTestId("vault-activated-view")).toBeTruthy(),
    );
    expect(queryByTestId("vault-returned-view")).toBeNull();
  });

  it("shows the activated success screen when the contract reports ACTIVE without a local activation", async () => {
    vi.mocked(useActivationState).mockReturnValue({
      activating: false,
      outcome: null,
      returnedReason: null,
      error: null,
      errorTerminal: false,
      errorOutcomeUnknown: false,
      errorKind: null,
      handleActivation: mockHandleActivation,
    });
    mockUseDepositPollingResult.mockReturnValue({
      peginState: { contractStatus: 2 }, // ACTIVE — activated elsewhere
    } as never);

    const { getByTestId, queryByTestId } = renderActivation();

    await waitFor(() =>
      expect(getByTestId("vault-activated-view")).toBeTruthy(),
    );
    expect(queryByTestId("progress-view")).toBeNull();
  });

  it("keeps the activation stepper while activation is still in flight", async () => {
    vi.mocked(useActivationState).mockReturnValue({
      activating: true,
      outcome: null,
      returnedReason: null,
      error: null,
      errorTerminal: false,
      errorOutcomeUnknown: false,
      errorKind: null,
      handleActivation: mockHandleActivation,
    });
    mockUseDepositPollingResult.mockReturnValue({
      peginState: { contractStatus: 1 }, // VERIFIED — ready to activate
    } as never);

    const { getByTestId, queryByTestId } = renderActivation();

    // ACTIVATE_VAULT
    await waitFor(() => expect(getByTestId("step").textContent).toBe("14"));
    expect(queryByTestId("vault-activated-view")).toBeNull();
  });

  it("shows the deadline-passed copy and suppresses Retry on a terminal failure", async () => {
    vi.mocked(useActivationState).mockReturnValue({
      activating: false,
      outcome: null,
      returnedReason: null,
      error: "The activation deadline has passed.",
      errorTerminal: true,
      errorOutcomeUnknown: false,
      errorKind: null,
      handleActivation: mockHandleActivation,
    });

    const { getByTestId } = renderActivation();

    await waitFor(() =>
      expect(getByTestId("error-title").textContent).toBe(
        COPY.deposit.errors.activationDeadlinePassed.title,
      ),
    );
    expect(getByTestId("error").textContent).toBe(
      COPY.deposit.errors.activationDeadlinePassed.body,
    );
    expect(getByTestId("has-retry").textContent).toBe("false");
  });

  it("shows the split-order message, not the deadline copy, when the order data is inconsistent", async () => {
    vi.mocked(useActivationState).mockReturnValue({
      activating: false,
      outcome: null,
      returnedReason: null,
      error: COPY.pegin.messages.activationOrderInconsistent,
      errorTerminal: true,
      errorOutcomeUnknown: false,
      errorKind: null,
      handleActivation: mockHandleActivation,
    });

    const { getByTestId } = renderActivation();

    await waitFor(() =>
      expect(getByTestId("error").textContent).toBe(
        COPY.pegin.messages.activationOrderInconsistent,
      ),
    );
    expect(getByTestId("error-title").textContent).not.toBe(
      COPY.deposit.errors.activationDeadlinePassed.title,
    );
    expect(getByTestId("has-retry").textContent).toBe("false");
  });

  it("shows the unsupported-check message, not the deadline copy, when the endpoint cannot run the activation check", async () => {
    vi.mocked(useActivationState).mockReturnValue({
      activating: false,
      outcome: null,
      returnedReason: null,
      error: COPY.deposit.errors.activationCheckUnsupported,
      errorTerminal: true,
      errorOutcomeUnknown: false,
      errorKind: null,
      handleActivation: mockHandleActivation,
    });

    const { getByTestId } = renderActivation();

    await waitFor(() =>
      expect(getByTestId("error").textContent).toBe(
        COPY.deposit.errors.activationCheckUnsupported,
      ),
    );
    expect(getByTestId("error-title").textContent).not.toBe(
      COPY.deposit.errors.activationDeadlinePassed.title,
    );
    expect(getByTestId("has-retry").textContent).toBe("false");
  });

  it("keeps Retry and the generic mapping for a non-terminal failure", async () => {
    vi.mocked(useActivationState).mockReturnValue({
      activating: false,
      outcome: null,
      returnedReason: null,
      error: "Some transient RPC error",
      errorTerminal: false,
      errorOutcomeUnknown: false,
      errorKind: null,
      handleActivation: mockHandleActivation,
    });

    const { getByTestId } = renderActivation();

    await waitFor(() =>
      expect(getByTestId("has-retry").textContent).toBe("true"),
    );
    expect(getByTestId("error-title").textContent).not.toBe(
      COPY.deposit.errors.activationDeadlinePassed.title,
    );
    expect(getByTestId("error-variant").textContent).toBe("error");
  });

  it("shows a reveal that may have been broadcast as a status-unknown warning without Retry", async () => {
    vi.mocked(useActivationState).mockReturnValue({
      activating: false,
      outcome: null,
      returnedReason: null,
      error: COPY.common.classifiedErrors.sendOutcomeUnknown,
      errorTerminal: false,
      errorOutcomeUnknown: true,
      errorKind: null,
      handleActivation: mockHandleActivation,
    });

    const { getByTestId } = renderActivation();

    await waitFor(() =>
      expect(getByTestId("error-title").textContent).toBe(
        COPY.deposit.errors.sendOutcomeUnknown.title,
      ),
    );
    expect(getByTestId("error").textContent).toBe(
      COPY.deposit.errors.sendOutcomeUnknown.body,
    );
    expect(getByTestId("error-variant").textContent).toBe("warning");
    expect(getByTestId("has-retry").textContent).toBe("false");
    // ACTIVATE_VAULT: the reveal is the step whose outcome is unknown.
    expect(getByTestId("step").textContent).toBe("14");
  });

  it("shows the original-account guidance when activation secret recovery fails", async () => {
    mockDeriveVaultRoot.mockRejectedValueOnce(
      new Error("Secret recovery failed", {
        cause: { code: "WALLET_ACCOUNT_NOT_SUPPORTED" },
      }),
    );
    const { getByTestId } = renderActivation();
    await waitFor(() => {
      expect(getByTestId("error").textContent).toBe(
        COPY.deposit.payoutSignatureErrors.walletAccountNotSupported.message,
      );
    });
    expect(mockHandleActivation).not.toHaveBeenCalled();
  });

  it("maps a coded wallet rejection during secret derivation to the signing-rejected callout", async () => {
    // The local error state stores the caught value un-flattened, so the
    // wallet code (not just the message) reaches mapDepositError at render.
    mockDeriveVaultRoot.mockRejectedValue(
      Object.assign(new Error("nope"), { code: "CONNECTION_REJECTED" }),
    );

    const { getByTestId } = renderActivation();

    await waitFor(() => {
      expect(getByTestId("error-title").textContent).toBe(
        COPY.deposit.errors.signingRejected.title,
      );
    });
    expect(getByTestId("error").textContent).toBe(
      COPY.deposit.errors.signingRejected.body,
    );
  });
});

describe("ResumeActivationContent — Withdraw after a failed activation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCalculateBtcTxHash.mockReturnValue(ON_CHAIN_HASH);
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));
    mockDeriveVaultRoot.mockResolvedValue(new Uint8Array(32));
    mockUseDepositPollingResult.mockReturnValue(undefined);
  });

  function failedWith(
    errorKind: ActivationFailureKind | null,
    overrides: { errorTerminal?: boolean } = {},
  ) {
    vi.mocked(useActivationState).mockReturnValue({
      activating: false,
      outcome: null,
      returnedReason: null,
      error: "Activation reverted",
      errorTerminal: overrides.errorTerminal ?? false,
      errorOutcomeUnknown: false,
      errorKind,
      handleActivation: mockHandleActivation,
    });
  }

  function renderActivation(
    props: {
      onWithdraw?: (
        activity: VaultActivity,
        stuckProof: WithdrawStuckProof,
      ) => void;
      withdrawOpen?: boolean;
    } = {},
  ) {
    return render(
      <ResumeActivationContent
        activity={baseActivity}
        depositorEthAddress="0xdepositor"
        onClose={vi.fn()}
        onGoToDashboard={vi.fn()}
        onWithdraw={props.onWithdraw ?? vi.fn()}
        withdrawOpen={props.withdrawOpen ?? false}
      />,
    );
  }

  it.each<ActivationFailureKind>([
    "mined-revert",
    "pre-send-refusal",
    "aave-paused",
  ])("offers Withdraw beside Retry after a %s failure", async (kind) => {
    failedWith(kind);

    const { getByTestId } = renderActivation();

    await waitFor(() =>
      expect(getByTestId("secondary-action")).toHaveTextContent(
        COPY.pegin.primaryAction.ACTIVATE_AND_REDEEM,
      ),
    );
    expect(getByTestId("has-retry").textContent).toBe("true");
  });

  it.each<ActivationFailureKind>(["other", "mined-deadline-expired"])(
    "does not offer Withdraw after a %s failure",
    async (kind) => {
      failedWith(kind, {
        errorTerminal: kind === "mined-deadline-expired",
      });

      const { getByTestId, queryByTestId } = renderActivation();

      await waitFor(() =>
        expect(getByTestId("error").textContent).not.toBe(""),
      );
      expect(queryByTestId("secondary-action")).toBeNull();
    },
  );

  it("does not offer Withdraw for a stale failure kind under a local error", async () => {
    // The hook keeps the earlier attempt's kind; the derive failure is what shows.
    failedWith("mined-revert");
    mockDeriveVaultRoot.mockRejectedValueOnce(
      Object.assign(new Error("nope"), { code: "CONNECTION_REJECTED" }),
    );

    const { getByTestId, queryByTestId } = renderActivation();

    await waitFor(() =>
      expect(getByTestId("error-title").textContent).toBe(
        COPY.deposit.errors.signingRejected.title,
      ),
    );
    expect(queryByTestId("secondary-action")).toBeNull();
  });

  it("does not offer Withdraw for the previous failure while a new attempt runs", async () => {
    failedWith("mined-revert");
    mockDeriveVaultRoot.mockReturnValueOnce(new Promise(() => {}));

    const { getByTestId, queryByTestId } = renderActivation();

    await waitFor(() => expect(mockDeriveVaultRoot).toHaveBeenCalled());
    expect(getByTestId("error").textContent).toBe("");
    expect(queryByTestId("secondary-action")).toBeNull();
  });

  it("opens Withdraw for this vault without running the activation again", async () => {
    failedWith("mined-revert");
    const onWithdraw = vi.fn();

    const { getByTestId } = renderActivation({ onWithdraw });
    await waitFor(() => expect(getByTestId("secondary-action")).toBeTruthy());
    const activationCalls = mockHandleActivation.mock.calls.length;

    fireEvent.click(getByTestId("secondary-action"));

    expect(onWithdraw).toHaveBeenCalledExactlyOnceWith(
      baseActivity,
      "not-proven-secret-public",
    );
    expect(mockHandleActivation).toHaveBeenCalledTimes(activationCalls);
    expect(mockDeriveVaultRoot).toHaveBeenCalledTimes(1);
  });

  it("opens Withdraw with the secret still private after a pre-send refusal", async () => {
    failedWith("pre-send-refusal");
    const onWithdraw = vi.fn();

    const { getByTestId } = renderActivation({ onWithdraw });
    await waitFor(() => expect(getByTestId("secondary-action")).toBeTruthy());

    fireEvent.click(getByTestId("secondary-action"));

    expect(onWithdraw).toHaveBeenCalledExactlyOnceWith(
      baseActivity,
      "not-proven",
    );
  });

  it("holds Withdraw while the Withdraw dialog is open", async () => {
    failedWith("mined-revert");

    const { getByTestId } = renderActivation({ withdrawOpen: true });

    await waitFor(() => expect(getByTestId("secondary-action")).toBeDisabled());
  });

  it("keeps the secret-public sentence on a mined deadline revert", async () => {
    failedWith("mined-deadline-expired", { errorTerminal: true });

    const { getByTestId } = renderActivation();

    await waitFor(() =>
      expect(getByTestId("error").textContent).toBe(
        COPY.deposit.errors.activationDeadlinePassedSecretPublic.body,
      ),
    );
    expect(getByTestId("error-title").textContent).toBe(
      COPY.deposit.errors.activationDeadlinePassedSecretPublic.title,
    );
    expect(getByTestId("has-retry").textContent).toBe("false");
  });

  it("shows the withdrawn screen in place of the failed activation's error once the vault reads as withdrawn", async () => {
    failedWith("mined-revert");
    mockUseDepositPollingResult.mockReturnValue({
      peginState: {
        contractStatus: ContractStatus.REDEEMED,
        withdrawnByDepositor: true,
      },
    } as never);

    const { getByTestId, queryByTestId } = renderActivation();

    await waitFor(() =>
      expect(getByTestId("vault-returned-view")).toHaveAttribute(
        "data-outcome",
        "withdrawn",
      ),
    );
    expect(queryByTestId("error")).toBeNull();
  });
});

describe("Bitcoin action prompt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    btcActionWallet.connected = false;
    mockCalculateBtcTxHash.mockReturnValue(ON_CHAIN_HASH);
    mockGetVaultRegistryReader.mockReturnValue(readerWith(ON_CHAIN_HASH));
  });

  it("requires an explicit start before WOTS work starts after connection", async () => {
    const content = (
      <ResumeWotsContent
        activity={baseActivity}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />
    );
    const view = render(content);
    expect(mockGetVaultRegistryReader).not.toHaveBeenCalled();
    fireEvent.click(
      view.getByRole("button", { name: COPY.wallet.btcAction.connect }),
    );
    expect(btcActionWallet.open).toHaveBeenCalledWith("BTC");
    btcActionWallet.connected = true;
    view.rerender(cloneElement(content));
    expect(mockGetVaultRegistryReader).not.toHaveBeenCalled();
    expect(mockDeriveVaultRoot).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("btc-action-start"));
    await waitFor(() => expect(mockGetVaultRegistryReader).toHaveBeenCalled());
  });

  it("leaves WOTS work unstarted when the user cancels the prompt", () => {
    const onClose = vi.fn();
    const content = (
      <ResumeWotsContent
        activity={baseActivity}
        onClose={onClose}
        onSuccess={vi.fn()}
      />
    );
    const view = render(content);
    fireEvent.click(
      view.getByRole("button", { name: COPY.wallet.btcAction.connect }),
    );
    fireEvent.click(
      view.getByRole("button", { name: COPY.wallet.btcAction.cancel }),
    );
    expect(onClose).toHaveBeenCalledOnce();
    btcActionWallet.connected = true;
    view.rerender(cloneElement(content));
    expect(view.getByTestId("btc-action-start")).toBeTruthy();
    expect(mockGetVaultRegistryReader).not.toHaveBeenCalled();
    expect(mockDeriveVaultRoot).not.toHaveBeenCalled();
    expect(mockSubmitWotsPublicKey).not.toHaveBeenCalled();
  });

  it("does not mount broadcast work when Bitcoin connects", () => {
    const content = (
      <ResumeBroadcastContent
        activity={baseActivity}
        batchVaultIds={[baseActivity.id]}
        depositorEthAddress="0xdepositor"
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />
    );
    const view = render(content);
    expect(useBroadcastState).not.toHaveBeenCalled();
    btcActionWallet.connected = true;
    view.rerender(cloneElement(content));
    expect(useBroadcastState).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("btc-action-start"));
    expect(useBroadcastState).toHaveBeenCalled();
  });

  it("does not mount activation work when Bitcoin connects", () => {
    const content = (
      <ResumeActivationContent
        activity={baseActivity}
        depositorEthAddress="0xdepositor"
        onClose={vi.fn()}
        onGoToDashboard={vi.fn()}
        onWithdraw={vi.fn()}
        withdrawOpen={false}
      />
    );
    const view = render(content);
    expect(useActivationState).not.toHaveBeenCalled();
    btcActionWallet.connected = true;
    view.rerender(cloneElement(content));
    expect(useActivationState).not.toHaveBeenCalled();
    expect(mockHandleActivation).not.toHaveBeenCalled();
    fireEvent.click(
      view.getByRole("button", { name: COPY.wallet.btcAction.retry }),
    );
    expect(useActivationState).toHaveBeenCalled();
  });

  it("allows cancel while the connected wallet key is unavailable", () => {
    btcActionWallet.connected = true;
    const onClose = vi.fn();
    const view = render(
      <ResumeSignContent
        activity={baseActivity}
        btcPublicKey={undefined}
        depositorEthAddress="0xdepositor"
        onClose={onClose}
        onSuccess={vi.fn()}
      />,
    );
    expect(usePayoutSigningState).not.toHaveBeenCalled();
    fireEvent.click(
      view.getByRole("button", { name: COPY.wallet.btcAction.cancel }),
    );
    expect(onClose).toHaveBeenCalledOnce();
    view.unmount();
    expect(usePayoutSigningState).not.toHaveBeenCalled();
  });

  it("requires wallet confirmation before the explicit start", () => {
    btcActionWallet.connected = true;
    btcActionWallet.confirmed = false;
    const content = (
      <ResumeBroadcastContent
        activity={baseActivity}
        batchVaultIds={[baseActivity.id]}
        depositorEthAddress="0xdepositor"
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />
    );
    const view = render(content);
    expect(useBroadcastState).not.toHaveBeenCalled();
    expect(view.getByText(COPY.wallet.btcAction.confirmBody)).toBeTruthy();
    fireEvent.click(
      view.getByRole("button", { name: COPY.wallet.btcAction.connect }),
    );
    // Bitcoin is already connected, so the dialog opens on the chain list
    // that carries the confirm step, not on the Bitcoin wallet list.
    expect(btcActionWallet.open).toHaveBeenCalledWith(undefined);
    btcActionWallet.confirmed = true;
    view.rerender(cloneElement(content));
    expect(useBroadcastState).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("btc-action-start"));
    expect(useBroadcastState).toHaveBeenCalled();
  });

  it("offers no Retry when the transaction does not match its registered vault", () => {
    btcActionWallet.connected = true;
    vi.mocked(useBroadcastState).mockReturnValueOnce({
      broadcasting: false,
      error: COPY.deposit.errors.resumeScriptMismatch,
      handleBroadcast: vi.fn(),
    } as never);

    const view = render(
      <ResumeBroadcastContent
        activity={baseActivity}
        batchVaultIds={[baseActivity.id]}
        depositorEthAddress="0xdepositor"
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    expect(view.getByTestId("has-retry").textContent).toBe("false");
  });

  it("offers no Retry when the transaction has no auth anchor", () => {
    btcActionWallet.connected = true;
    vi.mocked(useBroadcastState).mockReturnValueOnce({
      broadcasting: false,
      error: COPY.deposit.errors.resumeMissingAnchor,
      handleBroadcast: vi.fn(),
    } as never);

    const view = render(
      <ResumeBroadcastContent
        activity={baseActivity}
        batchVaultIds={[baseActivity.id]}
        depositorEthAddress="0xdepositor"
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    expect(view.getByTestId("has-retry").textContent).toBe("false");
  });

  it("keeps Retry for a broadcast failure that can recover", () => {
    btcActionWallet.connected = true;
    vi.mocked(useBroadcastState).mockReturnValueOnce({
      broadcasting: false,
      error: COPY.deposit.errors.preparationFailed,
      handleBroadcast: vi.fn(),
    } as never);

    const view = render(
      <ResumeBroadcastContent
        activity={baseActivity}
        batchVaultIds={[baseActivity.id]}
        depositorEthAddress="0xdepositor"
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    expect(view.getByTestId("has-retry").textContent).toBe("true");
  });

  it("keeps an active broadcast mounted during a temporary disconnect", () => {
    btcActionWallet.connected = true;
    const content = (
      <ResumeBroadcastContent
        activity={baseActivity}
        batchVaultIds={[baseActivity.id]}
        depositorEthAddress="0xdepositor"
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />
    );
    const view = render(content);
    const progress = view.getByTestId("progress-view");
    btcActionWallet.connected = false;
    view.rerender(cloneElement(content));
    expect(view.getByTestId("progress-view")).toBe(progress);
    expect(view.queryByText(COPY.wallet.btcAction.heading)).toBeNull();
  });
});
