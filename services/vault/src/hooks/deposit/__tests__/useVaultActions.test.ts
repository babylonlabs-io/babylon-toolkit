/**
 * Tests for useVaultActions — focusing on transaction integrity validation
 * in handleBroadcast to prevent a compromised indexer from substituting
 * a malicious transaction for signing.
 */

import {
  canonicalizeBtcPubkey,
  PeginRegistrationNotFinalError,
} from "@babylonlabs-io/ts-sdk/tbv/core";
import { OnChainBtcVaultStatus } from "@babylonlabs-io/ts-sdk/tbv/core/clients";
import { UtxoNotAvailableError } from "@babylonlabs-io/ts-sdk/tbv/core/utils";
import { useChainConnector } from "@babylonlabs-io/wallet-connector/btc-eth";
import { act, renderHook } from "@testing-library/react";
import {
  BaseError,
  CallExecutionError,
  ContractFunctionExecutionError,
  EstimateGasExecutionError,
  HttpRequestError,
  InternalRpcError,
  RpcRequestError,
  TransactionExecutionError,
  type Hex,
} from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAccount, getWalletClient, switchChain } from "wagmi/actions";

import { getVaultFromChainWithGrace } from "@/clients/eth-contract/btc-vault-registry/query";
import {
  getProtocolParamsReader,
  getVaultRegistryReader,
} from "@/clients/eth-contract/sdk-readers";
import { COPY } from "@/copy";
import { ContractStatus, getNextLocalStatus } from "@/models/peginStateMachine";
import {
  assertUtxosAvailable,
  broadcastPrePeginTransaction,
  fetchVaultById,
} from "@/services/vault";
import { activationRedeemReasonFromReveal } from "@/services/vault/activationRedeemReasonFromReveal";
import { waitForEthRegistrationDepth } from "@/services/vault/ethConfirmationGate";
import {
  rebuildDepositTerms,
  verifyResumeHtlcOutputs,
} from "@/services/vault/rebuildDepositTerms";
import { resolveFundedTxFeeAndUtxos } from "@/services/vault/resolveFundedTxFee";
import {
  activateVaultWithSecret,
  activateVaultWithSecretAndRedeem,
  activationAddedCollateral,
  activationRedeemedForDepositor,
} from "@/services/vault/vaultActivationService";
import { utxosToExpectedRecord } from "@/services/vault/vaultPeginBroadcastService";
import {
  ACTIVATION_CHECK_UNSUPPORTED_REASON,
  BatchSiblingMismatchError,
  ContractError,
  DepositorBtcKeyMismatchError,
  DepositorWalletMismatchError,
  ErrorCode,
  mapDepositErrorAfterRegistration,
  mapViemErrorToContractError,
  PositionCapacityExceededError,
  PositionCapacityUnavailableError,
  SendOutcomeUnknownError,
  tagMinedRevert,
  WithdrawUnconfirmedError,
} from "@/utils/errors";

import { useVaultActions } from "../useVaultActions";

const mockSignPsbt = vi.hoisted(() => vi.fn().mockResolvedValue("signedPsbt"));
const DEPOSITOR_BTC_KEY = vi.hoisted(
  () => "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
);
const OTHER_BTC_KEY =
  "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
const mockGetPublicKeyHex = vi.hoisted(() => vi.fn());
const makeDefaultChainConnector = vi.hoisted(() => () => ({
  connectedWallet: {
    account: { address: "bc1qdepositor" },
    provider: {
      connectWallet: vi.fn().mockResolvedValue(undefined),
      getAddress: vi.fn().mockResolvedValue("bc1qdepositor"),
      getPublicKeyHex: mockGetPublicKeyHex,
      signPsbt: mockSignPsbt,
    },
  },
}));
const mockCalculateBtcTxHash = vi.hoisted(() =>
  vi.fn(() => "0xmatching_pre_pegin_hash"),
);

// Local override of the global gate mock so we can drive a paused scope. Plain
// holder (not vi.fn) so `vi.clearAllMocks()` can't reset it; defaults unblocked.
const gateMock = vi.hoisted(() => ({
  value: { protocol: null as string | null, aave: null as string | null },
}));
vi.mock("@/hooks/useProtocolGate", () => ({
  useProtocolGateState: () => gateMock.value,
}));

vi.mock("@/config/network", () => ({
  configureBabylonConfig: vi.fn(),
  getETHChain: vi.fn(() => ({ id: 11155111 })),
  // Reached transitively: the resume broadcast's RFC-006 key resolution pulls
  // in the shared ETHClient, which reads the RPC config at construction.
  getNetworkConfigETH: vi.fn(() => ({ rpcUrl: "http://localhost:8545" })),
}));

const mockVerifyResumeParticipantKeys = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
);
const mockVerifyResumePayoutScripts = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
);
vi.mock("@/services/vault/verifyResumeParticipantKeys", () => ({
  verifyResumeParticipantKeys: mockVerifyResumeParticipantKeys,
  verifyResumePayoutScripts: mockVerifyResumePayoutScripts,
}));

// Position-capacity gate. Default: the position has room and funds just the
// selected vault, so the pre-existing broadcast tests are unaffected. The
// gate's own reads are covered by positionCapacity.test.ts.
const mockAssertResumePositionCapacity = vi.hoisted(() =>
  vi.fn(async ({ vaultId }: { vaultId: Hex }) => [vaultId]),
);
vi.mock("@/services/vault/positionCapacity", () => ({
  assertResumePositionCapacity: mockAssertResumePositionCapacity,
}));

// `captureFunnelFailure` reaches the logger through this barrel, so mocking it
// here intercepts the capture. `event` must be present: handleActivation's
// success path calls logger.event, and omitting it would fail the happy paths.
const mockLoggerError = vi.hoisted(() => vi.fn());
vi.mock("@/infrastructure", () => ({
  logger: {
    error: mockLoggerError,
    event: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
  },
}));

const mockTrackEvent = vi.hoisted(() => vi.fn());
vi.mock("@/infrastructure/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/infrastructure/analytics")>()),
  trackEvent: mockTrackEvent,
}));

vi.mock("@babylonlabs-io/ts-sdk/tbv/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@babylonlabs-io/ts-sdk/tbv/core")>()),
  ensureHexPrefix: vi.fn((v: string) => (v.startsWith("0x") ? v : `0x${v}`)),
  processPublicKeyToXOnly: vi.fn((v: string) => v.replace(/^0x/, "")),
}));

vi.mock("@babylonlabs-io/ts-sdk/tbv/core/utils", () => ({
  calculateBtcTxHash: mockCalculateBtcTxHash,
  UtxoNotAvailableError: class UtxoNotAvailableError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "UtxoNotAvailableError";
    }
  },
}));

// Withdraw's Bitcoin proof, proven by default; the not-proven branch tests
// override it once. The proof itself is tested in clients/btc and the SDK.
const mockProvePeginSpendsHtlc = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ status: "proven" }),
);
vi.mock("@/clients/btc/outspend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/btc/outspend")>()),
  provePeginSpendsHtlc: mockProvePeginSpendsHtlc,
}));
const MEMPOOL_API_URL = "https://mempool.test/api";
vi.mock("@/clients/btc/config", () => ({
  getMempoolApiUrl: () => "https://mempool.test/api",
}));

vi.mock("@/clients/eth-contract/btc-vault-registry/query", () => ({
  getVaultFromChainWithGrace: vi.fn(() =>
    Promise.resolve({
      prePeginTxHash: "0xmatching_pre_pegin_hash",
      hashlock: "0xonchain_hashlock",
      // ETH block the registration mined at. Feeds the finality gate; the
      // default pairs with a far-ahead tip so the common case (a deposit
      // registered long ago) takes the no-wait fast path.
      createdAt: 1_000n,
      offchainParamsVersion: 7,
    }),
  ),
}));

// Ethereum finality gate. Default: already final, so the gate is a no-op and
// the pre-existing broadcast tests are unaffected. The gate's own tests drive
// these two directly.
vi.mock("@/services/vault/ethConfirmationGate", () => ({
  waitForEthRegistrationDepth: vi.fn(async () => ({
    confirmations: 8,
    basicInfo: MATCHING_BASIC_INFO,
  })),
}));

// Fresh on-chain pause read used by the activation preflight. Holder so tests
// can simulate a pause landing in the stale-gate window (cached gate unblocked,
// fresh read paused). Defaults unblocked.
const onChainPauseMock = vi.hoisted(() => ({
  value: { protocol: null, aave: null } as {
    protocol: string | null;
    aave: string | null;
  } | null,
}));
const mockAssertVaultCoreVersionSupported = vi.hoisted(() => vi.fn());
mockAssertVaultCoreVersionSupported.mockResolvedValue(undefined);
vi.mock("@/utils/vaultCoreVersionSupport", () => ({
  assertVaultCoreVersionSupported: mockAssertVaultCoreVersionSupported,
}));

vi.mock("@/clients/eth-contract/pause-state/query", () => ({
  getOnChainPauseState: () => Promise.resolve(onChainPauseMock.value),
}));

const btcActionWallet = vi.hoisted(() => ({ connected: true, open: vi.fn() }));
beforeEach(() => {
  btcActionWallet.connected = true;
  btcActionWallet.open.mockClear();
});

vi.mock("@babylonlabs-io/wallet-connector/btc-eth", () => ({
  useWidgetState: () => ({ visible: false }),
  useBTCWallet: () => ({ connected: btcActionWallet.connected }),
  useWalletConnect: () => ({ connected: true, open: btcActionWallet.open }),
  getSharedWagmiConfig: vi.fn(() => ({})),
  useChainConnector: vi.fn(makeDefaultChainConnector),
}));

vi.mock("@/context/wallet", () => ({
  useBTCWallet: () => ({ connected: btcActionWallet.connected }),
}));

vi.mock("wagmi/actions", () => ({
  getAccount: vi.fn(),
  getWalletClient: vi.fn(),
  switchChain: vi.fn(),
}));

vi.mock("@/services/vault", () => ({
  assertUtxosAvailable: vi.fn().mockResolvedValue(undefined),
  broadcastPrePeginTransaction: vi.fn().mockResolvedValue("btcTxHash123"),
  fetchVaultById: vi.fn(),
  UtxoNotAvailableError: class UtxoNotAvailableError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "UtxoNotAvailableError";
    }
  },
}));

const mockGetPeginActivationDelay = vi.hoisted(() =>
  vi.fn().mockResolvedValue(0n),
);
// Activation ceiling and ack window. Defaults are wide windows so every
// pre-existing activation and broadcast test clears its margin unchanged; the
// deadline and ack-window tests drive them directly.
const WIDE_PROTOCOL_PARAMS = vi.hoisted(() => ({
  pegInActivationTimeout: 10_000n,
  pegInAckTimeout: 10_000n,
}));
const mockGetTBVProtocolParams = vi.hoisted(() =>
  vi.fn().mockResolvedValue(WIDE_PROTOCOL_PARAMS),
);
// The vault's stamped offchain params: `minPrepeginDepth` sizes the ack
// window's broadcast margin (depth 6 → 425 blocks).
const mockGetOffchainParamsByVersion = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ minPrepeginDepth: 6 }),
);
vi.mock("@/clients/eth-contract/sdk-readers", () => ({
  getVaultRegistryReader: vi.fn(),
  getProtocolParamsReader: vi.fn().mockResolvedValue({
    getPeginActivationDelay: mockGetPeginActivationDelay,
    getTBVProtocolParams: mockGetTBVProtocolParams,
    getOffchainParamsByVersion: mockGetOffchainParamsByVersion,
  }),
}));

const mockGetBlockNumber = vi.hoisted(() => vi.fn().mockResolvedValue(1_000n));
const mockHeadAgeSeconds = vi.hoisted(() => ({ value: 0n }));
vi.mock("@/clients/eth-contract/client", () => ({
  ethClient: {
    // The head is read as a block with a timestamp. Tests set the number
    // through `mockGetBlockNumber`; the timestamp is "now" unless a test
    // sets `mockHeadAgeSeconds` to simulate a node that is behind.
    getPublicClient: () => ({
      getBlock: async () => ({
        number: await mockGetBlockNumber(),
        timestamp:
          BigInt(Math.floor(Date.now() / 1000)) - mockHeadAgeSeconds.value,
      }),
    }),
  },
}));

vi.mock("@/services/vault/vaultActivationService", () => ({
  activateVaultWithSecret: vi.fn(),
  activateVaultWithSecretAndRedeem: vi.fn(),
  activationAddedCollateral: vi.fn(() => true),
  activationRedeemedForDepositor: vi.fn(() => false),
}));

vi.mock("@/services/vault/activationRedeemReasonFromReveal", () => ({
  activationRedeemReasonFromReveal: vi.fn(() => ({ kind: "cap_exceeded" })),
}));

vi.mock("@/services/vault/rebuildDepositTerms", () => ({
  rebuildDepositTerms: vi.fn(),
  verifyResumeHtlcOutputs: vi.fn(),
}));

vi.mock("@/services/vault/resolveFundedTxFee", () => ({
  resolveFundedTxFeeAndUtxos: vi.fn(),
}));

vi.mock(
  "@/services/vault/vaultPeginBroadcastService",
  async (importOriginal) => ({
    assertConnectedDepositorBtcKey: (
      await importOriginal<
        typeof import("@/services/vault/vaultPeginBroadcastService")
      >()
    ).assertConnectedDepositorBtcKey,
    utxosToExpectedRecord: vi.fn(() => ({})),
  }),
);

vi.mock("@/models/peginStateMachine", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/models/peginStateMachine")>();
  return {
    ...actual,
    getNextLocalStatus: vi.fn(() => "CONFIRMING"),
    PeginAction: {
      SIGN_AND_BROADCAST_TO_BITCOIN: "SIGN_AND_BROADCAST_TO_BITCOIN",
      ACTIVATE_VAULT: "ACTIVATE_VAULT",
    },
    LocalStorageStatus: {
      PENDING: "PENDING",
      PAYOUT_SIGNED: "PAYOUT_SIGNED",
      CONFIRMING: "CONFIRMING",
    },
  };
});

const mockFetchVaultById = vi.mocked(fetchVaultById);
const mockBroadcastPrePeginTransaction = vi.mocked(
  broadcastPrePeginTransaction,
);
const mockGetVaultFromChain = vi.mocked(getVaultFromChainWithGrace);
const mockGetVaultRegistryReader = vi.mocked(getVaultRegistryReader);
const mockActivateVaultWithSecret = vi.mocked(activateVaultWithSecret);
const mockWaitForEthRegistrationDepth = vi.mocked(waitForEthRegistrationDepth);
const mockAssertUtxosAvailable = vi.mocked(assertUtxosAvailable);
const mockActivateVaultWithSecretAndRedeem = vi.mocked(
  activateVaultWithSecretAndRedeem,
);

/**
 * Build a fake reader that returns a combined basic+protocol payload from
 * `getVaultData` (the single read used by `handleActivation`).
 * Defaults `basicInfo` to `status: VERIFIED` so existing happy-path tests
 * pass the on-chain status precondition unchanged. The on-chain depositor BTC
 * key is filled in unless a test sets it, since the activation reads it before
 * every reveal.
 */
function readerReturning(
  protocolInfo: Record<string, unknown>,
  basicInfo: Record<string, unknown> = {
    status: OnChainBtcVaultStatus.VERIFIED,
    // Registration block. With the default tip and timeout this leaves the
    // activation window wide open, so the deadline gate is a no-op here.
    createdAt: 1_000n,
  },
): ReturnType<typeof getVaultRegistryReader> {
  const completeProtocolInfo = { htlcVout: 0, ...protocolInfo };
  const completeBasicInfo = {
    depositorBtcPubKey: `0x${DEPOSITOR_BTC_KEY}`,
    ...basicInfo,
  };
  return {
    getVaultData: vi.fn().mockResolvedValue({
      basic: completeBasicInfo,
      protocol: completeProtocolInfo,
    }),
    getVaultProtocolInfo: vi.fn().mockResolvedValue(completeProtocolInfo),
    getVaultBasicInfo: vi.fn().mockResolvedValue(completeBasicInfo),
  } as unknown as ReturnType<typeof getVaultRegistryReader>;
}

// Local copy produced by WASM — no 0x prefix
const TRUSTED_TX_HEX = "70736274ff...trustedtx";
// Same transaction as returned by the indexer (viem Hex always has 0x prefix)
const GRAPHQL_TX_HEX = `0x${TRUSTED_TX_HEX}`;
// A genuinely different transaction returned by a compromised indexer
const ATTACKER_TX_HEX = "0x70736274ff...attackertx";

const baseVault = {
  unsignedPrePeginTx: GRAPHQL_TX_HEX,
  depositorBtcPubkey: "0xdepositorBtcPubkey",
  peginTxHash: "0xabcd1234",
  status: ContractStatus.PENDING,
};

const basePendingPegin = {
  id: "0xvaultId" as Hex,
  timestamp: Date.now(),
  status: "PENDING" as never,
  peginTxHash: "0xpeginTxHash" as Hex,
  unsignedTxHex: TRUSTED_TX_HEX,
  buildOffchainParamsVersion: 7,
  buildAppVaultKeepersVersion: 3,
  buildUniversalChallengersVersion: 5,
  buildVaultCoreVersion: 1,
};

// Default on-chain reader response that matches `basePendingPegin`'s build
// versions exactly — happy-path tests use this; drift tests override it.
function makeMatchingProtocolInfoBatch() {
  return vi.fn().mockResolvedValue([
    {
      offchainParamsVersion: basePendingPegin.buildOffchainParamsVersion,
      appVaultKeepersVersion: basePendingPegin.buildAppVaultKeepersVersion,
      universalChallengersVersion:
        basePendingPegin.buildUniversalChallengersVersion,
      vaultCoreVersion: basePendingPegin.buildVaultCoreVersion,
    },
  ]);
}

const baseBroadcastParams = {
  vaultId: "0xvaultId" as Hex,
  batchVaultIds: ["0xvaultId" as Hex],
  depositorEthAddress: "0xconnected_depositor",
  onRefetchActivities: vi.fn(),
  onShowSuccessModal: vi.fn(),
};
const MATCHING_BASIC_INFO = {
  status: OnChainBtcVaultStatus.PENDING,
  depositor: baseBroadcastParams.depositorEthAddress,
  depositorBtcPubKey: `0x${DEPOSITOR_BTC_KEY}`,
  // Registration block, as the finality gate's final observation reports it.
  // Equal to the default head, so the ack window is wide open.
  createdAt: 1_000n,
  // Read by the position-capacity gate.
  amount: 100_000n,
  applicationEntryPoint: "0xaave_adapter",
};

// Re-assert the default connector before EVERY test so a describe that
// overrides useChainConnector's return value cannot leak a stale wallet into
// later tests. Idempotent for tests that never override it. The broadcast
// default is re-asserted for the same reason: a test whose broadcast mock is
// never reached must not leak that mock.
beforeEach(() => {
  mockBroadcastPrePeginTransaction.mockResolvedValue("btcTxHash123");
  vi.mocked(getAccount).mockReturnValue({
    address: baseBroadcastParams.depositorEthAddress,
  } as never);
  mockGetPublicKeyHex.mockResolvedValue(DEPOSITOR_BTC_KEY);
  mockWaitForEthRegistrationDepth.mockResolvedValue({
    confirmations: 8,
    basicInfo: MATCHING_BASIC_INFO,
  } as never);
  vi.mocked(useChainConnector).mockImplementation(
    makeDefaultChainConnector as never,
  );
  // The chain-head and protocol-parameter reads feed the broadcast ack-window
  // gate as well as the activation gates, so a describe that narrows them
  // must not leak into the broadcast tests that follow it. `mockReset` also
  // drops one-shot values a test queued but never consumed.
  mockGetBlockNumber.mockReset().mockResolvedValue(1_000n);
  mockProvePeginSpendsHtlc.mockReset().mockResolvedValue({ status: "proven" });
  // A Withdraw test sets this true for the whole test; it must not leak.
  vi.mocked(activationRedeemedForDepositor).mockReset().mockReturnValue(false);
  mockHeadAgeSeconds.value = 0n;
  mockGetTBVProtocolParams.mockResolvedValue(WIDE_PROTOCOL_PARAMS);
  mockGetOffchainParamsByVersion.mockResolvedValue({ minPrepeginDepth: 6 });
  mockAssertResumePositionCapacity.mockImplementation(
    async ({ vaultId }: { vaultId: Hex }) => [vaultId],
  );
  mockVerifyResumePayoutScripts.mockResolvedValue(undefined);
});

describe("useVaultActions — handleBroadcast transaction integrity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCalculateBtcTxHash.mockReturnValue("0xmatching_pre_pegin_hash");
    mockGetVaultFromChain.mockResolvedValue({
      prePeginTxHash: "0xmatching_pre_pegin_hash",
      hashlock: "0xonchain_hashlock",
      status: OnChainBtcVaultStatus.PENDING,
    } as never);
    // Default reader: on-chain versions exactly match the build versions in
    // `basePendingPegin`. Tests that exercise drift override this per-case.
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: makeMatchingProtocolInfoBatch(),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);
    mockVerifyResumeParticipantKeys.mockResolvedValue(undefined);
  });

  it("broadcasts using local tx when it matches GraphQL", async () => {
    mockFetchVaultById.mockResolvedValue(baseVault as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError).toBeNull();
    expect(mockGetVaultFromChain).toHaveBeenCalledWith(
      "0xvaultId",
      expect.any(AbortSignal),
    );
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ unsignedTxHex: TRUSTED_TX_HEX }),
    );
  });

  it("requires an explicit broadcast retry after BTC reconnects", async () => {
    btcActionWallet.connected = false;
    mockFetchVaultById.mockResolvedValue(baseVault as never);
    vi.mocked(useChainConnector).mockReturnValue(null);
    const { result, rerender } = renderHook(() => useVaultActions());

    await act(() => result.current.handleBroadcast(baseBroadcastParams));

    expect(result.current.broadcastError).toBe(
      COPY.deposit.errors.walletNotConnected,
    );
    expect(result.current.broadcasting).toBe(false);
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
    expect(baseBroadcastParams.onShowSuccessModal).not.toHaveBeenCalled();

    expect(btcActionWallet.open).toHaveBeenCalledWith("BTC");
    expect(mockFetchVaultById).not.toHaveBeenCalled();
    btcActionWallet.connected = true;
    vi.mocked(useChainConnector).mockImplementation(
      makeDefaultChainConnector as never,
    );
    await act(() => rerender());

    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();

    await act(() => result.current.handleBroadcast(baseBroadcastParams));

    expect(result.current.broadcastError).toBeNull();
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
    expect(baseBroadcastParams.onShowSuccessModal).toHaveBeenCalledTimes(1);
    expect(baseBroadcastParams.onRefetchActivities).toHaveBeenCalledTimes(1);
  });

  it("throws when local tx hex differs from GraphQL tx hex", async () => {
    mockFetchVaultById.mockResolvedValue({
      ...baseVault,
      unsignedPrePeginTx: ATTACKER_TX_HEX,
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError?.body).toContain(
      "differs from the copy stored in this browser",
    );
  });

  it("throws when cached local tx matches GraphQL but mismatches on-chain hash", async () => {
    mockFetchVaultById.mockResolvedValue(baseVault as never);
    mockGetVaultFromChain.mockResolvedValue({
      prePeginTxHash: "0xonchain_hash",
      offchainParamsVersion: 7,
      appVaultKeepersVersion: 3,
      universalChallengersVersion: 5,
      vaultProvider: "0xvaultProvider" as `0x${string}`,
    } as never);

    mockCalculateBtcTxHash.mockReturnValue("0xdifferent_hash");

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError?.body).toContain(
      "does not match the hash stored on-chain",
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
  });

  it("rejects broadcast when vault status is not PENDING", async () => {
    mockFetchVaultById.mockResolvedValue({
      ...baseVault,
      status: ContractStatus.EXPIRED,
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError?.body).toContain("EXPIRED");
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  it("rejects broadcast when vault has already progressed past PENDING", async () => {
    mockFetchVaultById.mockResolvedValue({
      ...baseVault,
      status: ContractStatus.VERIFIED,
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError?.body).toContain("VERIFIED");
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  // Regression: a poisoned/lagging indexer can report PENDING while the
  // contract has already moved off PENDING. The integrity hash check passes
  // (prePeginTxHash doesn't change across status transitions), so the
  // on-chain status read is the load-bearing gate that prevents BTC from
  // being signed and broadcast into a flow that can no longer activate.
  it("refuses to broadcast when GraphQL says PENDING but on-chain status is EXPIRED", async () => {
    mockFetchVaultById.mockResolvedValue(baseVault as never);
    mockGetVaultFromChain.mockResolvedValue({
      prePeginTxHash: "0xmatching_pre_pegin_hash",
      hashlock: "0xonchain_hashlock",
      status: OnChainBtcVaultStatus.EXPIRED,
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError?.body).toMatch(/on-chain.*EXPIRED/);
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
  });

  // The on-chain BTCVaultStatus enum has Expired = 4. The app-side
  // `ContractStatus` enum reassigns 4 to LIQUIDATED (indexer-only), so a
  // naive `ContractStatus[status]` lookup mislabels on-chain Expired as
  // LIQUIDATED — sending users / support down the wrong recovery path.
  // handleBroadcast must use the on-chain label, not the app-side one.
  it("labels on-chain status 4 as EXPIRED (not LIQUIDATED) in the broadcast error", async () => {
    mockFetchVaultById.mockResolvedValue(baseVault as never);
    mockGetVaultFromChain.mockResolvedValue({
      prePeginTxHash: "0xmatching_pre_pegin_hash",
      hashlock: "0xonchain_hashlock",
      // 4 = on-chain BTCVaultStatus.Expired
      status: 4,
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError?.body).toContain("EXPIRED");
    expect(result.current.broadcastError?.body).not.toContain("LIQUIDATED");
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });
});

// Resume broadcasts must re-assert the three on-chain versions against the
// values used to build the BTC scripts in `unsignedTxHex`. Comparing
// against the current local config would miss the case where both
// on-chain and local config rotated to N+1 while the BTC scripts stayed
// at N. The expected* args therefore come from the persisted
// `PendingPeginRequest`, not from runtime state.
describe("useVaultActions — handleBroadcast version drift guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCalculateBtcTxHash.mockReturnValue("0xmatching_pre_pegin_hash");
    mockFetchVaultById.mockResolvedValue(baseVault as never);
    // status: PENDING so the broadcast-status precondition (which runs before
    // the version check this describe block exercises) lets execution reach
    // the version drift logic.
    mockGetVaultFromChain.mockResolvedValue({
      prePeginTxHash: "0xmatching_pre_pegin_hash",
      hashlock: "0xonchain_hashlock",
      status: OnChainBtcVaultStatus.PENDING,
    } as never);
  });

  it("aborts before signing when the stamped vaultCoreVersion is unsupported by this build", async () => {
    mockAssertVaultCoreVersionSupported.mockRejectedValueOnce(
      new Error(
        "This deposit requires a newer version of the app. Please refresh the page and try again — if the issue persists, an updated release is on its way.",
      ),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleBroadcast(baseBroadcastParams);
    });

    expect(result.current.broadcastError?.body).toMatch(
      /requires a newer version of the app/,
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  it("aborts resume broadcast when on-chain offchainParamsVersion drifted", async () => {
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: vi.fn().mockResolvedValue([
        {
          offchainParamsVersion:
            basePendingPegin.buildOffchainParamsVersion + 1,
          appVaultKeepersVersion: basePendingPegin.buildAppVaultKeepersVersion,
          universalChallengersVersion:
            basePendingPegin.buildUniversalChallengersVersion,
        },
      ]),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.versionMismatch,
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
  });

  it("aborts resume broadcast when on-chain appVaultKeepersVersion drifted", async () => {
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: vi.fn().mockResolvedValue([
        {
          offchainParamsVersion: basePendingPegin.buildOffchainParamsVersion,
          appVaultKeepersVersion:
            basePendingPegin.buildAppVaultKeepersVersion + 1,
          universalChallengersVersion:
            basePendingPegin.buildUniversalChallengersVersion,
        },
      ]),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.versionMismatch,
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
  });

  it("aborts resume broadcast when on-chain universalChallengersVersion drifted", async () => {
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: vi.fn().mockResolvedValue([
        {
          offchainParamsVersion: basePendingPegin.buildOffchainParamsVersion,
          appVaultKeepersVersion: basePendingPegin.buildAppVaultKeepersVersion,
          universalChallengersVersion:
            basePendingPegin.buildUniversalChallengersVersion + 1,
        },
      ]),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.versionMismatch,
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
  });

  it("broadcasts when all three stored build versions match on-chain", async () => {
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: makeMatchingProtocolInfoBatch(),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError).toBeNull();
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
  });

  // Cross-device resume / Safe async / cleared storage: no local record
  // exists, so the resume path falls back to the indexer's tx — already
  // verified against the on-chain prePeginTxHash above. Broadcasting is safe
  // on the strength of that match; with no local build versions tied to the
  // tx, the on-chain version check is skipped rather than refusing.
  it("broadcasts on the on-chain hash match when no local pendingPegin is available, skipping the version check", async () => {
    const getProtocolInfoBatch = makeMatchingProtocolInfoBatch();
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch,
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        // No pendingPegin: cross-device / Safe-async resume case.
      });
    });

    expect(result.current.broadcastError).toBeNull();
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
    expect(getProtocolInfoBatch).not.toHaveBeenCalled();
  });

  // The indexer's depositor key is untrusted. Resume signs with the key the
  // contract registered.
  it("broadcasts with the on-chain depositorBtcPubKey, not the indexer key, when no local pendingPegin is available", async () => {
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast(baseBroadcastParams);
    });

    expect(result.current.broadcastError).toBeNull();
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ depositorBtcPubkey: DEPOSITOR_BTC_KEY }),
    );
  });

  it("broadcasts with the on-chain depositorBtcPubKey when the indexer omits the key and no local pendingPegin is available", async () => {
    mockFetchVaultById.mockResolvedValue({
      ...baseVault,
      depositorBtcPubkey: "",
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast(baseBroadcastParams);
    });

    expect(result.current.broadcastError).toBeNull();
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ depositorBtcPubkey: DEPOSITOR_BTC_KEY }),
    );
  });

  // With no local record, the contract hash must still bind the transaction.
  it("refuses the no-record broadcast when the on-chain prePeginTxHash mismatches", async () => {
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: makeMatchingProtocolInfoBatch(),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);
    // Indexer-served tx hashes to the beforeEach default
    // ("0xmatching_pre_pegin_hash"); make the on-chain commitment differ.
    mockGetVaultFromChain.mockResolvedValue({
      prePeginTxHash: "0xonchain_hash_that_differs",
      hashlock: "0xonchain_hashlock",
      status: OnChainBtcVaultStatus.PENDING,
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        // No pendingPegin: relaxed no-anchor path.
      });
    });

    expect(result.current.broadcastError?.body).toContain(
      "does not match the hash stored on-chain",
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
  });

  // An entry whose `unsignedTxHex === ""` carries no local tx, so the resume
  // path broadcasts the indexer's tx (verified against on-chain prePeginTxHash
  // above). Any stored build versions are floating — not tied to that tx — so
  // the version check is skipped and broadcast proceeds on the hash match.
  it("broadcasts the indexer tx and skips the version check when pendingPegin has empty unsignedTxHex", async () => {
    const getProtocolInfoBatch = makeMatchingProtocolInfoBatch();
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch,
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin, unsignedTxHex: "" },
      });
    });

    expect(result.current.broadcastError).toBeNull();
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
    expect(getProtocolInfoBatch).not.toHaveBeenCalled();
  });

  // When we fall back to the indexer tx (empty local unsignedTxHex), the
  // locally stored selectedUTXOs are NOT guaranteed to be that tx's inputs.
  // Passing them as trusted `expectedUtxos` would make broadcast throw on
  // any input they don't cover, recreating a dead-end. We must ignore them
  // and let the broadcast resolve inputs from the mempool (expectedUtxos
  // undefined).
  it("ignores stale local UTXOs and uses the mempool fallback when broadcasting the indexer tx", async () => {
    const getProtocolInfoBatch = makeMatchingProtocolInfoBatch();
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch,
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: {
          ...basePendingPegin,
          unsignedTxHex: "",
          selectedUTXOs: [
            {
              txid: "abc123",
              vout: 0,
              value: "100000",
              scriptPubKey: "0014abcdef",
            },
          ],
        },
      });
    });

    expect(result.current.broadcastError).toBeNull();
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ expectedUtxos: undefined }),
    );
  });

  // Legacy entry: a local tx is present but predates the build-version fields.
  // The tx is verified against on-chain prePeginTxHash above, so broadcast
  // proceeds; the version check is skipped because the versions are absent.
  it("broadcasts and skips the version check when a local tx is present but build versions are missing", async () => {
    const getProtocolInfoBatch = makeMatchingProtocolInfoBatch();
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch,
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: {
          ...basePendingPegin,
          buildOffchainParamsVersion: undefined,
          buildAppVaultKeepersVersion: undefined,
          buildUniversalChallengersVersion: undefined,
        },
      });
    });

    expect(result.current.broadcastError).toBeNull();
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
    expect(getProtocolInfoBatch).not.toHaveBeenCalled();
  });

  // Mirrors the inline deposit path's cleanup: a confirmed mismatch
  // means this entry can never be safely broadcast, so the in-app
  // Broadcast button must stop offering it and the selectedUTXOs must
  // be freed for new deposits.
  it("removes the pending entry when on-chain version drift is confirmed on resume", async () => {
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: vi.fn().mockResolvedValue([
        {
          offchainParamsVersion:
            basePendingPegin.buildOffchainParamsVersion + 1,
          appVaultKeepersVersion: basePendingPegin.buildAppVaultKeepersVersion,
          universalChallengersVersion:
            basePendingPegin.buildUniversalChallengersVersion,
        },
      ]),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const removePendingPegin = vi.fn();
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
        removePendingPegin,
      });
    });

    expect(removePendingPegin).toHaveBeenCalledTimes(1);
    expect(removePendingPegin).toHaveBeenCalledWith(
      baseBroadcastParams.vaultId,
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  it("removes every batch sibling's pending entry when version drift is confirmed on resume", async () => {
    // The clicked vault may resume on a sibling's record, so removing only
    // the clicked vault's entry would leave the drifted record in place and
    // every retry would fail the same way.
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: vi.fn().mockResolvedValue([
        {
          offchainParamsVersion:
            basePendingPegin.buildOffchainParamsVersion + 1,
          appVaultKeepersVersion: basePendingPegin.buildAppVaultKeepersVersion,
          universalChallengersVersion:
            basePendingPegin.buildUniversalChallengersVersion,
        },
      ]),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const removePendingPegin = vi.fn();
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        batchVaultIds: ["0xsiblingId", "0xvaultId"] as Hex[],
        pendingPegin: { ...basePendingPegin, id: "0xsiblingId" },
        removePendingPegin,
      });
    });

    expect(removePendingPegin).toHaveBeenCalledTimes(2);
    expect(removePendingPegin).toHaveBeenCalledWith("0xsiblingId");
    expect(removePendingPegin).toHaveBeenCalledWith("0xvaultId");
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  // Transient RPC failures must keep the entry — the user should be
  // able to retry once the RPC recovers. Only a confirmed mismatch
  // clears it.
  it("keeps the pending entry when the resume version check throws a transient (non-mismatch) error", async () => {
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: vi
        .fn()
        .mockRejectedValue(new Error("eth_call failed: connection reset")),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const removePendingPegin = vi.fn();
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
        removePendingPegin,
      });
    });

    expect(result.current.broadcastError?.body).toContain("eth_call failed");
    expect(removePendingPegin).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  // The key stamp is the guard's only real precondition. A record that carries
  // the stamp but predates the build-version fields must still be checked —
  // the versions say nothing about whether an operator rotated.
  it("runs the RFC-006 key guard when the stamp is present but build versions are missing", async () => {
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: {
          ...basePendingPegin,
          buildOffchainParamsVersion: undefined,
          buildAppVaultKeepersVersion: undefined,
          buildUniversalChallengersVersion: undefined,
          buildParticipantOperationKeys: {
            vaultProvider: "aa".repeat(32),
            vaultKeepers: ["bb".repeat(32)],
            universalChallengers: ["cc".repeat(32)],
          },
        },
      });
    });

    expect(mockVerifyResumeParticipantKeys).toHaveBeenCalledTimes(1);
    expect(result.current.broadcastError).toBeNull();
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
  });

  // Key drift must NOT clear the entry. The stamp it holds is the only thing
  // that makes this guard re-fire; without it the next attempt finds no local
  // copy, falls back to the indexer's transaction, passes the prePeginTxHash
  // check — it is the registered transaction — and broadcasts the Pre-PegIn
  // this just refused, locking BTC until the refund timelock.
  it("keeps the pending entry when the RFC-006 key guard reports drift", async () => {
    const drift = new Error(
      "Aborting Pre-PegIn broadcast: the vault keeper set changed since this deposit was built",
    );
    drift.name = "ParticipantKeyDriftError";
    mockVerifyResumeParticipantKeys.mockRejectedValue(drift);

    const removePendingPegin = vi.fn();
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: {
          ...basePendingPegin,
          buildParticipantOperationKeys: {
            vaultProvider: "aa".repeat(32),
            vaultKeepers: ["bb".repeat(32)],
            universalChallengers: ["cc".repeat(32)],
          },
        },
        removePendingPegin,
      });
    });

    expect(removePendingPegin).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(result.current.broadcastError).toBeTruthy();
  });

  it("does not broadcast when the selected vault's payout scripts are refused, even without a key stamp", async () => {
    // The guard must also check the vault being resumed, not only its siblings.
    const SIBLING_VAULT_ID = `0x${"22".repeat(32)}` as Hex;
    const refused = new Error(
      "Aborting Pre-PegIn broadcast: an operator payout script registered for this vault is not a standard output type this app can verify",
    );
    refused.name = "UnsupportedPayoutScriptError";
    mockAssertResumePositionCapacity.mockResolvedValueOnce([
      baseBroadcastParams.vaultId,
      SIBLING_VAULT_ID,
    ]);
    mockVerifyResumePayoutScripts.mockImplementation(
      async ({ vaultIds }: { vaultIds: readonly Hex[] }) => {
        if (vaultIds.includes(baseBroadcastParams.vaultId)) throw refused;
      },
    );
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: makeMatchingProtocolInfoBatch(),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const removePendingPegin = vi.fn();
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
        removePendingPegin,
      });
    });

    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(removePendingPegin).not.toHaveBeenCalled();
    expect(result.current.broadcastError).toBeTruthy();
  });

  it("does not broadcast when a funded sibling's payout scripts are refused, even without a key stamp", async () => {
    // The guard checks every vault the broadcast funds, not only the selected
    // one, and runs on every resume, including cross-device ones with no local
    // stamp, so the BTC is never funded into a vault whose payout presign
    // would refuse.
    const SIBLING_VAULT_ID = `0x${"22".repeat(32)}` as Hex;
    const refused = new Error(
      "Aborting Pre-PegIn broadcast: an operator payout script registered for this vault is not a standard output type this app can verify",
    );
    refused.name = "UnsupportedPayoutScriptError";
    mockAssertResumePositionCapacity.mockResolvedValueOnce([
      baseBroadcastParams.vaultId,
      SIBLING_VAULT_ID,
    ]);
    mockVerifyResumePayoutScripts.mockImplementation(
      async ({ vaultIds }: { vaultIds: readonly Hex[] }) => {
        if (vaultIds.includes(SIBLING_VAULT_ID)) throw refused;
      },
    );
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: makeMatchingProtocolInfoBatch(),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const removePendingPegin = vi.fn();
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
        removePendingPegin,
      });
    });

    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(removePendingPegin).not.toHaveBeenCalled();
    expect(result.current.broadcastError).toBeTruthy();
  });
});

// Resume binds both wallets to the contract record, not to the indexer. The
// hook checks them before the broadcast; the service re-reads the Bitcoin key
// before it signs.
describe("useVaultActions — handleBroadcast depositor wallet binding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCalculateBtcTxHash.mockReturnValue("0xmatching_pre_pegin_hash");
    mockGetVaultFromChain.mockResolvedValue({
      prePeginTxHash: "0xmatching_pre_pegin_hash",
      hashlock: "0xonchain_hashlock",
      status: OnChainBtcVaultStatus.PENDING,
    } as never);
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: makeMatchingProtocolInfoBatch(),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);
    mockVerifyResumeParticipantKeys.mockResolvedValue(undefined);
    mockFetchVaultById.mockResolvedValue(baseVault as never);
  });

  it("refuses when the live ETH account is not the on-chain depositor", async () => {
    mockWaitForEthRegistrationDepth.mockResolvedValue({
      confirmations: 8,
      basicInfo: { ...MATCHING_BASIC_INFO, depositor: "0xother_depositor" },
    } as never);

    const { result } = renderHook(() => useVaultActions());
    await act(() => result.current.handleBroadcast(baseBroadcastParams));

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.wrongDepositorWallet,
    );
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.any(DepositorWalletMismatchError),
      expect.anything(),
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
  });

  it("refuses when the action's depositorEthAddress is not the live ETH account", async () => {
    const { result } = renderHook(() => useVaultActions());
    await act(() =>
      result.current.handleBroadcast({
        ...baseBroadcastParams,
        depositorEthAddress: "0xother_depositor",
      }),
    );

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.wrongDepositorWallet,
    );
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.any(DepositorWalletMismatchError),
      expect.anything(),
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
  });

  it("refuses when the connected BTC key is not the on-chain depositorBtcPubKey", async () => {
    mockGetPublicKeyHex.mockResolvedValue(OTHER_BTC_KEY);

    const { result } = renderHook(() => useVaultActions());
    await act(() => result.current.handleBroadcast(baseBroadcastParams));

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.wrongDepositorBtcWallet,
    );
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.any(DepositorBtcKeyMismatchError),
      expect.anything(),
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
  });

  it("refuses a contract record with no depositorBtcPubKey before reading the BTC wallet key", async () => {
    mockWaitForEthRegistrationDepth.mockResolvedValue({
      confirmations: 8,
      basicInfo: { ...MATCHING_BASIC_INFO, depositorBtcPubKey: "0x" },
    } as never);

    const { result } = renderHook(() => useVaultActions());
    await act(() => result.current.handleBroadcast(baseBroadcastParams));

    expect(result.current.broadcastError).toMatchObject({
      title: COPY.deposit.errors.defaultTitle,
      body: COPY.deposit.errors.depositorBtcKeyMissing,
    });
    expect(mockGetPublicKeyHex).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
  });

  it("probes BTC wallet liveness before reading the BTC wallet key", async () => {
    const connector = makeDefaultChainConnector();
    connector.connectedWallet.provider.connectWallet.mockRejectedValue(
      new Error("Wallet is locked"),
    );
    // "unisat" is a probe-safe wallet, so the probe calls connectWallet().
    vi.mocked(useChainConnector).mockReturnValue({
      connectedWallet: { ...connector.connectedWallet, id: "unisat" },
    } as never);

    const { result } = renderHook(() => useVaultActions());
    await act(() => result.current.handleBroadcast(baseBroadcastParams));

    expect(result.current.broadcastError).toEqual({
      title: COPY.wallet.liveness.errorTitle,
      body: COPY.wallet.liveness.unresponsive,
    });
    expect(mockGetPublicKeyHex).not.toHaveBeenCalled();
  });

  it("signs with the connected wallet when both wallets match before the broadcast", async () => {
    mockBroadcastPrePeginTransaction.mockImplementationOnce(
      async ({ btcWalletProvider }) =>
        btcWalletProvider.signPsbt(TRUSTED_TX_HEX),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(() => result.current.handleBroadcast(baseBroadcastParams));

    expect(result.current.broadcastError).toBeNull();
    expect(mockSignPsbt).toHaveBeenCalledWith(TRUSTED_TX_HEX);
    expect(
      baseBroadcastParams.onShowSuccessModal,
    ).toHaveBeenCalledExactlyOnceWith({
      confirmedVaultIds: ["0xvaultId"],
    });
  });

  // The hook is unmounted, so it sets no broadcast error.
  it("does not sign when the modal unmounts after the broadcast starts", async () => {
    const { result, unmount } = renderHook(() => useVaultActions());
    mockBroadcastPrePeginTransaction.mockImplementationOnce(
      async ({ btcWalletProvider }) => {
        unmount();
        // Let the abort that the unmount queues run.
        await Promise.resolve();
        return btcWalletProvider.signPsbt(TRUSTED_TX_HEX);
      },
    );

    await act(() => result.current.handleBroadcast(baseBroadcastParams));

    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
    expect(mockSignPsbt).not.toHaveBeenCalled();
    expect(baseBroadcastParams.onShowSuccessModal).not.toHaveBeenCalled();
  });
});

describe("useVaultActions — handleActivation hashlock source", () => {
  // SHA-256 of 0x000000...01 (32-byte preimage)
  const SECRET =
    "0x0000000000000000000000000000000000000000000000000000000000000001";
  const ON_CHAIN_HASHLOCK =
    "0xec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5";

  const baseActivationParams = {
    vaultId: "0xvaultId" as Hex,
    secretHex: SECRET,
    depositorEthAddress: "0xdepositor",
    onRefetchActivities: vi.fn(),
    onShowSuccessModal: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    gateMock.value = { protocol: null, aave: null };
    onChainPauseMock.value = { protocol: null, aave: null };
  });

  it("does not reveal the secret on-chain when a scope is paused", async () => {
    // Activation is an EXIT blocked under Pause (either scope). The guard must
    // short-circuit before any on-chain read or the secret-revealing tx.
    gateMock.value = { protocol: null, aave: "paused" };
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(reader.getVaultData).not.toHaveBeenCalled();
    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
  });

  it("re-checks pause on-chain before revealing the secret (catches a pause in the stale-gate window)", async () => {
    // Cached gate is unblocked, but a FRESH read shows a pause landed while the
    // user sat on the activate screen. The secret must not reach the tx.
    gateMock.value = { protocol: null, aave: null };
    onChainPauseMock.value = { protocol: null, aave: "paused" };
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).not.toBeNull();
  });

  it("uses the on-chain hashlock and never reads the indexer hashlock", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
      minActivationGas: 5_000_000n,
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(reader.getVaultData).toHaveBeenCalledWith("0xvaultId");
    // fetchVaultById must not be called for activation — indexer is untrusted
    // for this validation step.
    expect(mockFetchVaultById).not.toHaveBeenCalled();
    expect(mockActivateVaultWithSecret).toHaveBeenCalledTimes(1);
    expect(result.current.activationError).toBeNull();
  });

  it("rejects an invalid secret using the on-chain hashlock without sending the tx", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      // Different hash — user's secret won't match
      hashlock:
        "0x1111111111111111111111111111111111111111111111111111111111111111",
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(reader.getVaultData).toHaveBeenCalled();
    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toContain(
      "doesn't match this BTCVault",
    );
  });

  it("rejects when on-chain hashlock is missing with a specific diagnostic", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: "0x",
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    // Distinct error from the generic "Invalid secret" path so the user
    // isn't misled into re-entering a correct secret.
    expect(result.current.activationError).toBe(
      COPY.deposit.errors.activationHashlockMissing,
    );
  });

  it("surfaces a vault-not-found error when on-chain depositorSignedPeginTx is empty", async () => {
    // The SDK's `getVaultData` is the one that throws with the
    // "not found on-chain" message when `depositorSignedPeginTx === '0x'`.
    // Mock that directly here rather than relying on the helper to
    // replicate SDK-internal validation.
    mockGetVaultRegistryReader.mockReturnValue({
      getVaultData: vi
        .fn()
        .mockRejectedValue(
          new Error(
            "Vault 0xvaultId not found on-chain or has no pegin transaction",
          ),
        ),
      getVaultProtocolInfo: vi.fn(),
      getVaultBasicInfo: vi.fn(),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    // An empty record is far more often a lagging RPC node than a missing
    // vault, so the copy says "still confirming" rather than asserting the
    // vault is gone — and the raw vault id never reaches the UI.
    expect(result.current.activationError).toBe(
      COPY.deposit.errors.vaultRegistrationNotYetVisible.body,
    );
    expect(result.current.activationError).not.toContain("0xvaultId");
  });

  // Regression: a poisoned/lagging indexer can report VERIFIED while the
  // contract is still PENDING, which would surface the "Activate" button
  // prematurely. handleActivation must read on-chain status and refuse to
  // hand the secret to `activateVaultWithSecret` (and therefore to
  // simulateContract calldata) until the contract itself reports VERIFIED.
  it("refuses to activate when on-chain status is PENDING even if hashlock matches", async () => {
    const reader = readerReturning(
      {
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      },
      { status: OnChainBtcVaultStatus.PENDING },
    );
    mockGetVaultRegistryReader.mockReturnValue(reader);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(reader.getVaultData).toHaveBeenCalledWith("0xvaultId");
    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toContain("PENDING");
  });

  // The on-chain BTCVaultStatus enum has Expired = 4. The app-side
  // `ContractStatus` enum reassigns 4 to LIQUIDATED (indexer-only), so a
  // naive `ContractStatus[status]` lookup mislabels on-chain Expired as
  // LIQUIDATED — sending users / support down the wrong recovery path.
  // handleActivation must use the on-chain label, not the app-side one.
  it("labels on-chain status 4 as EXPIRED (not LIQUIDATED) in the activation error", async () => {
    const reader = readerReturning(
      {
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      },
      // 4 = on-chain BTCVaultStatus.Expired
      { status: 4 },
    );
    mockGetVaultRegistryReader.mockReturnValue(reader);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toContain("EXPIRED");
    expect(result.current.activationError).not.toContain("LIQUIDATED");
  });

  it("forwards the on-chain hashlock and depositor key to activateVaultWithSecret", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
      minActivationGas: 5_000_000n,
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    // The hashlock is the SDK's last gate before calldata; the depositor key
    // is what the gas plan reads the registry's redeem log for.
    expect(mockActivateVaultWithSecret).toHaveBeenCalledWith(
      expect.objectContaining({
        hashlock: ON_CHAIN_HASHLOCK,
        depositorBtcPubKey: canonicalizeBtcPubkey(`0x${DEPOSITOR_BTC_KEY}`),
      }),
    );
  });

  it("reports to onShowSuccessModal whether the activation receipt added collateral", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    const revealResult = {
      transactionHash: "0xtx",
      receipt: { logs: [] },
      minActivationGas: 5_000_000n,
    };
    mockActivateVaultWithSecret.mockResolvedValue(revealResult as never);
    vi.mocked(activationAddedCollateral).mockReturnValueOnce(false);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(activationAddedCollateral).toHaveBeenCalledWith(
      revealResult,
      "0xvaultId",
    );
    expect(activationRedeemReasonFromReveal).not.toHaveBeenCalled();
    expect(baseActivationParams.onShowSuccessModal).toHaveBeenCalledWith({
      collateralAdded: false,
      redeemed: false,
      reason: null,
    });
  });

  it("reports to onShowSuccessModal that the registry redeemed the vault when the receipt proves it", async () => {
    const reader = readerReturning(
      {
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      },
      {
        status: OnChainBtcVaultStatus.VERIFIED,
        createdAt: 1_000n,
        applicationEntryPoint: "0xaave_adapter",
      },
    );
    mockGetVaultRegistryReader.mockReturnValue(reader);
    const revealResult = {
      transactionHash: "0xtx",
      receipt: { logs: [] },
      minActivationGas: 5_000_000n,
    };
    mockActivateVaultWithSecret.mockResolvedValue(revealResult as never);
    vi.mocked(activationAddedCollateral).mockReturnValueOnce(false);
    vi.mocked(activationRedeemedForDepositor).mockReturnValueOnce(true);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(activationRedeemedForDepositor).toHaveBeenCalledWith(
      revealResult,
      "0xvaultId",
      DEPOSITOR_BTC_KEY,
    );
    expect(activationRedeemReasonFromReveal).toHaveBeenCalledTimes(1);
    expect(activationRedeemReasonFromReveal).toHaveBeenCalledWith({
      receipt: revealResult.receipt,
      vaultId: "0xvaultId",
      minActivationGasAtSend: 5_000_000n,
      // The registry's binding for the vault, not a caller-supplied value.
      applicationEntryPoint: "0xaave_adapter",
    });
    expect(baseActivationParams.onShowSuccessModal).toHaveBeenCalledWith({
      collateralAdded: false,
      redeemed: true,
      reason: { kind: "cap_exceeded" },
    });
  });

  it("reads no redeem reason for a Withdraw, which always redeems", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecretAndRedeem.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);
    vi.mocked(activationAddedCollateral).mockReturnValueOnce(false);
    vi.mocked(activationRedeemedForDepositor).mockReturnValue(true);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    expect(activationRedeemReasonFromReveal).not.toHaveBeenCalled();
    expect(baseActivationParams.onShowSuccessModal).toHaveBeenCalledWith({
      collateralAdded: false,
      redeemed: true,
      reason: null,
    });
  });

  it("matches the receipt against the on-chain depositor key in canonical form", async () => {
    const reader = readerReturning(
      { depositorSignedPeginTx: "0xdeadbeef", hashlock: ON_CHAIN_HASHLOCK },
      {
        status: OnChainBtcVaultStatus.VERIFIED,
        createdAt: 1_000n,
        depositorBtcPubKey: `0x${DEPOSITOR_BTC_KEY.toUpperCase()}`,
      },
    );
    mockGetVaultRegistryReader.mockReturnValue(reader);
    const revealResult = { transactionHash: "0xtx", receipt: { logs: [] } };
    mockActivateVaultWithSecret.mockResolvedValue(revealResult as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(activationRedeemedForDepositor).toHaveBeenCalledWith(
      revealResult,
      "0xvaultId",
      DEPOSITOR_BTC_KEY,
    );
  });

  it("refuses to reveal the secret when the on-chain record has no depositor BTC key", async () => {
    // Without the key the receipt's returned-to-depositor evidence cannot be
    // read, so the record must fail before the secret is public.
    const reader = readerReturning(
      { depositorSignedPeginTx: "0xdeadbeef", hashlock: ON_CHAIN_HASHLOCK },
      {
        status: OnChainBtcVaultStatus.VERIFIED,
        createdAt: 1_000n,
        depositorBtcPubKey: "0x",
      },
    );
    mockGetVaultRegistryReader.mockReturnValue(reader);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(baseActivationParams.onShowSuccessModal).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.deposit.errors.depositorBtcKeyMissing,
    );
  });

  it("stores the returned outcome in the same write as CONFIRMED when the registry redeemed a normal activation", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);
    vi.mocked(activationRedeemedForDepositor).mockReturnValueOnce(true);
    // Stubbed file-wide; an activation's next status is CONFIRMED.
    vi.mocked(getNextLocalStatus).mockReturnValueOnce("confirmed" as never);
    const updatePendingPeginStatus = vi.fn();

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        pendingPegin: { ...basePendingPegin },
        updatePendingPeginStatus,
      });
    });

    expect(updatePendingPeginStatus).toHaveBeenCalledTimes(1);
    expect(updatePendingPeginStatus).toHaveBeenCalledWith(
      "0xvaultId",
      "confirmed",
      "returned",
    );
  });

  it("stores CONFIRMED with no outcome for an activation the application accepted", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);
    // Stubbed file-wide; an activation's next status is CONFIRMED.
    vi.mocked(getNextLocalStatus).mockReturnValueOnce("confirmed" as never);
    const updatePendingPeginStatus = vi.fn();

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        pendingPegin: { ...basePendingPegin },
        updatePendingPeginStatus,
      });
    });

    expect(updatePendingPeginStatus).toHaveBeenCalledWith(
      "0xvaultId",
      "confirmed",
      undefined,
    );
  });

  it("stores the withdrawn outcome in the same write as CONFIRMED for a Withdraw", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecretAndRedeem.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);
    vi.mocked(activationRedeemedForDepositor).mockReturnValue(true);
    // Stubbed file-wide; an activation's next status is CONFIRMED.
    vi.mocked(getNextLocalStatus).mockReturnValueOnce("confirmed" as never);
    const updatePendingPeginStatus = vi.fn();

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
        pendingPegin: { ...basePendingPegin },
        updatePendingPeginStatus,
      });
    });

    expect(updatePendingPeginStatus).toHaveBeenCalledTimes(1);
    expect(updatePendingPeginStatus).toHaveBeenCalledWith(
      "0xvaultId",
      "confirmed",
      "withdrawn",
    );
  });

  it("tags the activation event as returned when the registry redeemed a normal activation", async () => {
    const { logger } = await import("@/infrastructure");
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);
    vi.mocked(activationAddedCollateral).mockReturnValueOnce(false);
    vi.mocked(activationRedeemedForDepositor).mockReturnValueOnce(true);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(logger.event).toHaveBeenCalledWith(
      "activation.activated",
      expect.objectContaining({
        tags: expect.objectContaining({ returned: "true" }),
      }),
    );
  });

  it("keeps the activation event's shape for an activation the application accepted", async () => {
    const { logger } = await import("@/infrastructure");
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    // `tags` is compared whole, so an extra key fails the match.
    expect(logger.event).toHaveBeenCalledWith(
      "activation.activated",
      expect.objectContaining({ tags: { vaultId: expect.any(String) } }),
    );
  });

  it("sends vault_activated for an activation the application accepted", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);
    vi.mocked(activationAddedCollateral).mockReturnValueOnce(true);
    vi.mocked(activationRedeemedForDepositor).mockReturnValueOnce(false);
    mockTrackEvent.mockClear();

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockTrackEvent).toHaveBeenCalledWith("vault_activated", {
      vault_id: "0xvaultId",
    });
  });

  it("does not send vault_activated when the application added no collateral and nothing was redeemed for the depositor", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);
    vi.mocked(activationAddedCollateral).mockReturnValueOnce(false);
    vi.mocked(activationRedeemedForDepositor).mockReturnValueOnce(false);
    mockTrackEvent.mockClear();

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockTrackEvent).not.toHaveBeenCalledWith(
      "vault_activated",
      expect.anything(),
    );
  });

  it("does not send vault_activated when the registry redeemed the vault instead", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);
    vi.mocked(activationAddedCollateral).mockReturnValueOnce(false);
    vi.mocked(activationRedeemedForDepositor).mockReturnValueOnce(true);
    mockTrackEvent.mockClear();

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockTrackEvent).not.toHaveBeenCalledWith(
      "vault_activated",
      expect.anything(),
    );
  });

  it("tags a proven Withdraw's event with redeem and stuck_proof proven, never returned", async () => {
    const { logger } = await import("@/infrastructure");
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecretAndRedeem.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);
    vi.mocked(activationAddedCollateral).mockReturnValueOnce(false);
    vi.mocked(activationRedeemedForDepositor).mockReturnValue(true);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    // `tags` is compared whole, so a `returned` key fails the match.
    expect(logger.event).toHaveBeenCalledWith(
      "activation.activated",
      expect.objectContaining({
        tags: {
          vaultId: expect.any(String),
          redeem: "true",
          stuck_proof: "proven",
        },
      }),
    );
  });

  it("tags a not-proven Withdraw's event with stuck_proof not_proven", async () => {
    const { logger } = await import("@/infrastructure");
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unproven",
      reason: "the PegIn has not spent the HTLC",
    });
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    mockActivateVaultWithSecretAndRedeem.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);
    vi.mocked(activationRedeemedForDepositor).mockReturnValue(true);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    expect(logger.event).toHaveBeenCalledWith(
      "activation.activated",
      expect.objectContaining({
        tags: {
          vaultId: expect.any(String),
          redeem: "true",
          stuck_proof: "not_proven",
        },
      }),
    );
  });

  it("checks the activate-and-redeem receipt for CollateralAdded on a Withdraw", async () => {
    // The optimistic row is skipped only because this receipt carries no
    // adapter CollateralAdded log.
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    const redeemResult = { transactionHash: "0xtx", receipt: { logs: [] } };
    mockActivateVaultWithSecretAndRedeem.mockResolvedValue(
      redeemResult as never,
    );
    vi.mocked(activationRedeemedForDepositor).mockReturnValue(true);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(activationAddedCollateral).toHaveBeenCalledWith(
      redeemResult,
      "0xvaultId",
    );
  });

  it("runs the Withdraw's PegIn-spend proof on the on-chain record before activate-and-redeem", async () => {
    const prePeginTxHash = `0x${"c".repeat(64)}`;
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
      prePeginTxHash,
      htlcVout: 2,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecretAndRedeem.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    expect(mockProvePeginSpendsHtlc).toHaveBeenCalledWith(
      expect.objectContaining({
        depositorSignedPeginTx: "0xdeadbeef",
        prePeginTxHash,
        htlcVout: 2,
        hashlock: ON_CHAIN_HASHLOCK,
      }),
      MEMPOOL_API_URL,
    );
    expect(mockProvePeginSpendsHtlc.mock.invocationCallOrder[0]).toBeLessThan(
      mockActivateVaultWithSecretAndRedeem.mock.invocationCallOrder[0],
    );
  });

  it("sends a Withdraw whose PegIn is not proven to spend the HTLC while the window has room", async () => {
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unproven",
      reason: "the PegIn has not spent the HTLC",
    });
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    mockActivateVaultWithSecretAndRedeem.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);
    vi.mocked(activationRedeemedForDepositor).mockReturnValue(true);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).toHaveBeenCalledTimes(1);
    expect(result.current.activationError).toBeNull();
  });

  it("refuses to report a Withdraw whose receipt lacks the depositor's redeem as success", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    const withdrawResult = { transactionHash: "0xtx", receipt: { logs: [] } };
    mockActivateVaultWithSecretAndRedeem.mockResolvedValue(
      withdrawResult as never,
    );
    vi.mocked(activationRedeemedForDepositor).mockReturnValue(false);
    vi.mocked(getNextLocalStatus).mockReturnValueOnce("confirmed" as never);
    const updatePendingPeginStatus = vi.fn();

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
        pendingPegin: { ...basePendingPegin },
        updatePendingPeginStatus,
      });
    });

    expect(activationRedeemedForDepositor).toHaveBeenCalledWith(
      withdrawResult,
      "0xvaultId",
      DEPOSITOR_BTC_KEY,
    );
    expect(baseActivationParams.onShowSuccessModal).not.toHaveBeenCalled();
    expect(updatePendingPeginStatus).not.toHaveBeenCalled();
    expect(baseActivationParams.onRefetchActivities).toHaveBeenCalledTimes(1);
    expect(result.current.activationError).toBe(
      COPY.deposit.emergencyWithdraw.errors.withdrawUnconfirmed,
    );
    expect(result.current.activationOutcomeUnknown).toBe(true);
    expect(result.current.activationErrorTerminal).toBe(false);
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.any(WithdrawUnconfirmedError),
      expect.anything(),
    );
  });

  it("sends a Withdraw whose proof is unavailable while the window has room", async () => {
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unavailable",
      cause: new Error("Mempool API error (404)"),
    });
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    mockActivateVaultWithSecretAndRedeem.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).toHaveBeenCalledTimes(1);
  });

  it("refuses an invalid secret on a proven Withdraw before any wallet prompt", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: `0x${"11".repeat(32)}`,
      }),
    );

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).not.toHaveBeenCalled();
    expect(switchChain).not.toHaveBeenCalled();
    expect(getWalletClient).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.deposit.errors.invalidSecret,
    );
  });

  it("refuses an invalid secret on a not-proven Withdraw before any wallet prompt", async () => {
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unproven",
      reason: "the PegIn has not spent the HTLC",
    });
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: `0x${"11".repeat(32)}`,
      }),
    );

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).not.toHaveBeenCalled();
    expect(switchChain).not.toHaveBeenCalled();
    expect(getWalletClient).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.deposit.errors.invalidSecret,
    );
  });

  it("reports aave-paused when only the Aave scope blocks an activation", async () => {
    gateMock.value = { protocol: null, aave: "paused" };

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(result.current.activationFailureKind).toBe("aave-paused");
  });

  it("reports other when a fresh read shows the protocol scope paused a Withdraw", async () => {
    onChainPauseMock.value = { protocol: "paused", aave: null };
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.activateAndRedeemPaused,
    );
    expect(result.current.activationFailureKind).toBe("other");
  });

  it("reports mined-revert with the activation notice when an activation mines a revert", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    mockActivateVaultWithSecret.mockRejectedValueOnce(
      tagMinedRevert(
        new ContractError("Activation reverted", ErrorCode.CONTRACT_REVERT),
      ),
    );

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(result.current.activationFailureKind).toBe("mined-revert");
    expect(result.current.activationError).toBe(
      `Activation reverted ${COPY.deposit.errors.activationRevertedSecretPublic}`,
    );
  });

  it("appends the Withdraw notice when a Withdraw mines a revert", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    mockActivateVaultWithSecretAndRedeem.mockRejectedValueOnce(
      tagMinedRevert(
        new ContractError("Withdraw reverted", ErrorCode.CONTRACT_REVERT),
      ),
    );

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    expect(result.current.activationFailureKind).toBe("mined-revert");
    expect(result.current.activationError).toBe(
      `Withdraw reverted ${COPY.deposit.errors.withdrawRevertedSecretPublic}`,
    );
  });

  it("shows the Withdraw fallback message when a Withdraw throws a non-Error value", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    mockActivateVaultWithSecretAndRedeem.mockRejectedValueOnce("boom");

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    expect(result.current.activationError).toBe(
      COPY.deposit.emergencyWithdraw.errors.withdrawFailed,
    );
  });

  it("clears the failure kind when a new attempt starts", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    mockActivateVaultWithSecret
      .mockRejectedValueOnce(
        tagMinedRevert(
          new ContractError("Activation reverted", ErrorCode.CONTRACT_REVERT),
        ),
      )
      .mockResolvedValueOnce({
        transactionHash: "0xtx",
        receipt: { logs: [] },
        minActivationGas: 5_000_000n,
      } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });
    expect(result.current.activationFailureKind).toBe("mined-revert");

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });
    expect(result.current.activationFailureKind).toBeNull();
  });

  it("does not run the Bitcoin proof for a normal activation", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
      minActivationGas: 5_000_000n,
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockActivateVaultWithSecret).toHaveBeenCalled();
    expect(mockProvePeginSpendsHtlc).not.toHaveBeenCalled();
  });

  it("refuses index 1 before index 0 is active without revealing the secret", async () => {
    const sacrificialId = `0x${"1".repeat(64)}` as Hex;
    const protectedId = `0x${"2".repeat(64)}` as Hex;
    const depositor = `0x${"a".repeat(40)}`;
    const applicationEntryPoint = `0x${"b".repeat(40)}`;
    const prePeginTxHash = `0x${"c".repeat(64)}`;
    const reader = readerReturning(
      {
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
        htlcVout: 1,
        prePeginTxHash,
      },
      {
        status: OnChainBtcVaultStatus.VERIFIED,
        createdAt: 1_000n,
        depositor,
        applicationEntryPoint,
      },
    );
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockGetVaultFromChain.mockResolvedValueOnce({
      htlcVout: 0,
      status: OnChainBtcVaultStatus.VERIFIED,
      depositor,
      applicationEntryPoint,
      prePeginTxHash,
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        vaultId: protectedId,
        siblingVaultIds: [protectedId, sacrificialId],
      });
    });

    expect(mockGetVaultFromChain).toHaveBeenCalledWith(sacrificialId);
    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationOrderBlocked,
    );
    expect(mockLoggerError).not.toHaveBeenCalled();
  });

  it("captures a missing lower sibling slot instead of treating it as routine", async () => {
    const protectedId = `0x${"2".repeat(64)}` as Hex;
    const reader = readerReturning(
      {
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
        htlcVout: 1,
        prePeginTxHash: `0x${"c".repeat(64)}`,
      },
      {
        status: OnChainBtcVaultStatus.VERIFIED,
        createdAt: 1_000n,
        depositor: `0x${"a".repeat(40)}`,
        applicationEntryPoint: `0x${"b".repeat(40)}`,
      },
    );
    mockGetVaultRegistryReader.mockReturnValue(reader);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        vaultId: protectedId,
        siblingVaultIds: [protectedId],
      });
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationOrderUnavailable,
    );
    expect(mockLoggerError).toHaveBeenCalledTimes(1);
  });

  // handleActivation catches its own failures and never rethrows, so this catch
  // is the only place a reveal failure is observable. A capture in a caller's
  // catch (useActivationState) would never run.
  it("captures an on-chain reveal failure with the activation.reveal stage and a scrubbed vaultId", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    const hash = `0x${"a".repeat(64)}`;
    mockActivateVaultWithSecret.mockRejectedValue(
      tagMinedRevert(
        mapViemErrorToContractError(
          new Error(COPY.common.transactionRevertedReasonUnavailable(hash)),
          "vault activation",
        ),
      ),
    );

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockLoggerError).toHaveBeenCalledTimes(1);
    const [err, ctx] = mockLoggerError.mock.calls[0];
    expect(err).toBeInstanceOf(ContractError);
    expect(err.code).toBe(ErrorCode.CONTRACT_REVERT);
    expect(err.name).toBe("ContractError");
    expect(ctx.tags.funnelStage).toBe("activation.reveal");
    expect(ctx.tags.vaultId).toBe("0xva...ltId");
    expect(result.current.activationError).toContain(
      COPY.deposit.errors.activationRevertedSecretPublic,
    );
  });

  it("tags a mined reveal revert with its reveal phase", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    mockActivateVaultWithSecret.mockRejectedValue(
      tagMinedRevert(
        mapViemErrorToContractError(
          new Error(
            COPY.common.transactionRevertedReasonUnavailable(
              `0x${"a".repeat(64)}`,
            ),
          ),
          "vault activation",
        ),
      ),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    const [, ctx] = mockLoggerError.mock.calls[0];
    expect(ctx.tags.revealPhase).toBe("mined-revert");
  });

  it("keeps a 64-hex transaction hash in a reveal error", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    const hash = `0x${"a".repeat(64)}`;
    mockActivateVaultWithSecret.mockRejectedValue(
      tagMinedRevert(
        mapViemErrorToContractError(
          new Error(COPY.common.transactionRevertedReasonUnavailable(hash)),
          "vault activation",
        ),
      ),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(result.current.activationError).toContain(hash);
  });

  it("keeps the request arguments out of an activation error", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    const secret = SECRET.slice(2);
    const data = `0x12345678${secret}` as const;
    const reason = "Execution reverted for an unknown reason";
    mockActivateVaultWithSecret.mockRejectedValueOnce(
      new TransactionExecutionError(
        new BaseError(reason, { details: `Provider returned data:${data}` }),
        { account: null, data },
      ),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    const message = result.current.activationError!;
    const diagnostics = mapDepositErrorAfterRegistration(message).diagnostics!;
    const [loggedError] = mockLoggerError.mock.calls[0];
    for (const output of [message, diagnostics, loggedError.message]) {
      expect(output.includes(reason)).toBe(true);
      expect(output.includes("Details: Provider returned data:")).toBe(true);
      expect(output.includes("Request Arguments")).toBe(false);
      expect(output.includes("12345678")).toBe(false);
      expect(output.includes(secret)).toBe(false);
    }
    expect(loggedError.name).toBe("TransactionExecutionError");
    expect(loggedError.cause).toBeUndefined();
  });

  it("keeps the gas estimate arguments out of an activate-and-redeem error", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    const depositor = `0x${"d".repeat(40)}` as const;
    const registry = `0x${"c".repeat(40)}` as const;
    mockActivateVaultWithSecretAndRedeem.mockRejectedValueOnce(
      mapViemErrorToContractError(
        new ContractFunctionExecutionError(
          new EstimateGasExecutionError(
            new BaseError("Execution reverted for an unknown reason"),
            {
              account: { address: depositor, type: "json-rpc" },
              to: registry,
              data: `0x12345678${SECRET.slice(2)}`,
            },
          ),
          {
            abi: [],
            functionName: "activateVaultWithSecretAndRedeem",
            contractAddress: registry,
          },
        ),
        "vault activate-and-redeem",
      ),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    const [loggedError] = mockLoggerError.mock.calls[0];
    for (const output of [
      result.current.activationError!,
      loggedError.message,
    ]) {
      expect(output).toContain("Execution reverted for an unknown reason");
      expect(output).not.toContain("Estimate Gas Arguments");
      expect(output).not.toContain(depositor);
    }
  });

  it("keeps the replayed call out of a mapped activation revert", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    const secret = SECRET.slice(2);
    const data = `0x12345678${secret}` as const;
    const reason = "Execution reverted for an unknown reason";
    mockActivateVaultWithSecret.mockRejectedValueOnce(
      tagMinedRevert(
        mapViemErrorToContractError(
          new CallExecutionError(new BaseError(reason), {
            data,
            to: `0x${"c".repeat(40)}`,
          }),
          "vault activation",
        ),
      ),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    const message = result.current.activationError!;
    const diagnostics = mapDepositErrorAfterRegistration(message).diagnostics!;
    const [loggedError] = mockLoggerError.mock.calls[0];
    for (const output of [message, diagnostics, loggedError.message]) {
      expect(output.includes(reason)).toBe(true);
      expect(output.includes("Raw Call Arguments")).toBe(false);
      expect(output.includes(secret)).toBe(false);
    }
    expect(loggedError.cause).toBeUndefined();
  });

  it("tags a reveal failure with the names of its cause chain", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    mockActivateVaultWithSecret.mockRejectedValueOnce(
      mapViemErrorToContractError(
        new InternalRpcError(
          new RpcRequestError({
            body: { method: "eth_simulateV1" },
            error: { code: -32603, message: "internal error" },
            url: "https://rpc.example",
          }),
        ),
        "vault activation",
      ),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    const [, ctx] = mockLoggerError.mock.calls[0];
    expect(ctx.tags.revealCauses).toBe("InternalRpcError>RpcRequestError");
  });

  it("leaves out the cause tag for a reveal failure with no cause", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    mockActivateVaultWithSecret.mockRejectedValueOnce(
      new BaseError("Wallet request failed."),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    const [, ctx] = mockLoggerError.mock.calls[0];
    expect(ctx.tags).not.toHaveProperty("revealCauses");
  });

  it("keeps the request body out of an activate-and-redeem error", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    const secret = SECRET.slice(2);
    const data = `0x12345678${secret}`;
    const reason = "Execution reverted for an unknown reason";
    mockActivateVaultWithSecretAndRedeem.mockRejectedValueOnce(
      mapViemErrorToContractError(
        new HttpRequestError({
          body: {
            method: "eth_sendRawTransaction",
            params: [data],
            note: "Details: leaked",
          },
          details: reason,
          status: 500,
          url: "http://localhost:8545",
        }),
        "vault activation",
      ),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    const message = result.current.activationError!;
    const diagnostics = mapDepositErrorAfterRegistration(message).diagnostics!;
    const [loggedError] = mockLoggerError.mock.calls[0];
    for (const output of [message, diagnostics, loggedError.message]) {
      expect(output.includes(reason)).toBe(true);
      expect(output.includes("Request body")).toBe(false);
      expect(output.includes("leaked")).toBe(false);
      expect(output.includes(secret)).toBe(false);
    }
    expect(loggedError.cause).toBeUndefined();
  });

  it("removes a bare secret from a mapped contract call error", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    const secret = SECRET.slice(2);
    const reason = "The contract function reverted";
    mockActivateVaultWithSecret.mockRejectedValueOnce(
      mapViemErrorToContractError(
        new ContractFunctionExecutionError(
          new BaseError(reason, { details: `bad preimage ${SECRET}` }),
          {
            abi: [
              {
                type: "function",
                name: "activateVaultWithSecret",
                stateMutability: "nonpayable",
                inputs: [
                  { name: "vaultId", type: "bytes32" },
                  { name: "secret", type: "bytes32" },
                ],
                outputs: [],
              },
            ],
            functionName: "activateVaultWithSecret",
            args: [`0x${"2".repeat(64)}`, SECRET],
            contractAddress: `0x${"c".repeat(40)}`,
          },
        ),
        "vault activation",
      ),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    const message = result.current.activationError!;
    const diagnostics = mapDepositErrorAfterRegistration(message).diagnostics!;
    const [loggedError] = mockLoggerError.mock.calls[0];
    for (const output of [message, diagnostics, loggedError.message]) {
      expect(output.includes(reason)).toBe(true);
      expect(output.includes("Details: bad preimage")).toBe(true);
      expect(output.includes("Contract Call")).toBe(false);
      expect(output.includes(secret)).toBe(false);
    }
  });

  it("keeps a request dump inside the Details line out of a reveal error", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    mockActivateVaultWithSecret.mockRejectedValueOnce(
      new BaseError("Wallet request failed.", {
        details: `rejected. Request body: {"from":"0x${"1".repeat(40)}","gas":"0x493e0"}`,
      }),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    const message = result.current.activationError!;
    const [loggedError] = mockLoggerError.mock.calls[0];
    for (const output of [message, loggedError.message]) {
      expect(output.includes("Details: rejected.")).toBe(true);
      expect(output.split("Details:")).toHaveLength(2);
      expect(output.includes("Request body")).toBe(false);
    }
  });

  it("keeps a request dump in the Details line of a send error out of a reveal error", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    mockActivateVaultWithSecret.mockRejectedValueOnce(
      new TransactionExecutionError(
        new BaseError("Wallet request failed.", {
          details: `rejected. Request body: {"from":"0x${"1".repeat(40)}","gas":"0x493e0"}`,
        }),
        { account: null, data: "0x12345678" },
      ),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    const message = result.current.activationError!;
    const [loggedError] = mockLoggerError.mock.calls[0];
    for (const output of [message, loggedError.message]) {
      expect(output.includes("Details: rejected.")).toBe(true);
      expect(output.includes("Request Arguments")).toBe(false);
      expect(output.includes("Request body")).toBe(false);
    }
  });

  it("redacts every hex run in a reveal error, in any letter case", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    mockActivateVaultWithSecret.mockRejectedValueOnce(
      new Error(
        `Execution reverted: 0x${"AB".repeat(40)}\n\nDetails: bad preimage ${SECRET}`,
      ),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(result.current.activationError).toBe(
      `Execution reverted: ${COPY.deposit.errors.redactedHex}\n\nDetails: bad preimage ${COPY.deposit.errors.redactedHex}`,
    );
  });

  it("shows the activation fallback when nothing is left of a reveal error", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    mockActivateVaultWithSecret.mockRejectedValueOnce(
      new Error(`Request Arguments:\n  data: 0x12345678${SECRET.slice(2)}`),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(result.current.activationError).toBe(
      COPY.deposit.errors.activationFailed,
    );
  });

  it("shows the withdraw fallback when nothing is left of an activate-and-redeem error", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    mockActivateVaultWithSecretAndRedeem.mockRejectedValueOnce(
      new Error(`Request Arguments:\n  data: 0x12345678${SECRET.slice(2)}`),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    expect(result.current.activationError).toBe(
      COPY.deposit.emergencyWithdraw.errors.withdrawFailed,
    );
  });

  it("leaves an error raised before the reveal unchanged", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    const switchError = new Error(
      'Wallet refused the switch.\n\nRequest body: {"method":"wallet_switchEthereumChain"}',
    );
    vi.mocked(switchChain).mockRejectedValueOnce(switchError);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(switchError.message);
    expect(mockLoggerError.mock.calls[0][0]).toBe(switchError);
  });

  it("keeps the terminal message for an RPC that cannot check activation", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    const message = COPY.deposit.errors.activationCheckUnsupported;
    mockActivateVaultWithSecret.mockRejectedValueOnce(
      new ContractError(
        message,
        ErrorCode.NETWORK_ERROR,
        undefined,
        ACTIVATION_CHECK_UNSUPPORTED_REASON,
        {
          cause: new RpcRequestError({
            body: { method: "eth_simulateV1" },
            error: { code: -32601, message: "Method not found" },
            url: "http://localhost:8545",
          }),
        },
      ),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(result.current.activationError).toBe(message);
    expect(result.current.activationErrorTerminal).toBe(true);
  });

  it("keeps the original V8 stack frames on a sanitised reveal error without leaking raw args or the secret", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    const secret = SECRET.slice(2);
    const data = `0x12345678${secret}` as const;
    const rawError = new TransactionExecutionError(
      new BaseError("Execution reverted for an unknown reason", {
        details: `Provider returned data:${data}`,
      }),
      { account: null, data },
    );
    rawError.stack = [
      `${rawError.name}: ${rawError.message}`,
      `    at sendTransaction (https://app.example/viem.js:123:45)`,
      `    at activateVaultWithSecret (https://app.example/vaultActivationService.ts:88:12?s=${secret})`,
    ].join("\n");
    mockActivateVaultWithSecret.mockRejectedValueOnce(rawError);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    const [loggedError] = mockLoggerError.mock.calls[0];
    expect(loggedError.name).toBe("TransactionExecutionError");
    expect(loggedError.cause).toBeUndefined();
    expect(loggedError.stack).toContain(
      "at sendTransaction (https://app.example/viem.js:123:45)",
    );
    expect(loggedError.stack).toContain(
      `at activateVaultWithSecret (https://app.example/vaultActivationService.ts:88:12?s=${COPY.deposit.errors.redactedHex})`,
    );
    expect(loggedError.stack).not.toContain("Request Arguments");
    expect(loggedError.stack).not.toContain(secret);
    expect(loggedError.stack).not.toContain("12345678");
  });

  it("keeps original Gecko/Safari stack frames on a sanitised ContractError without leaking the secret", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    const secret = SECRET.slice(2);
    const mapped = mapViemErrorToContractError(
      new CallExecutionError(new BaseError("Execution reverted"), {
        data: `0x12345678${secret}`,
        to: `0x${"c".repeat(40)}`,
      }),
      "vault activation",
    );
    mapped.stack = [
      `mapViemErrorToContractError@https://app.example/errors.js:42:10`,
      `async*activateVaultWithSecret@https://app.example/vaultActivationService.ts:88:12`,
    ].join("\n");
    mockActivateVaultWithSecret.mockRejectedValueOnce(mapped);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    const [loggedError] = mockLoggerError.mock.calls[0];
    expect(loggedError).toBeInstanceOf(ContractError);
    expect(loggedError.code).toBe(mapped.code);
    expect(loggedError.cause).toBeUndefined();
    expect(loggedError.stack).toContain(
      "mapViemErrorToContractError@https://app.example/errors.js:42:10",
    );
    expect(loggedError.stack).toContain(
      "async*activateVaultWithSecret@https://app.example/vaultActivationService.ts:88:12",
    );
    expect(loggedError.stack).not.toContain("Raw Call Arguments");
    expect(loggedError.stack).not.toContain(secret);
  });

  it("does not repeat a frame-like message line among the logged frames", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    const rawError = new Error(
      "Execution reverted\nquery@https://rpc.example/v1:1:2",
    );
    rawError.stack = [
      `Error: ${rawError.message}`,
      "    at sendTransaction (https://app.example/viem.js:123:45)",
    ].join("\n");
    mockActivateVaultWithSecret.mockRejectedValueOnce(rawError);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    const [loggedError] = mockLoggerError.mock.calls[0];
    expect(loggedError.stack).toBe(
      [
        "Error: Execution reverted\nquery@https://rpc.example/v1:1:2",
        "    at sendTransaction (https://app.example/viem.js:123:45)",
      ].join("\n"),
    );
  });

  it("keeps the catch-site stack when no original frame can be read", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    const rawError = new Error("Execution reverted");
    rawError.stack = "Error: Execution reverted\nnot a stack frame";
    mockActivateVaultWithSecret.mockRejectedValueOnce(rawError);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    const [loggedError] = mockLoggerError.mock.calls[0];
    expect(loggedError.stack).not.toContain("not a stack frame");
    expect(loggedError.stack).toMatch(/\n\s+at /);
  });

  it("keeps each supported V8 and Gecko frame form in the logged stack", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({ hashlock: ON_CHAIN_HASHLOCK }),
    );
    const frames = [
      "    at sendTransaction (https://app.example/viem.js:123:45)",
      "    at Array.map (native)",
      "    at new Promise (<anonymous>)",
      "    at run (unknown)",
      "    at Array.forEach ([native code])",
      "send@https://app.example/viem.js:1:2",
      "write@/assets/vault.js:3:4",
      "forEach@[native code]",
      "eval@<anonymous>",
    ];
    const rawError = new Error("Execution reverted");
    rawError.stack = ["Error: Execution reverted", ...frames].join("\n");
    mockActivateVaultWithSecret.mockRejectedValueOnce(rawError);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    const [loggedError] = mockLoggerError.mock.calls[0];
    expect(loggedError.stack).toBe(
      ["Error: Execution reverted", ...frames].join("\n"),
    );
  });

  it("logs a plain Error with the withdraw fallback when an activate-and-redeem reveal rejects with a non-Error", async () => {
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      }),
    );
    mockActivateVaultWithSecretAndRedeem.mockRejectedValueOnce("non-error");

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        redeemImmediately: true,
      });
    });

    const [loggedError] = mockLoggerError.mock.calls[0];
    expect(loggedError.constructor).toBe(Error);
    expect(loggedError.message).toBe(
      COPY.deposit.emergencyWithdraw.errors.withdrawFailed,
    );
  });

  it("does not capture a reveal the wallet may have broadcast as a failure, and refetches the activities", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockRejectedValue(
      new SendOutcomeUnknownError(
        new Error("nonce too low: next nonce 789, tx nonce 788"),
      ),
    );

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockLoggerError).not.toHaveBeenCalled();
    expect(baseActivationParams.onRefetchActivities).toHaveBeenCalledTimes(1);
    expect(result.current.activationError).toBe(
      COPY.common.classifiedErrors.sendOutcomeUnknown,
    );
  });

  it("flags a reveal the wallet may have broadcast as outcome-unknown", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockRejectedValue(
      new SendOutcomeUnknownError(
        new Error("nonce too low: next nonce 789, tx nonce 788"),
      ),
    );

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(result.current.activationOutcomeUnknown).toBe(true);
    expect(result.current.activationErrorTerminal).toBe(false);
  });

  it("does not flag a reveal the wallet declined as outcome-unknown", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockRejectedValue(
      Object.assign(new Error("User rejected the request"), { code: 4001 }),
    );

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(result.current.activationError).not.toBeNull();
    expect(result.current.activationOutcomeUnknown).toBe(false);
  });

  it("does not capture a wallet decline of the activation tx, but still surfaces it", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    // EIP-1193 4001 — the depositor hit Reject in their wallet. Routine
    // drop-off, not a reveal failure; it must not reach Sentry.
    mockActivateVaultWithSecret.mockRejectedValue(
      Object.assign(new Error("User rejected the request"), { code: 4001 }),
    );

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockLoggerError).not.toHaveBeenCalled();
    expect(
      mapDepositErrorAfterRegistration(result.current.activationError),
    ).toEqual(COPY.deposit.errors.signingRejected);
  });

  // A pause is operator action hitting every depositor at once — capturing it
  // would spike the exact rate the activation.reveal tag alerts on. It also
  // keeps the two paused paths consistent: the cached-gate early return never
  // captured, so the fresh-gate re-check must not either.
  it("does not capture the fresh-gate pause as a reveal failure, but still surfaces it", async () => {
    gateMock.value = { protocol: null, aave: null };
    onChainPauseMock.value = { protocol: null, aave: "paused" };
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockLoggerError).not.toHaveBeenCalled();
    expect(result.current.activationError).not.toBeNull();
  });

  // The retryable non-VERIFIED branch exists to absorb the indexer-lag race
  // (indexer says VERIFIED, contract still PENDING) — a normal, self-resolving
  // transient, not a reveal failure. The user still sees the retryable error.
  it("does not capture the retryable non-VERIFIED status as a reveal failure", async () => {
    const reader = readerReturning(
      {
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      },
      { status: OnChainBtcVaultStatus.PENDING },
    );
    mockGetVaultRegistryReader.mockReturnValue(reader);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockLoggerError).not.toHaveBeenCalled();
    expect(result.current.activationError).toContain("PENDING");
    expect(result.current.activationErrorTerminal).toBe(false);
  });

  // Mutation check on the suppression scope: EXPIRED is a genuine dead-end
  // (retrying can't revert the status), so it must STILL be captured. Fails if
  // the expected-interruption marker is ever set before the EXPIRED branch.
  it("still captures the terminal EXPIRED status as a reveal failure", async () => {
    const reader = readerReturning(
      {
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
      },
      { status: OnChainBtcVaultStatus.EXPIRED },
    );
    mockGetVaultRegistryReader.mockReturnValue(reader);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation(baseActivationParams);
    });

    expect(mockLoggerError).toHaveBeenCalledTimes(1);
    const [, ctx] = mockLoggerError.mock.calls[0];
    expect(ctx.tags.funnelStage).toBe("activation.reveal");
    expect(result.current.activationErrorTerminal).toBe(true);
  });

  // Once `activateVaultWithSecret` resolves, the reveal has landed on-chain.
  // A throw in the post-success bookkeeping (success modal, refetch, txid
  // fallback parse) must not be captured as activation.reveal — that would
  // report a failure for an activation that succeeded, inverting the metric.
  it("does not capture a post-reveal bookkeeping throw once the reveal has landed on-chain", async () => {
    const reader = readerReturning({
      depositorSignedPeginTx: "0xdeadbeef",
      hashlock: ON_CHAIN_HASHLOCK,
    });
    mockGetVaultRegistryReader.mockReturnValue(reader);
    mockActivateVaultWithSecret.mockResolvedValue({
      transactionHash: "0xtx",
      receipt: { logs: [] },
      minActivationGas: 5_000_000n,
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleActivation({
        ...baseActivationParams,
        onShowSuccessModal: vi.fn(() => {
          throw new Error("success modal blew up");
        }),
      });
    });

    expect(mockActivateVaultWithSecret).toHaveBeenCalledTimes(1);
    expect(mockLoggerError).not.toHaveBeenCalled();
  });
});

describe("useVaultActions — handleBroadcast intent (Ledger) resume branch", () => {
  const RESOLVED = {
    expectedUtxos: {
      ["ab".repeat(32) + ":0"]: { scriptPubKey: "5120aa", value: 500_000 },
    },
    fundedTxFee: 1234n,
  };
  const REBUILT_TERMS = { prepeginTxid: "ff".repeat(32) };
  // Single fixture for the chain read AND the `target` the hook must forward
  // to the rebuild — the same object, not a re-read.
  const ONCHAIN_VAULT = {
    prePeginTxHash: "0xmatching_pre_pegin_hash",
    hashlock: "0xonchain_hashlock",
    status: OnChainBtcVaultStatus.PENDING,
  };

  function connectIntentWallet() {
    const connector = makeDefaultChainConnector();
    Object.assign(connector.connectedWallet.provider, {
      deriveContextHash: vi.fn().mockResolvedValue("ab".repeat(32)),
      approveDepositTerms: vi.fn().mockResolvedValue(undefined),
      getChangeAddress: vi.fn().mockResolvedValue("tb1pledgerchange"),
    });
    vi.mocked(useChainConnector).mockReturnValue(connector as never);
    return connector;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockCalculateBtcTxHash.mockReturnValue("0xmatching_pre_pegin_hash");
    mockGetVaultFromChain.mockResolvedValue(ONCHAIN_VAULT as never);
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: makeMatchingProtocolInfoBatch(),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);
    mockVerifyResumeParticipantKeys.mockResolvedValue(undefined);
    vi.mocked(resolveFundedTxFeeAndUtxos).mockResolvedValue(RESOLVED as never);
    vi.mocked(rebuildDepositTerms).mockResolvedValue(REBUILT_TERMS as never);
    mockFetchVaultById.mockResolvedValue(baseVault as never);
  });

  it("refuses before resolving inputs or rebuilding terms when the ETH account is not the on-chain depositor", async () => {
    connectIntentWallet();
    mockWaitForEthRegistrationDepth.mockResolvedValue({
      confirmations: 8,
      basicInfo: { ...MATCHING_BASIC_INFO, depositor: "0xother_depositor" },
    } as never);

    const { result } = renderHook(() => useVaultActions());
    await act(() => result.current.handleBroadcast(baseBroadcastParams));

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.wrongDepositorWallet,
    );
    expect(resolveFundedTxFeeAndUtxos).not.toHaveBeenCalled();
    expect(rebuildDepositTerms).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
  });

  // The broadcast service asks the device to approve the terms before it
  // calls signPsbt. The forwarded approveDepositTerms has no wallet check, so
  // the check after the terms rebuild is the last one before the device.
  it("does not ask the device to approve terms when the ETH account switches during the terms rebuild", async () => {
    const connector = connectIntentWallet();
    const approveDepositTerms = vi.fn().mockResolvedValue(undefined);
    Object.assign(connector.connectedWallet.provider, { approveDepositTerms });
    vi.mocked(rebuildDepositTerms).mockImplementationOnce(async () => {
      vi.mocked(getAccount).mockReturnValue({
        address: "0xother_depositor",
      } as never);
      return REBUILT_TERMS as never;
    });
    // Same order as the real service: approve the terms, then sign.
    mockBroadcastPrePeginTransaction.mockImplementation(
      async ({ btcWalletProvider, depositTerms }) => {
        await btcWalletProvider.approveDepositTerms?.(depositTerms as never);
        return btcWalletProvider.signPsbt(TRUSTED_TX_HEX);
      },
    );

    const { result } = renderHook(() => useVaultActions());
    await act(() => result.current.handleBroadcast(baseBroadcastParams));

    expect(rebuildDepositTerms).toHaveBeenCalledTimes(1);
    expect(approveDepositTerms).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.wrongDepositorWallet,
    );
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.any(DepositorWalletMismatchError),
      expect.anything(),
    );
  });

  it("rebuilds terms from chain and forwards them (with approval capability) to the broadcast", async () => {
    connectIntentWallet();

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError).toBeNull();
    // Prevouts resolved once, mempool-only (no same-device record argument).
    expect(resolveFundedTxFeeAndUtxos).toHaveBeenCalledWith(TRUSTED_TX_HEX);
    expect(rebuildDepositTerms).toHaveBeenCalledWith({
      vaultId: "0xvaultId",
      target: ONCHAIN_VAULT,
      fundedPrePeginTxHex: TRUSTED_TX_HEX,
      connectedDepositorAddress: "0xconnected_depositor",
      depositorBtcPubkey: DEPOSITOR_BTC_KEY,
      fundedTxFee: 1234n,
      lifecycle: "broadcast",
      // The flow's abort signal, so a dismissed modal ends the rebuild's
      // registration-log retry backoff.
      signal: expect.any(AbortSignal),
    });
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        unsignedTxHex: TRUSTED_TX_HEX,
        depositTerms: REBUILT_TERMS,
        expectedUtxos: RESOLVED.expectedUtxos,
        btcWalletProvider: expect.objectContaining({
          approveDepositTerms: expect.any(Function),
          deriveContextHash: expect.any(Function),
        }),
      }),
    );
  });

  it("does not broadcast (and reports the error) when the rebuild fails", async () => {
    connectIntentWallet();
    vi.mocked(rebuildDepositTerms).mockRejectedValue(
      new Error(
        "Sibling vaults of this Pre-PegIn disagree on offchainParamsVersion",
      ),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(result.current.broadcastError?.body).toContain("disagree on");
  });

  it("checks a software wallet's outputs without the terms rebuild or its fee and commission reads", async () => {
    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError).toBeNull();
    expect(verifyResumeHtlcOutputs).toHaveBeenCalledWith({
      vaultId: "0xvaultId",
      target: ONCHAIN_VAULT,
      fundedPrePeginTxHex: TRUSTED_TX_HEX,
      connectedDepositorAddress: "0xconnected_depositor",
      depositorBtcPubkey: DEPOSITOR_BTC_KEY,
    });
    expect(rebuildDepositTerms).not.toHaveBeenCalled();
    expect(resolveFundedTxFeeAndUtxos).not.toHaveBeenCalled();
    const broadcastArg = mockBroadcastPrePeginTransaction.mock.calls[0][0];
    expect("depositTerms" in broadcastArg).toBe(false);
  });

  it("does not run the software wallet's output check for an approval wallet", async () => {
    connectIntentWallet();

    const { result } = renderHook(() => useVaultActions());
    await act(() =>
      result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      }),
    );

    expect(verifyResumeHtlcOutputs).not.toHaveBeenCalled();
    expect(rebuildDepositTerms).toHaveBeenCalledTimes(1);
  });

  it("refuses a software wallet with no local record when the transaction does not match the registered keys", async () => {
    const mismatch = new Error("HTLC output scriptPubKey does not match");
    mismatch.name = "HtlcOutputMismatchError";
    vi.mocked(verifyResumeHtlcOutputs).mockRejectedValueOnce(mismatch);
    mockFetchVaultById.mockResolvedValue({
      ...baseVault,
      unsignedPrePeginTx: TRUSTED_TX_HEX,
    } as never);

    const { result } = renderHook(() => useVaultActions());
    await act(() =>
      result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: undefined,
      }),
    );

    expect(mockVerifyResumeParticipantKeys).not.toHaveBeenCalled();
    expect(verifyResumeHtlcOutputs).toHaveBeenCalledTimes(1);
    expect(mockSignPsbt).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.resumeScriptMismatch,
    );
  });

  // A dropped record would make the next attempt fall back to the indexer's
  // transaction. It would be refused again, so nothing is gained by losing it.
  it("keeps the pending record when the transaction does not match the registered keys", async () => {
    const mismatch = new Error("HTLC output scriptPubKey does not match");
    mismatch.name = "HtlcOutputMismatchError";
    vi.mocked(verifyResumeHtlcOutputs).mockRejectedValueOnce(mismatch);
    const removePendingPegin = vi.fn();

    const { result } = renderHook(() => useVaultActions());
    await act(() =>
      result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
        removePendingPegin,
      }),
    );

    expect(removePendingPegin).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  // The seam guard (ensurePrePeginTermsApproval) must see the capability
  // absent — an always-present wrapper property would turn its typed error
  // into a mid-ceremony TypeError.
  it("does not forward deriveContextHash when the intent wallet lacks it", async () => {
    const connector = connectIntentWallet();
    delete (
      connector.connectedWallet.provider as unknown as {
        deriveContextHash?: unknown;
      }
    ).deriveContextHash;

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError).toBeNull();
    const broadcastArg = mockBroadcastPrePeginTransaction.mock.calls[0][0];
    expect("deriveContextHash" in broadcastArg.btcWalletProvider).toBe(false);
    expect("approveDepositTerms" in broadcastArg.btcWalletProvider).toBe(true);
  });

  // The intent path resolves prevouts mempool-only; the local UTXO record
  // helper belongs to the software branch and must never run here.
  it("broadcasts even when the local UTXO record helper would throw", async () => {
    connectIntentWallet();
    vi.mocked(utxosToExpectedRecord).mockImplementation(() => {
      throw new Error("stale local UTXO record");
    });

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: {
          ...basePendingPegin,
          selectedUTXOs: [
            {
              txid: "abc123",
              vout: 0,
              value: "100000",
              scriptPubKey: "0014abcdef",
            },
          ],
        },
      });
    });

    expect(result.current.broadcastError).toBeNull();
    expect(rebuildDepositTerms).toHaveBeenCalledTimes(1);
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
    // Restore the factory default — implementations survive clearAllMocks.
    vi.mocked(utxosToExpectedRecord).mockImplementation(() => ({}));
  });
});

// ============================================================================
// Ethereum finality gate on the resume broadcast path
//
// The resume path can broadcast a Pre-PegIn moments after the ETH registration
// mined (user closes the modal, clicks Broadcast from the dashboard). Doing so
// while the registration is still reorg-exposed can leave BTC locked in an
// HTLC whose vault record no longer exists, so the broadcast waits for depth
// first — including on a cross-device resume, where there is no local record
// and no ETH transaction hash to wait on.
// ============================================================================
describe("useVaultActions — handleBroadcast Ethereum finality gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCalculateBtcTxHash.mockReturnValue("0xmatching_pre_pegin_hash");
    mockGetVaultFromChain.mockResolvedValue({
      prePeginTxHash: "0xmatching_pre_pegin_hash",
      hashlock: "0xonchain_hashlock",
      status: OnChainBtcVaultStatus.PENDING,
      createdAt: 1_000n,
    } as never);
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: makeMatchingProtocolInfoBatch(),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);
    mockVerifyResumeParticipantKeys.mockResolvedValue(undefined);
    mockFetchVaultById.mockResolvedValue(baseVault as never);
    // Implementations survive clearAllMocks, so re-assert the default here
    // rather than at the end of the test that overrides it — a failing test
    // would otherwise leak a never-resolving mock into the rest of the file.
    mockAssertUtxosAvailable.mockResolvedValue(undefined);
    mockWaitForEthRegistrationDepth.mockResolvedValue({
      confirmations: 8,
      basicInfo: MATCHING_BASIC_INFO,
    } as never);
  });

  it("consults the gate before broadcasting, even for an already-deep registration", async () => {
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    // No "already deep enough" shortcut computed from the earlier vault read:
    // the gate re-reads live registry state and supplies the observation the
    // post-wait status check uses.
    expect(mockWaitForEthRegistrationDepth).toHaveBeenCalledWith(
      expect.objectContaining({ vaultIds: ["0xvaultId"] }),
    );
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
    expect(result.current.broadcastError).toBeNull();
  });

  it("shows no confirmation counter for a registration that is already final", async () => {
    // The gate reports the (large) depth once on its way out. Rendering that
    // would flash a nonsensical counter over a deposit that never waited.
    mockWaitForEthRegistrationDepth.mockImplementation((async (params: {
      onProgress?: (p: { confirmations: number; required: number }) => void;
    }) => {
      params.onProgress?.({ confirmations: 50_000, required: 8 });
      return {
        confirmations: 50_000,
        basicInfo: MATCHING_BASIC_INFO,
      };
    }) as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.ethConfirmationDetail).toBeNull();
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
  });

  it("waits for depth before broadcasting", async () => {
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(
      mockWaitForEthRegistrationDepth.mock.invocationCallOrder[0],
    ).toBeLessThan(
      mockBroadcastPrePeginTransaction.mock.invocationCallOrder[0],
    );
  });

  it("does not touch the BTC wallet while waiting for depth", async () => {
    mockWaitForEthRegistrationDepth.mockRejectedValue(
      new Error("still waiting for Ethereum confirmations"),
    );

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    // The gate sits ahead of the wallet-liveness probe and everything after
    // it, so a deposit we refuse to broadcast never produces a wallet popup.
    expect(mockSignPsbt).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(result.current.broadcastError?.body).toBe(
      "still waiting for Ethereum confirmations",
    );
  });

  it("publishes live confirmation progress while waiting and clears it after", async () => {
    const observed: Array<{ confirmations: number; required: number }> = [];
    mockWaitForEthRegistrationDepth.mockImplementation((async (params: {
      onProgress?: (p: { confirmations: number; required: number }) => void;
    }) => {
      for (const confirmations of [5, 6, 7, 8]) {
        params.onProgress?.({ confirmations, required: 8 });
        observed.push({ confirmations, required: 8 });
      }
      return {
        confirmations: 8,
        basicInfo: MATCHING_BASIC_INFO,
      };
    }) as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(observed.map((p) => p.confirmations)).toEqual([5, 6, 7, 8]);
    // Cleared once the gate releases, so the panel does not linger over the
    // BTC signing step that follows.
    expect(result.current.ethConfirmationDetail).toBeNull();
  });

  it("passes an abort signal and stops before the wallet when the modal unmounts", async () => {
    let capturedSignal: AbortSignal | undefined;
    let releaseWait: (() => void) | undefined;
    mockWaitForEthRegistrationDepth.mockImplementation((async (params: {
      signal?: AbortSignal;
    }) => {
      capturedSignal = params.signal;
      await new Promise<void>((resolve) => {
        releaseWait = resolve;
      });
      return {
        confirmations: 8,
        basicInfo: MATCHING_BASIC_INFO,
      };
    }) as never);

    const { result, unmount } = renderHook(() => useVaultActions());

    let broadcastPromise: Promise<void> | undefined;
    await act(async () => {
      broadcastPromise = result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
      await Promise.resolve();
    });

    expect(capturedSignal).toBeDefined();
    expect(capturedSignal!.aborted).toBe(false);

    // Closing the resume modal must cancel the wait, not leave it running to
    // raise a BTC wallet popup with no UI behind it.
    await act(async () => {
      unmount();
      await new Promise((resolve) => queueMicrotask(() => resolve(null)));
    });

    expect(capturedSignal!.aborted).toBe(true);

    await act(async () => {
      releaseWait?.();
      await broadcastPromise;
    });

    expect(mockSignPsbt).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  it("shows the terminal spent-input callout on resume, matching the fresh flow", async () => {
    // Every resume is post-registration, so the same typed error must not
    // fall through to the SDK's "create a new peg-in request" wording.
    mockAssertUtxosAvailable.mockRejectedValueOnce(
      new UtxoNotAvailableError([{ txid: "ab".repeat(32), vout: 0 }]),
    );

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.inputSpentAfterRegistration,
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  it("does not start signing when the modal unmounts after finality but before the broadcast", async () => {
    // Several network round-trips sit between the finality gate and the
    // signature (UTXO availability, version and key re-checks). Unmounting
    // during one of them must not still raise a signing popup.
    let releaseUtxoCheck: (() => void) | undefined;
    mockAssertUtxosAvailable.mockImplementation((async () => {
      await new Promise<void>((resolve) => {
        releaseUtxoCheck = resolve;
      });
    }) as never);

    const { result, unmount } = renderHook(() => useVaultActions());

    let broadcastPromise: Promise<void> | undefined;
    await act(async () => {
      broadcastPromise = result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
      await Promise.resolve();
    });

    await act(async () => {
      unmount();
      await new Promise((resolve) => queueMicrotask(() => resolve(null)));
    });

    await act(async () => {
      releaseUtxoCheck?.();
      await broadcastPromise;
    });

    expect(mockSignPsbt).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  it("re-checks the on-chain status after the wait and refuses a vault that left PENDING", async () => {
    // The PENDING gate ran before the wait; a wait spanning minutes can outlive
    // that reading, so the post-wait observation is authoritative.
    mockWaitForEthRegistrationDepth.mockResolvedValue({
      confirmations: 8,
      basicInfo: { status: OnChainBtcVaultStatus.VERIFIED },
    } as never);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
    });

    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(result.current.broadcastError?.body).toContain("VERIFIED");
  });

  it("applies the gate on a cross-device resume that has no local record", async () => {
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      // No pendingPegin: the depth proof comes from the chain read, not from
      // localStorage, which is what makes this path gate-able at all.
      await result.current.handleBroadcast({ ...baseBroadcastParams });
    });

    expect(mockWaitForEthRegistrationDepth).toHaveBeenCalledWith(
      expect.objectContaining({ vaultIds: ["0xvaultId"] }),
    );
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
  });

  it("surfaces a depth timeout as the Ethereum-confirmation copy, not a broadcast failure", async () => {
    // The typed error must survive the catch with its prototype intact. If it
    // is flattened to a string first, the mapper falls through to message
    // matching and the user is told their Bitcoin broadcast failed — when no
    // broadcast was ever attempted.
    mockWaitForEthRegistrationDepth.mockRejectedValue(
      new PeginRegistrationNotFinalError(
        "Peg-in registration did not reach 8 Ethereum confirmations within 600000ms.",
      ),
    );
    const removePendingPeginTyped = vi.fn();

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
        removePendingPegin: removePendingPeginTyped,
      });
    });

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.ethRegistrationNotFinal,
    );
    expect(result.current.broadcastError).not.toEqual(
      COPY.deposit.errors.broadcastFailed,
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(removePendingPeginTyped).not.toHaveBeenCalled();
  });

  it("keeps the pending entry when the depth wait fails", async () => {
    mockWaitForEthRegistrationDepth.mockRejectedValue(
      new Error("Peg-in registration did not reach 8 Ethereum confirmations"),
    );
    const removePendingPegin = vi.fn();

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
        removePendingPegin,
      });
    });

    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    // The registration is valid and retryable — dropping the record would
    // discard the build-version and key stamps the next attempt needs.
    expect(removePendingPegin).not.toHaveBeenCalled();
    expect(result.current.ethConfirmationDetail).toBeNull();
  });
});

describe("useVaultActions — activation floor (peginActivationDelay)", () => {
  // SHA-256 of 0x00..01, matching the sibling activation suite so the secret
  // passes the hashlock check and execution actually reaches the floor gate.
  const SECRET =
    "0x0000000000000000000000000000000000000000000000000000000000000001";
  const ON_CHAIN_HASHLOCK =
    "0xec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5";

  // verifiedAt 1000 + delay 150 => activation permitted from block 1150.
  const VERIFIED_AT = 1_000n;
  const DELAY = 150n;

  // Registered before it was verified, as on chain, so a head that lags
  // verifiedAt is still at or above the registration block.
  const CREATED_AT = 900n;

  function readerAtFloor() {
    return readerReturning(
      {
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
        verifiedAt: VERIFIED_AT,
      },
      { status: OnChainBtcVaultStatus.VERIFIED, createdAt: CREATED_AT },
    );
  }

  const params = {
    vaultId: "0xvaultId" as Hex,
    secretHex: SECRET,
    depositorEthAddress: "0xdepositor",
    onRefetchActivities: vi.fn(),
    onShowSuccessModal: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    gateMock.value = { protocol: null, aave: null };
    onChainPauseMock.value = { protocol: null, aave: null };
    mockGetPeginActivationDelay.mockResolvedValue(DELAY);
    mockGetVaultRegistryReader.mockReturnValue(readerAtFloor());
  });

  // `vi.clearAllMocks()` keeps implementations, so restore the file-wide
  // delay of 0 or this suite's window would gate every later activation test.
  afterEach(() => {
    mockGetPeginActivationDelay.mockResolvedValue(0n);
  });

  it("does not reveal the secret while the activation floor has not elapsed", async () => {
    mockGetBlockNumber.mockResolvedValue(1_100n); // 50 blocks short

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
  });

  it("reveals the secret once the floor is reached, inclusive of the boundary block", async () => {
    // The contract reverts on `block.number < verifiedAt + delay`, so exactly
    // 1150 must be accepted — an off-by-one here would strand the user a block.
    mockGetBlockNumber.mockResolvedValue(1_150n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).toHaveBeenCalled();
  });

  it("sends a not-proven Withdraw while the activation floor has not elapsed, which the contract exempts", async () => {
    // Not proven, so the deadline margin applies; the wide default window clears it.
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unproven",
      reason: "the PegIn has not spent the HTLC",
    });
    mockGetBlockNumber.mockResolvedValue(1_100n); // 50 blocks short of the floor

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).toHaveBeenCalledTimes(1);
  });

  it("aborts rather than revealing when the delay cannot be read (fail closed)", async () => {
    mockGetBlockNumber.mockResolvedValue(9_999n); // floor long since elapsed
    mockGetPeginActivationDelay.mockRejectedValue(new Error("RPC down"));

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
  });

  it("captures a params reader that cannot resolve as a deadline failure, not a floor interruption", async () => {
    // The floor and deadline reads share the reader. Its failure blocks every
    // activation, so it must reach the activation.reveal telemetry even
    // though the floor read would otherwise settle first.
    mockGetBlockNumber.mockResolvedValue(9_999n);
    vi.mocked(getProtocolParamsReader).mockRejectedValueOnce(
      new Error("address resolution failed"),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationWindowUnavailable,
    );
    expect(mockLoggerError).toHaveBeenCalledTimes(1);
    const [, ctx] = mockLoggerError.mock.calls[0];
    expect(ctx.tags.funnelStage).toBe("activation.reveal");
  });

  it("reveals immediately when the protocol delay is 0, even if currentBlock lags verifiedAt", async () => {
    mockGetPeginActivationDelay.mockResolvedValue(0n);
    mockGetBlockNumber.mockResolvedValue(VERIFIED_AT - 1n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).toHaveBeenCalled();
  });

  it("aborts at delay 0 when getBlockNumber fails, because the deadline is unverifiable", async () => {
    // Supersedes "reveals at delay 0 even when getBlockNumber fails". The head
    // used to be optional: delay 0 disables the floor, so a blip could be
    // ignored. The activation ceiling needs the same read and cannot be
    // skipped — without the head we cannot tell whether this reveal still has
    // room to be mined, and a late one publishes the secret for nothing.
    mockGetPeginActivationDelay.mockResolvedValue(0n);
    mockGetBlockNumber.mockRejectedValue(new Error("RPC down"));

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationWindowUnavailable,
    );
  });

  it("aborts rather than revealing when verifiedAt is unreadable (fail closed)", async () => {
    mockGetBlockNumber.mockResolvedValue(9_999n);
    mockGetVaultRegistryReader.mockReturnValue(
      readerReturning({
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
        verifiedAt: 0n,
      }),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
  });
});

// ============================================================================
// Activation ceiling. Activation puts the HTLC secret in calldata, so a reveal
// that lands after `createdAt + pegInActivationTimeout` reverts AND publishes
// the secret: the vault expires with ActivationTimeout, and the PegIn can be
// broadcast with it. The dashboard gate is UX-only and up to a poll interval
// stale, so the margin is re-checked here on fresh reads. A Withdraw gets the
// same margin unless its PegIn is proven to have spent the HTLC.
// ============================================================================
describe("useVaultActions — activation deadline margin", () => {
  const SECRET =
    "0x0000000000000000000000000000000000000000000000000000000000000001";
  const ON_CHAIN_HASHLOCK =
    "0xec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5";

  // createdAt 1000 + timeout 100 => the contract accepts a transaction mined
  // at block 1100 or earlier. The head is already mined, so from head H the
  // room left is 1100 - H. The margin is 25 blocks, so head 1074 (26 left) is
  // the last that reveals and head 1075 (25 left) the first that refuses.
  const CREATED_AT = 1_000n;
  const TIMEOUT = 100n;

  const params = {
    vaultId: "0xvaultId" as Hex,
    secretHex: SECRET,
    depositorEthAddress: "0xdepositor",
    onRefetchActivities: vi.fn(),
    onShowSuccessModal: vi.fn(),
  };

  function readerWithDeadline() {
    return readerReturning(
      {
        depositorSignedPeginTx: "0xdeadbeef",
        hashlock: ON_CHAIN_HASHLOCK,
        verifiedAt: CREATED_AT,
      },
      { status: OnChainBtcVaultStatus.VERIFIED, createdAt: CREATED_AT },
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    gateMock.value = { protocol: null, aave: null };
    onChainPauseMock.value = { protocol: null, aave: null };
    mockGetTBVProtocolParams.mockResolvedValue({
      pegInActivationTimeout: TIMEOUT,
    });
    mockGetVaultRegistryReader.mockReturnValue(readerWithDeadline());
    mockHeadAgeSeconds.value = 0n;
    // The mocked head and readHeadBlock each read the clock. Freeze it, so a
    // second that ticks over between the two reads cannot add a block of lag
    // and move these tests off the edge they pin.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses when the RPC head is too old to size the margin from", async () => {
    // A node that is behind returns an old head, and each block of lag adds a
    // block to the room left. 1000 alone would clear the margin easily.
    mockGetBlockNumber.mockResolvedValue(1_000n);
    mockHeadAgeSeconds.value = 121n;

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationWindowUnavailable,
    );
  });

  it("refuses when the RPC head shows this device's clock is slow", async () => {
    // A slow clock makes an old head look fresh, so its lag goes uncounted.
    // A head stamped more than one slot ahead proves the clock is slow.
    mockGetBlockNumber.mockResolvedValue(1_000n);
    mockHeadAgeSeconds.value = -13n;

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationWindowUnavailable,
    );
  });

  it("refuses when the RPC head is below the vault's registration block", async () => {
    mockGetBlockNumber.mockResolvedValue(999n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationWindowUnavailable,
    );
  });

  it("reveals the secret while a comfortable margin remains", async () => {
    mockGetBlockNumber.mockResolvedValue(1_000n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).toHaveBeenCalledTimes(1);
  });

  it("reveals on the last head that still clears the margin", async () => {
    mockGetBlockNumber.mockResolvedValue(1_074n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).toHaveBeenCalledTimes(1);
  });

  it("refuses at the first head that leaves only the margin", async () => {
    mockGetBlockNumber.mockResolvedValue(1_075n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationWindowClosing,
    );
    // The margin only shrinks, so the refusal must not offer Retry.
    expect(result.current.activationErrorTerminal).toBe(true);
  });

  it("counts the head's possible lag against the margin", async () => {
    // 1065 alone leaves 35 blocks. A head 120 s old may lag by 10, so the
    // chain may already be at 1075, where only the margin is left.
    mockGetBlockNumber.mockResolvedValue(1_065n);
    mockHeadAgeSeconds.value = 120n;

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationWindowClosing,
    );
    expect(result.current.activationErrorTerminal).toBe(true);
  });

  it("refuses after the window has closed outright", async () => {
    mockGetBlockNumber.mockResolvedValue(1_200n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationErrorTerminal).toBe(true);
  });

  it("refuses when the margin runs out while the chain switch is pending", async () => {
    // The first read clears the margin; the head read right before the write
    // does not. Time spent in the chain-switch prompt must not carry the
    // secret past the deadline.
    mockGetBlockNumber
      .mockResolvedValueOnce(1_000n)
      .mockResolvedValueOnce(1_075n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationWindowClosing,
    );
    expect(result.current.activationErrorTerminal).toBe(true);
  });

  it("skips the margin for a Withdraw whose PegIn is proven to spend the HTLC", async () => {
    // The proven PegIn's witness already holds the secret (stubbed proven).
    mockGetBlockNumber.mockResolvedValue(1_090n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).toHaveBeenCalledTimes(1);
  });

  it("skips the fresh-head re-check for a proven Withdraw", async () => {
    mockGetBlockNumber
      .mockResolvedValueOnce(1_000n)
      .mockResolvedValueOnce(1_075n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).toHaveBeenCalledTimes(1);
  });

  it("sends a proven Withdraw when the head cannot be read", async () => {
    mockGetBlockNumber.mockRejectedValue(new Error("RPC down"));
    vi.mocked(activationRedeemedForDepositor).mockReturnValue(true);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).toHaveBeenCalledTimes(1);
    expect(result.current.activationError).toBeNull();
  });

  it("sends a proven Withdraw when the activation timeout cannot be read", async () => {
    mockGetBlockNumber.mockResolvedValue(1_000n);
    mockGetTBVProtocolParams.mockRejectedValue(new Error("RPC down"));
    vi.mocked(activationRedeemedForDepositor).mockReturnValue(true);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).toHaveBeenCalledTimes(1);
    expect(result.current.activationError).toBeNull();
  });

  it("refuses a not-proven Withdraw inside the margin, terminally, with the Withdraw text", async () => {
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unproven",
      reason: "the PegIn has not spent the HTLC",
    });
    mockGetBlockNumber.mockResolvedValue(1_075n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).not.toHaveBeenCalled();
    expect(getWalletClient).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.withdrawWindowClosing,
    );
    expect(result.current.activationErrorTerminal).toBe(true);
    // Inside the margin the failure screen never offers Withdraw.
    expect(result.current.activationFailureKind).toBe("other");
  });

  it("refuses a Withdraw whose proof is unavailable inside the margin, retryably", async () => {
    const proofCause = new Error("Mempool API error (503)");
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unavailable",
      cause: proofCause,
    });
    mockGetBlockNumber.mockResolvedValue(1_075n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.withdrawWindowClosingUnchecked,
    );
    expect(result.current.activationErrorTerminal).toBe(false);
  });

  it("refuses a Withdraw whose proof is unavailable once the deadline has passed, terminally", async () => {
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unavailable",
      cause: new Error("Mempool API error (503)"),
    });
    // createdAt 1000 + timeout 100: head 1100 leaves no block to include in.
    mockGetBlockNumber.mockResolvedValue(1_100n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.withdrawWindowClosing,
    );
    expect(result.current.activationErrorTerminal).toBe(true);
  });

  it("captures the unreadable proof's cause when the margin refuses a Withdraw", async () => {
    const proofCause = new Error("Mempool API error (503)");
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unavailable",
      cause: proofCause,
    });
    mockGetBlockNumber.mockResolvedValue(1_075n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockLoggerError).toHaveBeenCalledTimes(1);
    const captured = mockLoggerError.mock.calls[0][0] as Error;
    expect(captured.message).toBe(
      COPY.pegin.messages.withdrawWindowClosingUnchecked,
    );
    expect(captured.cause).toBe(proofCause);
  });

  it("sends a not-proven Withdraw on the last head that clears the margin", async () => {
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unproven",
      reason: "the PegIn has not spent the HTLC",
    });
    mockGetBlockNumber.mockResolvedValue(1_074n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).toHaveBeenCalledTimes(1);
  });

  it("refuses a not-proven Withdraw whose fresh head crossed the margin before the write", async () => {
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unproven",
      reason: "the PegIn has not spent the HTLC",
    });
    mockGetBlockNumber
      .mockResolvedValueOnce(1_000n)
      .mockResolvedValueOnce(1_075n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.withdrawWindowClosing,
    );
    expect(result.current.activationErrorTerminal).toBe(true);
  });

  it("refuses a Withdraw whose proof is unavailable when the fresh head crossed the margin before the write, retryably", async () => {
    const proofCause = new Error("Mempool API error (503)");
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unavailable",
      cause: proofCause,
    });
    mockGetBlockNumber
      .mockResolvedValueOnce(1_000n)
      .mockResolvedValueOnce(1_075n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.withdrawWindowClosingUnchecked,
    );
    expect(result.current.activationErrorTerminal).toBe(false);
    const captured = mockLoggerError.mock.calls[0][0] as Error;
    expect(captured.cause).toBe(proofCause);
  });

  it("refuses a not-proven Withdraw when the head cannot be read", async () => {
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unproven",
      reason: "the PegIn has not spent the HTLC",
    });
    mockGetBlockNumber.mockRejectedValue(new Error("RPC down"));

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationWindowUnavailable,
    );
  });

  it("refuses a not-proven Withdraw when the activation timeout cannot be read", async () => {
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unproven",
      reason: "the PegIn has not spent the HTLC",
    });
    mockGetBlockNumber.mockResolvedValue(1_000n);
    mockGetTBVProtocolParams.mockRejectedValue(new Error("RPC down"));

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationWindowUnavailable,
    );
  });

  it("refuses a not-proven Withdraw when the head is below the registration block", async () => {
    mockProvePeginSpendsHtlc.mockResolvedValueOnce({
      status: "unproven",
      reason: "the PegIn has not spent the HTLC",
    });
    mockGetBlockNumber.mockResolvedValue(999n);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation({
        ...params,
        redeemImmediately: true,
      });
    });

    expect(mockActivateVaultWithSecretAndRedeem).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationWindowUnavailable,
    );
  });

  it("aborts rather than revealing when the timeout cannot be read", async () => {
    mockGetBlockNumber.mockResolvedValue(1_000n);
    mockGetTBVProtocolParams.mockRejectedValue(new Error("RPC down"));

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockActivateVaultWithSecret).not.toHaveBeenCalled();
    expect(result.current.activationError).toBe(
      COPY.pegin.messages.activationWindowUnavailable,
    );
  });

  it("captures a failed deadline read in telemetry", async () => {
    // Unlike the floor read, a failed deadline read blocks every activation:
    // a lagging node, or a TBV parameter that fails validation. It must be
    // visible, not filed as a routine interruption.
    mockGetBlockNumber.mockResolvedValue(1_000n);
    mockGetTBVProtocolParams.mockRejectedValue(
      new Error("maxPegInAmount below minimumPegInAmount"),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.handleActivation(params);
    });

    expect(mockLoggerError).toHaveBeenCalled();
  });
});

// ============================================================================
// Ack window on the resume broadcast. A Pre-PegIn that cannot reach the vault
// provider's confirmation depth and be acknowledged before
// `createdAt + pegInAckTimeout` locks BTC into an HTLC only the refund path
// releases, so the broadcast is refused before any wallet prompt once less
// than that margin remains.
// ============================================================================
describe("useVaultActions — handleBroadcast ack window", () => {
  // createdAt 1000 + timeout 1000: the contract accepts an ACK mined at block
  // 2000 or earlier. At depth 6 the margin is 425 blocks, so head 1574 (426
  // left) is the last that broadcasts and head 1575 (425 left) the first that
  // refuses.
  const CREATED_AT = 1_000n;
  const PEGIN_ACK_TIMEOUT = 1_000n;
  const LAST_BROADCASTING_HEAD = 1_574n;
  const FIRST_REFUSING_HEAD = 1_575n;

  function broadcastParams() {
    return { ...baseBroadcastParams, pendingPegin: { ...basePendingPegin } };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockCalculateBtcTxHash.mockReturnValue("0xmatching_pre_pegin_hash");
    mockGetVaultFromChain.mockResolvedValue({
      prePeginTxHash: "0xmatching_pre_pegin_hash",
      hashlock: "0xonchain_hashlock",
      status: OnChainBtcVaultStatus.PENDING,
      createdAt: CREATED_AT,
      offchainParamsVersion: basePendingPegin.buildOffchainParamsVersion,
    } as never);
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: makeMatchingProtocolInfoBatch(),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);
    mockVerifyResumeParticipantKeys.mockResolvedValue(undefined);
    mockFetchVaultById.mockResolvedValue(baseVault as never);
    mockWaitForEthRegistrationDepth.mockResolvedValue({
      confirmations: 8,
      basicInfo: { ...MATCHING_BASIC_INFO, createdAt: CREATED_AT },
    } as never);
    mockGetTBVProtocolParams.mockResolvedValue({
      ...WIDE_PROTOCOL_PARAMS,
      pegInAckTimeout: PEGIN_ACK_TIMEOUT,
    });
    // The mocked head and the head reader each read the clock. Freeze it, so
    // a second that ticks over between the two reads cannot add a block of
    // lag and move these tests off the edge they pin.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("broadcasts on the last head that still clears the margin", async () => {
    mockGetBlockNumber.mockResolvedValue(LAST_BROADCASTING_HEAD);

    const { result } = renderHook(() => useVaultActions());
    await act(() => result.current.handleBroadcast(broadcastParams()));

    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
    expect(result.current.broadcastError).toBeNull();
  });

  it("refuses at the first head that leaves only the margin, before any wallet prompt", async () => {
    mockGetBlockNumber.mockResolvedValue(FIRST_REFUSING_HEAD);
    // "unisat" is a probe-safe wallet, so a liveness probe would call
    // connectWallet(); none may happen for a broadcast that is refused.
    const connector = makeDefaultChainConnector();
    vi.mocked(useChainConnector).mockReturnValue({
      connectedWallet: { ...connector.connectedWallet, id: "unisat" },
    } as never);

    const { result } = renderHook(() => useVaultActions());
    await act(() => result.current.handleBroadcast(broadcastParams()));

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.broadcastAckWindowElapsed,
    );
    expect(
      connector.connectedWallet.provider.connectWallet,
    ).not.toHaveBeenCalled();
    expect(mockGetPublicKeyHex).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  it("refuses an intent wallet before resolving inputs, rebuilding terms or any device I/O", async () => {
    mockGetBlockNumber.mockResolvedValue(FIRST_REFUSING_HEAD);
    const connector = makeDefaultChainConnector();
    const approveDepositTerms = vi.fn().mockResolvedValue(undefined);
    Object.assign(connector.connectedWallet.provider, {
      deriveContextHash: vi.fn().mockResolvedValue("ab".repeat(32)),
      approveDepositTerms,
      getChangeAddress: vi.fn().mockResolvedValue("tb1pledgerchange"),
    });
    vi.mocked(useChainConnector).mockReturnValue(connector as never);

    const { result } = renderHook(() => useVaultActions());
    await act(() => result.current.handleBroadcast(broadcastParams()));

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.broadcastAckWindowElapsed,
    );
    expect(resolveFundedTxFeeAndUtxos).not.toHaveBeenCalled();
    expect(rebuildDepositTerms).not.toHaveBeenCalled();
    expect(approveDepositTerms).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  it("measures the window from the post-finality registration block, not the pre-wait read", async () => {
    // The pre-wait read says block 1000 (deadline 2000, 600 left at head
    // 1400); the gate's final observation says 500 (deadline 1500, 100 left).
    // Only the latter refuses.
    mockGetBlockNumber.mockResolvedValue(1_400n);
    mockWaitForEthRegistrationDepth.mockResolvedValue({
      confirmations: 8,
      basicInfo: { ...MATCHING_BASIC_INFO, createdAt: 500n },
    } as never);

    const { result } = renderHook(() => useVaultActions());
    await act(() => result.current.handleBroadcast(broadcastParams()));

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.broadcastAckWindowElapsed,
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  it("keeps the pending entry when the ack window refuses", async () => {
    // Nothing was broadcast and the record is still the only local copy of
    // the build stamps; removing it would not make the deposit resumable.
    mockGetBlockNumber.mockResolvedValue(FIRST_REFUSING_HEAD);
    const removePendingPegin = vi.fn();

    const { result } = renderHook(() => useVaultActions());
    await act(() =>
      result.current.handleBroadcast({
        ...broadcastParams(),
        removePendingPegin,
      }),
    );

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.broadcastAckWindowElapsed,
    );
    expect(removePendingPegin).not.toHaveBeenCalled();
  });

  it("refuses with the window-unavailable callout when the window cannot be measured", async () => {
    // A head too old to use is unreadable, not "plenty of room" — and the
    // depositor is told that in copy, not in the node's words.
    mockGetBlockNumber.mockResolvedValue(CREATED_AT);
    mockHeadAgeSeconds.value = 121n;

    const { result } = renderHook(() => useVaultActions());
    await act(() => result.current.handleBroadcast(broadcastParams()));

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.broadcastAckWindowUnavailable,
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });
});

describe("useVaultActions — handleBroadcast position capacity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCalculateBtcTxHash.mockReturnValue("0xmatching_pre_pegin_hash");
    mockGetVaultFromChain.mockResolvedValue({
      prePeginTxHash: "0xmatching_pre_pegin_hash",
      hashlock: "0xonchain_hashlock",
      status: OnChainBtcVaultStatus.PENDING,
      offchainParamsVersion: basePendingPegin.buildOffchainParamsVersion,
      htlcVout: 1,
    } as never);
    mockGetVaultRegistryReader.mockReturnValue({
      getProtocolInfoBatch: makeMatchingProtocolInfoBatch(),
    } as unknown as ReturnType<typeof getVaultRegistryReader>);
    mockVerifyResumeParticipantKeys.mockResolvedValue(undefined);
    mockFetchVaultById.mockResolvedValue(baseVault as never);
  });

  it("refuses a full position before any BTC wallet prompt", async () => {
    mockAssertResumePositionCapacity.mockRejectedValue(
      new PositionCapacityExceededError({
        checkpoint: { stage: "broadcast", vaultId: "0xvaultId" },
        vaultCount: 1,
        amount: 100_000n,
        inFlightVaultCount: 0,
        inFlightAmount: 0n,
      }),
    );
    // "unisat" is a probe-safe wallet, so a liveness probe would call
    // connectWallet(); none may happen for a broadcast that is refused.
    const connector = makeDefaultChainConnector();
    vi.mocked(useChainConnector).mockReturnValue({
      connectedWallet: { ...connector.connectedWallet, id: "unisat" },
    } as never);

    const { result } = renderHook(() => useVaultActions());
    await act(() =>
      result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      }),
    );

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.positionCapacityExceeded,
    );
    expect(
      connector.connectedWallet.provider.connectWallet,
    ).not.toHaveBeenCalled();
    expect(mockGetPublicKeyHex).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  it("refuses when the position's capacity cannot be read", async () => {
    mockAssertResumePositionCapacity.mockRejectedValue(
      new PositionCapacityUnavailableError("allowedToDeposit unreadable", {
        checkpoint: { stage: "broadcast", vaultId: "0xvaultId" },
        cause: new Error("execution reverted"),
      }),
    );

    const { result } = renderHook(() => useVaultActions());
    await act(() =>
      result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      }),
    );

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.positionCapacityUnavailable,
    );
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });

  it("refuses a listed sibling the chain contradicts before any BTC wallet prompt", async () => {
    mockAssertResumePositionCapacity.mockRejectedValue(
      new BatchSiblingMismatchError({
        vaultId: "0xvaultId",
        siblingId: "0xsiblingId",
        field: "prePeginTxHash",
      }),
    );
    // "unisat" is a probe-safe wallet, so a liveness probe would call
    // connectWallet(); none may happen for a broadcast that is refused.
    const connector = makeDefaultChainConnector();
    vi.mocked(useChainConnector).mockReturnValue({
      connectedWallet: { ...connector.connectedWallet, id: "unisat" },
    } as never);

    const { result } = renderHook(() => useVaultActions());
    await act(() =>
      result.current.handleBroadcast({
        ...baseBroadcastParams,
        batchVaultIds: ["0xvaultId", "0xsiblingId"] as Hex[],
        pendingPegin: { ...basePendingPegin },
      }),
    );

    expect(result.current.broadcastError).toEqual(
      COPY.deposit.errors.batchSiblingMismatch,
    );
    expect(
      connector.connectedWallet.provider.connectWallet,
    ).not.toHaveBeenCalled();
    expect(mockGetPublicKeyHex).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
    expect(baseBroadcastParams.onShowSuccessModal).not.toHaveBeenCalled();
  });

  it("checks the whole batch against the hash-checked transaction and the on-chain record, then broadcasts", async () => {
    const batchVaultIds = ["0xvaultId", "0xsiblingId"] as Hex[];

    const { result } = renderHook(() => useVaultActions());
    await act(() =>
      result.current.handleBroadcast({
        ...baseBroadcastParams,
        batchVaultIds,
        pendingPegin: { ...basePendingPegin },
      }),
    );

    expect(mockAssertResumePositionCapacity).toHaveBeenCalledWith({
      vaultId: "0xvaultId",
      target: {
        depositor: MATCHING_BASIC_INFO.depositor,
        amount: MATCHING_BASIC_INFO.amount,
        applicationEntryPoint: MATCHING_BASIC_INFO.applicationEntryPoint,
        prePeginTxHash: "0xmatching_pre_pegin_hash",
        htlcVout: 1,
      },
      unsignedTxHex: TRUSTED_TX_HEX,
      batchVaultIds,
    });
    expect(mockBroadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
    expect(result.current.broadcastError).toBeNull();
  });

  it("raises no wallet prompt when the modal unmounts while the capacity check is pending", async () => {
    let releaseCapacityCheck: (() => void) | undefined;
    const capacityCheckReached = new Promise<void>((reached) => {
      mockAssertResumePositionCapacity.mockImplementation(() => {
        reached();
        return new Promise<Hex[]>((resolve) => {
          releaseCapacityCheck = () => resolve([baseBroadcastParams.vaultId]);
        });
      });
    });
    // "unisat" is a probe-safe wallet, so the liveness probe that follows the
    // check would call connectWallet().
    const connector = makeDefaultChainConnector();
    vi.mocked(useChainConnector).mockReturnValue({
      connectedWallet: { ...connector.connectedWallet, id: "unisat" },
    } as never);

    const { result, unmount } = renderHook(() => useVaultActions());

    let broadcastPromise: Promise<void> | undefined;
    await act(async () => {
      broadcastPromise = result.current.handleBroadcast({
        ...baseBroadcastParams,
        pendingPegin: { ...basePendingPegin },
      });
      await capacityCheckReached;
    });

    await act(async () => {
      unmount();
      await new Promise((resolve) => queueMicrotask(() => resolve(null)));
    });

    // The check passes, but only after the flow was cancelled.
    await act(async () => {
      releaseCapacityCheck?.();
      await broadcastPromise;
    });

    expect(
      connector.connectedWallet.provider.connectWallet,
    ).not.toHaveBeenCalled();
    expect(mockGetPublicKeyHex).not.toHaveBeenCalled();
    expect(mockSignPsbt).not.toHaveBeenCalled();
    expect(mockBroadcastPrePeginTransaction).not.toHaveBeenCalled();
  });
});
