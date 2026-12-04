/**
 * Tests for useDepositFlow hook
 *
 * Tests the batch pegin flow where all vaults share a single Pre-PegIn
 * transaction with multiple HTLC outputs (one per vault).
 */

import type { BitcoinWallet } from "@babylonlabs-io/ts-sdk/shared";
import {
  DepositNotAllowedError,
  type DepositTerms,
  type DepositTermsApprover,
} from "@babylonlabs-io/ts-sdk/tbv/core";
import { UtxoNotAvailableError } from "@babylonlabs-io/ts-sdk/tbv/core/utils";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  createWalletClient,
  custom,
  InsufficientFundsError,
  WaitForTransactionReceiptTimeoutError,
  type Address,
  type Hex,
  type WalletClient,
} from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CONTRACTS } from "@/config/contracts";
import { getETHChain } from "@/config/network";
import {
  getOptimisticDepositState,
  hasPayoutSignCancelRecord,
  resetOptimisticDepositState,
} from "@/context/deposit/optimisticDepositState";
import { COPY } from "@/copy";
import { BtcWalletLivenessError } from "@/utils/btc";
import type { CancellableSigningProvider } from "@/utils/cancelSigning";
import {
  PositionCapacityExceededError,
  PositionCapacityUnavailableError,
  VaultLifecycleStateError,
} from "@/utils/errors";

import { DepositFlowStep } from "../depositFlowSteps";
import { useDepositFlow } from "../useDepositFlow";

const DEPOSIT_ERRORS = COPY.deposit.errors;

// ============================================================================
// Mocks
// ============================================================================

vi.mock("@/utils/rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/rpc")>()),
  getVpProxyUrl: (address: string) => `https://proxy.test/rpc/${address}`,
}));

// Two protocol-parameter snapshots, hoisted so the mocks below and the
// assertions further down share one source of truth.
//
// They hold deliberately DIFFERENT values. `peginConfig` is what the pinned
// chain read returns and is the only thing the Bitcoin lock may be built from;
// `cachedConfig` is what the React Query context holds and stands in for a
// stale cache. Backing both mocks with one object would make every downstream
// assertion blind to which source a value came from — and that blindness is
// exactly how a build value sourced from the cache can ship green.
const chainMocks = vi.hoisted(() => {
  const peginConfig = {
    // Non-default on purpose: a literal version in useDepositFlow would
    // fail the preparePeginTransaction assertion.
    activeVaultCoreVersion: 3,
    timelockPegin: 111,
    timelockRefund: 222,
    offchainParams: {
      babeInstancesToFinalize: 2,
      councilQuorum: 1,
      securityCouncilKeys: ["0xcouncil1"],
      feeRate: 10n,
      timelockAssert: 111n,
      minPeginFeeRate: 3n,
      minPrepeginDepth: 6,
    },
    offchainParamsVersion: 7,
    // Unversioned half of the read. These bounds ACCEPT the 100000n-per-vault
    // fixtures below; the cached copy's deliberately do not (see there).
    minimumPegInAmount: 10_000n,
    maxPegInAmount: 10_000_000n,
    maxHtlcOutputCount: 5,
    maxFundingInputCount: 20,
  };
  // Every field the lock commits to differs, so an assertion on any of them
  // discriminates between the two sources. The two version labels deliberately
  // match: `assertBuildConfigMatchesForm` compares only those, so making them
  // differ would abort the flow before the build and these tests would assert
  // nothing.
  //
  // That combination — same version, different values — is a chain state the
  // protocol cannot actually produce, since a versioned struct means one
  // version is one parameter set. It is a fixture built to isolate *which
  // object a value was read from*, not a scenario. Real drift moves the version
  // too and is caught by the guard; this catches the wiring mistake underneath.
  const cachedConfig = {
    ...peginConfig,
    timelockPegin: 999,
    timelockRefund: 888,
    offchainParams: {
      ...peginConfig.offchainParams,
      timelockAssert: 999n,
      feeRate: 77n,
      minPeginFeeRate: 88n,
    },
    // Bounds that would REJECT the fixtures: 100000n is below this minimum and
    // above this maximum, and the default deposit asks for two vaults against a
    // cap of one. So the happy-path tests below pass only while
    // `assertBuildWithinPinnedLimits` reads the pinned config. Point it at the
    // cached one and they fail — which is the whole point of keeping two
    // objects, since the bounds carry no version label for the drift guard to
    // compare.
    minimumPegInAmount: 500_000n,
    maxPegInAmount: 900_000n,
    maxHtlcOutputCount: 1,
    maxFundingInputCount: 1,
  };
  return {
    peginConfig,
    cachedConfig,
    /** Block the flow pins its protocol-state reads to. */
    pinnedBlock: 4_242_042n,
    getPegInConfiguration: vi.fn(async () => peginConfig),
  };
});

vi.mock("@/clients/eth-contract/pinnedReadBlock", () => ({
  resolvePinnedReadBlock: vi.fn(async () => chainMocks.pinnedBlock),
}));

vi.mock("@/clients/eth-contract/sdk-readers", () => ({
  getVaultRegistryReader: vi.fn(() => ({
    getVaultProviderGenesisBtcPubKey: vi.fn(async () => "ab".repeat(32)),
    getCurrentVaultProviderOperationBtcKey: vi.fn(async () => "ab".repeat(32)),
    getVaultKeyEpochs: vi.fn(async () => ({
      vpKeyEpoch: 0n,
      appKeeperKeyEpoch: 0n,
      ucKeyEpoch: 0n,
    })),
    getVaultProviderOperationBtcKeyAtEpoch: vi.fn(async () => "ab".repeat(32)),
  })),
  getReadersAtBlock: vi.fn(async () => ({
    vaultKeeperReader: {},
    universalChallengerReader: {},
    operationKeyReader: {},
    protocolParamsReader: {
      getPegInConfiguration: chainMocks.getPegInConfiguration,
    },
  })),
}));

vi.mock("@babylonlabs-io/wallet-connector/btc-eth", () => ({
  getSharedWagmiConfig: () => ({}),
  useChainConnector: vi.fn(),
}));

const ethFundsMocks = vi.hoisted(() => ({
  getBalance: vi.fn(),
  getPegInFeeFromChain: vi.fn(),
  account: {
    address: "0xEthAddress123" as Address,
    chainId: 11155111,
    connector: { uid: "deposit-connector" },
  },
}));
vi.mock("wagmi", () => ({ useAccount: () => ethFundsMocks.account }));
vi.mock("wagmi/actions", () => ({ getAccount: () => ethFundsMocks.account }));
vi.mock("@/clients/eth-contract/client", () => ({
  ethClient: {
    getPublicClient: () => ({ getBalance: ethFundsMocks.getBalance }),
  },
}));
vi.mock("@/clients/eth-contract/btc-vault-registry/query", () => ({
  getPegInFeeFromChain: ethFundsMocks.getPegInFeeFromChain,
}));

// The Ethereum finality gate polls the chain for ~1.6 min in production. It is
// a real await in the flow, so every test would hang without a stub; the tests
// that care about the gate itself override this per-case.
vi.mock("@/services/vault/ethConfirmationGate", () => ({
  waitForEthRegistrationDepth: vi.fn(async () => ({
    confirmations: 8,
    basicInfo: { status: 0, createdAt: 4_242_050n },
  })),
}));

// The ack-window gate reads the chain head and the protocol parameters. Stubbed
// open so the flow reaches the broadcast; the test that cares drives it.
vi.mock("@/services/vault/prePeginBroadcastAckWindow", () => ({
  assertPrePeginBroadcastAckWindowOpen: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/services/vault/positionCapacity", () => ({
  assertPositionAcceptsBatch: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/services/vault/depositorAllowList", () => ({
  assertDepositorAllowListed: vi.fn().mockResolvedValue(undefined),
}));

// Local override of the global gate mock so we can drive a frozen/paused scope.
const depositGateMock = vi.hoisted(() => ({
  value: { protocol: null as string | null, aave: null as string | null },
}));
vi.mock("@/hooks/useProtocolGate", () => ({
  useProtocolGateState: () => depositGateMock.value,
}));

// Avoid threading a real QueryClientProvider through every renderHook —
// `useDepositFlow` uses the client to invalidate the UTXO query after
// broadcast, and to seed and then invalidate the peg-in config cache when a
// drift guard aborts. Hoisted rather than inline so the seed can be asserted.
const queryClientMocks = vi.hoisted(() => ({
  invalidateQueries: vi.fn(),
  setQueryData: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => queryClientMocks,
}));

vi.mock("../useBtcWalletState", () => ({
  useBtcWalletState: vi.fn(),
}));

vi.mock("uuid", () => ({
  v4: vi.fn(() => "mock-batch-id-uuid"),
}));

vi.mock("@/config/pegin", () => ({
  getBTCNetworkForWASM: vi.fn(() => "testnet"),
}));

// Real implementation by default; one test overrides it to throw a non-drift
// error, to pin that the cache seed is gated on drift rather than on reaching
// the catch at all.
vi.mock("@/services/vault/pinnedBuildLimits", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/vault/pinnedBuildLimits")>();
  return {
    ...actual,
    assertBuildWithinPinnedLimits: vi.fn(actual.assertBuildWithinPinnedLimits),
  };
});

vi.mock("@/context/ProtocolParamsContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/context/ProtocolParamsContext")>()),
  useProtocolParamsContext: vi.fn(),
  // `pegInConfigQueryOptions` is deliberately NOT stubbed. The drift path seeds
  // the cache under its key, and a hand-written copy of that key would keep
  // passing if the real one were renamed, while production seeded a key nothing
  // reads. It is a pure factory and pulls in no chain client at call time.
}));

// Mock btc utils (btcAddressToScriptPubKeyHex needs valid address + bitcoinjs-lib)
vi.mock("@/utils/btc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/btc")>()),
  btcAddressToScriptPubKeyHex: vi.fn(() => "0x0014mockedscriptpubkey"),
  verifyBtcWalletLiveness: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../useVaultProviders", () => ({
  useVaultProviders: vi.fn(),
}));

vi.mock("@/services/vault/vaultTransactionService", () => ({
  preparePeginTransaction: vi.fn(),
  registerPeginBatchOnChain: vi.fn(),
  signProofOfPossession: vi.fn(),
}));

vi.mock("@/services/vault/vaultActivationService", () => ({
  activateVaultWithSecret: vi
    .fn()
    .mockResolvedValue({ hash: "0xActivationTxHash" }),
}));

vi.mock("@/services/vault/vaultPeginBroadcastService", () => ({
  broadcastPrePeginTransaction: vi.fn().mockResolvedValue("mockBroadcastTxId"),
  utxosToExpectedRecord: vi.fn(
    (
      utxos: Array<{
        txid: string;
        vout: number;
        value: number | string;
        scriptPubKey: string;
      }>,
    ) => {
      const record: Record<string, { scriptPubKey: string; value: number }> =
        {};
      for (const u of utxos) {
        record[`${u.txid}:${u.vout}`] = {
          scriptPubKey: u.scriptPubKey,
          value: Number(u.value),
        };
      }
      return record;
    },
  ),
}));

vi.mock("@/services/deposit/validations", () => ({
  validateMultiVaultDepositInputs: vi.fn(),
}));

vi.mock("@/models/peginStateMachine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/models/peginStateMachine")>()),
  LocalStorageStatus: { PENDING: "PENDING", CONFIRMING: "CONFIRMING" },
}));

vi.mock("@/services/vault/vaultUtxoValidationService", () => ({
  assertUtxosAvailable: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/storage/peginStorage", async () => {
  const actual = await vi.importActual<typeof import("@/storage/peginStorage")>(
    "@/storage/peginStorage",
  );
  return {
    PendingPeginStorageReadError: actual.PendingPeginStorageReadError,
    addPendingPegin: vi.fn(),
    getPendingPegins: vi.fn(() => []),
    removePendingPegin: vi.fn(),
    updatePendingPeginStatus: vi.fn(),
  };
});

const { mockLoggerError } = vi.hoisted(() => ({
  mockLoggerError: vi.fn(),
}));
vi.mock("@/infrastructure", () => ({
  logger: {
    error: mockLoggerError,
    warn: vi.fn(),
    info: vi.fn(),
    event: vi.fn(),
  },
}));
vi.mock("@/infrastructure/analytics", async () => ({
  ANALYTICS_EVENT: (await import("@/infrastructure/analytics/analyticsEvents"))
    .ANALYTICS_EVENT,
  trackEvent: vi.fn(),
}));

// The registry address is a fingerprint input, and the encoder rejects the
// zero address, which is what `ENV` falls back to when the inlined network
// profile is unusable. Mock it with a real address, as the other
// config-reading suites do, so the value the assertions use is visible here.
vi.mock("@/config/contracts", () => ({
  CONTRACTS: {
    BTC_VAULT_REGISTRY:
      "0x2222222222222222222222222222222222222222" as `0x${string}`,
    AAVE_ADAPTER: "0x3333333333333333333333333333333333333333" as `0x${string}`,
    AAVE_ADAPTER_CONFIG:
      "0x4444444444444444444444444444444444444444" as `0x${string}`,
  },
}));

const { MockRegisteredVaultVersionMismatchError, RESOLVED_VP_KEY } = vi.hoisted(
  () => ({
    MockRegisteredVaultVersionMismatchError: class extends Error {
      constructor(message: string) {
        super(message);
        this.name = "RegisteredVaultVersionMismatchError";
      }
    },
    /**
     * The vault provider's RESOLVED operation key — what
     * `validateOnChainParticipantKeys` returns and what the build must use.
     *
     * Deliberately different from the indexer hint in MOCK_PARAMS ("ab" x32).
     * The two diverge in reality the moment a provider rotates, and keeping
     * them distinct here is the only thing that lets an assertion say which of
     * the two a value came from. While they shared one literal, an assertion
     * naming the hint passed whichever source the code actually read.
     */
    RESOLVED_VP_KEY: "cd".repeat(32),
  }),
);

vi.mock("@babylonlabs-io/ts-sdk/tbv/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@babylonlabs-io/ts-sdk/tbv/core")>()),
  RegisteredVaultVersionMismatchError: MockRegisteredVaultVersionMismatchError,
  validateOnChainParticipantKeys: vi.fn().mockResolvedValue({
    vaultProviderBtcPubkeyXOnly: RESOLVED_VP_KEY,
    vaultKeeperBtcPubkeysSorted: ["keeper1pubkey"],
    universalChallengerBtcPubkeysSorted: ["uc1pubkey"],
    // 2 and 5 here, 7 and 3 on the pinned config: all four uint16 slots the
    // fingerprint encodes hold different values, so swapping any pair of them
    // changes the hash. Two slots sharing a value would encode identically and
    // the differential test below would not notice the swap.
    expectedAppVaultKeepersVersion: 2,
    expectedUniversalChallengersVersion: 5,
    // Distinct from each other and from those two, on the same reasoning.
    appKeeperKeyEpoch: 13n,
    ucKeyEpoch: 17n,
    participantKeys: {
      vaultProvider: { operationBtcPubkey: RESOLVED_VP_KEY },
      vaultKeepers: [{ operationBtcPubkey: "keeper1pubkey" }],
      vaultKeeperOperationKeysSorted: ["keeper1pubkey"],
      universalChallengerOperationKeysSorted: ["uc1pubkey"],
    },
  }),
  verifyRegisteredVaultVersions: vi.fn().mockResolvedValue(undefined),
  verifyRegisteredParticipantKeys: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/clients/eth-contract/walletChain", () => ({
  getWalletClientOnExpectedChain: vi.fn(),
}));

vi.mock("../depositFlowSteps", async () => {
  const actual = await vi.importActual<typeof import("../depositFlowSteps")>(
    "../depositFlowSteps",
  );
  return {
    ...actual,
    registerPeginBatchAndWait: vi.fn(),
    signAndSubmitPayouts: vi.fn(),
    signProofOfPossession: vi.fn(),
    submitWotsPublicKey: vi.fn(),
    waitForPayoutReadiness: vi.fn(),
    waitForWotsReadiness: vi.fn(),
  };
});

// ============================================================================
// Test Data
// ============================================================================

const MOCK_UTXO_1 = {
  txid: "aa".repeat(32),
  vout: 0,
  value: 500000,
  scriptPubKey: "0xabc123",
};

const MOCK_UTXO_2 = {
  txid: "bb".repeat(32),
  vout: 1,
  value: 300000,
  scriptPubKey: "0xdef456",
};

const MOCK_BTC_WALLET = {
  getPublicKeyHex: vi.fn().mockResolvedValue("02" + "ab".repeat(32)),
  signPsbt: vi.fn().mockResolvedValue("mockSignedPsbtHex"),
  getAddress: vi.fn().mockResolvedValue("bc1qtest"),
  getNetwork: vi.fn().mockResolvedValue("testnet"),
};

// Wrapper regression: a real depositor-approval wallet (e.g. Ledger) implements
// approveDepositTerms as a class-prototype method, not an own/instance
// property — `{...wallet}` silently drops it, so the vault-app wrapper must
// forward it explicitly instead of relying on spread.
class PrototypeApprovalBtcWallet {
  getPublicKeyHex(): Promise<string> {
    return Promise.resolve("02" + "ab".repeat(32));
  }
  getAddress(): Promise<string> {
    return Promise.resolve("bc1qtest");
  }
  getNetwork(): Promise<"testnet"> {
    return Promise.resolve("testnet");
  }
  deriveContextHash(): Promise<string> {
    return Promise.resolve("cc".repeat(32));
  }
  signPsbt(): Promise<string> {
    return Promise.resolve("mockSignedPsbtHex");
  }
  // Private so a wrong-`this` forward (e.g. an unbound `wallet.approveDepositTerms`
  // reference) throws instead of silently sharing spread-copied state.
  #approvedWith: DepositTerms[] = [];
  get approvedWith(): readonly DepositTerms[] {
    return this.#approvedWith;
  }
  approveDepositTerms(terms: DepositTerms): Promise<void> {
    this.#approvedWith.push(terms);
    return Promise.resolve();
  }
  getChangeAddress(): Promise<string> {
    return Promise.resolve("tb1pledgerchange");
  }
}

const MOCK_ETH_WALLET = {
  ...createWalletClient({
    account: "0xEthAddress123",
    chain: getETHChain(),
    transport: custom({
      request: vi
        .fn()
        .mockRejectedValue(new Error("Unexpected wallet RPC request")),
    }),
  }),
  sendTransaction: vi
    .fn<() => Promise<Hex>>()
    .mockResolvedValue("0xBatchEthTxHash"),
} satisfies WalletClient;

const MOCK_DEPOSITOR_PUBKEY = "ab".repeat(32);

const MOCK_DEPOSIT_TERMS: DepositTerms = {
  vaultCoreVersion: 1,
  protocolFeeRate: 10n,
  timelockPegin: 100,
  timelockAssert: 100,
  timelockRefund: 50,
  prepeginTxid: "1".repeat(64),
  prepeginMaxFee: 2000n,
  vaultKeeperBtcPubkeys: ["aa".repeat(32)],
  universalChallengerBtcPubkeys: ["bb".repeat(32)],
  vaults: [
    {
      htlcVout: 0,
      vaultProviderBtcPubkey: "cc".repeat(32),
      peginAmount: 100000n,
      commissionFee: 2500n,
      depositorClaimValue: 20000n,
      peginMaxFee: 800n,
    },
    {
      htlcVout: 1,
      vaultProviderBtcPubkey: "cc".repeat(32),
      peginAmount: 100000n,
      commissionFee: 2500n,
      depositorClaimValue: 20000n,
      peginMaxFee: 800n,
    },
  ],
};

const MOCK_BATCH_RESULT = {
  fundedPrePeginTxHex: "batchFundedPrePeginHex",
  depositorBtcPubkey: MOCK_DEPOSITOR_PUBKEY,
  selectedUTXOs: [MOCK_UTXO_1, MOCK_UTXO_2],
  fee: 2000n,
  perVault: [
    {
      htlcVout: 0,
      peginTxHash: "0xVault0BtcTxHash" as Hex,
      peginTxHex: "peginTxHex0",
      peginTxid: "peginTxid0",
      peginInputSignature: "a".repeat(128),
    },
    {
      htlcVout: 1,
      peginTxHash: "0xVault1BtcTxHash" as Hex,
      peginTxHex: "peginTxHex1",
      peginTxid: "peginTxid1",
      peginInputSignature: "b".repeat(128),
    },
  ],
  // Per-vault derived secrets (returned by SDK orchestrator post-extraction).
  perVaultWotsKeys: [[], []],
  wotsPkHashes: [
    "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef" as Hex,
    "0xdeadbeef1234567890abcdef1234567890abcdef1234567890abcdef12345678" as Hex,
  ],
  htlcSecretHexes: ["11".repeat(32), "22".repeat(32)],
  authAnchorHex: "ee".repeat(32),
  depositTerms: MOCK_DEPOSIT_TERMS,
};

const MOCK_PARAMS = {
  // Ordered smaller-first, the only shape the pre-sign validation accepts for
  // a split: an equal pair is rejected before signing.
  vaultAmounts: [90000n, 110000n],
  depositAmountSats: 200000n,
  mempoolFeeRate: 10,
  btcWalletProvider: MOCK_BTC_WALLET as any,
  depositorEthAddress: "0xEthAddress123" as Address,
  selectedApplication: "0xAppController",
  selectedProviders: ["0xProvider123"],
  quotedCommissionBps: 250,
  quotedPeginFeeWei: 3n,
  vaultProviderBtcPubkey: "ab".repeat(32),
  vaultKeeperBtcPubkeys: ["keeper1pubkey"],
  universalChallengerBtcPubkeys: ["uc1pubkey"],
};

// ============================================================================
// Helpers
// ============================================================================

async function executeDepositFlow(result: {
  current: ReturnType<typeof useDepositFlow>;
}) {
  const promise = result.current.executeDeposit();
  await act(async () => {
    await promise;
  });
  return promise;
}

/** What the Ledger provider rejects with when a requested cancel settles. */
function signingCanceledError() {
  return Object.assign(
    new Error(
      "Signing canceled after 0 of 1 PSBT(s) — the ceremony restarts from the device approval screens on retry.",
    ),
    { code: "CONNECTION_REJECTED" },
  );
}

async function setupDefaultMocks() {
  const { useChainConnector } = await import(
    "@babylonlabs-io/wallet-connector/btc-eth"
  );
  vi.mocked(useChainConnector).mockReturnValue(null);
  ethFundsMocks.getBalance.mockResolvedValue(MOCK_BATCH_RESULT.fee);
  ethFundsMocks.getPegInFeeFromChain.mockResolvedValue(
    MOCK_DEPOSIT_TERMS.protocolFeeRate,
  );
  ethFundsMocks.account = {
    address: MOCK_PARAMS.depositorEthAddress,
    chainId: MOCK_ETH_WALLET.chain.id,
    connector: { uid: "deposit-connector" },
  };
  const { useBtcWalletState } = vi.mocked(await import("../useBtcWalletState"));
  const { useProtocolParamsContext } = vi.mocked(
    await import("@/context/ProtocolParamsContext"),
  );
  const { useVaultProviders } = vi.mocked(await import("../useVaultProviders"));
  const { preparePeginTransaction } = vi.mocked(
    await import("@/services/vault/vaultTransactionService"),
  );
  const { broadcastPrePeginTransaction } = vi.mocked(
    await import("@/services/vault/vaultPeginBroadcastService"),
  );
  const { addPendingPegin } = vi.mocked(await import("@/storage/peginStorage"));
  const { getWalletClientOnExpectedChain } = vi.mocked(
    await import("@/clients/eth-contract/walletChain"),
  );
  const {
    registerPeginBatchAndWait,
    signAndSubmitPayouts,
    signProofOfPossession,
    submitWotsPublicKey,
    waitForPayoutReadiness,
    waitForWotsReadiness,
  } = vi.mocked(await import("../depositFlowSteps"));

  vi.mocked(useBtcWalletState).mockReturnValue({
    btcAddress: "bc1qtest",
    spendableUTXOs: [MOCK_UTXO_1, MOCK_UTXO_2],
    isUTXOsLoading: false,
    utxoError: null,
  } as any);

  vi.mocked(useProtocolParamsContext).mockReturnValue({
    // Deliberately the stale snapshot. The flow must build from the pinned
    // chain read instead, so any build value that matches these numbers came
    // from the wrong source.
    config: chainMocks.cachedConfig,
    timelockPegin: chainMocks.cachedConfig.timelockPegin,
    timelockRefund: chainMocks.cachedConfig.timelockRefund,
    getOffchainParamsByVersion: vi.fn(() => ({
      timelockAssert: 100n,
      securityCouncilKeys: ["0xcouncil1"],
    })),
  } as any);

  vi.mocked(useVaultProviders).mockReturnValue({
    findProvider: vi.fn(() => ({
      id: "0xProvider123",
      url: "https://provider.test",
      btcPubKey: "providerpubkey",
    })),
    vaultKeepers: [{ btcPubKey: "keeper1pubkey" }],
  } as any);

  vi.mocked(preparePeginTransaction).mockResolvedValue(
    MOCK_BATCH_RESULT as any,
  );

  vi.mocked(getWalletClientOnExpectedChain).mockResolvedValue(
    MOCK_ETH_WALLET as any,
  );
  vi.mocked(signProofOfPossession).mockResolvedValue({
    btcPopSignature: "0xMockPopSignature" as Hex,
    depositorEthAddress: "0xEthAddress123" as `0x${string}`,
    depositorBtcPubkey: MOCK_DEPOSITOR_PUBKEY,
  });
  vi.mocked(registerPeginBatchAndWait).mockResolvedValue({
    ethTxHash: "0xBatchEthTxHash" as Hex,
    vaults: [
      {
        vaultId: "0xVault0Id" as Hex,
        peginTxHash: "0xVault0BtcTxHash" as Hex,
      },
      {
        vaultId: "0xVault1Id" as Hex,
        peginTxHash: "0xVault1BtcTxHash" as Hex,
      },
    ],
  });
  vi.mocked(waitForWotsReadiness).mockResolvedValue({
    readyVaultIds: new Set(["0xVault0Id", "0xVault1Id"] as Hex[]),
    terminalVaultIds: new Set<Hex>(),
  });
  vi.mocked(waitForPayoutReadiness).mockResolvedValue({
    readyVaultIds: new Set(["0xVault0Id", "0xVault1Id"] as Hex[]),
    terminalVaultIds: new Set<Hex>(),
  });
  vi.mocked(signAndSubmitPayouts).mockResolvedValue(undefined);
  vi.mocked(submitWotsPublicKey).mockResolvedValue(undefined);
  vi.mocked(broadcastPrePeginTransaction).mockResolvedValue(
    "mockBroadcastTxId",
  );
  vi.mocked(addPendingPegin).mockReturnValue(undefined);
  const { assertPositionAcceptsBatch } = vi.mocked(
    await import("@/services/vault/positionCapacity"),
  );
  assertPositionAcceptsBatch.mockReset().mockResolvedValue(undefined);
  const { assertDepositorAllowListed } = vi.mocked(
    await import("@/services/vault/depositorAllowList"),
  );
  assertDepositorAllowListed.mockReset().mockResolvedValue(undefined);
}

// ============================================================================
// Tests
// ============================================================================

describe("useDepositFlow", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    depositGateMock.value = { protocol: null, aave: null };
    // The optimistic store is module-scoped, so WOTS markers recorded by one
    // flow outlive the test that wrote them.
    resetOptimisticDepositState();
    await setupDefaultMocks();
  });

  describe("ETH registration payment check", () => {
    it.each([0n, MOCK_DEPOSIT_TERMS.protocolFeeRate * 2n])(
      "waits for an ETH top-up before signing with balance %s",
      async (balance) => {
        ethFundsMocks.getBalance.mockResolvedValue(balance);
        const { preparePeginTransaction } = await import(
          "@/services/vault/vaultTransactionService"
        );
        const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
        const pending = result.current.executeDeposit();
        await waitFor(() => expect(result.current.retryDeposit).not.toBeNull());
        expect(result.current.error?.body).toContain(
          "Your wallet needs at least",
        );
        expect(preparePeginTransaction).not.toHaveBeenCalled();
        ethFundsMocks.getBalance.mockResolvedValue(
          MOCK_DEPOSIT_TERMS.protocolFeeRate * 2n + 1n,
        );
        await act(async () => {
          result.current.retryDeposit?.();
          await pending;
        });
        expect(result.current.error).toBeNull();
        expect(preparePeginTransaction).toHaveBeenCalledTimes(1);
      },
    );

    it("retries registration with the same Bitcoin data after a top-up", async () => {
      const { registerPeginBatchAndWait, signProofOfPossession } = await import(
        "../depositFlowSteps"
      );
      const { preparePeginTransaction } = await import(
        "@/services/vault/vaultTransactionService"
      );
      vi.mocked(registerPeginBatchAndWait).mockRejectedValueOnce(
        Object.assign(new InsufficientFundsError(), {
          required: 14870000000000000n,
          balance: 2770000000000000n,
        }),
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const pending = result.current.executeDeposit();
      await waitFor(() => expect(result.current.retryDeposit).not.toBeNull());
      expect(result.current.currentStep).toBe(DepositFlowStep.SUBMIT_PEGIN);
      expect(result.current.error?.body).toContain("Add at least 0.0121 ETH");
      const retry = result.current.retryDeposit;
      await act(async () => {
        retry?.();
        retry?.();
        await pending;
      });
      expect(result.current.error).toBeNull();
      expect(preparePeginTransaction).toHaveBeenCalledTimes(1);
      expect(signProofOfPossession).toHaveBeenCalledTimes(1);
      expect(registerPeginBatchAndWait).toHaveBeenCalledTimes(2);
      expect(vi.mocked(registerPeginBatchAndWait).mock.calls[1][0]).toEqual(
        vi.mocked(registerPeginBatchAndWait).mock.calls[0][0],
      );
    });

    it("stops a paused registration when the modal closes", async () => {
      const { registerPeginBatchAndWait } = await import("../depositFlowSteps");
      vi.mocked(registerPeginBatchAndWait).mockRejectedValueOnce(
        new InsufficientFundsError(),
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const pending = result.current.executeDeposit();
      await waitFor(() => expect(result.current.retryDeposit).not.toBeNull());
      const retry = result.current.retryDeposit;
      await act(async () => {
        result.current.abort();
        retry?.();
        await pending;
      });
      expect(result.current.retryDeposit).toBeNull();
      expect(registerPeginBatchAndWait).toHaveBeenCalledTimes(1);
    });

    it("refuses a registration retry after the Ethereum account changes", async () => {
      const { registerPeginBatchAndWait } = await import("../depositFlowSteps");
      vi.mocked(registerPeginBatchAndWait).mockRejectedValueOnce(
        new InsufficientFundsError(),
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const pending = result.current.executeDeposit();
      await waitFor(() => expect(result.current.retryDeposit).not.toBeNull());
      ethFundsMocks.account.address = CONTRACTS.BTC_VAULT_REGISTRY;
      await act(async () => {
        result.current.retryDeposit?.();
        await pending;
      });
      expect(result.current.error).toEqual(DEPOSIT_ERRORS.depositChanged);
      expect(registerPeginBatchAndWait).toHaveBeenCalledTimes(1);
    });

    it.each([
      [false, "BTC or ETH wallet not connected"],
      [false, "Failed to prepare Pre-Pegin transaction"],
      [true, "insufficient funds"],
    ])("offers no retry for send=%s with %s", async (send, message) => {
      const { registerPeginBatchAndWait } = await import("../depositFlowSteps");
      vi.mocked(registerPeginBatchAndWait).mockImplementationOnce(
        async ({ walletClient }) => {
          if (send)
            await walletClient.sendTransaction({
              to: CONTRACTS.BTC_VAULT_REGISTRY,
              account: walletClient.account!,
              chain: walletClient.chain,
            });
          throw new Error(message, { cause: new InsufficientFundsError() });
        },
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);
      expect(result.current.retryDeposit).toBeNull();
      expect(registerPeginBatchAndWait).toHaveBeenCalledTimes(1);
    });

    it("allows the same balance for one registration payment", async () => {
      ethFundsMocks.getBalance.mockResolvedValue(
        MOCK_DEPOSIT_TERMS.protocolFeeRate * 2n,
      );
      const { preparePeginTransaction } = await import(
        "@/services/vault/vaultTransactionService"
      );
      const { result } = renderHook(() =>
        useDepositFlow({
          ...MOCK_PARAMS,
          vaultAmounts: [MOCK_PARAMS.depositAmountSats],
        }),
      );
      await executeDepositFlow(result);
      expect(preparePeginTransaction).toHaveBeenCalled();
      expect(ethFundsMocks.getBalance).toHaveBeenCalledWith({
        address: MOCK_PARAMS.depositorEthAddress,
      });
    });

    it.each(["getBalance", "getPegInFeeFromChain"] as const)(
      "blocks signing when %s fails",
      async (read) => {
        ethFundsMocks[read].mockRejectedValue(new Error("RPC unavailable"));
        const { preparePeginTransaction } = await import(
          "@/services/vault/vaultTransactionService"
        );
        const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
        await executeDepositFlow(result);
        expect(result.current.error).toEqual(
          DEPOSIT_ERRORS.ethBalanceUnavailable,
        );
        expect(preparePeginTransaction).not.toHaveBeenCalled();
      },
    );

    it.each(["account", "network", "provider", "amount"])(
      "stops signing when the %s changes during the balance read",
      async (changed) => {
        let finishBalance!: (balance: bigint) => void;
        ethFundsMocks.getBalance.mockReturnValue(
          new Promise<bigint>((resolve) => {
            finishBalance = resolve;
          }),
        );
        const { preparePeginTransaction } = await import(
          "@/services/vault/vaultTransactionService"
        );
        const { result, rerender } = renderHook(
          (props) => useDepositFlow(props),
          { initialProps: MOCK_PARAMS },
        );
        let pending!: Promise<unknown>;
        act(() => {
          pending = result.current.executeDeposit();
        });
        await waitFor(() =>
          expect(ethFundsMocks.getBalance).toHaveBeenCalled(),
        );
        if (changed === "account")
          ethFundsMocks.account = {
            ...ethFundsMocks.account,
            address: MOCK_PARAMS.selectedProviders[0] as Address,
          };
        if (changed === "network")
          ethFundsMocks.account = { ...ethFundsMocks.account, chainId: 1 };
        rerender({
          ...MOCK_PARAMS,
          ...(changed === "provider"
            ? { selectedProviders: [MOCK_PARAMS.selectedApplication] }
            : {}),
          ...(changed === "amount"
            ? { vaultAmounts: [MOCK_PARAMS.depositAmountSats] }
            : {}),
        });
        await act(async () => {
          finishBalance(MOCK_BATCH_RESULT.fee);
          await pending;
        });
        expect(result.current.error).toEqual(DEPOSIT_ERRORS.depositChanged);
        expect(preparePeginTransaction).not.toHaveBeenCalled();
      },
    );
  });

  describe("ETH registration confirmation", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("reports the submitted registration as waiting, then slow after two minutes, until it confirms", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { registerPeginBatchAndWait } = await import("../depositFlowSteps");
      let confirm!: () => void;
      vi.mocked(registerPeginBatchAndWait).mockImplementationOnce(
        async ({ walletClient }) => {
          await walletClient.sendTransaction({
            to: CONTRACTS.BTC_VAULT_REGISTRY,
            account: walletClient.account!,
            chain: walletClient.chain,
          });
          await new Promise<void>((resolve) => {
            confirm = resolve;
          });
          return {
            ethTxHash: "0xBatchEthTxHash" as Hex,
            vaults: [
              {
                vaultId: "0xVault0Id" as Hex,
                peginTxHash: "0xVault0BtcTxHash" as Hex,
              },
              {
                vaultId: "0xVault1Id" as Hex,
                peginTxHash: "0xVault1BtcTxHash" as Hex,
              },
            ],
          };
        },
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const pending = result.current.executeDeposit();

      await waitFor(() =>
        expect(result.current.registrationWait).toBe("pending"),
      );
      await act(async () => {
        vi.advanceTimersByTime(2 * 60_000);
      });
      expect(result.current.registrationWait).toBe("slow");

      await act(async () => {
        confirm();
        await pending;
      });
      expect(result.current.registrationWait).toBeNull();
      expect(result.current.error).toBeNull();
      expect(result.current.currentStep).not.toBe(DepositFlowStep.SUBMIT_PEGIN);
    });

    it("does not mark a registration slow after it confirmed within two minutes", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { registerPeginBatchAndWait } = await import("../depositFlowSteps");
      vi.mocked(registerPeginBatchAndWait).mockImplementationOnce(
        async ({ walletClient }) => {
          await walletClient.sendTransaction({
            to: CONTRACTS.BTC_VAULT_REGISTRY,
            account: walletClient.account!,
            chain: walletClient.chain,
          });
          return {
            ethTxHash: "0xBatchEthTxHash" as Hex,
            vaults: [
              {
                vaultId: "0xVault0Id" as Hex,
                peginTxHash: "0xVault0BtcTxHash" as Hex,
              },
              {
                vaultId: "0xVault1Id" as Hex,
                peginTxHash: "0xVault1BtcTxHash" as Hex,
              },
            ],
          };
        },
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      await act(async () => {
        vi.advanceTimersByTime(2 * 60_000);
      });

      expect(result.current.registrationWait).toBeNull();
    });

    it("still saves the stamped resume record when the registration confirms after the modal closed", async () => {
      const { registerPeginBatchAndWait } = await import("../depositFlowSteps");
      const { addPendingPegin } = vi.mocked(
        await import("@/storage/peginStorage"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      let confirm!: () => void;
      vi.mocked(registerPeginBatchAndWait).mockImplementationOnce(
        async (params) => {
          await params.walletClient.sendTransaction({
            to: CONTRACTS.BTC_VAULT_REGISTRY,
            account: params.walletClient.account!,
            chain: params.walletClient.chain,
          });
          // Rejects if the flow ever hands the registration wait an abort
          // signal: closing the modal must not end the wait.
          const { signal } = params as { signal?: AbortSignal };
          await new Promise<void>((resolve, reject) => {
            confirm = resolve;
            signal?.addEventListener("abort", () => reject(signal.reason));
          });
          return {
            ethTxHash: "0xBatchEthTxHash" as Hex,
            vaults: [
              {
                vaultId: "0xVault0Id" as Hex,
                peginTxHash: "0xVault0BtcTxHash" as Hex,
              },
              {
                vaultId: "0xVault1Id" as Hex,
                peginTxHash: "0xVault1BtcTxHash" as Hex,
              },
            ],
          };
        },
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const pending = result.current.executeDeposit();
      await waitFor(() =>
        expect(result.current.registrationWait).toBe("pending"),
      );

      await act(async () => {
        result.current.abort();
        confirm();
        await pending;
      });

      expect(addPendingPegin).toHaveBeenCalledWith(
        "0xEthAddress123",
        expect.objectContaining({
          id: "0xVault0Id",
          buildParticipantOperationKeys: expect.anything(),
        }),
      );
      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
      expect(result.current.error).toBeNull();
    });

    it("keeps the generic error for a transient failure before the wallet took the registration", async () => {
      const { registerPeginBatchAndWait } = await import("../depositFlowSteps");
      vi.mocked(registerPeginBatchAndWait).mockRejectedValueOnce(
        new WaitForTransactionReceiptTimeoutError({
          hash: "0xBatchEthTxHash",
        }),
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      expect(result.current.error).not.toBeNull();
      expect(result.current.error).not.toBe(
        DEPOSIT_ERRORS.registrationUnconfirmed,
      );
    });

    it("warns that a submitted registration may still confirm when the wait ends without an answer", async () => {
      const { registerPeginBatchAndWait } = await import("../depositFlowSteps");
      vi.mocked(registerPeginBatchAndWait).mockImplementationOnce(
        async ({ walletClient }) => {
          const hash = await walletClient.sendTransaction({
            to: CONTRACTS.BTC_VAULT_REGISTRY,
            account: walletClient.account!,
            chain: walletClient.chain,
          });
          throw new WaitForTransactionReceiptTimeoutError({ hash });
        },
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      expect(result.current.error).toBe(DEPOSIT_ERRORS.registrationUnconfirmed);
      expect(result.current.registrationWait).toBeNull();
    });

    it("reports a submitted registration that reverted as a failure", async () => {
      const { registerPeginBatchAndWait } = await import("../depositFlowSteps");
      vi.mocked(registerPeginBatchAndWait).mockImplementationOnce(
        async ({ walletClient }) => {
          await walletClient.sendTransaction({
            to: CONTRACTS.BTC_VAULT_REGISTRY,
            account: walletClient.account!,
            chain: walletClient.chain,
          });
          throw new Error(
            "Batch transaction reverted. Hash: 0xBatchEthTxHash. Check a block explorer for details.",
          );
        },
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      expect(result.current.error).not.toBeNull();
      expect(result.current.error).not.toBe(
        DEPOSIT_ERRORS.registrationUnconfirmed,
      );
    });
  });

  describe("Depositor allow-list", () => {
    // The check itself (the read, fail-open on an unreadable list) is covered
    // by depositorAllowList.test.ts; these pin where the deposit flow asks,
    // with what, and what a refusal leaves behind.

    it("asks about the depositor before the position check and the chain switch", async () => {
      const { assertDepositorAllowListed } = vi.mocked(
        await import("@/services/vault/depositorAllowList"),
      );
      const { assertPositionAcceptsBatch } = vi.mocked(
        await import("@/services/vault/positionCapacity"),
      );
      const { getWalletClientOnExpectedChain } = vi.mocked(
        await import("@/clients/eth-contract/walletChain"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(assertDepositorAllowListed).toHaveBeenNthCalledWith(1, {
        applicationEntryPoint: "0xAppController",
        depositor: "0xEthAddress123",
      });
      expect(
        assertDepositorAllowListed.mock.invocationCallOrder[0],
      ).toBeLessThan(assertPositionAcceptsBatch.mock.invocationCallOrder[0]);
      expect(
        assertDepositorAllowListed.mock.invocationCallOrder[0],
      ).toBeLessThan(
        getWalletClientOnExpectedChain.mock.invocationCallOrder[0],
      );
    });

    it("refuses an unlisted depositor without a chain switch or signing prompt and offers no resume", async () => {
      const { assertDepositorAllowListed } = vi.mocked(
        await import("@/services/vault/depositorAllowList"),
      );
      const { getWalletClientOnExpectedChain } = vi.mocked(
        await import("@/clients/eth-contract/walletChain"),
      );
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { registerPeginBatchAndWait, signProofOfPossession } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      const { addPendingPegin } = vi.mocked(
        await import("@/storage/peginStorage"),
      );
      assertDepositorAllowListed.mockRejectedValueOnce(
        new DepositNotAllowedError("not on the allow-list"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.depositorNotAllowListed,
      );
      expect(getWalletClientOnExpectedChain).not.toHaveBeenCalled();
      expect(preparePeginTransaction).not.toHaveBeenCalled();
      expect(signProofOfPossession).not.toHaveBeenCalled();
      expect(registerPeginBatchAndWait).not.toHaveBeenCalled();
      expect(addPendingPegin).not.toHaveBeenCalled();
      expect(result.current.resumableVaultIds).toBeNull();
      expect(result.current.retryDeposit).toBeNull();
    });

    it("refuses the registration when the depositor leaves the list while the wallet prompts are open", async () => {
      const { assertDepositorAllowListed } = vi.mocked(
        await import("@/services/vault/depositorAllowList"),
      );
      const { registerPeginBatchAndWait, signProofOfPossession } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      // Listed when the flow starts; removed by the time the PoP is signed.
      assertDepositorAllowListed
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new DepositNotAllowedError("not on the allow-list"),
        );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(signProofOfPossession).toHaveBeenCalledTimes(1);
      expect(registerPeginBatchAndWait).not.toHaveBeenCalled();
      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.depositorNotAllowListed,
      );
      expect(result.current.resumableVaultIds).toBeNull();
    });

    it("re-checks the allow-list after an ETH balance top-up, before the derive prompt", async () => {
      const { assertDepositorAllowListed } = vi.mocked(
        await import("@/services/vault/depositorAllowList"),
      );
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      ethFundsMocks.getBalance.mockResolvedValue(0n);
      // Listed when the flow starts; removed while the depositor tops up ETH.
      assertDepositorAllowListed
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new DepositNotAllowedError("not on the allow-list"),
        );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const pending = result.current.executeDeposit();
      await waitFor(() => expect(result.current.retryDeposit).not.toBeNull());
      ethFundsMocks.getBalance.mockResolvedValue(MOCK_BATCH_RESULT.fee);
      await act(async () => {
        result.current.retryDeposit?.();
        await pending;
      });

      expect(assertDepositorAllowListed).toHaveBeenCalledTimes(2);
      expect(preparePeginTransaction).not.toHaveBeenCalled();
      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.depositorNotAllowListed,
      );
    });

    it("refreshes the form's allow-list answer after refusing the depositor", async () => {
      const { assertDepositorAllowListed } = vi.mocked(
        await import("@/services/vault/depositorAllowList"),
      );
      assertDepositorAllowListed.mockRejectedValueOnce(
        new DepositNotAllowedError("not on the allow-list"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(queryClientMocks.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["depositorAllowed"],
      });
    });
  });

  describe("Position capacity", () => {
    // The check itself (in-flight reads, allowedToDeposit, fail-closed reads)
    // is covered by positionCapacity.test.ts; these pin where the deposit
    // flow asks, with what, and what a refusal leaves behind.

    it("asks about the whole deposit before the chain switch", async () => {
      const { assertPositionAcceptsBatch } = vi.mocked(
        await import("@/services/vault/positionCapacity"),
      );
      const { getWalletClientOnExpectedChain } = vi.mocked(
        await import("@/clients/eth-contract/walletChain"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(assertPositionAcceptsBatch).toHaveBeenNthCalledWith(1, {
        stage: "registration",
        applicationEntryPoint: "0xAppController",
        depositor: "0xEthAddress123",
        vaultCount: 2,
        amount: 200_000n,
      });
      expect(
        assertPositionAcceptsBatch.mock.invocationCallOrder[0],
      ).toBeLessThan(
        getWalletClientOnExpectedChain.mock.invocationCallOrder[0],
      );
    });

    it("refuses a full position before registration without a chain switch or signing prompt and offers no resume", async () => {
      const { assertPositionAcceptsBatch } = vi.mocked(
        await import("@/services/vault/positionCapacity"),
      );
      const { getWalletClientOnExpectedChain } = vi.mocked(
        await import("@/clients/eth-contract/walletChain"),
      );
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { registerPeginBatchAndWait, signProofOfPossession } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      const { addPendingPegin } = vi.mocked(
        await import("@/storage/peginStorage"),
      );
      assertPositionAcceptsBatch.mockRejectedValueOnce(
        new PositionCapacityExceededError({
          checkpoint: { stage: "registration" },
          vaultCount: 2,
          amount: 200_000n,
          inFlightVaultCount: 0,
          inFlightAmount: 0n,
        }),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.positionCapacityExceeded,
      );
      expect(getWalletClientOnExpectedChain).not.toHaveBeenCalled();
      expect(preparePeginTransaction).not.toHaveBeenCalled();
      expect(signProofOfPossession).not.toHaveBeenCalled();
      expect(registerPeginBatchAndWait).not.toHaveBeenCalled();
      expect(addPendingPegin).not.toHaveBeenCalled();
      expect(result.current.resumableVaultIds).toBeNull();
      expect(result.current.retryDeposit).toBeNull();
    });

    it("refuses when the position cannot be checked before registration", async () => {
      const { assertPositionAcceptsBatch } = vi.mocked(
        await import("@/services/vault/positionCapacity"),
      );
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { registerPeginBatchAndWait } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      assertPositionAcceptsBatch.mockRejectedValueOnce(
        new PositionCapacityUnavailableError(
          "Could not read the depositor's registered vaults from chain.",
          {
            checkpoint: { stage: "registration" },
            cause: new Error("execution reverted"),
          },
        ),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.positionCapacityUnavailable,
      );
      expect(preparePeginTransaction).not.toHaveBeenCalled();
      expect(registerPeginBatchAndWait).not.toHaveBeenCalled();
      expect(result.current.resumableVaultIds).toBeNull();
    });

    it("refuses the registration when the position fills while the wallet prompts are open", async () => {
      const { assertPositionAcceptsBatch } = vi.mocked(
        await import("@/services/vault/positionCapacity"),
      );
      const { registerPeginBatchAndWait, signProofOfPossession } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      // Room when the flow starts; full by the time the PoP is signed.
      assertPositionAcceptsBatch
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new PositionCapacityExceededError({
            checkpoint: { stage: "registration" },
            vaultCount: 2,
            amount: 200_000n,
            inFlightVaultCount: 1,
            inFlightAmount: 50_000n,
          }),
        );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(signProofOfPossession).toHaveBeenCalledTimes(1);
      expect(registerPeginBatchAndWait).not.toHaveBeenCalled();
      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.positionCapacityExceeded,
      );
      expect(result.current.resumableVaultIds).toBeNull();
    });

    it("re-checks the position after an ETH balance top-up, before the derive prompt", async () => {
      const { assertPositionAcceptsBatch } = vi.mocked(
        await import("@/services/vault/positionCapacity"),
      );
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      ethFundsMocks.getBalance.mockResolvedValue(0n);
      assertPositionAcceptsBatch
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new PositionCapacityExceededError({
            checkpoint: { stage: "registration" },
            vaultCount: 2,
            amount: 200_000n,
            inFlightVaultCount: 0,
            inFlightAmount: 0n,
          }),
        );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const pending = result.current.executeDeposit();
      await waitFor(() => expect(result.current.retryDeposit).not.toBeNull());
      ethFundsMocks.getBalance.mockResolvedValue(MOCK_BATCH_RESULT.fee);
      await act(async () => {
        result.current.retryDeposit?.();
        await pending;
      });

      expect(assertPositionAcceptsBatch).toHaveBeenCalledTimes(2);
      expect(preparePeginTransaction).not.toHaveBeenCalled();
      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.positionCapacityExceeded,
      );
    });

    it("refuses a retried registration when the position filled during the ETH top-up wait", async () => {
      const { assertPositionAcceptsBatch } = vi.mocked(
        await import("@/services/vault/positionCapacity"),
      );
      const { registerPeginBatchAndWait } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      registerPeginBatchAndWait.mockRejectedValueOnce(
        new InsufficientFundsError(),
      );
      // Step 0 and the first registration attempt find room; the attempt
      // after the top-up does not.
      assertPositionAcceptsBatch
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new PositionCapacityExceededError({
            checkpoint: { stage: "registration" },
            vaultCount: 2,
            amount: 200_000n,
            inFlightVaultCount: 0,
            inFlightAmount: 0n,
          }),
        );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const pending = result.current.executeDeposit();
      await waitFor(() => expect(result.current.retryDeposit).not.toBeNull());
      await act(async () => {
        result.current.retryDeposit?.();
        await pending;
      });

      expect(registerPeginBatchAndWait).toHaveBeenCalledTimes(1);
      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.positionCapacityExceeded,
      );
      expect(result.current.resumableVaultIds).toBeNull();
    });

    it("raises no wallet prompt when the modal closes during the pre-registration check", async () => {
      const { assertPositionAcceptsBatch } = vi.mocked(
        await import("@/services/vault/positionCapacity"),
      );
      const { getWalletClientOnExpectedChain } = vi.mocked(
        await import("@/clients/eth-contract/walletChain"),
      );
      let answerCheck: () => void = () => {};
      assertPositionAcceptsBatch.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            answerCheck = resolve;
          }),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const pending = result.current.executeDeposit();
      await waitFor(() =>
        expect(assertPositionAcceptsBatch).toHaveBeenCalledTimes(1),
      );
      await act(async () => {
        result.current.abort();
        answerCheck();
        await pending;
      });

      expect(getWalletClientOnExpectedChain).not.toHaveBeenCalled();
      expect(result.current.error).toBeNull();
    });

    it("asks before the broadcast with the batch's own vaults named, so they are counted once", async () => {
      const { assertPositionAcceptsBatch } = vi.mocked(
        await import("@/services/vault/positionCapacity"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(assertPositionAcceptsBatch).toHaveBeenCalledWith({
        stage: "broadcast",
        vaultId: "0xVault0Id",
        batchVaultIds: ["0xVault0Id", "0xVault1Id"],
        applicationEntryPoint: "0xAppController",
        depositor: "0xEthAddress123",
        vaultCount: 2,
        amount: 200_000n,
      });
    });

    it("refuses the broadcast when the position is full after registration and keeps the batch resumable", async () => {
      const { assertPositionAcceptsBatch } = vi.mocked(
        await import("@/services/vault/positionCapacity"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { removePendingPegin } = vi.mocked(
        await import("@/storage/peginStorage"),
      );
      assertPositionAcceptsBatch.mockImplementation(async (params) => {
        if (params.stage === "broadcast") {
          throw new PositionCapacityExceededError({
            checkpoint: { stage: "broadcast", vaultId: params.vaultId },
            vaultCount: params.vaultCount,
            amount: params.amount,
            inFlightVaultCount: 0,
            inFlightAmount: 0n,
          });
        }
      });

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.positionCapacityExceeded,
      );
      expect(result.current.resumableVaultIds).toEqual([
        "0xVault0Id",
        "0xVault1Id",
      ]);
      expect(removePendingPegin).not.toHaveBeenCalled();
    });

    it("keeps the batch resumable when the position cannot be checked before the broadcast", async () => {
      const { assertPositionAcceptsBatch } = vi.mocked(
        await import("@/services/vault/positionCapacity"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      assertPositionAcceptsBatch.mockImplementation(async (params) => {
        if (params.stage === "broadcast") {
          throw new PositionCapacityUnavailableError(
            "Could not read allowedToDeposit from the application.",
            {
              checkpoint: { stage: "broadcast", vaultId: params.vaultId },
              cause: new Error("execution reverted"),
            },
          );
        }
      });

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.positionCapacityUnavailable,
      );
      expect(result.current.resumableVaultIds).toEqual([
        "0xVault0Id",
        "0xVault1Id",
      ]);
    });
  });

  describe("Deposit identity at signing boundaries", () => {
    it("rejects a same-account connector switch while the wallet client loads", async () => {
      let finishClient!: (client: WalletClient) => void;
      const { getWalletClientOnExpectedChain } = await import(
        "@/clients/eth-contract/walletChain"
      );
      vi.mocked(getWalletClientOnExpectedChain).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishClient = resolve;
          }),
      );
      const { preparePeginTransaction } = await import(
        "@/services/vault/vaultTransactionService"
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      let pending!: Promise<unknown>;
      act(() => {
        pending = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(getWalletClientOnExpectedChain).toHaveBeenCalled(),
      );
      ethFundsMocks.account = {
        ...ethFundsMocks.account,
        connector: { uid: `${ethFundsMocks.account.connector.uid}-changed` },
      };
      await act(async () => {
        finishClient(MOCK_ETH_WALLET);
        await pending;
      });
      expect(result.current.error).toEqual(DEPOSIT_ERRORS.depositChanged);
      expect(preparePeginTransaction).not.toHaveBeenCalled();
      expect(MOCK_ETH_WALLET.sendTransaction).not.toHaveBeenCalled();
    });

    it("refuses to acquire a wallet client without a connector identity", async () => {
      ethFundsMocks.account.connector.uid = "";
      const { getWalletClientOnExpectedChain } = await import(
        "@/clients/eth-contract/walletChain"
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);
      expect(result.current.error).toEqual(DEPOSIT_ERRORS.depositChanged);
      expect(getWalletClientOnExpectedChain).not.toHaveBeenCalled();
    });

    it("rejects a network change while protocol parameters load", async () => {
      let finishProtocolRead!: () => void;
      chainMocks.getPegInConfiguration.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishProtocolRead = () => resolve(chainMocks.peginConfig);
          }),
      );
      const { preparePeginTransaction } = await import(
        "@/services/vault/vaultTransactionService"
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      let pending!: Promise<unknown>;
      act(() => {
        pending = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(chainMocks.getPegInConfiguration).toHaveBeenCalled(),
      );
      ethFundsMocks.account = { ...ethFundsMocks.account, chainId: 1 };
      await act(async () => {
        finishProtocolRead();
        await pending;
      });
      expect(result.current.error).toEqual(DEPOSIT_ERRORS.depositChanged);
      expect(ethFundsMocks.getBalance).not.toHaveBeenCalled();
      expect(preparePeginTransaction).not.toHaveBeenCalled();
    });

    it("accepts the requested chain before React receives its updated state", async () => {
      ethFundsMocks.account = { ...ethFundsMocks.account, chainId: 1 };
      const { getWalletClientOnExpectedChain } = await import(
        "@/clients/eth-contract/walletChain"
      );
      vi.mocked(getWalletClientOnExpectedChain).mockImplementationOnce(
        async () => {
          ethFundsMocks.account = {
            ...ethFundsMocks.account,
            chainId: MOCK_ETH_WALLET.chain.id,
          };
          return MOCK_ETH_WALLET;
        },
      );
      const { preparePeginTransaction } = await import(
        "@/services/vault/vaultTransactionService"
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);
      expect(preparePeginTransaction).toHaveBeenCalled();
      expect(result.current.error).toBeNull();
    });

    it.each(["derive", "build", "native batch"])(
      "stops the actual BTC signing call when the account changes during %s",
      async (phase) => {
        let finishPreparation!: () => void;
        const waiting = new Promise<void>((resolve) => {
          finishPreparation = resolve;
        });
        const deriveContextHash = vi.fn(async () => {
          await waiting;
          return MOCK_BATCH_RESULT.htlcSecretHexes[0];
        });
        const signPsbts = vi.fn<BitcoinWallet["signPsbts"]>();
        const wallet: BitcoinWallet = {
          ...MOCK_BTC_WALLET,
          deriveContextHash,
          signPsbts,
          signMessage: vi.fn<BitcoinWallet["signMessage"]>(),
        };
        const { preparePeginTransaction } = await import(
          "@/services/vault/vaultTransactionService"
        );
        vi.mocked(preparePeginTransaction).mockImplementationOnce(
          async (btcWallet) => {
            if (phase === "derive")
              await btcWallet.deriveContextHash(
                "Vault",
                MOCK_BATCH_RESULT.authAnchorHex,
              );
            else await waiting;
            if (phase === "native batch")
              await btcWallet.signPsbts(["psbt0", "psbt1"], [{}, {}]);
            else await btcWallet.signPsbt("psbt0", {});
            return MOCK_BATCH_RESULT;
          },
        );
        const { signProofOfPossession, registerPeginBatchAndWait } =
          await import("../depositFlowSteps");
        const { result } = renderHook(() =>
          useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet }),
        );
        let pending!: Promise<unknown>;
        act(() => {
          pending = result.current.executeDeposit();
        });
        await waitFor(() => expect(preparePeginTransaction).toHaveBeenCalled());
        ethFundsMocks.account = {
          ...ethFundsMocks.account,
          address: MOCK_PARAMS.selectedProviders[0] as Address,
        };
        await act(async () => {
          finishPreparation();
          await pending;
        });
        expect(result.current.error).toEqual(DEPOSIT_ERRORS.depositChanged);
        expect(MOCK_BTC_WALLET.signPsbt).not.toHaveBeenCalled();
        expect(signPsbts).not.toHaveBeenCalled();
        expect(signProofOfPossession).not.toHaveBeenCalled();
        expect(registerPeginBatchAndWait).not.toHaveBeenCalled();
      },
    );

    it("stops signing when the flow is aborted during derivation", async () => {
      let finishDerive!: () => void;
      const deriveContextHash = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            finishDerive = () => resolve(MOCK_BATCH_RESULT.htlcSecretHexes[0]);
          }),
      );
      const { preparePeginTransaction } = await import(
        "@/services/vault/vaultTransactionService"
      );
      vi.mocked(preparePeginTransaction).mockImplementationOnce(
        async (wallet) => {
          await wallet.deriveContextHash(
            "Vault",
            MOCK_BATCH_RESULT.authAnchorHex,
          );
          await wallet.signPsbt("psbt0", {});
          return MOCK_BATCH_RESULT;
        },
      );
      const wallet: BitcoinWallet = {
        ...MOCK_BTC_WALLET,
        deriveContextHash,
        signPsbts: vi.fn<BitcoinWallet["signPsbts"]>(),
        signMessage: vi.fn<BitcoinWallet["signMessage"]>(),
      };
      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet }),
      );
      let pending!: Promise<unknown>;
      act(() => {
        pending = result.current.executeDeposit();
      });
      await waitFor(() => expect(deriveContextHash).toHaveBeenCalled());
      await act(async () => {
        result.current.abort();
        finishDerive();
        await pending;
      });
      expect(MOCK_BTC_WALLET.signPsbt).not.toHaveBeenCalled();
      expect(result.current.error).toBeNull();
    });

    it.each(["account", "provider", "network", "connector"])(
      "stops the ETH send when the %s changes during the final preflight",
      async (changed) => {
        const originalSend = MOCK_ETH_WALLET.sendTransaction;
        let finishPreflight!: () => void;
        const waiting = new Promise<void>((resolve) => {
          finishPreflight = resolve;
        });
        const { registerPeginBatchAndWait } = await import(
          "../depositFlowSteps"
        );
        vi.mocked(registerPeginBatchAndWait).mockImplementationOnce(
          async ({ walletClient }) => {
            await waiting;
            await walletClient.sendTransaction({
              to: MOCK_PARAMS.depositorEthAddress,
              account: MOCK_PARAMS.depositorEthAddress,
              chain: getETHChain(),
            });
            throw new Error(
              "The changed deposit must not reach the wallet send",
            );
          },
        );
        const { result, rerender } = renderHook(() =>
          useDepositFlow(MOCK_PARAMS),
        );
        let pending!: Promise<unknown>;
        act(() => {
          pending = result.current.executeDeposit();
        });
        await waitFor(() =>
          expect(registerPeginBatchAndWait).toHaveBeenCalled(),
        );
        if (changed === "account")
          ethFundsMocks.account = {
            ...ethFundsMocks.account,
            address: MOCK_PARAMS.selectedProviders[0] as Address,
          };
        if (changed === "network")
          ethFundsMocks.account = { ...ethFundsMocks.account, chainId: 1 };
        if (changed === "connector")
          ethFundsMocks.account = {
            ...ethFundsMocks.account,
            connector: {
              uid: `${ethFundsMocks.account.connector.uid}-changed`,
            },
          };
        if (changed === "provider") {
          const { useChainConnector } = await import(
            "@babylonlabs-io/wallet-connector/btc-eth"
          );
          vi.mocked(useChainConnector).mockReturnValue({
            connectedWallet: { provider: {} },
          } as unknown as ReturnType<typeof useChainConnector>);
          rerender();
        }
        await act(async () => {
          finishPreflight();
          await pending;
        });
        expect(result.current.error).toEqual(DEPOSIT_ERRORS.depositChanged);
        expect(MOCK_ETH_WALLET.account.address).toBe(
          MOCK_PARAMS.depositorEthAddress,
        );
        expect(MOCK_ETH_WALLET.sendTransaction).toBe(originalSend);
        expect(originalSend).not.toHaveBeenCalled();
      },
    );
  });

  describe("Protocol pause gating", () => {
    it("aborts before any side effect when the protocol is frozen/paused", async () => {
      depositGateMock.value = { protocol: "paused", aave: null };

      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { registerPeginBatchAndWait } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      let resolved: unknown;
      await act(async () => {
        resolved = await result.current.executeDeposit();
      });

      expect(resolved).toBeNull();
      expect(result.current.error?.body).toBe(
        COPY.deposit.errors.protocolPaused,
      );
      // No BTC was sent and nothing was registered — aborted up front.
      expect(preparePeginTransaction).not.toHaveBeenCalled();
      expect(registerPeginBatchAndWait).not.toHaveBeenCalled();
      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
    });
  });

  describe("Batch Pre-PegIn Creation", () => {
    it("should call preparePeginTransaction with all vault amounts", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(preparePeginTransaction).toHaveBeenCalledTimes(1);
        // The hook hands `preparePegin` a phase-tracking wrapper that
        // forwards to MOCK_BTC_WALLET, so match on the behavioural
        // surface rather than the exact wallet reference.
        expect(preparePeginTransaction).toHaveBeenCalledWith(
          expect.objectContaining({
            getPublicKeyHex: MOCK_BTC_WALLET.getPublicKeyHex,
            getAddress: MOCK_BTC_WALLET.getAddress,
            getNetwork: MOCK_BTC_WALLET.getNetwork,
          }),
          expect.objectContaining({
            account: MOCK_ETH_WALLET.account,
            chain: MOCK_ETH_WALLET.chain,
          }),
          expect.objectContaining({
            // Active version from ProtocolParams — a re-pinned constant here
            // would keep building v1 graphs after governance flips to v2.
            vaultCoreVersion: 3,
            pegInAmounts: [90000n, 110000n],
            // The RESOLVED operation key, not the indexer hint in MOCK_PARAMS.
            // The lock commits to whatever key the chain currently bonds the
            // provider to; the hint is only cross-checked. This named the hint
            // while both were the same literal, so it could not tell the two
            // apart — see RESOLVED_VP_KEY.
            vaultProviderBtcPubkey: RESOLVED_VP_KEY,
            vaultKeeperBtcPubkeys: MOCK_PARAMS.vaultKeeperBtcPubkeys,
            universalChallengerBtcPubkeys:
              MOCK_PARAMS.universalChallengerBtcPubkeys,
            changeAddress: "bc1qtest",
          }),
        );
      });
    });

    it("does not pass hashlocks to preparePeginTransaction (SDK derives them)", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        const callArgs = preparePeginTransaction.mock.calls[0]?.[2];
        expect(callArgs).toBeDefined();
        expect("hashlocks" in (callArgs ?? {})).toBe(false);
      });
    });
  });

  describe("Batch Registration", () => {
    it("should sign PoP before registration and forward the artifact", async () => {
      const { registerPeginBatchAndWait, signProofOfPossession } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      await waitFor(() => {
        expect(signProofOfPossession).toHaveBeenCalledTimes(1);
        expect(registerPeginBatchAndWait).toHaveBeenCalledTimes(1);
      });

      // PoP must be signed strictly before the register call.
      const popInvocationOrder =
        signProofOfPossession.mock.invocationCallOrder[0];
      const registerInvocationOrder =
        registerPeginBatchAndWait.mock.invocationCallOrder[0];
      expect(popInvocationOrder).toBeLessThan(registerInvocationOrder);

      // The artifact must be passed through to register unchanged.
      const callArgs = registerPeginBatchAndWait.mock.calls[0]?.[0];
      expect(callArgs?.popSignature).toEqual({
        btcPopSignature: "0xMockPopSignature",
        depositorEthAddress: "0xEthAddress123",
        depositorBtcPubkey: MOCK_DEPOSITOR_PUBKEY,
      });
    });

    it("stops before the PoP and registration when the run is aborted during preparation", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { registerPeginBatchAndWait, signProofOfPossession } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      preparePeginTransaction.mockImplementationOnce(async () => {
        // An account switch while the derive popup is open resets the wallet
        // connection, which aborts the run before preparation returns.
        result.current.abort();
        return MOCK_BATCH_RESULT as unknown as Awaited<
          ReturnType<typeof preparePeginTransaction>
        >;
      });

      await act(async () => {
        await result.current.executeDeposit();
      });

      expect(preparePeginTransaction).toHaveBeenCalledTimes(1);
      expect(signProofOfPossession).not.toHaveBeenCalled();
      expect(registerPeginBatchAndWait).not.toHaveBeenCalled();
    });

    it("should call registerPeginBatchAndWait once with all vaults", async () => {
      const { registerPeginBatchAndWait } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(registerPeginBatchAndWait).toHaveBeenCalledTimes(1);

        const callArgs = registerPeginBatchAndWait.mock.calls[0]?.[0];
        expect(callArgs?.vaultProviderAddress).toBe("0xProvider123");
        expect(callArgs?.unsignedPrePeginTx).toBe("batchFundedPrePeginHex");
        expect(callArgs?.requests).toHaveLength(2);
        // The commission the depositor saw is forwarded as the quote that
        // bounds maxAcceptableCommissionBps on-chain.
        expect(callArgs?.quotedCommissionBps).toBe(250);
        expect(callArgs?.quotedPeginFeeWei).toBe(3n);

        // First vault: htlcVout = 0
        expect(callArgs?.requests[0]).toEqual(
          expect.objectContaining({
            htlcVout: 0,
            depositorSignedPeginTx: "peginTxHex0",
          }),
        );

        // Second vault: htlcVout = 1
        expect(callArgs?.requests[1]).toEqual(
          expect.objectContaining({
            htlcVout: 1,
            depositorSignedPeginTx: "peginTxHex1",
          }),
        );
      });
    });
  });

  describe("Storage", () => {
    it("saves each vault with its zero-based construction index", async () => {
      const { addPendingPegin } = vi.mocked(
        await import("@/storage/peginStorage"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(addPendingPegin).toHaveBeenCalledTimes(2);
      });

      expect(addPendingPegin).toHaveBeenNthCalledWith(
        1,
        "0xEthAddress123",
        expect.objectContaining({
          batchId: "mock-batch-id-uuid",
          constructionIndex: 0,
          batchTotal: 2,
        }),
      );

      expect(addPendingPegin).toHaveBeenNthCalledWith(
        2,
        "0xEthAddress123",
        expect.objectContaining({
          batchId: "mock-batch-id-uuid",
          constructionIndex: 1,
          batchTotal: 2,
        }),
      );
    });
  });

  describe("Broadcasting", () => {
    it("should broadcast ONE shared Pre-PegIn transaction", async () => {
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(broadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
        expect(broadcastPrePeginTransaction).toHaveBeenCalledWith(
          expect.objectContaining({
            unsignedTxHex: "batchFundedPrePeginHex",
            depositorBtcPubkey: MOCK_DEPOSITOR_PUBKEY,
          }),
        );
      });
    });

    it("sends deposit_started, then vault_registered and deposit_broadcast for each vault", async () => {
      const { trackEvent } = vi.mocked(
        await import("@/infrastructure/analytics"),
      );
      trackEvent.mockClear();

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(trackEvent.mock.calls).toEqual([
          [
            "deposit_started",
            {
              batch_id: "mock-batch-id-uuid",
              amount_bucket: "<0.01",
              vault_count: 2,
            },
          ],
          [
            "vault_registered",
            { batch_id: "mock-batch-id-uuid", vault_id: "0xVault0Id" },
          ],
          [
            "vault_registered",
            { batch_id: "mock-batch-id-uuid", vault_id: "0xVault1Id" },
          ],
          ["deposit_broadcast", { vault_id: "0xVault0Id" }],
          ["deposit_broadcast", { vault_id: "0xVault1Id" }],
        ]);
      });
    });

    it("sends no vault_registered or deposit_broadcast when the registration fails", async () => {
      const { trackEvent } = vi.mocked(
        await import("@/infrastructure/analytics"),
      );
      const { registerPeginBatchAndWait } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      registerPeginBatchAndWait.mockRejectedValueOnce(
        new Error("User rejected the request"),
      );
      trackEvent.mockClear();

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.error).not.toBeNull();
      });
      expect(trackEvent.mock.calls).toEqual([
        [
          "deposit_started",
          {
            batch_id: "mock-batch-id-uuid",
            amount_bucket: "<0.01",
            vault_count: 2,
          },
        ],
      ]);
    });

    it("sends no deposit_started when the wallet is on another chain", async () => {
      const { trackEvent } = vi.mocked(
        await import("@/infrastructure/analytics"),
      );
      const { getWalletClientOnExpectedChain } = vi.mocked(
        await import("@/clients/eth-contract/walletChain"),
      );
      getWalletClientOnExpectedChain.mockResolvedValueOnce({
        ...MOCK_ETH_WALLET,
        chain: { id: 999_999 },
      } as any);
      trackEvent.mockClear();

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.error).toEqual(DEPOSIT_ERRORS.depositChanged);
      });
      expect(trackEvent).not.toHaveBeenCalled();
    });

    it("sends no deposit_broadcast when the broadcast fails", async () => {
      const { trackEvent } = vi.mocked(
        await import("@/infrastructure/analytics"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      broadcastPrePeginTransaction.mockRejectedValueOnce(
        new Error("User rejected the request"),
      );
      trackEvent.mockClear();

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.error).not.toBeNull();
      });
      expect(broadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
      expect(trackEvent.mock.calls).toEqual([
        [
          "deposit_started",
          {
            batch_id: "mock-batch-id-uuid",
            amount_bucket: "<0.01",
            vault_count: 2,
          },
        ],
        [
          "vault_registered",
          { batch_id: "mock-batch-id-uuid", vault_id: "0xVault0Id" },
        ],
        [
          "vault_registered",
          { batch_id: "mock-batch-id-uuid", vault_id: "0xVault1Id" },
        ],
      ]);
    });

    it("should save pegins with PENDING status before broadcast", async () => {
      const { addPendingPegin } = vi.mocked(
        await import("@/storage/peginStorage"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(addPendingPegin).toHaveBeenCalledTimes(2);
        expect(addPendingPegin).toHaveBeenCalledWith(
          "0xEthAddress123",
          expect.objectContaining({
            status: "PENDING",
          }),
        );
      });
    });

    it("waits for Ethereum finality before broadcasting the Pre-PegIn", async () => {
      const { waitForEthRegistrationDepth } = vi.mocked(
        await import("@/services/vault/ethConfirmationGate"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(broadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
      });
      expect(waitForEthRegistrationDepth).toHaveBeenCalledWith(
        expect.objectContaining({
          vaultIds: ["0xVault0Id", "0xVault1Id"],
        }),
      );
      expect(
        waitForEthRegistrationDepth.mock.invocationCallOrder[0],
      ).toBeLessThan(broadcastPrePeginTransaction.mock.invocationCallOrder[0]);
    });

    it("re-checks UTXO availability after the finality wait, before broadcasting", async () => {
      const { waitForEthRegistrationDepth } = vi.mocked(
        await import("@/services/vault/ethConfirmationGate"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { assertUtxosAvailable } = vi.mocked(
        await import("@/services/vault/vaultUtxoValidationService"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(broadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
      });
      // The gate stretches the gap after input validation to minutes; the
      // second check must run post-gate, pre-broadcast.
      expect(assertUtxosAvailable).toHaveBeenCalledTimes(2);
      expect(assertUtxosAvailable.mock.invocationCallOrder[1]).toBeGreaterThan(
        waitForEthRegistrationDepth.mock.invocationCallOrder[0],
      );
      expect(assertUtxosAvailable.mock.invocationCallOrder[1]).toBeLessThan(
        broadcastPrePeginTransaction.mock.invocationCallOrder[0],
      );
      // Same arguments as the pre-registration check.
      expect(assertUtxosAvailable.mock.calls[1]).toEqual(
        assertUtxosAvailable.mock.calls[0],
      );
    });

    it("probes wallet liveness after the finality wait, before the signing popup", async () => {
      const { waitForEthRegistrationDepth } = vi.mocked(
        await import("@/services/vault/ethConfirmationGate"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { verifyBtcWalletLiveness } = vi.mocked(
        await import("@/utils/btc"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(broadcastPrePeginTransaction).toHaveBeenCalledTimes(1);
      });
      // Probe 2 sits between gate and broadcast so a wallet that locked
      // during the wait fails with liveness copy, not a dead signing popup.
      expect(verifyBtcWalletLiveness).toHaveBeenCalledTimes(2);
      expect(
        verifyBtcWalletLiveness.mock.invocationCallOrder[1],
      ).toBeGreaterThan(
        waitForEthRegistrationDepth.mock.invocationCallOrder[0],
      );
      expect(verifyBtcWalletLiveness.mock.invocationCallOrder[1]).toBeLessThan(
        broadcastPrePeginTransaction.mock.invocationCallOrder[0],
      );
    });

    it("persists the pending records BEFORE the finality wait so a tab close stays resumable", async () => {
      const { waitForEthRegistrationDepth } = vi.mocked(
        await import("@/services/vault/ethConfirmationGate"),
      );
      const { addPendingPegin } = vi.mocked(
        await import("@/storage/peginStorage"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(addPendingPegin).toHaveBeenCalledTimes(2);
      });
      // The records carry the build-version and participant-key stamps, and
      // the resume path skips both of those checks when the stamp is absent.
      // Waiting first would open a ~1.6 min window in which closing the tab
      // silently downgrades the resume path's guard set.
      expect(addPendingPegin.mock.invocationCallOrder[0]).toBeLessThan(
        waitForEthRegistrationDepth.mock.invocationCallOrder[0],
      );
    });

    it("does not broadcast and keeps the pending records when the finality wait fails", async () => {
      const { waitForEthRegistrationDepth } = vi.mocked(
        await import("@/services/vault/ethConfirmationGate"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { addPendingPegin, removePendingPegin } = vi.mocked(
        await import("@/storage/peginStorage"),
      );
      waitForEthRegistrationDepth.mockRejectedValueOnce(
        new Error("Peg-in registration did not reach 8 Ethereum confirmations"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.error).not.toBeNull();
      });
      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
      // The registration is on-chain and valid; the deposit is resumable, so
      // the records must survive.
      expect(addPendingPegin).toHaveBeenCalledTimes(2);
      expect(removePendingPegin).not.toHaveBeenCalled();
      expect(result.current.ethConfirmationDetail).toBeNull();
    });

    it("refuses the broadcast after the finality wait when the ack window has no room, before the wallet probe", async () => {
      const { assertPrePeginBroadcastAckWindowOpen } = vi.mocked(
        await import("@/services/vault/prePeginBroadcastAckWindow"),
      );
      const { waitForEthRegistrationDepth } = vi.mocked(
        await import("@/services/vault/ethConfirmationGate"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { verifyBtcWalletLiveness } = vi.mocked(
        await import("@/utils/btc"),
      );
      const { addPendingPegin, removePendingPegin } = vi.mocked(
        await import("@/storage/peginStorage"),
      );
      // The gate's final observation of the batch's registration.
      waitForEthRegistrationDepth.mockResolvedValueOnce({
        confirmations: 8,
        basicInfo: { status: 0, createdAt: 4_242_060n },
      } as never);
      assertPrePeginBroadcastAckWindowOpen.mockRejectedValueOnce(
        new VaultLifecycleStateError("ack window closing", {
          reason: "ack-window-elapsed",
          stage: "broadcast",
          role: "target",
          status: 0,
          vaultId: "0xVault0Id",
        }),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.error).toEqual(
          DEPOSIT_ERRORS.broadcastAckWindowElapsed,
        );
      });
      // Measured from the gate's live observation of the registration — never
      // a local timestamp — at the version the Bitcoin lock was built against.
      // One registration tx, one createdAt, so one check covers the batch.
      expect(assertPrePeginBroadcastAckWindowOpen).toHaveBeenCalledWith({
        vaultId: "0xVault0Id",
        status: 0,
        createdAt: 4_242_060n,
        offchainParamsVersion: 7,
      });
      // Only the pre-registration probe ran: the post-gate probe, the signing
      // popup and the broadcast all sit behind the refusal.
      expect(verifyBtcWalletLiveness).toHaveBeenCalledTimes(1);
      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
      // The registration is on-chain; the records stay so the dashboard can
      // show the deposit until the expiry is recorded.
      expect(addPendingPegin).toHaveBeenCalledTimes(2);
      expect(removePendingPegin).not.toHaveBeenCalled();
    });

    it("aborts before broadcast when on-chain offchainParamsVersion drifted from the build version", async () => {
      const { verifyRegisteredVaultVersions } = vi.mocked(
        await import("@babylonlabs-io/ts-sdk/tbv/core"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { addPendingPegin, removePendingPegin } = vi.mocked(
        await import("@/storage/peginStorage"),
      );

      vi.mocked(verifyRegisteredVaultVersions).mockRejectedValueOnce(
        new MockRegisteredVaultVersionMismatchError(
          "Aborting BTC broadcast: signer-set or offchain-params versions changed during registration (vault 0xVault1: offchainParams expected v7, got v8). The Pre-PegIn was not broadcast; the registered ETH vault will time out per protocol rules.",
        ),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        // Version-mismatch errors map to the friendly "parameters changed" copy.
        expect(result.current.error?.body).toBe(
          DEPOSIT_ERRORS.versionMismatch.body,
        );
      });
      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
      // addPendingPegin runs before the version check so the user has a
      // resume entry; the mismatch path then removes those entries.
      expect(addPendingPegin).toHaveBeenCalledTimes(2);
      expect(removePendingPegin).toHaveBeenCalledTimes(2);
    });

    it("persists pending pegins and skips broadcast when the version multicall throws (transient RPC)", async () => {
      const { verifyRegisteredVaultVersions } = vi.mocked(
        await import("@babylonlabs-io/ts-sdk/tbv/core"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { addPendingPegin } = vi.mocked(
        await import("@/storage/peginStorage"),
      );

      vi.mocked(verifyRegisteredVaultVersions).mockRejectedValueOnce(
        new Error("eth_call failed: connection reset"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.error).toBeTruthy();
      });
      // Without the pre-check addPendingPegin, the ETH-registered vault would
      // be orphaned (no localStorage record, UTXOs unreserved). With it, the
      // user has a PENDING entry and a resume path.
      expect(addPendingPegin).toHaveBeenCalledTimes(2);
      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
      // The persisted entry must carry the three build-time versions —
      // the resume broadcast guard in `useVaultActions.handleBroadcast`
      // re-asserts them against on-chain and would refuse to broadcast
      // if they were missing.
      expect(addPendingPegin).toHaveBeenCalledWith(
        "0xEthAddress123",
        expect.objectContaining({
          buildOffchainParamsVersion: 7,
          buildAppVaultKeepersVersion: 2,
          buildUniversalChallengersVersion: 5,
        }),
      );
    });

    it("reads the peg-in config and the participant keys at the same pinned block", async () => {
      const { validateOnChainParticipantKeys } = vi.mocked(
        await import("@babylonlabs-io/ts-sdk/tbv/core"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(validateOnChainParticipantKeys).toHaveBeenCalled();
      });

      // Both halves of the build snapshot must name the same block. Pinning
      // only one of them is no better than pinning neither: the lock would
      // still commit to params from one chain state and keys from another.
      expect(chainMocks.getPegInConfiguration).toHaveBeenCalledWith(
        chainMocks.pinnedBlock,
      );
      expect(validateOnChainParticipantKeys).toHaveBeenCalledWith(
        expect.objectContaining({ blockNumber: chainMocks.pinnedBlock }),
      );

      // Resolved once for the whole build. Resolving per read would hand each
      // one a different block and reinstate exactly the skew being closed —
      // and because the mock returns a constant, nothing else here would
      // notice.
      const { resolvePinnedReadBlock } = vi.mocked(
        await import("@/clients/eth-contract/pinnedReadBlock"),
      );
      expect(resolvePinnedReadBlock).toHaveBeenCalledTimes(1);

      // The readers come from registry pointers read at the same block.
      const { getReadersAtBlock } = vi.mocked(
        await import("@/clients/eth-contract/sdk-readers"),
      );
      expect(getReadersAtBlock).toHaveBeenCalledTimes(1);
      expect(getReadersAtBlock).toHaveBeenCalledWith(chainMocks.pinnedBlock);
    });

    it("builds from the pinned snapshot, not the cached one, for every parameter the lock commits to", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(preparePeginTransaction).toHaveBeenCalled();
      });

      // The cached snapshot holds a different number for every field asserted
      // here, so a build value sourced from the context instead of the chain
      // fails rather than passing silently. `timelockPegin` is `timelockAssert`
      // narrowed to a number, so the two must agree with each other as well.
      //
      // `vaultCoreVersion` is deliberately absent: the two snapshots must share
      // it or the drift guard aborts before the build, so an assertion on it
      // would pass whichever source was read and would only look like coverage.
      expect(preparePeginTransaction).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({
          timelockPegin: chainMocks.peginConfig.timelockPegin,
          timelockRefund: chainMocks.peginConfig.timelockRefund,
          timelockAssert: Number(
            chainMocks.peginConfig.offchainParams.timelockAssert,
          ),
          protocolFeeRate: chainMocks.peginConfig.offchainParams.feeRate,
          minPeginFeeRate:
            chainMocks.peginConfig.offchainParams.minPeginFeeRate,
        }),
      );
    });

    it("aborts before building when the pinned config disagrees with the one the form used", async () => {
      const { useProtocolParamsContext } = vi.mocked(
        await import("@/context/ProtocolParamsContext"),
      );
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const previous = vi.mocked(useProtocolParamsContext)();

      // The page gated and sized against an older core version than the chain
      // now reports. The form's own "update the app" check reads the cached
      // value and cannot see this.
      vi.mocked(useProtocolParamsContext).mockReturnValue({
        ...previous,
        config: { ...chainMocks.cachedConfig, activeVaultCoreVersion: 2 },
      } as ReturnType<typeof useProtocolParamsContext>);

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        // Asserted on the whole callout, not the title: the pre-signing and
        // post-registration callouts share a title, so a title-only assertion
        // cannot tell the free failure from the expensive one.
        expect(result.current.error).toEqual(
          COPY.deposit.errors.versionMismatchBeforeSigning,
        );
      });
      // Nothing signed, nothing broadcast — restarting costs the depositor
      // nothing at this point, which is why the guard sits here.
      expect(preparePeginTransaction).not.toHaveBeenCalled();
    });

    it("aborts before building when a pinned bound excludes the chosen amount", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );

      // A governance change raised the minimum above the 100000n-per-vault the
      // depositor already approved. No version label moves with it, so the
      // sibling drift guard passes and only this check can stop the build.
      chainMocks.getPegInConfiguration.mockResolvedValueOnce({
        ...chainMocks.peginConfig,
        minimumPegInAmount: 500_000n,
      });

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.error).toEqual(
          COPY.deposit.errors.depositLimitsChanged,
        );
      });
      expect(preparePeginTransaction).not.toHaveBeenCalled();
    });

    it("seeds the config cache with the pinned read so a restart cannot repeat the same failure", async () => {
      // Both aborts tell the depositor to start again, and restarting means
      // closing and reopening the form. That form reads the cached config,
      // which has a five minute staleTime and which nothing else refreshes — so
      // without this seed the restart re-reads the snapshot that just failed.
      const pinned = {
        ...chainMocks.peginConfig,
        minimumPegInAmount: 500_000n,
      };
      chainMocks.getPegInConfiguration.mockResolvedValueOnce(pinned);

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.error).toEqual(
          COPY.deposit.errors.depositLimitsChanged,
        );
      });
      // Key comes from the real factory, not a literal: a rename must break
      // this test rather than leave it green while production seeds a dead key.
      const { pegInConfigQueryOptions } = await vi.importActual<
        typeof import("@/context/ProtocolParamsContext")
      >("@/context/ProtocolParamsContext");
      expect(queryClientMocks.setQueryData).toHaveBeenCalledWith(
        pegInConfigQueryOptions().queryKey,
        pinned,
      );
    });

    it("does not touch the config cache when the abort is not drift", async () => {
      // The seed overwrites a key the blocking ProtocolParamsProvider and the
      // polling hook both read. A TypeError from the guard establishes nothing
      // about the chain, so it must not rewrite that cache on its way out.
      const { assertBuildWithinPinnedLimits } = vi.mocked(
        await import("@/services/vault/pinnedBuildLimits"),
      );
      assertBuildWithinPinnedLimits.mockImplementationOnce(() => {
        throw new TypeError("not a drift error");
      });

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.error).not.toBeNull();
      });
      expect(queryClientMocks.setQueryData).not.toHaveBeenCalled();
    });

    it("leaves the config cache alone when the build succeeds", async () => {
      // The seed is a drift-path repair, not something the happy path does —
      // otherwise this assertion would pass no matter where the call sat.
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(chainMocks.getPegInConfiguration).toHaveBeenCalled();
      });
      expect(queryClientMocks.setQueryData).not.toHaveBeenCalled();
    });

    it("aborts before building when the pinned HTLC output cap is below the vault count", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );

      // The default deposit asks for two vaults, so two HTLC outputs.
      chainMocks.getPegInConfiguration.mockResolvedValueOnce({
        ...chainMocks.peginConfig,
        maxHtlcOutputCount: 1,
      });

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        // Not the deposit-limits callout: this one has to say "stop splitting",
        // not "change your amount".
        expect(result.current.error).toEqual(
          COPY.deposit.errors.vaultCountLimitChanged,
        );
      });
      expect(preparePeginTransaction).not.toHaveBeenCalled();
    });

    it("sends a fingerprint built from the pinned snapshot, not the indexer hint", async () => {
      const { computePeginFingerprint } = await import(
        "@babylonlabs-io/ts-sdk/tbv/core"
      );
      const { registerPeginBatchAndWait } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      await waitFor(() => {
        expect(registerPeginBatchAndWait).toHaveBeenCalled();
      });

      // Recomputed here from the values the mocked pinned reads returned. The
      // resolved VP key ("cd" x32) differs from the indexer hint in
      // MOCK_PARAMS ("ab" x32), and the two epochs differ from the two roster
      // versions, so this hash only matches if every field was taken from the
      // right source. A constant, a stale value, or a field read off `config`
      // instead of the pinned `buildConfig` all fail here.
      expect(registerPeginBatchAndWait).toHaveBeenCalledWith(
        expect.objectContaining({
          expectedFingerprint: computePeginFingerprint({
            chainId: BigInt(getETHChain().id),
            registryAddress: CONTRACTS.BTC_VAULT_REGISTRY,
            vaultProviderBtcKey: `0x${RESOLVED_VP_KEY}`,
            appKeeperKeyEpoch: 13n,
            ucKeyEpoch: 17n,
            appVaultKeepersVersion: 2,
            universalChallengersVersion: 5,
            offchainParamsVersion: 7,
            vaultCoreVersion: 3,
          }),
        }),
      );
    });

    it("moves the fingerprint when the pinned protocol state moves", async () => {
      const { validateOnChainParticipantKeys } = vi.mocked(
        await import("@babylonlabs-io/ts-sdk/tbv/core"),
      );
      const { registerPeginBatchAndWait } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      const { result: first } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(first);
      await waitFor(() => {
        expect(registerPeginBatchAndWait).toHaveBeenCalled();
      });
      const before =
        registerPeginBatchAndWait.mock.calls[0][0].expectedFingerprint;

      // Exactly one field moves — the keeper key epoch, which is what a routine
      // keeper payout-script rotation bumps. If the fingerprint did not commit
      // to it, the contract would accept a registration whose HTLC leaf was
      // built against the old keeper keys.
      registerPeginBatchAndWait.mockClear();
      const base = await validateOnChainParticipantKeys.mock.results[0].value;
      validateOnChainParticipantKeys.mockResolvedValueOnce({
        ...base,
        appKeeperKeyEpoch: 14n,
      });

      const { result: second } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(second);
      await waitFor(() => {
        expect(registerPeginBatchAndWait).toHaveBeenCalled();
      });
      const after =
        registerPeginBatchAndWait.mock.calls[0][0].expectedFingerprint;

      expect(after).not.toBe(before);
    });

    it("aborts before any side effects when validateOnChainParticipantKeys rejects", async () => {
      const { validateOnChainParticipantKeys } = vi.mocked(
        await import("@babylonlabs-io/ts-sdk/tbv/core"),
      );
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { registerPeginBatchAndWait, signProofOfPossession } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );

      vi.mocked(validateOnChainParticipantKeys).mockRejectedValueOnce(
        new Error("Vault keeper BTC pubkeys do not match"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        // Unrecognized errors fall through to the sanitized raw message.
        expect(result.current.error?.body).toContain(
          "Vault keeper BTC pubkeys do not match",
        );
      });
      expect(preparePeginTransaction).not.toHaveBeenCalled();
      expect(signProofOfPossession).not.toHaveBeenCalled();
      expect(registerPeginBatchAndWait).not.toHaveBeenCalled();
      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
    });

    it("should update pegins to CONFIRMING status after broadcast", async () => {
      const { updatePendingPeginStatus } = vi.mocked(
        await import("@/storage/peginStorage"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(updatePendingPeginStatus).toHaveBeenCalledTimes(2);
        expect(updatePendingPeginStatus).toHaveBeenCalledWith(
          "0xEthAddress123",
          expect.any(String),
          "CONFIRMING",
        );
      });
    });
  });

  describe("Payout Signing", () => {
    it("should sign and submit payouts for each broadcast vault", async () => {
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(signAndSubmitPayouts).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe("Result", () => {
    it("should return result with pegins for each vault", async () => {
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      const depositResult = await executeDepositFlow(result);

      expect(depositResult).toEqual(
        expect.objectContaining({
          batchId: "mock-batch-id-uuid",
          pegins: expect.arrayContaining([
            expect.objectContaining({
              vaultIndex: 0,
              fundedPrePeginTxHex: "batchFundedPrePeginHex",
            }),
            expect.objectContaining({
              vaultIndex: 1,
              fundedPrePeginTxHex: "batchFundedPrePeginHex",
            }),
          ]),
        }),
      );
    });

    it("settles at AWAIT_VP_VERIFICATION with isWaiting after payout signing", async () => {
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.processing).toBe(false);
      });

      expect(result.current.currentStep).toBe(
        DepositFlowStep.AWAIT_VP_VERIFICATION,
      );
      expect(result.current.isWaiting).toBe(true);
    });
  });

  describe("Error Handling", () => {
    it("should set error when batch pegin creation fails", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      vi.mocked(preparePeginTransaction).mockRejectedValueOnce(
        new Error("WASM error: invalid params"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.error).toBeTruthy();
        expect(result.current.processing).toBe(false);
      });
    });

    it("should continue past payout-signing failures with warnings", async () => {
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      // First vault fails payout signing, second succeeds
      vi.mocked(signAndSubmitPayouts)
        .mockRejectedValueOnce(new Error("VP timeout"))
        .mockResolvedValueOnce(undefined);

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      const depositResult = await executeDepositFlow(result);

      // Flow should complete with warnings, not error
      expect(depositResult).not.toBeNull();
      expect(depositResult?.warnings).toHaveLength(1);
      expect(depositResult?.warnings?.[0]?.message).toContain(
        "Payout signing failed",
      );

      // Second vault should still attempt
      expect(signAndSubmitPayouts).toHaveBeenCalledTimes(2);
      expect(result.current.perVaultSteps).toEqual([
        DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS,
        DepositFlowStep.AWAIT_VP_VERIFICATION,
      ]);
    });

    it("should skip payout signing for vaults whose WOTS key submission failed", async () => {
      const { submitWotsPublicKey, signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      // First vault's WOTS submission fails both attempts (retry exhausted)
      vi.mocked(submitWotsPublicKey)
        .mockRejectedValueOnce(new Error("WOTS derivation error"))
        .mockRejectedValueOnce(new Error("WOTS derivation error"))
        .mockResolvedValueOnce(undefined);

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      const depositResult = await executeDepositFlow(result);

      expect(depositResult).not.toBeNull();
      expect(depositResult?.warnings).toHaveLength(1);
      expect(depositResult?.warnings?.[0]?.message).toContain(
        "WOTS key submission failed",
      );

      // Payout signing should only be attempted for vault 2 (vault 1 skipped)
      expect(signAndSubmitPayouts).toHaveBeenCalledTimes(1);
      expect(signAndSubmitPayouts).toHaveBeenCalledWith(
        expect.objectContaining({ vaultId: "0xVault1Id" }),
      );
      expect(result.current.perVaultSteps).toEqual([
        DepositFlowStep.SUBMIT_WOTS_KEYS,
        DepositFlowStep.AWAIT_VP_VERIFICATION,
      ]);
    });

    it("shows the original-account guidance in a WOTS warning", async () => {
      const { submitWotsPublicKey } = await import("../depositFlowSteps");
      vi.mocked(submitWotsPublicKey).mockRejectedValue(
        new Error("Authentication failed", {
          cause: { code: "WALLET_ACCOUNT_NOT_SUPPORTED" },
        }),
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const depositResult = await executeDepositFlow(result);
      expect(depositResult?.warnings).toHaveLength(2);
      expect(depositResult?.warnings?.[0]?.message).toContain(
        COPY.deposit.payoutSignatureErrors.walletAccountNotSupported.message,
      );
    });

    it("shows the original-account guidance in a payout warning", async () => {
      const { signAndSubmitPayouts } = await import("../depositFlowSteps");
      vi.mocked(signAndSubmitPayouts).mockRejectedValue(
        new Error("Authentication failed", {
          cause: { code: "WALLET_ACCOUNT_NOT_SUPPORTED" },
        }),
      );
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const depositResult = await executeDepositFlow(result);
      expect(depositResult?.warnings).toHaveLength(2);
      expect(depositResult?.warnings?.[0]?.message).toContain(
        COPY.deposit.payoutSignatureErrors.walletAccountNotSupported.message,
      );
    });

    it("records a WOTS completion marker for every vault whose submission resolved", async () => {
      // The dashboard row suppresses "Submit WOTS Key" off these markers. The
      // resume path is covered separately; this pins the first-run path, whose
      // marker is written per vault inside the retry loop.
      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      const { wotsSubmittedAt } = getOptimisticDepositState();
      expect(wotsSubmittedAt.has("0xVault0Id")).toBe(true);
      expect(wotsSubmittedAt.has("0xVault1Id")).toBe(true);
    });

    it("records no WOTS completion marker for a vault whose submission failed", async () => {
      const { submitWotsPublicKey } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      // First vault fails both attempts (retry exhausted); second succeeds.
      vi.mocked(submitWotsPublicKey)
        .mockRejectedValueOnce(new Error("WOTS derivation error"))
        .mockRejectedValueOnce(new Error("WOTS derivation error"))
        .mockResolvedValueOnce(undefined);

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      // Suppressing the button for a submission that never landed would strand
      // the deposit with no way to retry.
      const { wotsSubmittedAt } = getOptimisticDepositState();
      expect(wotsSubmittedAt.has("0xVault0Id")).toBe(false);
      expect(wotsSubmittedAt.has("0xVault1Id")).toBe(true);
    });

    it("waits for shared WOTS readiness before submitting any WOTS key", async () => {
      const { submitWotsPublicKey, waitForWotsReadiness } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(waitForWotsReadiness).toHaveBeenCalledTimes(1);
      expect(waitForWotsReadiness).toHaveBeenCalledWith(
        expect.objectContaining({
          providerAddress: "0xProvider123",
          vaults: [
            {
              vaultId: "0xVault0Id",
              peginTxHash: "0xVault0BtcTxHash",
            },
            {
              vaultId: "0xVault1Id",
              peginTxHash: "0xVault1BtcTxHash",
            },
          ],
        }),
      );
      expect(waitForWotsReadiness.mock.invocationCallOrder[0]).toBeLessThan(
        submitWotsPublicKey.mock.invocationCallOrder[0],
      );
    });

    it("skips WOTS submission for vaults not ready before the shared readiness timeout", async () => {
      const {
        submitWotsPublicKey,
        signAndSubmitPayouts,
        waitForWotsReadiness,
      } = vi.mocked(await import("../depositFlowSteps"));

      vi.mocked(waitForWotsReadiness).mockResolvedValueOnce({
        readyVaultIds: new Set(["0xVault1Id"] as Hex[]),
        terminalVaultIds: new Set<Hex>(),
      });

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const depositResult = await executeDepositFlow(result);

      expect(depositResult).not.toBeNull();
      expect(result.current.lastWarnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: expect.stringContaining(
              "BTCVault 1: WOTS key submission skipped - vault provider was not ready",
            ),
          }),
        ]),
      );
      expect(submitWotsPublicKey).toHaveBeenCalledTimes(1);
      expect(submitWotsPublicKey).toHaveBeenCalledWith(
        expect.objectContaining({ vaultId: "0xVault1Id" }),
      );
      expect(signAndSubmitPayouts).toHaveBeenCalledTimes(1);
      expect(signAndSubmitPayouts).toHaveBeenCalledWith(
        expect.objectContaining({ vaultId: "0xVault1Id" }),
      );
      expect(result.current.perVaultSteps).toEqual([
        DepositFlowStep.AWAIT_BTC_CONFIRMATION,
        DepositFlowStep.AWAIT_VP_VERIFICATION,
      ]);
    });

    it("surfaces terminal WOTS readiness statuses distinctly and continues ready siblings", async () => {
      const {
        submitWotsPublicKey,
        signAndSubmitPayouts,
        waitForWotsReadiness,
      } = vi.mocked(await import("../depositFlowSteps"));

      vi.mocked(waitForWotsReadiness).mockResolvedValueOnce({
        readyVaultIds: new Set(["0xVault1Id"] as Hex[]),
        terminalVaultIds: new Set(["0xVault0Id"] as Hex[]),
      });

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const depositResult = await executeDepositFlow(result);

      expect(depositResult).not.toBeNull();
      expect(result.current.lastWarnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: expect.stringContaining(
              "BTCVault 1: WOTS key submission skipped - vault provider reported this BTCVault cannot continue",
            ),
          }),
        ]),
      );
      expect(submitWotsPublicKey).toHaveBeenCalledTimes(1);
      expect(submitWotsPublicKey).toHaveBeenCalledWith(
        expect.objectContaining({ vaultId: "0xVault1Id" }),
      );
      expect(signAndSubmitPayouts).toHaveBeenCalledTimes(1);
      expect(signAndSubmitPayouts).toHaveBeenCalledWith(
        expect.objectContaining({ vaultId: "0xVault1Id" }),
      );
    });

    it("hands off without warning when payout readiness is not reached in the initial modal", async () => {
      const { signAndSubmitPayouts, waitForPayoutReadiness } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      vi.mocked(waitForPayoutReadiness).mockResolvedValueOnce({
        readyVaultIds: new Set<Hex>(),
        terminalVaultIds: new Set<Hex>(),
      });

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const depositResult = await executeDepositFlow(result);

      expect(depositResult).not.toBeNull();
      expect(signAndSubmitPayouts).not.toHaveBeenCalled();
      expect(result.current.lastWarnings).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: expect.stringContaining("Payout signing failed"),
          }),
        ]),
      );
      expect(result.current.perVaultSteps).toEqual([
        DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS,
        DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS,
      ]);
    });

    it("continues ready siblings while not-ready payout siblings stay at payout preparation", async () => {
      const { signAndSubmitPayouts, waitForPayoutReadiness } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      vi.mocked(waitForPayoutReadiness).mockResolvedValueOnce({
        readyVaultIds: new Set(["0xVault1Id"] as Hex[]),
        terminalVaultIds: new Set<Hex>(),
      });

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const depositResult = await executeDepositFlow(result);

      expect(depositResult).not.toBeNull();
      expect(signAndSubmitPayouts).toHaveBeenCalledTimes(1);
      expect(signAndSubmitPayouts).toHaveBeenCalledWith(
        expect.objectContaining({ vaultId: "0xVault1Id" }),
      );
      expect(result.current.perVaultSteps).toEqual([
        DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS,
        DepositFlowStep.AWAIT_VP_VERIFICATION,
      ]);
    });

    it("does not surface SDK payout-readiness polling timeout as payout signing failure", async () => {
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      vi.mocked(signAndSubmitPayouts).mockRejectedValue(
        new Error(
          "Polling timeout after 1200000ms for vault 0xabcdef12… (target: PendingDepositorSignatures, PendingACKs, PendingActivation, ActivatedPendingBroadcast, Activated)",
        ),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const depositResult = await executeDepositFlow(result);

      expect(depositResult).not.toBeNull();
      expect(signAndSubmitPayouts).toHaveBeenCalledTimes(2);
      expect(result.current.lastWarnings).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: expect.stringContaining("Payout signing failed"),
          }),
        ]),
      );
      expect(result.current.perVaultSteps).toEqual([
        DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS,
        DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS,
      ]);
    });

    it("should retry WOTS submission once before skipping vault", async () => {
      const { submitWotsPublicKey, signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      // First vault: fails once, succeeds on retry
      // Second vault: succeeds first try
      vi.mocked(submitWotsPublicKey)
        .mockRejectedValueOnce(new Error("Network timeout"))
        .mockResolvedValueOnce(undefined) // vault 1 retry succeeds
        .mockResolvedValueOnce(undefined); // vault 2 succeeds

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      const depositResult = await executeDepositFlow(result);

      // No warnings — both vaults recovered
      expect(depositResult).not.toBeNull();
      expect(depositResult?.warnings).toBeUndefined();

      // Both vaults should proceed to payout signing
      expect(signAndSubmitPayouts).toHaveBeenCalledTimes(2);
    });

    it("should complete with warnings when all payout signings fail", async () => {
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      // Both vaults fail payout signing
      vi.mocked(signAndSubmitPayouts)
        .mockRejectedValueOnce(new Error("VP timeout"))
        .mockRejectedValueOnce(new Error("VP timeout"));

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      const depositResult = await executeDepositFlow(result);

      expect(depositResult).not.toBeNull();
      expect(depositResult?.warnings).toHaveLength(2);
    });

    it("resets a failed vault's per-vault step to the payout wait before continuing", async () => {
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      // Vault 0 fails mid-graph-signing; vault 1 succeeds.
      vi.mocked(signAndSubmitPayouts)
        .mockImplementationOnce(async ({ onProgress }) => {
          onProgress?.({ phase: "graph", completed: 0, total: 1 });
          throw new Error("VP timeout");
        })
        .mockResolvedValueOnce(undefined);

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const depositResult = await executeDepositFlow(result);

      // The failed vault must not be left rendering a mid-signing step next
      // to its failure warning (post-loop invariant: unsigned vaults rest at
      // AWAIT_PAYOUT_TRANSACTIONS).
      expect(depositResult).not.toBeNull();
      expect(result.current.perVaultSteps).toEqual([
        DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS,
        DepositFlowStep.AWAIT_VP_VERIFICATION,
      ]);
    });

    it("should not show error when flow is aborted", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );

      // Make batch creation hang until abort
      vi.mocked(preparePeginTransaction).mockImplementation(
        () =>
          new Promise((_, reject) => {
            setTimeout(() => reject(new Error("aborted")), 100);
          }),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      // Start flow and immediately abort
      const promise = result.current.executeDeposit();
      result.current.abort();
      await promise;

      // Error should not be shown (aborted flows are silent)
      expect(result.current.error).toBeNull();
    });

    it("raises no wallet prompt when the flow is abandoned during the finality wait", async () => {
      const { waitForEthRegistrationDepth } = vi.mocked(
        await import("@/services/vault/ethConfirmationGate"),
      );
      const { verifyBtcWalletLiveness } = vi.mocked(
        await import("@/utils/btc"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      // The gate holds for minutes in production; the user closes the modal
      // meanwhile. Neither the unlock probe nor the signing popup may follow.
      let releaseGate: () => void = () => {};
      waitForEthRegistrationDepth.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseGate = () =>
              resolve({ confirmations: 8, basicInfo: { status: 0 } } as never);
          }),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(waitForEthRegistrationDepth).toHaveBeenCalled(),
      );
      await act(async () => {
        result.current.abort();
        releaseGate();
        await flowPromise;
      });

      // The pre-registration probe ran; the post-gate one must not have.
      expect(verifyBtcWalletLiveness).toHaveBeenCalledTimes(1);
      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
      expect(result.current.error).toBeNull();
    });

    it("does not broadcast when the flow is abandoned during the post-gate probes", async () => {
      const { verifyBtcWalletLiveness } = vi.mocked(
        await import("@/utils/btc"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      // Abort lands while the second probe is in flight: the guard between the
      // probes and the signature is what stops the popup.
      let releaseProbe: () => void = () => {};
      verifyBtcWalletLiveness
        .mockResolvedValueOnce(undefined)
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              releaseProbe = resolve;
            }),
        );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(verifyBtcWalletLiveness).toHaveBeenCalledTimes(2),
      );
      await act(async () => {
        result.current.abort();
        releaseProbe();
        await flowPromise;
      });

      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
      expect(result.current.error).toBeNull();
    });

    it("tags a post-gate probe failure with the broadcast step, not the Ethereum one", async () => {
      const { verifyBtcWalletLiveness } = vi.mocked(
        await import("@/utils/btc"),
      );
      // The step must advance before the probes run, so a wallet that locked
      // during the gate is filed under BROADCAST_PRE_PEGIN.
      verifyBtcWalletLiveness
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new BtcWalletLivenessError(COPY.wallet.liveness.unresponsive),
        );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      expect(mockLoggerError).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          tags: { depositStep: "BROADCAST_PRE_PEGIN" },
        }),
      );
    });

    it("tags the failure capture with the step the flow was on when it threw", async () => {
      const { registerPeginBatchAndWait } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      // The flow enters SUBMIT_PEGIN immediately before this call, several
      // steps past the initial DERIVE_VAULT_SECRET.
      vi.mocked(registerPeginBatchAndWait).mockRejectedValueOnce(
        new Error("ETH registration reverted"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      expect(mockLoggerError).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          tags: { depositStep: "SUBMIT_PEGIN" },
        }),
      );
    });
  });

  describe("Pre-sign input validation", () => {
    it("passes both split amounts, in order, and the approved deposit total to the validation", async () => {
      const { validateMultiVaultDepositInputs } = vi.mocked(
        await import("@/services/deposit/validations"),
      );

      const { result } = renderHook(() =>
        useDepositFlow({
          ...MOCK_PARAMS,
          vaultAmounts: [90000n, 110000n],
          depositAmountSats: 200000n,
        }),
      );

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(validateMultiVaultDepositInputs).toHaveBeenCalledWith(
          expect.objectContaining({
            vaultAmounts: [90000n, 110000n],
            depositAmountSats: 200000n,
          }),
        );
      });
    });

    it("stops before building or signing anything when the validation throws", async () => {
      const { validateMultiVaultDepositInputs } = vi.mocked(
        await import("@/services/deposit/validations"),
      );
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      validateMultiVaultDepositInputs.mockImplementationOnce(() => {
        throw new Error(COPY.deposit.splitSizing.amountsDoNotMatchDeposit);
      });

      const { result } = renderHook(() =>
        useDepositFlow({
          ...MOCK_PARAMS,
          vaultAmounts: [90000n, 110000n],
          depositAmountSats: 200001n,
        }),
      );

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.error?.body).toContain(
          COPY.deposit.splitSizing.amountsDoNotMatchDeposit,
        );
      });
      // The error is the validator's own, so the validation ran and stopped the
      // flow before the peg-in transaction was built.
      expect(validateMultiVaultDepositInputs).toHaveBeenCalledTimes(1);
      expect(preparePeginTransaction).not.toHaveBeenCalled();
    });
  });

  describe("Single Vault", () => {
    const SINGLE_PARAMS = {
      ...MOCK_PARAMS,
      vaultAmounts: [100000n],
      depositAmountSats: 100000n,
    };

    it("passes the approved deposit amount to the pre-sign input validation", async () => {
      const { validateMultiVaultDepositInputs } = vi.mocked(
        await import("@/services/deposit/validations"),
      );

      const { result } = renderHook(() => useDepositFlow(SINGLE_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(validateMultiVaultDepositInputs).toHaveBeenCalledWith(
          expect.objectContaining({
            vaultAmounts: [100000n],
            depositAmountSats: 100000n,
          }),
        );
      });
    });

    it("should create batch with single vault amount", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { registerPeginBatchAndWait } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      // Return single-vault batch result
      vi.mocked(preparePeginTransaction).mockResolvedValueOnce({
        ...MOCK_BATCH_RESULT,
        perVault: [MOCK_BATCH_RESULT.perVault[0]],
      } as any);

      // Single-vault batch registration
      vi.mocked(registerPeginBatchAndWait).mockResolvedValueOnce({
        ethTxHash: "0xSingleBatchEthTx" as Hex,
        vaults: [
          {
            vaultId: "0xSingleVaultId" as Hex,
            peginTxHash: "0xVault0BtcTxHash" as Hex,
          },
        ],
      });

      const { result } = renderHook(() => useDepositFlow(SINGLE_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(preparePeginTransaction).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          expect.objectContaining({
            pegInAmounts: [100000n],
          }),
        );

        // Single vault should still use batch call with 1 request
        expect(registerPeginBatchAndWait).toHaveBeenCalledTimes(1);
        const callArgs = registerPeginBatchAndWait.mock.calls[0]?.[0];
        expect(callArgs?.requests).toHaveLength(1);
      });
    });
  });

  describe("Pubkey Consistency (Issue #3)", () => {
    it("rejects when PoP pubkey differs from preparePegin pubkey", async () => {
      const { signProofOfPossession } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      const { registerPeginBatchAndWait } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      // PoP returns a different pubkey than preparePeginTransaction
      vi.mocked(signProofOfPossession).mockResolvedValueOnce({
        btcPopSignature: "0xMockPopSignature" as Hex,
        depositorEthAddress: "0xEthAddress123" as `0x${string}`,
        depositorBtcPubkey: "ff".repeat(32), // different from MOCK_DEPOSITOR_PUBKEY
      });

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.error?.body).toBe(
          DEPOSIT_ERRORS.walletAccountChanged.body,
        );
      });

      // Registration must never be attempted with mismatched keys
      expect(registerPeginBatchAndWait).not.toHaveBeenCalled();
    });
  });

  describe("Peg-in signing progress", () => {
    it("uses the wallet's native batch signPsbts so the peg-in txs sign in one popup", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const nativeSignPsbt = vi.fn().mockResolvedValue("signedPsbt");
      const nativeSignPsbts = vi
        .fn()
        .mockResolvedValue(["signedPsbt0", "signedPsbt1"]);
      const batchWallet = {
        ...MOCK_BTC_WALLET,
        signPsbt: nativeSignPsbt,
        signPsbts: nativeSignPsbts,
      };
      // The SDK signs the peg-in PSBTs by calling the wallet wrapper's
      // signPsbts once; the wrapper delegates to the native batch call.
      vi.mocked(preparePeginTransaction).mockImplementation(async (wallet) => {
        await wallet.signPsbts(["psbt0", "psbt1"], [{}, {}]);
        return MOCK_BATCH_RESULT as any;
      });

      const { result } = renderHook(() =>
        useDepositFlow({
          ...MOCK_PARAMS,
          btcWalletProvider: batchWallet as any,
        }),
      );
      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.peginSigningProgress).toEqual({
          completed: 2,
          total: 2,
        });
      });
      // One native batch call signs every peg-in tx; the per-tx signer is unused.
      expect(nativeSignPsbts).toHaveBeenCalledTimes(1);
      expect(nativeSignPsbts).toHaveBeenCalledWith(
        ["psbt0", "psbt1"],
        [{}, {}],
      );
      expect(nativeSignPsbt).not.toHaveBeenCalled();
    });

    it("falls back to sequential signPsbt for wallets without native batch signing, ticking the counter per tx", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      // MOCK_BTC_WALLET has no signPsbts, so the SDK's signPsbtsWithFallback
      // signs each PSBT via the wrapper's signPsbt; the counter ticks per tx.
      vi.mocked(preparePeginTransaction).mockImplementation(async (wallet) => {
        await wallet.signPsbt("psbt0", {});
        await wallet.signPsbt("psbt1", {});
        return MOCK_BATCH_RESULT as any;
      });

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.peginSigningProgress).toEqual({
          completed: 2,
          total: 2,
        });
      });
      expect(MOCK_BTC_WALLET.signPsbt).toHaveBeenCalledTimes(2);
    });

    it("peg-in batch ticks update peginSigningProgress per signed PSBT before the batch resolves", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      let listener: ((p: { completed: number; total: number }) => void) | null =
        null;
      const unsubscribe = vi.fn();
      const settle: { resolve: (v: string[]) => void } = { resolve: () => {} };
      const nativeSignPsbts = vi.fn(
        () =>
          new Promise<string[]>((resolve) => {
            settle.resolve = resolve;
          }),
      );
      const batchWallet = {
        ...MOCK_BTC_WALLET,
        signPsbts: nativeSignPsbts,
        subscribeSigningProgress: vi.fn(
          (cb: (p: { completed: number; total: number }) => void) => {
            listener = cb;
            return unsubscribe;
          },
        ),
      };
      vi.mocked(preparePeginTransaction).mockImplementation(async (wallet) => {
        await wallet.signPsbts(["psbt0", "psbt1"], [{}, {}]);
        return MOCK_BATCH_RESULT as any;
      });

      const { result } = renderHook(() =>
        useDepositFlow({
          ...MOCK_PARAMS,
          btcWalletProvider: batchWallet as any,
        }),
      );
      let flow!: Promise<unknown>;
      act(() => {
        flow = result.current.executeDeposit();
      });
      await waitFor(() => expect(nativeSignPsbts).toHaveBeenCalledTimes(1));

      await act(async () => {
        listener?.({ completed: 1, total: 2 });
      });
      expect(result.current.peginSigningProgress).toEqual({
        completed: 1,
        total: 2,
      });

      await act(async () => {
        settle.resolve(["signedPsbt0", "signedPsbt1"]);
        await flow;
      });
      expect(result.current.peginSigningProgress).toEqual({
        completed: 2,
        total: 2,
      });
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });
  });

  describe("Device-sign cancellation", () => {
    // Only signPsbt/signPsbts/signMessage go through the Ledger provider's
    // abortable loop, so the cancel affordance must track exactly those
    // windows — never derive/approve ceremonies or non-wallet waits.

    /** Wallet whose signPsbt stays pending until the test settles it. */
    function pendingSignWallet(withCancel: boolean) {
      const settle: {
        resolve: (v: string) => void;
        reject: (e: unknown) => void;
      } = { resolve: () => {}, reject: () => {} };
      const signPsbt = vi.fn(
        () =>
          new Promise<string>((resolve, reject) => {
            settle.resolve = resolve;
            settle.reject = reject;
          }),
      );
      const cancelSigning = vi.fn();
      const wallet = {
        ...MOCK_BTC_WALLET,
        signPsbt,
        ...(withCancel ? { cancelSigning } : {}),
      };
      return { wallet, settle, cancelSigning };
    }

    it("exposes canCancelDeviceSign only while a pre-pegin signPsbt is in flight on a provider with cancelSigning", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { wallet, settle } = pendingSignWallet(true);
      vi.mocked(preparePeginTransaction).mockImplementation(async (w) => {
        await w.signPsbt("psbt0", {});
        return MOCK_BATCH_RESULT as any;
      });

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );
      expect(result.current.canCancelDeviceSign).toBe(false);

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );

      await act(async () => {
        settle.resolve("mockSignedPsbtHex");
        await flowPromise;
      });
      expect(result.current.canCancelDeviceSign).toBe(false);
    });

    it("keeps canCancelDeviceSign false for providers without cancelSigning", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { wallet, settle } = pendingSignWallet(false);
      vi.mocked(preparePeginTransaction).mockImplementation(async (w) => {
        await w.signPsbt("psbt0", {});
        return MOCK_BATCH_RESULT as any;
      });

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() => expect(wallet.signPsbt).toHaveBeenCalled());

      expect(result.current.canCancelDeviceSign).toBe(false);

      await act(async () => {
        settle.resolve("mockSignedPsbtHex");
        await flowPromise;
      });
    });

    it("cancels the provider that started the sign, not a wallet swapped in mid-prompt", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { wallet, settle, cancelSigning } = pendingSignWallet(true);
      vi.mocked(preparePeginTransaction).mockImplementation(async (w) => {
        await w.signPsbt("psbt0", {});
        return MOCK_BATCH_RESULT as any;
      });

      const { result, rerender } = renderHook(
        (props: { btcWalletProvider: unknown }) =>
          useDepositFlow({
            ...MOCK_PARAMS,
            btcWalletProvider: props.btcWalletProvider as any,
          }),
        { initialProps: { btcWalletProvider: wallet as unknown } },
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );

      // Swap the connected wallet while the device prompt is still open.
      const replacementCancelSigning = vi.fn();
      rerender({
        btcWalletProvider: {
          ...MOCK_BTC_WALLET,
          cancelSigning: replacementCancelSigning,
        },
      });

      // The affordance tracks the running ceremony, not the live prop.
      expect(result.current.canCancelDeviceSign).toBe(true);

      act(() => {
        result.current.cancelDeviceSign();
      });
      expect(cancelSigning).toHaveBeenCalledTimes(1);
      expect(replacementCancelSigning).not.toHaveBeenCalled();

      await act(async () => {
        settle.reject(signingCanceledError());
        await flowPromise;
      });
    });

    // Shared setup for the cancel-request tests below: start a flow with a
    // held-open signPsbt, request the device cancel, hand back a settle helper.
    async function startSignAndRequestCancel() {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { wallet, settle, cancelSigning } = pendingSignWallet(true);
      vi.mocked(preparePeginTransaction).mockImplementation(async (w) => {
        await w.signPsbt("psbt0", {});
        return MOCK_BATCH_RESULT as any;
      });

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );

      act(() => {
        result.current.cancelDeviceSign();
      });

      const settleAsCancelRejection = async () => {
        let resolved: unknown;
        await act(async () => {
          settle.reject(signingCanceledError());
          resolved = await flowPromise;
        });
        return resolved;
      };
      return { result, cancelSigning, settleAsCancelRejection };
    }

    it("cancelDeviceSign forwards to the provider's cancelSigning once", async () => {
      const { cancelSigning, settleAsCancelRejection } =
        await startSignAndRequestCancel();

      expect(cancelSigning).toHaveBeenCalledTimes(1);

      await settleAsCancelRejection();
    });

    it("surfaces a settled self-cancel as the signing-cancelled copy, not the wallet-rejection copy", async () => {
      const { result, settleAsCancelRejection } =
        await startSignAndRequestCancel();

      // The flow controller was NOT aborted: the rejection reaches the normal
      // error path (an aborted flow would have swallowed it silently). The
      // user clicked OUR cancel, so the "You rejected the request in your
      // wallet. Click Retry" copy would misattribute it — and this surface
      // renders no Retry button at all.
      const resolved = await settleAsCancelRejection();
      expect(resolved).toBeNull();
      expect(result.current.error).toEqual(DEPOSIT_ERRORS.signingCanceled);
    });

    it("surfaces a canceled device-app wait as the signing-cancelled copy, not the wrong-app copy", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { wallet, settle } = pendingSignWallet(true);
      vi.mocked(preparePeginTransaction).mockImplementation(async (w) => {
        await w.signPsbt("psbt0", {});
        return MOCK_BATCH_RESULT as any;
      });
      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );
      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );

      // The wait panel's Cancel: the provider ends the announced wait and the
      // held sign rejects with DEVICE_WRONG_APP.
      act(() => {
        result.current.markDeviceWaitCanceled();
      });
      await act(async () => {
        settle.reject(
          Object.assign(
            new Error("Canceled while waiting for Babylon Vault Testnet"),
            { code: "DEVICE_WRONG_APP" },
          ),
        );
        await flowPromise;
      });

      expect(result.current.error).toEqual(DEPOSIT_ERRORS.signingCanceled);
    });

    it("sets deviceCancelRequested on request and clears it when the cancelled sign settles", async () => {
      const { result, settleAsCancelRejection } =
        await startSignAndRequestCancel();

      expect(result.current.deviceCancelRequested).toBe(true);

      await settleAsCancelRejection();
      expect(result.current.deviceCancelRequested).toBe(false);
    });

    it("clears deviceCancelRequested when the sign settles successfully after a late cancel", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { wallet, settle } = pendingSignWallet(true);
      vi.mocked(preparePeginTransaction).mockImplementation(async (w) => {
        await w.signPsbt("psbt0", {});
        return MOCK_BATCH_RESULT as any;
      });

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );

      act(() => {
        result.current.cancelDeviceSign();
      });

      let resolved: unknown;
      await act(async () => {
        settle.resolve("mockSignedPsbtHex");
        resolved = await flowPromise;
      });

      expect(resolved).not.toBeNull();
      expect(result.current.error).toBeNull();
      expect(result.current.deviceCancelRequested).toBe(false);
    });

    it("covers the batch signPsbts window", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const settle: { resolve: (v: string[]) => void } = { resolve: () => {} };
      const signPsbts = vi.fn(
        () =>
          new Promise<string[]>((resolve) => {
            settle.resolve = resolve;
          }),
      );
      const wallet = {
        ...MOCK_BTC_WALLET,
        signPsbts,
        cancelSigning: vi.fn(),
      };
      vi.mocked(preparePeginTransaction).mockImplementation(async (w) => {
        await w.signPsbts!(["psbt0", "psbt1"], [{}, {}]);
        return MOCK_BATCH_RESULT as any;
      });

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );

      await act(async () => {
        settle.resolve(["signed0", "signed1"]);
        await flowPromise;
      });
      expect(result.current.canCancelDeviceSign).toBe(false);
    });

    it("covers the proof-of-possession window", async () => {
      const { signProofOfPossession } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      const settle: { resolve: (v: unknown) => void } = { resolve: () => {} };
      vi.mocked(signProofOfPossession).mockImplementation(
        () =>
          new Promise((resolve) => {
            settle.resolve = resolve as (v: unknown) => void;
          }) as any,
      );
      const wallet = { ...MOCK_BTC_WALLET, cancelSigning: vi.fn() };

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );

      await act(async () => {
        settle.resolve({
          btcPopSignature: "0xMockPopSignature",
          depositorEthAddress: "0xEthAddress123",
          depositorBtcPubkey: MOCK_DEPOSITOR_PUBKEY,
        });
        await flowPromise;
      });
      expect(result.current.canCancelDeviceSign).toBe(false);
    });

    it("covers the Pre-PegIn broadcast signature window", async () => {
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { wallet, settle } = pendingSignWallet(true);
      vi.mocked(broadcastPrePeginTransaction).mockImplementation(
        async ({ btcWalletProvider }) => {
          await btcWalletProvider.signPsbt("fundedPrePegin");
          return "mockBroadcastTxId";
        },
      );

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );

      await act(async () => {
        settle.resolve("signedFundedPrePegin");
        await flowPromise;
      });
      expect(result.current.canCancelDeviceSign).toBe(false);
    });

    it("withholds the Pre-PegIn broadcast when a late cancel settles after its signature completes", async () => {
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { updatePendingPeginStatus } = vi.mocked(
        await import("@/storage/peginStorage"),
      );
      const { wallet, settle } = pendingSignWallet(true);
      vi.mocked(broadcastPrePeginTransaction).mockImplementation(
        async ({ btcWalletProvider }) => {
          // Mirrors the real service: the sign must succeed before pushTx.
          await btcWalletProvider.signPsbt("fundedPrePegin");
          return "mockBroadcastTxId";
        },
      );

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );

      act(() => {
        result.current.cancelDeviceSign();
      });

      let resolved: unknown;
      await act(async () => {
        settle.resolve("signedFundedPrePegin"); // sign completes AFTER the cancel
        resolved = await flowPromise;
      });

      // The broadcast and payout sites honor a late cancel; Pre-PegIn prepare
      // and PoP signing proceed. Here the next step is the irreversible
      // pushTx, so the signed tx is withheld: cancelled copy, records stay
      // PENDING so the resume flow's Broadcast button recovers the deposit.
      expect(resolved).toBeNull();
      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.signingCanceledAfterRegistration,
      );
      expect(updatePendingPeginStatus).not.toHaveBeenCalled();
    });

    it("shows the after-registration cancel copy when a broadcast-window cancel settles", async () => {
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { wallet, settle } = pendingSignWallet(true);
      vi.mocked(broadcastPrePeginTransaction).mockImplementation(
        async ({ btcWalletProvider }) => {
          await btcWalletProvider.signPsbt("fundedPrePegin");
          return "mockBroadcastTxId";
        },
      );

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );
      act(() => {
        result.current.cancelDeviceSign();
      });

      await act(async () => {
        settle.reject(signingCanceledError());
        await flowPromise;
      });

      // The vaults are already registered on Ethereum with PENDING resume
      // rows — "the deposit did not continue" would hide the resume path.
      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.signingCanceledAfterRegistration,
      );
    });

    it("covers the post-broadcast depositor-graph window", async () => {
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      // Only the FIRST graph sign is held open — the flow runs one payout
      // round per vault, and a still-pending second round would hang the test.
      const settle: { resolve: (v: string) => void } = { resolve: () => {} };
      const signPsbt = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<string>((resolve) => {
              settle.resolve = resolve;
            }),
        )
        .mockResolvedValue("mockSignedPsbtHex");
      const wallet = { ...MOCK_BTC_WALLET, signPsbt, cancelSigning: vi.fn() };
      vi.mocked(signAndSubmitPayouts).mockImplementation(
        async ({ btcWallet }) => {
          await btcWallet.signPsbt("graphPsbt");
        },
      );

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );

      await act(async () => {
        settle.resolve("signedGraphPsbt");
        await flowPromise;
      });
      expect(result.current.canCancelDeviceSign).toBe(false);
    });

    // Shared setup for the multi-vault payout-cancel tests below: hold vault
    // 0's graph sign open, request the device cancel, hand back a settle helper.
    async function startPayoutSignAndRequestCancel() {
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      const settle: { reject: (e: unknown) => void } = { reject: () => {} };
      const signPsbt = vi
        .fn()
        // Vault 0's graph sign is held open for the cancel; a (buggy) second
        // vault ceremony would resolve immediately and expose itself in the
        // loop-stop test.
        .mockImplementationOnce(
          () =>
            new Promise<string>((_resolve, reject) => {
              settle.reject = reject;
            }),
        )
        .mockResolvedValue("mockSignedPsbtHex");
      const wallet = { ...MOCK_BTC_WALLET, signPsbt, cancelSigning: vi.fn() };
      vi.mocked(signAndSubmitPayouts).mockImplementation(
        async ({ btcWallet }) => {
          await btcWallet.signPsbt("graphPsbt");
        },
      );

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );

      act(() => {
        result.current.cancelDeviceSign();
      });

      const settleAsCancelRejection = async () => {
        let resolved: unknown;
        await act(async () => {
          settle.reject(signingCanceledError());
          resolved = await flowPromise;
        });
        return resolved;
      };
      return { result, signAndSubmitPayouts, settleAsCancelRejection };
    }

    it("stops the payout loop when a requested cancel settles — the next vault gets no ceremony", async () => {
      const { signAndSubmitPayouts, settleAsCancelRejection } =
        await startPayoutSignAndRequestCancel();

      await settleAsCancelRejection();

      // The cancel stops the loop: vault 1's ceremony must never start —
      // before the fix it re-ran the full device ceremony seconds after
      // the user asked to stop.
      expect(signAndSubmitPayouts).toHaveBeenCalledTimes(1);
    });

    it("resolves the flow with a deposit result when a mid-loop payout cancel settles", async () => {
      const { settleAsCancelRejection } =
        await startPayoutSignAndRequestCancel();

      const resolved = await settleAsCancelRejection();
      expect(resolved).not.toBeNull();
    });

    it("sets no flow error when a mid-loop payout cancel settles", async () => {
      const { result, settleAsCancelRejection } =
        await startPayoutSignAndRequestCancel();

      await settleAsCancelRejection();
      expect(result.current.error).toBeNull();
    });

    it("records the payout-sign cancel marker for the cancelled vault only", async () => {
      const { settleAsCancelRejection } =
        await startPayoutSignAndRequestCancel();

      await settleAsCancelRejection();

      // ResumeSignContent reads this to withhold its auto-run — without it
      // the continuation view re-prompts the device moments after the cancel.
      expect(hasPayoutSignCancelRecord("0xVault0Id")).toBe(true);
      // Vault 1 was left unattempted, not cancelled.
      expect(hasPayoutSignCancelRecord("0xVault1Id")).toBe(false);
    });

    it("resets the cancelled vault's per-vault step to the payout wait when the cancel settles", async () => {
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      const settle: { reject: (e: unknown) => void } = { reject: () => {} };
      const signPsbt = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<string>((_resolve, reject) => {
              settle.reject = reject;
            }),
        )
        .mockResolvedValue("mockSignedPsbtHex");
      const wallet = { ...MOCK_BTC_WALLET, signPsbt, cancelSigning: vi.fn() };
      vi.mocked(signAndSubmitPayouts).mockImplementation(
        async ({ btcWallet, onProgress }) => {
          // Advance the vault's step off the wait, as the real flow does
          // once graph signing starts.
          onProgress?.({ phase: "graph", completed: 0, total: 1 });
          await btcWallet.signPsbt("graphPsbt");
        },
      );

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );
      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );
      act(() => {
        result.current.cancelDeviceSign();
      });

      await act(async () => {
        settle.reject(signingCanceledError());
        await flowPromise;
      });

      // The cancelled vault must not be left rendering a mid-signing step
      // next to the cancelled warning (post-loop invariant: unsigned vaults
      // rest at AWAIT_PAYOUT_TRANSACTIONS).
      expect(result.current.perVaultSteps).toEqual([
        DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS,
        DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS,
      ]);
    });

    it("warns only for the cancelled vault — the unattempted vault gets no warning", async () => {
      const { result, settleAsCancelRejection } =
        await startPayoutSignAndRequestCancel();

      await settleAsCancelRejection();

      // Cancelled outcome, not a plain success: vault 0 carries the
      // cancelled warning; vault 1 is unattempted, not failed (no warning).
      expect(result.current.lastWarnings).toEqual([
        {
          vaultId: "0xVault0Id",
          stage: "payout",
          terminal: false,
          message: COPY.deposit.warnings.payoutSigningCanceled(1),
        },
      ]);
    });

    it("withholds the depositor-graph sign and the presignature submit when a late cancel settles after the claimer batch signs", async () => {
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      const settle: { resolve: (v: string[]) => void } = {
        resolve: () => {},
      };
      const signPsbts = vi
        .fn()
        // The claimer batch is held open for the cancel; a graph batch would
        // resolve immediately and expose itself.
        .mockImplementationOnce(
          () =>
            new Promise<string[]>((resolve) => {
              settle.resolve = resolve;
            }),
        )
        .mockResolvedValue(["signedGraph0", "signedGraph1"]);
      const signPsbt = vi.fn().mockResolvedValue("signedGraph");
      const submitPresignatures = vi.fn();
      const wallet: BitcoinWallet & CancellableSigningProvider = {
        ...MOCK_BTC_WALLET,
        signPsbt,
        signPsbts,
        signMessage: vi.fn(),
        deriveContextHash: vi.fn(),
        cancelSigning: vi.fn(),
      };
      vi.mocked(signAndSubmitPayouts).mockImplementation(
        async ({ btcWallet, onProgress }) => {
          // Mirrors the presign flow: claimer batch, then the depositor graph, then the submit to the vault provider.
          await btcWallet.signPsbts!(["claimer0", "claimer1"]);
          onProgress?.({ phase: "claimers", completed: 2, total: 2 });
          await btcWallet.signPsbts!(["graph0", "graph1"]);
          submitPresignatures();
        },
      );

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet }),
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );
      act(() => {
        result.current.cancelDeviceSign();
      });

      await act(async () => {
        settle.resolve(["signedClaimer0", "signedClaimer1"]); // sign completes AFTER the cancel
        await flowPromise;
      });

      expect(signPsbts).toHaveBeenCalledTimes(1);
      expect(signPsbt).not.toHaveBeenCalled();
      expect(submitPresignatures).not.toHaveBeenCalled();
      expect(hasPayoutSignCancelRecord("0xVault0Id")).toBe(true);
    });

    it("withholds the next payout sign and the presignature submit when a late cancel settles after a single signPsbt", async () => {
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      const settle: { resolve: (v: string) => void } = {
        resolve: () => {},
      };
      const signPsbt = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<string>((resolve) => {
              settle.resolve = resolve;
            }),
        )
        .mockResolvedValue("signedGraph");
      const submitPresignatures = vi.fn();
      const wallet: BitcoinWallet & CancellableSigningProvider = {
        ...MOCK_BTC_WALLET,
        signPsbt,
        signPsbts: vi.fn(),
        signMessage: vi.fn(),
        deriveContextHash: vi.fn(),
        cancelSigning: vi.fn(),
      };
      vi.mocked(signAndSubmitPayouts).mockImplementation(
        async ({ btcWallet }) => {
          // The lone-PSBT path routes through signPsbt, then the depositor graph, then the submit.
          await btcWallet.signPsbt("claimer0");
          await btcWallet.signPsbt("graph0");
          submitPresignatures();
        },
      );

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet }),
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );
      act(() => {
        result.current.cancelDeviceSign();
      });

      await act(async () => {
        settle.resolve("signedClaimer0"); // sign completes AFTER the cancel
        await flowPromise;
      });

      expect(signPsbt).toHaveBeenCalledTimes(1);
      expect(submitPresignatures).not.toHaveBeenCalled();
      expect(hasPayoutSignCancelRecord("0xVault0Id")).toBe(true);
    });

    // Same shape for a single-vault deposit: the whole batch is trimmed to
    // one vault, its graph sign held open, and the device cancel requested.
    async function startSingleVaultPayoutSignAndRequestCancel() {
      const {
        signAndSubmitPayouts,
        registerPeginBatchAndWait,
        waitForWotsReadiness,
        waitForPayoutReadiness,
      } = vi.mocked(await import("../depositFlowSteps"));
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      vi.mocked(preparePeginTransaction).mockResolvedValueOnce({
        ...MOCK_BATCH_RESULT,
        perVault: [MOCK_BATCH_RESULT.perVault[0]],
      } as any);
      vi.mocked(registerPeginBatchAndWait).mockResolvedValueOnce({
        ethTxHash: "0xSingleBatchEthTx" as Hex,
        vaults: [
          {
            vaultId: "0xSingleVaultId" as Hex,
            peginTxHash: "0xVault0BtcTxHash" as Hex,
          },
        ],
      });
      vi.mocked(waitForWotsReadiness).mockResolvedValueOnce({
        readyVaultIds: new Set(["0xSingleVaultId"] as Hex[]),
        terminalVaultIds: new Set<Hex>(),
      });
      vi.mocked(waitForPayoutReadiness).mockResolvedValueOnce({
        readyVaultIds: new Set(["0xSingleVaultId"] as Hex[]),
        terminalVaultIds: new Set<Hex>(),
      });

      const settle: { reject: (e: unknown) => void } = { reject: () => {} };
      const signPsbt = vi.fn(
        () =>
          new Promise<string>((_resolve, reject) => {
            settle.reject = reject;
          }),
      );
      const wallet = { ...MOCK_BTC_WALLET, signPsbt, cancelSigning: vi.fn() };
      vi.mocked(signAndSubmitPayouts).mockImplementation(
        async ({ btcWallet }) => {
          await btcWallet.signPsbt("graphPsbt");
        },
      );

      const { result } = renderHook(() =>
        useDepositFlow({
          ...MOCK_PARAMS,
          vaultAmounts: [100000n],
          depositAmountSats: 100000n,
          btcWalletProvider: wallet as any,
        }),
      );

      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );

      act(() => {
        result.current.cancelDeviceSign();
      });

      const settleAsCancelRejection = async () => {
        let resolved: unknown;
        await act(async () => {
          settle.reject(signingCanceledError());
          resolved = await flowPromise;
        });
        return resolved;
      };
      return { result, settleAsCancelRejection };
    }

    it("resolves the flow with a deposit result when a single-vault payout cancel settles", async () => {
      const { settleAsCancelRejection } =
        await startSingleVaultPayoutSignAndRequestCancel();

      const resolved = await settleAsCancelRejection();
      expect(resolved).not.toBeNull();
    });

    it("sets no flow error when a single-vault payout cancel settles", async () => {
      const { result, settleAsCancelRejection } =
        await startSingleVaultPayoutSignAndRequestCancel();

      await settleAsCancelRejection();
      expect(result.current.error).toBeNull();
    });

    it("surfaces a single-vault payout cancel as the cancelled warning, not a signing failure", async () => {
      const { result, settleAsCancelRejection } =
        await startSingleVaultPayoutSignAndRequestCancel();

      await settleAsCancelRejection();

      // Cancelled, not "Payout signing failed - <wallet error>".
      expect(result.current.lastWarnings).toEqual([
        {
          vaultId: "0xSingleVaultId",
          stage: "payout",
          terminal: false,
          message: COPY.deposit.warnings.payoutSigningCanceled(1),
        },
      ]);
    });
  });

  describe("Post-registration resume", () => {
    // Once the ETH batch registration is mined the vaults exist on-chain, so a
    // device failure or self-cancel at the Pre-PegIn sign is resumable in the
    // modal; `resumableVaultIds` carries the registered ids to that handoff.

    /** What the Ledger provider rejects with when the device auto-locked. */
    function deviceLockedError() {
      return Object.assign(
        new Error("The Ledger device is locked — unlock it and retry (0x5515)"),
        { code: "DEVICE_LOCKED" },
      );
    }

    it("exposes resumableVaultIds when a device-locked Pre-PegIn sign follows Ethereum registration", async () => {
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      // Mirrors the real service: the sign failure surfaces as the wrapper's cause.
      vi.mocked(broadcastPrePeginTransaction).mockRejectedValueOnce(
        new Error("Failed to sign Pre-Pegin transaction: locked", {
          cause: deviceLockedError(),
        }),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(result.current.error).toEqual(DEPOSIT_ERRORS.deviceLocked);
      expect(result.current.resumableVaultIds).toEqual([
        "0xVault0Id",
        "0xVault1Id",
      ]);
    });

    it("exposes resumableVaultIds when the user cancels after registration", async () => {
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      let rejectSign: (e: unknown) => void = () => {};
      const wallet = {
        ...MOCK_BTC_WALLET,
        signPsbt: vi.fn(
          () =>
            new Promise<string>((_, reject) => {
              rejectSign = reject;
            }),
        ),
        cancelSigning: vi.fn(),
      };
      vi.mocked(broadcastPrePeginTransaction).mockImplementation(
        async ({ btcWalletProvider }) => {
          await btcWalletProvider.signPsbt("fundedPrePegin");
          return "mockBroadcastTxId";
        },
      );

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );
      let flowPromise!: Promise<unknown>;
      act(() => {
        flowPromise = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );
      act(() => {
        result.current.cancelDeviceSign();
      });
      await act(async () => {
        rejectSign(
          Object.assign(new Error("Signing canceled after 0 of 1 PSBT(s)"), {
            code: "CONNECTION_REJECTED",
          }),
        );
        await flowPromise;
      });

      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.signingCanceledAfterRegistration,
      );
      expect(result.current.resumableVaultIds).toEqual([
        "0xVault0Id",
        "0xVault1Id",
      ]);
    });

    it("exposes resumableVaultIds when the Pre-PegIn sign is rejected on the device after registration", async () => {
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      // A Reject on the device (no in-app Cancel) surfaces as the wallet's
      // CONNECTION_REJECTED under the sign-stage wrapper.
      vi.mocked(broadcastPrePeginTransaction).mockRejectedValueOnce(
        new Error("Failed to sign Pre-Pegin transaction: refused", {
          cause: Object.assign(new Error("User rejected"), {
            code: "CONNECTION_REJECTED",
          }),
        }),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(result.current.error).toEqual(DEPOSIT_ERRORS.signingRejected);
      expect(result.current.resumableVaultIds).toEqual([
        "0xVault0Id",
        "0xVault1Id",
      ]);
    });

    it("leaves resumableVaultIds null for a device-locked error before registration", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      // The Pre-PegIn build signs nothing on-chain yet: nothing to resume.
      vi.mocked(preparePeginTransaction).mockRejectedValueOnce(
        deviceLockedError(),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(result.current.error).toEqual(DEPOSIT_ERRORS.deviceLocked);
      expect(result.current.resumableVaultIds).toBeNull();
    });

    it("leaves resumableVaultIds null for a non-device broadcast failure after registration", async () => {
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      vi.mocked(broadcastPrePeginTransaction).mockRejectedValueOnce(
        new Error(
          "Failed to broadcast Pre-Pegin transaction: Bitcoin RPC unreachable",
        ),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(result.current.error).toEqual(DEPOSIT_ERRORS.broadcastFailed);
      expect(result.current.resumableVaultIds).toBeNull();
    });

    it("exposes resumableVaultIds when the wallet locks during the finality wait", async () => {
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { verifyBtcWalletLiveness } = vi.mocked(
        await import("@/utils/btc"),
      );
      // Pre-registration probe passes; the post-gate probe finds the wallet
      // locked. The records are already persisted, so the modal offers Retry.
      verifyBtcWalletLiveness
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new BtcWalletLivenessError(COPY.wallet.liveness.unresponsive),
        );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(result.current.error).toEqual({
        title: COPY.wallet.liveness.errorTitle,
        body: COPY.wallet.liveness.unresponsive,
      });
      expect(result.current.resumableVaultIds).toEqual([
        "0xVault0Id",
        "0xVault1Id",
      ]);
      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
    });

    it("exposes resumableVaultIds when the ack window cannot be measured after registration", async () => {
      const { assertPrePeginBroadcastAckWindowOpen } = vi.mocked(
        await import("@/services/vault/prePeginBroadcastAckWindow"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      // The gate failed closed on a chain read, before any wallet prompt. The
      // records are already persisted, so the modal offers Retry.
      assertPrePeginBroadcastAckWindowOpen.mockRejectedValueOnce(
        new Error(DEPOSIT_ERRORS.broadcastAckWindowUnavailable.body, {
          cause: new Error("RPC head block 4242060 (timestamp 1) is stale"),
        }),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.broadcastAckWindowUnavailable,
      );
      expect(result.current.resumableVaultIds).toEqual([
        "0xVault0Id",
        "0xVault1Id",
      ]);
      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
    });

    it("exposes resumableVaultIds when the post-gate UTXO re-check cannot reach the mempool", async () => {
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { assertUtxosAvailable } = vi.mocked(
        await import("@/services/vault/vaultUtxoValidationService"),
      );
      // Pre-registration check passes; the post-gate one hits a mempool 5xx.
      // Nothing was signed, so the registered vaults can resume.
      assertUtxosAvailable
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new Error("Failed to get UTXOs for address tb1qdepositor: HTTP 502"),
        );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(result.current.error).toEqual(DEPOSIT_ERRORS.utxosUnavailable);
      expect(result.current.resumableVaultIds).toEqual([
        "0xVault0Id",
        "0xVault1Id",
      ]);
      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
    });

    it("reports a terminal callout, not resumable, when an input was spent during the finality wait", async () => {
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { assertUtxosAvailable } = vi.mocked(
        await import("@/services/vault/vaultUtxoValidationService"),
      );
      // The registration will expire on its own; a retry could never sign.
      assertUtxosAvailable
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new UtxoNotAvailableError([{ txid: "ab".repeat(32), vout: 0 }]),
        );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(result.current.error).toEqual(
        DEPOSIT_ERRORS.inputSpentAfterRegistration,
      );
      expect(result.current.resumableVaultIds).toBeNull();
      expect(broadcastPrePeginTransaction).not.toHaveBeenCalled();
    });

    it("exposes resumableVaultIds when a software wallet fails to sign after registration", async () => {
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      // The service's sign-stage label: a non-rejection, untyped failure.
      vi.mocked(broadcastPrePeginTransaction).mockRejectedValueOnce(
        new Error("Failed to sign Pre-Pegin transaction: wallet is locked"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(result.current.error).toEqual(DEPOSIT_ERRORS.signingFailed);
      expect(result.current.resumableVaultIds).toEqual([
        "0xVault0Id",
        "0xVault1Id",
      ]);
    });

    it("resets resumableVaultIds when a new run starts", async () => {
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      vi.mocked(broadcastPrePeginTransaction).mockRejectedValueOnce(
        new Error("Failed to sign Pre-Pegin transaction: locked", {
          cause: deviceLockedError(),
        }),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);
      expect(result.current.resumableVaultIds).toEqual([
        "0xVault0Id",
        "0xVault1Id",
      ]);

      // The second run fails before registration, so the only way the ids
      // clear is the reset at the start of the run.
      vi.mocked(preparePeginTransaction).mockRejectedValueOnce(
        new Error("WASM error: invalid params"),
      );
      await executeDepositFlow(result);

      expect(result.current.error).toBeTruthy();
      expect(result.current.resumableVaultIds).toBeNull();
    });
  });

  describe("per-ceremony payout progress", () => {
    // Ledger-shaped provider: signPsbts is held open and the test emits
    // ticks through the captured subscribeSigningProgress listener.
    function progressWallet() {
      let listener: ((p: { completed: number; total: number }) => void) | null =
        null;
      const unsubscribe = vi.fn();
      const settle: {
        resolve: (v: string[]) => void;
        reject: (e: unknown) => void;
      } = {
        resolve: () => {},
        reject: () => {},
      };
      const signPsbts = vi.fn(
        () =>
          new Promise<string[]>((resolve, reject) => {
            settle.resolve = resolve;
            settle.reject = reject;
          }),
      );
      const wallet = {
        ...MOCK_BTC_WALLET,
        signPsbts,
        subscribeSigningProgress: vi.fn(
          (cb: (p: { completed: number; total: number }) => void) => {
            listener = cb;
            return unsubscribe;
          },
        ),
      };
      return {
        wallet,
        settle,
        unsubscribe,
        tick: (c: number, t: number) => listener?.({ completed: c, total: t }),
      };
    }

    // Vault 0 announces the round, then hands the batch over. Vault 1 parks
    // the flow so vault 0's final progress is readable before the post-loop
    // reset nulls it; release the park to let the flow finish.
    async function armPayoutRounds(
      announced: { completed: number; total: number },
      psbts: string[],
    ) {
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      let release: () => void = () => {};
      const parked = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.mocked(signAndSubmitPayouts).mockImplementation(
        async ({ vaultId, btcWallet, onProgress }) => {
          if (vaultId === "0xVault1Id") {
            await parked;
            return;
          }
          onProgress?.({ phase: "claimers", ...announced });
          await btcWallet.signPsbts(psbts);
        },
      );
      return { release };
    }

    it("claimer ticks update payoutSigningProgress without changing the current step", async () => {
      const { wallet, settle, tick } = progressWallet();
      const park = await armPayoutRounds({ completed: 0, total: 5 }, [
        "payout-0",
        "payout-1",
        "payout-2",
        "payout-3",
        "payout-4",
      ]);

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );
      let flow!: Promise<unknown>;
      act(() => {
        flow = result.current.executeDeposit();
      });
      await waitFor(() => expect(wallet.signPsbts).toHaveBeenCalledTimes(1));
      expect(result.current.currentStep).toBe(DepositFlowStep.SIGN_PAYOUTS);

      await act(async () => {
        tick(2, 5);
      });

      expect(result.current.payoutSigningProgress).toEqual({
        phase: "claimers",
        completed: 2,
        total: 5,
      });
      expect(result.current.currentStep).toBe(DepositFlowStep.SIGN_PAYOUTS);

      await act(async () => {
        settle.resolve(["a", "b", "c", "d", "e"]);
        park.release();
        await flow;
      });
    });

    it("depositor-graph ticks update payoutSigningProgress on the SIGN_DEPOSITOR_GRAPH step", async () => {
      const { wallet, settle, tick } = progressWallet();
      // The SDK already reported the claimers round complete → the ref flipped.
      const park = await armPayoutRounds({ completed: 3, total: 3 }, [
        "payout",
        "nopayout-1",
        "nopayout-2",
      ]);

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );
      let flow!: Promise<unknown>;
      act(() => {
        flow = result.current.executeDeposit();
      });
      await waitFor(() => expect(wallet.signPsbts).toHaveBeenCalledTimes(1));
      expect(result.current.payoutSigningProgress).toEqual({
        phase: "graph",
        completed: 0,
        total: 3,
      });
      expect(result.current.currentStep).toBe(
        DepositFlowStep.SIGN_DEPOSITOR_GRAPH,
      );
      expect(result.current.perVaultSteps).toEqual([
        DepositFlowStep.SIGN_DEPOSITOR_GRAPH,
        DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS,
      ]);

      await act(async () => {
        tick(1, 3);
      });
      expect(result.current.payoutSigningProgress).toEqual({
        phase: "graph",
        completed: 1,
        total: 3,
      });

      await act(async () => {
        settle.resolve(["a", "b", "c"]);
      });
      expect(result.current.payoutSigningProgress).toEqual({
        phase: "graph",
        completed: 3,
        total: 3,
      });

      await act(async () => {
        park.release();
        await flow;
      });
    });

    it("a failed depositor-graph batch keeps the last tick and does not report the batch complete", async () => {
      const { wallet, settle, tick } = progressWallet();
      const park = await armPayoutRounds({ completed: 3, total: 3 }, [
        "payout",
        "nopayout-1",
        "nopayout-2",
      ]);

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );
      let flow!: Promise<unknown>;
      act(() => {
        flow = result.current.executeDeposit();
      });
      await waitFor(() => expect(wallet.signPsbts).toHaveBeenCalledTimes(1));

      await act(async () => {
        tick(1, 3);
      });
      await act(async () => {
        settle.reject(new Error("device gone"));
      });

      expect(result.current.payoutSigningProgress).toEqual({
        phase: "graph",
        completed: 1,
        total: 3,
      });

      await act(async () => {
        park.release();
        await flow;
      });
    });

    it("a failed lone depositor-graph signPsbt keeps 0/1 instead of reporting it complete", async () => {
      // signPsbt-only wallet: an empty challenger set makes the graph one
      // PSBT, which the SDK routes to signPsbt rather than the batch wrapper.
      let rejectGraphSign: (e: unknown) => void = () => {};
      const signPsbt = vi.fn((hex: string) =>
        hex === "graphPsbt"
          ? new Promise<string>((_, reject) => {
              rejectGraphSign = reject;
            })
          : Promise.resolve("mockSignedPsbtHex"),
      );
      const wallet = { ...MOCK_BTC_WALLET, signPsbt };
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      // Vault 1 parks the flow so vault 0's progress is readable before the
      // post-loop reset nulls it.
      let release: () => void = () => {};
      const parked = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.mocked(signAndSubmitPayouts).mockImplementation(
        async ({ vaultId, btcWallet, onProgress }) => {
          if (vaultId === "0xVault1Id") {
            await parked;
            return;
          }
          onProgress?.({ phase: "claimers", completed: 3, total: 3 });
          await btcWallet.signPsbt("graphPsbt");
        },
      );

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );
      let flow!: Promise<unknown>;
      act(() => {
        flow = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(signPsbt).toHaveBeenCalledWith("graphPsbt", undefined),
      );
      expect(result.current.perVaultSteps).toEqual([
        DepositFlowStep.SIGN_DEPOSITOR_GRAPH,
        DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS,
      ]);
      await act(async () => {
        rejectGraphSign(new Error("device gone"));
      });

      expect(result.current.payoutSigningProgress).toEqual({
        phase: "graph",
        completed: 0,
        total: 1,
      });

      await act(async () => {
        release();
        await flow;
      });
    });

    it("unsubscribes from signing progress after the payout batch resolves", async () => {
      const { wallet, settle, unsubscribe } = progressWallet();
      const park = await armPayoutRounds({ completed: 3, total: 3 }, [
        "payout",
        "nopayout-1",
        "nopayout-2",
      ]);

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );
      let flow!: Promise<unknown>;
      act(() => {
        flow = result.current.executeDeposit();
      });
      await waitFor(() => expect(wallet.signPsbts).toHaveBeenCalledTimes(1));
      await act(async () => {
        settle.resolve(["a", "b", "c"]);
        park.release();
        await flow;
      });

      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    it("unsubscribes from signing progress when the payout batch rejects", async () => {
      const { wallet, settle, unsubscribe } = progressWallet();
      const park = await armPayoutRounds({ completed: 3, total: 3 }, [
        "payout",
        "nopayout-1",
        "nopayout-2",
      ]);

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );
      let flow!: Promise<unknown>;
      act(() => {
        flow = result.current.executeDeposit();
      });
      await waitFor(() => expect(wallet.signPsbts).toHaveBeenCalledTimes(1));
      await act(async () => {
        settle.reject(new Error("device gone"));
        park.release();
        await flow;
      });

      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    it("unsubscribes from signing progress when a requested cancel settles", async () => {
      const { wallet, settle, unsubscribe } = progressWallet();
      const cancelWallet = { ...wallet, cancelSigning: vi.fn() };
      // The settled cancel stops the loop, so vault 1's park is never reached.
      await armPayoutRounds({ completed: 3, total: 3 }, [
        "payout",
        "nopayout-1",
        "nopayout-2",
      ]);

      const { result } = renderHook(() =>
        useDepositFlow({
          ...MOCK_PARAMS,
          btcWalletProvider: cancelWallet as any,
        }),
      );
      let flow!: Promise<unknown>;
      act(() => {
        flow = result.current.executeDeposit();
      });
      await waitFor(() =>
        expect(result.current.canCancelDeviceSign).toBe(true),
      );
      act(() => {
        result.current.cancelDeviceSign();
      });
      await act(async () => {
        settle.reject(signingCanceledError());
        await flow;
      });

      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    it("wallets without the affordance keep the 0-to-N jump on every batch wrapper", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const signPsbts = vi.fn().mockResolvedValue(["a", "b", "c"]);
      const wallet = { ...MOCK_BTC_WALLET, signPsbts };
      vi.mocked(preparePeginTransaction).mockImplementation(async (w) => {
        await w.signPsbts(["psbt0", "psbt1"], [{}, {}]);
        return MOCK_BATCH_RESULT as any;
      });
      const park = await armPayoutRounds({ completed: 3, total: 3 }, [
        "payout",
        "nopayout-1",
        "nopayout-2",
      ]);

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, btcWalletProvider: wallet as any }),
      );
      let flow!: Promise<unknown>;
      act(() => {
        flow = result.current.executeDeposit();
      });

      await waitFor(() =>
        expect(result.current.payoutSigningProgress).toEqual({
          phase: "graph",
          completed: 3,
          total: 3,
        }),
      );
      expect(result.current.peginSigningProgress).toEqual({
        completed: 2,
        total: 2,
      });

      await act(async () => {
        park.release();
        await flow;
      });
      expect(result.current.error).toBeNull();
    });
  });

  describe("Soft warnings", () => {
    it("populates lastWarnings when addPendingPegin throws on persist failure", async () => {
      const { addPendingPegin } = vi.mocked(
        await import("@/storage/peginStorage"),
      );
      // Simulate a localStorage write failure (quota / private browsing)
      // for every per-vault persist attempt. The flow must continue (the
      // vault is registered on-chain) and surface a soft warning.
      vi.mocked(addPendingPegin)
        .mockImplementationOnce(() => {
          throw new Error("Unable to save the deposit record locally.");
        })
        .mockImplementationOnce(() => {
          throw new Error("Unable to save the deposit record locally.");
        });

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      const depositResult = await executeDepositFlow(result);

      expect(depositResult).not.toBeNull();
      expect(result.current.error).toBeFalsy();
      expect(
        result.current.lastWarnings.some((w) =>
          w.message.includes("couldn't save a local copy"),
        ),
      ).toBe(true);
    });

    it("passes the full wallet UTXOs to preparePeginTransaction (no pre-filtering)", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      expect(preparePeginTransaction).toHaveBeenCalledTimes(1);
      const peginCall = vi.mocked(preparePeginTransaction).mock.calls[0];
      const params = peginCall[2] as { availableUTXOs: unknown[] };
      // Test harness sets spendableUTXOs to both mocks; no pre-filtering.
      expect(params.availableUTXOs).toEqual([MOCK_UTXO_1, MOCK_UTXO_2]);
    });

    it("preserves a buffered warning when a later step throws", async () => {
      // Regression: `depositRecordNotSaved` is pushed during the flow (per
      // vault) but the success snapshot of `lastWarnings` happens only on
      // the return path. If broadcast throws AFTER the addPendingPegin
      // warning is pushed, the catch must also snapshot the warning so
      // the user sees both the error AND the localStorage issue.
      const { addPendingPegin } = vi.mocked(
        await import("@/storage/peginStorage"),
      );
      const { broadcastPrePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultPeginBroadcastService"),
      );

      vi.mocked(addPendingPegin)
        .mockImplementationOnce(() => {
          throw new Error("Unable to save the deposit record locally.");
        })
        .mockImplementationOnce(() => {
          throw new Error("Unable to save the deposit record locally.");
        });
      // The service labels its own stages; emulate its real broadcast-stage
      // contract (the flow no longer re-wraps).
      vi.mocked(broadcastPrePeginTransaction).mockRejectedValueOnce(
        new Error(
          "Failed to broadcast Pre-Pegin transaction: Bitcoin RPC unreachable",
        ),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      await waitFor(() => {
        // Broadcast failures map to the friendly broadcast callout.
        expect(result.current.error?.body).toBe(
          DEPOSIT_ERRORS.broadcastFailed.body,
        );
      });
      // The depositRecordNotSaved warning collected BEFORE the broadcast
      // error must still be visible.
      expect(
        result.current.lastWarnings.some((w) =>
          w.message.includes("couldn't save a local copy"),
        ),
      ).toBe(true);
    });

    it("surfaces preparePeginTransaction's error when funds are insufficient", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      vi.mocked(preparePeginTransaction).mockRejectedValueOnce(
        new Error("Insufficient funds: need 1000000 sats, have 1000 sats"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));
      await executeDepositFlow(result);

      await waitFor(() => {
        // A BTC sat shortfall isn't a known bucket, so the raw message is
        // preserved in the callout body.
        expect(result.current.error?.body).toContain("Insufficient funds");
        expect(result.current.processing).toBe(false);
      });
    });

    it("refuses to submit and never prepares the pegin when the commission is unavailable", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );

      const { result } = renderHook(() =>
        useDepositFlow({ ...MOCK_PARAMS, quotedCommissionBps: undefined }),
      );
      await executeDepositFlow(result);

      await waitFor(() => {
        expect(result.current.error?.title).toBe("Commission unavailable");
        expect(result.current.processing).toBe(false);
      });
      // The guard fires before any BTC is committed.
      expect(preparePeginTransaction).not.toHaveBeenCalled();
    });
  });

  describe("Deposit-terms threading", () => {
    it("forwards the SDK-built depositTerms into payout signing", async () => {
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );

      const { result } = renderHook(() => useDepositFlow(MOCK_PARAMS));

      await executeDepositFlow(result);

      // Per-call, not any-call: the production site is a per-vault loop, so a
      // regression that forwards terms on only a subset of vaults must fail.
      const calls = vi.mocked(signAndSubmitPayouts).mock.calls;
      expect(calls).toHaveLength(2);
      for (const [params] of calls) {
        expect(params.depositTerms).toBe(MOCK_DEPOSIT_TERMS);
      }
    });
  });

  describe("Deposit-terms approval capability forwarding through wallet wrappers", () => {
    it("forwards approval methods and clears the wait state during device approval", async () => {
      const { preparePeginTransaction } = vi.mocked(
        await import("@/services/vault/vaultTransactionService"),
      );
      const { signAndSubmitPayouts } = vi.mocked(
        await import("../depositFlowSteps"),
      );
      const approvalWallet = new PrototypeApprovalBtcWallet();
      let finishApproval!: () => void;
      vi.spyOn(approvalWallet, "approveDepositTerms").mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishApproval = resolve;
          }),
      );
      signAndSubmitPayouts.mockImplementationOnce(async (params) => {
        params.onProgress?.({ phase: "auth", completed: 0, total: 0 });
        const wallet = params.btcWallet as BitcoinWallet & DepositTermsApprover;
        await wallet.approveDepositTerms(MOCK_DEPOSIT_TERMS);
      });
      const { result } = renderHook(() =>
        useDepositFlow({
          ...MOCK_PARAMS,
          btcWalletProvider: approvalWallet as any,
        }),
      );
      const pending = result.current.executeDeposit();
      await waitFor(() => expect(finishApproval).toBeTypeOf("function"));
      expect(result.current.currentStep).toBe(DepositFlowStep.SIGN_AUTH_ANCHOR);
      expect(result.current.isWaiting).toBe(false);
      await act(async () => {
        finishApproval();
        await pending;
      });
      expect(result.current.isWaiting).toBe(true);
      expect(approvalWallet.approveDepositTerms).toHaveBeenCalledWith(
        MOCK_DEPOSIT_TERMS,
      );
      expect(preparePeginTransaction).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ changeAddress: "tb1pledgerchange" }),
      );
      const wallet = preparePeginTransaction.mock.calls[0][0] as BitcoinWallet &
        DepositTermsApprover;
      await wallet.approveDepositTerms(MOCK_DEPOSIT_TERMS);
      expect(approvalWallet.approvedWith).toEqual([MOCK_DEPOSIT_TERMS]);
    });
  });
});
