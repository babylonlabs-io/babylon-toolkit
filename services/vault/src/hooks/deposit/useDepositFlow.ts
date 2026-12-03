/**
 * Deposit Flow Hook
 *
 * Batch-first deposit: one Pre-PegIn BTC tx with N HTLC outputs (one per vault),
 * registered atomically on Ethereum via submitPeginRequestBatch — all vaults
 * succeed or none, and the Pre-PegIn is broadcast only after ETH registration,
 * so a failed batch never strands BTC in unregistered HTLCs. A single vault is
 * a batch of 1.
 *
 * Runs through WOTS submission, signs payouts only when the VP is already
 * ready, then hands off to the in-modal continuation view for any remaining
 * payout signing, artifact download, and activation work.
 */

import type { BitcoinWallet } from "@babylonlabs-io/ts-sdk/shared";
import {
  ensureHexPrefix,
  forwardDepositApproval,
  isRegisteredVaultVersionMismatchError,
  requireChangeAddress,
  stripHexPrefix,
  supportsDepositApproval,
  validateOnChainParticipantKeys,
  verifyRegisteredParticipantKeys,
  verifyRegisteredVaultVersions,
  type DepositTermsApprover,
} from "@babylonlabs-io/ts-sdk/tbv/core";
import {
  primeVpTokenRegistry,
  VpResponseValidationError,
} from "@babylonlabs-io/ts-sdk/tbv/core/clients";
import { computeHashlock } from "@babylonlabs-io/ts-sdk/tbv/core/services";
import { UtxoNotAvailableError } from "@babylonlabs-io/ts-sdk/tbv/core/utils";
import {
  getSharedWagmiConfig,
  useChainConnector,
} from "@babylonlabs-io/wallet-connector/btc-eth";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { InsufficientFundsError, type Address, type Hex } from "viem";
import { useAccount } from "wagmi";
import { getAccount } from "wagmi/actions";

import { getPegInFeeFromChain } from "@/clients/eth-contract/btc-vault-registry/query";
import { ethClient } from "@/clients/eth-contract/client";
import { resolvePinnedReadBlock } from "@/clients/eth-contract/pinnedReadBlock";
import {
  getReadersAtBlock,
  getVaultRegistryReader,
} from "@/clients/eth-contract/sdk-readers";
import { getWalletClientOnExpectedChain } from "@/clients/eth-contract/walletChain";
import { isDepositBlocked } from "@/components/shared/protocolStatus";
import { CONTRACTS } from "@/config/contracts";
import { getETHChain } from "@/config/network";
import {
  pegInConfigQueryOptions,
  useProtocolParamsContext,
} from "@/context/ProtocolParamsContext";
import {
  markPayoutSignCanceled,
  markWotsSubmitted,
} from "@/context/deposit/optimisticDepositState";
import { COPY } from "@/copy";
import { DEPOSITOR_ALLOWED_QUERY_KEY } from "@/hooks/useDepositorAllowed";
import { useProtocolGateState } from "@/hooks/useProtocolGate";
import { UTXOS_QUERY_KEY } from "@/hooks/useUTXOs";
import { logger } from "@/infrastructure";
import { ANALYTICS_EVENT, trackEvent } from "@/infrastructure/analytics";
import {
  amountBucket,
  shortId,
  TELEMETRY_EVENT,
} from "@/infrastructure/telemetryEvents";
import { LocalStorageStatus } from "@/models/peginStateMachine";
import {
  capFundingUtxos,
  resolveFundingInputCap,
} from "@/services/deposit/fundingInputCap";
import { validateMultiVaultDepositInputs } from "@/services/deposit/validations";
import {
  assertBuildConfigMatchesForm,
  isBuildConfigDriftError,
} from "@/services/vault/buildConfigConsistency";
import { assertDepositorAllowListed } from "@/services/vault/depositorAllowList";
import {
  waitForEthRegistrationDepth,
  type RegistrationDepthProgress,
} from "@/services/vault/ethConfirmationGate";
import { computeBuildPeginFingerprint } from "@/services/vault/peginFingerprintInput";
import {
  assertBuildWithinPinnedLimits,
  isBuildLimitsDriftError,
} from "@/services/vault/pinnedBuildLimits";
import { assertPositionAcceptsBatch } from "@/services/vault/positionCapacity";
import { assertPrePeginBroadcastAckWindowOpen } from "@/services/vault/prePeginBroadcastAckWindow";
import type { PayoutSigningProgress } from "@/services/vault/vaultPayoutSignatureService";
import {
  broadcastPrePeginTransaction,
  utxosToExpectedRecord,
} from "@/services/vault/vaultPeginBroadcastService";
import {
  preparePeginTransaction,
  type PeginSigningProgress,
} from "@/services/vault/vaultTransactionService";
import { assertUtxosAvailable } from "@/services/vault/vaultUtxoValidationService";
import { resolveVpAuthPins } from "@/services/vault/vpAuthPinnedPubkey";
import {
  addPendingPegin,
  getPendingPegins,
  PendingPeginStorageReadError,
  removePendingPegin,
  updatePendingPeginStatus,
} from "@/storage/peginStorage";
import {
  btcAddressToScriptPubKeyHex,
  BtcWalletLivenessError,
  shouldProbeWalletLiveness,
  verifyBtcWalletLiveness,
} from "@/utils/btc";
import { satoshiToBtcNumber } from "@/utils/btcConversion";
import { supportsCancelSigning } from "@/utils/cancelSigning";
import {
  COMMISSION_UNAVAILABLE_ERROR,
  isResumableDepositError,
  isTransientReceiptWaitError,
  mapDepositError,
  mapDepositErrorAfterRegistration,
  PEGIN_FEE_UNAVAILABLE_ERROR,
  postRegistrationWalletErrorMessage,
  type DepositErrorContent,
} from "@/utils/errors";
import { isDeviceWrongAppError } from "@/utils/errors/deviceErrors";
import {
  isUserCancellation,
  WALLET_CONNECTION_REJECTED_CODE,
} from "@/utils/errors/userCancellation";
import { formatBtcValue } from "@/utils/formatting";
import { getVpProxyUrl } from "@/utils/rpc";
import { observeSigningProgress } from "@/utils/signingProgress";

import {
  DepositFlowStep,
  isPayoutReadinessTimeout,
  payoutSigningStep,
  registerPeginBatchAndWait,
  signAndSubmitPayouts,
  signProofOfPossession,
  submitWotsPublicKey,
  waitForPayoutReadiness,
  waitForWotsReadiness,
  type DepositUtxo,
  type RegistrationConfirmationWait,
} from "./depositFlowSteps";
import type { DepositWarning } from "./depositWarnings";
import { useBtcWalletState } from "./useBtcWalletState";
import { DEPOSIT_PEGIN_FEE_QUERY_KEY } from "./useDepositPeginFee";
import { useVaultProviders } from "./useVaultProviders";

/**
 * How long a submitted ETH registration waits before the modal says it is
 * taking longer than usual. Mainnet includes a fairly priced transaction
 * within a few 12-second blocks.
 */
const REGISTRATION_SLOW_AFTER_MS = 2 * 60_000;

// ============================================================================
// Types
// ============================================================================

export interface UseDepositFlowParams {
  /** Vault amounts in satoshis - [amount1] for single vault, [amount1, amount2] for two vaults */
  vaultAmounts: bigint[];
  /**
   * Deposit amount the depositor approved, in satoshis. The vault amounts
   * must add up to it; checked before any signing.
   */
  depositAmountSats: bigint;
  /** Mempool fee rate in sat/vB for UTXO selection and funding */
  mempoolFeeRate: number;
  /** Bitcoin wallet provider */
  btcWalletProvider: BitcoinWallet | null;
  /** Depositor's Ethereum address */
  depositorEthAddress: Address | undefined;
  /** Selected application controller address */
  selectedApplication: string;
  /** Selected vault provider addresses */
  selectedProviders: string[];
  /**
   * VP commission (bps) shown to the depositor at provider selection, for the
   * primary provider (`selectedProviders[0]`). `undefined` while the on-chain
   * commission is still loading or failed to fetch — the flow refuses to submit
   * in that state rather than binding to an unquoted value.
   */
  quotedCommissionBps: number | undefined;
  /** Total Ethereum registration fee (wei) shown on the form; `null` blocks submit rather than paying an unquoted fee. */
  quotedPeginFeeWei: bigint | null;
  /** Vault provider BTC public key (x-only, 64 hex chars) */
  vaultProviderBtcPubkey: string;
  /** Vault keeper BTC public keys */
  vaultKeeperBtcPubkeys: string[];
  /** Universal challenger BTC public keys */
  universalChallengerBtcPubkeys: string[];
}

export interface UseDepositFlowReturn {
  /** Execute the batch deposit flow */
  executeDeposit: () => Promise<MultiVaultDepositResult | null>;
  /** Cancel the running flow (e.g. when the user closes the modal) */
  abort: () => void;
  /** Current step in the deposit flow */
  currentStep: DepositFlowStep;
  /** Current vault being processed (0 or 1), null if not processing a vault */
  currentVaultIndex: number | null;
  /** Whether the flow is currently processing */
  processing: boolean;
  /** Mapped error content (title + body) if any step failed */
  error: DepositErrorContent | null;
  /** Continue after an ETH top-up. Prepared Bitcoin data stays in memory. */
  retryDeposit: (() => void) | null;
  /**
   * Registered vault ids when `error` is a post-registration device failure or
   * self-cancel — the deposit is on-chain, so the modal can resume in place.
   * `null` otherwise.
   */
  resumableVaultIds: Hex[] | null;
  /**
   * Structured soft warnings from the most recent flow (e.g. a per-vault WOTS
   * readiness timeout, or "couldn't save a local copy"). Empty until the flow
   * finishes or errors out. Non-terminal per-vault warnings are dropped by the
   * continuation view once their vault advances past the warned stage — see
   * {@link DepositWarning}.
   */
  lastWarnings: DepositWarning[];
  /** Whether currently waiting for external action (e.g., wallet signature) */
  isWaiting: boolean;
  /** Payout signing progress (X of Y signings) */
  payoutSigningProgress: PayoutSigningProgress | null;
  /** Peg-in BTC signing progress (X of Y peg-in txs, split deposits only) */
  peginSigningProgress: PeginSigningProgress | null;
  /**
   * Per-vault live render steps for split deposits. The initial modal uses
   * these instead of positional inference because earlier vaults can fail WOTS
   * or payout signing while later vaults continue.
   */
  perVaultSteps: DepositFlowStep[];
  /**
   * Data backing the "Awaiting Bitcoin confirmation" detail panel, snapshotted
   * when the BTC wait begins: the Pre-PegIn broadcast txid and the required
   * confirmation depth of the offchain-params version this deposit registered
   * against. `null` until the BTC broadcast completes.
   */
  btcConfirmationDetail: {
    prePeginTxid: string;
    requiredDepth: number;
    depositIds: readonly string[];
  } | null;
  /**
   * Live depth of the Ethereum registration while the finality gate holds the
   * flow between the ETH receipt and the Pre-PegIn broadcast. `null` outside
   * that window — the flow is only here for ~1.6 min per deposit.
   */
  ethConfirmationDetail: RegistrationDepthProgress | null;
  /**
   * The ETH registration after the wallet took it and before it confirmed.
   * `null` outside that window.
   */
  registrationWait: RegistrationConfirmationWait | null;
  /**
   * True while a cancellable device signature (signPsbt/signPsbts/signMessage)
   * is in flight AND the provider that started it exposes `cancelSigning`
   * (only the Ledger provider does — always capability-probed).
   */
  canCancelDeviceSign: boolean;
  /** True from {@link cancelDeviceSign} until the in-flight signature settles. */
  deviceCancelRequested: boolean;
  /**
   * Requests cancellation of the in-flight device signature. Does NOT settle
   * it: the provider aborts at its next device exchange boundary, which may be
   * only after the user finishes or rejects on the physical device.
   */
  cancelDeviceSign: () => void;
  /**
   * Records that the depositor cancelled a held device-app wait, so the
   * multi-vault loops treat the resulting rejection as a stop.
   */
  markDeviceWaitCanceled: () => void;
}

export interface PeginCreationResult {
  /** Vault index (0 or 1) */
  vaultIndex: number;
  /** Derived vault ID: keccak256(abi.encode(peginTxHash, depositor)) */
  vaultId: Hex;
  /** Raw BTC pegin transaction hash (for VP RPC operations) */
  peginTxHash: Hex;
  /** Ethereum transaction hash */
  ethTxHash: Hex;
  /** Funded Pre-PegIn tx hex — this is the tx the depositor signs and broadcasts */
  fundedPrePeginTxHex: string;
  /** PegIn tx hex — the vault transaction derived from the Pre-PegIn */
  peginTxHex: string;
  /** UTXOs used in the pegin */
  selectedUTXOs: DepositUtxo[];
  /** Transaction fee in satoshis */
  fee: bigint;
  /** Depositor's BTC public key (x-only) */
  depositorBtcPubkey: string;
}

export interface MultiVaultDepositResult {
  /** Array of pegin results (one per vault) */
  pegins: PeginCreationResult[];
  /** Batch ID linking the vaults */
  batchId: string;
  /** Structured warnings for recoverable/terminal per-vault failures. */
  warnings?: DepositWarning[];
}

// ============================================================================
// Main Hook
// ============================================================================

export function useDepositFlow(
  params: UseDepositFlowParams,
): UseDepositFlowReturn {
  const {
    vaultAmounts,
    depositAmountSats,
    mempoolFeeRate,
    btcWalletProvider,
    depositorEthAddress,
    selectedApplication,
    selectedProviders,
    quotedCommissionBps,
    quotedPeginFeeWei,
    vaultProviderBtcPubkey,
    vaultKeeperBtcPubkeys,
    universalChallengerBtcPubkeys,
  } = params;

  const btcConnector = useChainConnector("BTC");
  const ethConnector = useChainConnector("ETH");
  const { address: walletAccount } = useAccount();

  // State
  const [currentStep, setCurrentStep] = useState<DepositFlowStep>(
    DepositFlowStep.DERIVE_VAULT_SECRET,
  );
  // Mirror of `currentStep` for the flow callback's outer catch: the callback
  // closes over a `currentStep` that is stale by the time it throws, so the
  // failure telemetry reads the ref to tag which step the flow was on. Written
  // synchronously with the state update — a `useEffect` mirror only lands after
  // the commit, which a throw in the first async tick after a transition would
  // beat, tagging the step before the one that actually failed.
  const currentStepRef = useRef(DepositFlowStep.DERIVE_VAULT_SECRET);
  const advanceStep = useCallback((step: DepositFlowStep) => {
    currentStepRef.current = step;
    setCurrentStep(step);
  }, []);
  const [currentVaultIndex, setCurrentVaultIndex] = useState<number | null>(
    null,
  );
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<DepositErrorContent | null>(null);
  const [retryDeposit, setRetryDeposit] = useState<(() => void) | null>(null);
  const [resumableVaultIds, setResumableVaultIds] = useState<Hex[] | null>(
    null,
  );
  const [isWaiting, setIsWaiting] = useState(false);
  // Soft warnings accumulated during the most recent run (per-vault payout
  // failures, localStorage write failures, etc.). Exposed so the UI can
  // surface them after completion — these are informational, the flow
  // itself doesn't abort on them.
  const [lastWarnings, setLastWarnings] = useState<DepositWarning[]>([]);
  const [payoutSigningProgress, setPayoutSigningProgress] =
    useState<PayoutSigningProgress | null>(null);
  const [peginSigningProgress, setPeginSigningProgress] =
    useState<PeginSigningProgress | null>(null);
  const [perVaultSteps, setPerVaultSteps] = useState<DepositFlowStep[]>(() =>
    vaultAmounts.map(() => DepositFlowStep.DERIVE_VAULT_SECRET),
  );
  const [btcConfirmationDetail, setBtcConfirmationDetail] = useState<{
    prePeginTxid: string;
    requiredDepth: number;
    depositIds: readonly string[];
  } | null>(null);
  const [ethConfirmationDetail, setEthConfirmationDetail] =
    useState<RegistrationDepthProgress | null>(null);
  const [registrationWait, setRegistrationWait] =
    useState<RegistrationConfirmationWait | null>(null);

  const payoutClaimersDoneRef = useRef(false);

  // Cancellable device-sign window (#2110 T3): only signPsbt/signPsbts/
  // signMessage run through the Ledger provider's abortable loop, so the flag
  // tracks exactly those calls — never derive/approve ceremonies or waits.
  const [deviceSignActive, setDeviceSignActive] = useState(false);
  const [deviceCancelRequested, setDeviceCancelRequested] = useState(false);
  // Ref mirrors so cancelDeviceSign and the settle path read live values
  // synchronously inside the long-lived async closures.
  const deviceSignActiveRef = useRef(false);
  const deviceCancelRequestedRef = useRef(false);
  // Sticky per-run signal: a requested cancel SETTLED as the wallet's
  // user-cancel rejection. The multi-vault payout loop reads it to stop
  // instead of re-running the next vault's device ceremony, and the outer
  // catch reads it to surface cancelled (not rejected) copy. Reset only at
  // the start of the next executeDeposit run.
  const deviceCancelSettledRef = useRef(false);
  // Set when the LAST runCancellableSign settled successfully with a cancel
  // request still pending (the late-cancel race). The broadcast and payout
  // wrappers consult it via throwIfLateCancel: a late cancel stops the signed
  // Pre-PegIn from being broadcast and the payout signatures from reaching the
  // vault provider or the next device prompt; other signs proceed.
  const lastSignSettledWithCancelPendingRef = useRef(false);
  // Provider that STARTED the in-flight sign. Cancellation binds to it so a
  // wallet swapped in mid-prompt cannot orphan the original ceremony.
  const deviceSignProviderRef = useRef<unknown>(null);

  const runCancellableSign = useCallback(
    async <T>(signingProvider: unknown, sign: () => Promise<T>): Promise<T> => {
      deviceSignProviderRef.current = signingProvider;
      deviceSignActiveRef.current = true;
      setDeviceSignActive(true);
      lastSignSettledWithCancelPendingRef.current = false;
      try {
        const signed = await sign();
        // Captured before the finally consumes the request — throwIfLateCancel
        // reads it in the broadcast and payout wrappers.
        lastSignSettledWithCancelPendingRef.current =
          deviceCancelRequestedRef.current;
        return signed;
      } catch (error) {
        // The requested cancel took effect (a late cancel that still signed
        // is handled by throwIfLateCancel at the broadcast and payout sites;
        // elsewhere the flow proceeds).
        if (deviceCancelRequestedRef.current && isUserCancellation(error)) {
          deviceCancelSettledRef.current = true;
        }
        throw error;
      } finally {
        deviceSignProviderRef.current = null;
        deviceSignActiveRef.current = false;
        setDeviceSignActive(false);
        // Either outcome consumes a pending cancel request — the UI must
        // never wedge on the disabled cancel button after a settle.
        deviceCancelRequestedRef.current = false;
        setDeviceCancelRequested(false);
      }
    },
    [],
  );

  const throwIfLateCancel = useCallback((message: string) => {
    if (!lastSignSettledWithCancelPendingRef.current) return;
    deviceCancelSettledRef.current = true;
    throw Object.assign(new Error(message), {
      code: WALLET_CONNECTION_REJECTED_CODE,
    });
  }, []);

  // Abort controller for cancelling the flow
  const abortControllerRef = useRef<AbortController | null>(null);

  const abort = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
  }, []);

  // Abort on real unmount (route change, browser back) but survive StrictMode
  // double-mount. StrictMode re-runs the effect synchronously in the same task,
  // so the microtask fires after remount has set mountedRef back to true.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      queueMicrotask(() => {
        if (!mountedRef.current) {
          abort();
        }
      });
    };
  }, [abort]);

  // Hooks
  const { btcAddress, spendableUTXOs, isUTXOsLoading, utxoError } =
    useBtcWalletState();
  const depositIdentity = [
    walletAccount?.toLowerCase(),
    btcAddress,
    depositorEthAddress?.toLowerCase(),
    selectedApplication,
    selectedProviders.join(","),
    vaultAmounts.join(","),
    depositAmountSats.toString(),
  ].join(":");
  const depositIdentityRef = useRef({
    key: depositIdentity,
    btcWalletProvider,
    ethProvider: ethConnector?.connectedWallet?.provider,
  });
  depositIdentityRef.current = {
    key: depositIdentity,
    btcWalletProvider,
    ethProvider: ethConnector?.connectedWallet?.provider,
  };
  const queryClient = useQueryClient();
  const gate = useProtocolGateState();
  const { findProvider } = useVaultProviders(selectedApplication);
  // Nothing the Pre-PegIn commits to comes from this context. Those values are
  // re-read inside `executeDeposit`, pinned to one block: the cached copy is
  // refreshed only on `staleTime` expiry or a drift abort, and is additionally
  // frozen at the render that started the flow. In particular the peg-in and
  // refund timelocks live on the same cached object and go straight into the
  // PegIn output and the HTLC refund leaf, so they must come from the pinned
  // read like everything else.
  //
  // `config` is still taken, for one purpose: it is the snapshot this page
  // gated and sized against, and the build asserts the pinned read agrees with
  // it before building. Being frozen at the starting render is correct there —
  // it is precisely the value the form validated the amount against.
  const { config, minDeposit, maxDeposit } = useProtocolParamsContext();

  // ============================================================================
  // Main Execution Function
  // ============================================================================

  const executeDeposit =
    useCallback(async (): Promise<MultiVaultDepositResult | null> => {
      // Create a new AbortController for this flow execution
      abortControllerRef.current = new AbortController();
      const { signal } = abortControllerRef.current;

      setProcessing(true);
      setError(null);
      setResumableVaultIds(null);
      setLastWarnings([]);
      setPeginSigningProgress(null);
      setRegistrationWait(null);
      deviceCancelSettledRef.current = false;
      advanceStep(DepositFlowStep.DERIVE_VAULT_SECRET);
      setPerVaultSteps(
        vaultAmounts.map(() => DepositFlowStep.DERIVE_VAULT_SECRET),
      );

      // Track background operation failures
      const warnings: DepositWarning[] = [];
      const recordWarning = (warning: DepositWarning) => {
        warnings.push(warning);
        setLastWarnings([...warnings]);
      };

      // Set once the ETH batch registration is mined: a later cancel gets the
      // after-registration copy, a later device failure gets the in-modal resume.
      let registeredVaultIds: Hex[] | null = null;
      let registrationSendStarted = false;
      // Set once the wallet returns the registration's hash (an EOA's broadcast
      // or a Safe proposal): from then on a failed wait leaves a registration
      // that can still confirm.
      let registrationSubmitted = false;
      let registrationSlowTimer: ReturnType<typeof setTimeout> | undefined;
      // Set when the post-gate UTXO re-check could not reach the mempool API:
      // nothing was signed, so the registered vaults can resume in the modal.
      let postGateUtxoFetchFailed = false;

      try {
        const startingIdentity = depositIdentityRef.current;
        const expectedChainId = getETHChain().id;
        const startingConnectorUid = getAccount(getSharedWagmiConfig())
          .connector?.uid;
        let walletChainAligned = false;
        const assertDepositIdentity = () => {
          signal.throwIfAborted();
          const liveAccount = getAccount(getSharedWagmiConfig());
          if (
            !startingConnectorUid ||
            liveAccount.connector?.uid !== startingConnectorUid ||
            depositIdentityRef.current.key !== startingIdentity.key ||
            depositIdentityRef.current.btcWalletProvider !==
              startingIdentity.btcWalletProvider ||
            depositIdentityRef.current.ethProvider !==
              startingIdentity.ethProvider ||
            liveAccount.address?.toLowerCase() !==
              depositorEthAddress?.toLowerCase() ||
            (walletChainAligned && liveAccount.chainId !== expectedChainId)
          ) {
            if (registeredVaultIds) {
              throw Object.assign(
                new Error(COPY.deposit.errors.walletAccountChanged.body),
                {
                  code: "WALLET_ACCOUNT_CHANGED",
                },
              );
            }
            throw new Error(COPY.deposit.errors.depositChanged.body);
          }
        };
        const waitForEthTopUp = async (err: unknown) => {
          signal.throwIfAborted();
          setError(mapDepositError(err));
          await new Promise<void>((resolve, reject) => {
            let settled = false;
            const onAbort = () => {
              settled = true;
              setRetryDeposit(null);
              reject(signal.reason);
            };
            signal.addEventListener("abort", onAbort, { once: true });
            setRetryDeposit(() => () => {
              if (settled) return;
              settled = true;
              signal.removeEventListener("abort", onAbort);
              setRetryDeposit(null);
              setError(null);
              resolve();
            });
          });
          assertDepositIdentity();
        };
        // Deposit (pegin) is a protocol-scope ENTRY action. The dialog-open is
        // gated and the on-chain register below is contract-enforced
        // (`whenNotFrozen`), but guard the execution path too: abort cleanly
        // here — before the wallet popup and the doomed on-chain register —
        // rather than letting it revert, if the protocol is frozen/paused.
        if (isDepositBlocked(gate)) {
          throw new Error(COPY.deposit.errors.protocolPaused);
        }

        // ========================================================================
        // Step 0: Validation
        // ========================================================================

        if (isUTXOsLoading) {
          throw new Error("Loading UTXOs...");
        }
        if (utxoError) {
          throw new Error(`Failed to load UTXOs: ${utxoError.message}`);
        }

        if (!spendableUTXOs) {
          throw new Error(
            "Spendable UTXOs unavailable after loading completed",
          );
        }

        // Defense-in-depth wallet liveness probe. The click-time check in
        // SimpleDeposit.handleDeposit already gates this flow, but a stale
        // Unisat session can still surface here if the user opened the SIGN
        // step through any other path or if the wallet went dead between
        // click and modal mount. Probing here surfaces a clear, actionable
        // error before any irreversible state is written.
        //
        // The round-trip probe is gated to injected extensions (Unisat/OKX/
        // OneKey) via shouldProbeWalletLiveness; AppKit/hardware wallets fall
        // back to the cached-address check to avoid reopening their modal /
        // re-engaging the device.
        if (btcWalletProvider && btcAddress) {
          await verifyBtcWalletLiveness(btcWalletProvider, btcAddress, {
            probeConnection: shouldProbeWalletLiveness(
              btcConnector?.connectedWallet?.id,
            ),
          });
        }

        validateMultiVaultDepositInputs({
          btcAddress,
          depositorEthAddress,
          vaultAmounts,
          depositAmountSats,
          selectedProviders,
          confirmedUTXOs: spendableUTXOs,
          vaultProviderBtcPubkey,
          vaultKeeperBtcPubkeys,
          universalChallengerBtcPubkeys,
          minDeposit,
          maxDeposit,
        });

        // After validation, these values are guaranteed to be defined
        if (!btcAddress || !depositorEthAddress || !btcWalletProvider) {
          throw new Error("BTC or ETH wallet not connected");
        }
        const confirmedBtcAddress = btcAddress;
        const confirmedEthAddress = depositorEthAddress;
        const confirmedBtcWallet = btcWalletProvider;

        // Extract primary provider (current implementation supports single provider only)
        const primaryProvider = selectedProviders[0] as Address;

        // The VP commission the depositor was shown must be known before we
        // bind it on-chain. If it never loaded, refuse to submit rather than
        // letting the SDK bind `maxAcceptableCommissionBps` to an unquoted
        // fresh read — that is the silent-overcharge path TRV-032 describes.
        if (quotedCommissionBps === undefined) {
          throw new Error(COMMISSION_UNAVAILABLE_ERROR);
        }
        if (quotedPeginFeeWei === null) {
          throw new Error(PEGIN_FEE_UNAVAILABLE_ERROR);
        }

        const depositAmountTotal = vaultAmounts.reduce((sum, a) => sum + a, 0n);

        // Depositor allow-list, live. The registry checks it ahead of its
        // deposit caps, so an unlisted depositor stops here, at the same
        // point as the position check below and ahead of it. Re-run after
        // the same waits as the position check, an ETH top-up and each
        // registration attempt: the list can change while they last. Fails
        // open (depositorAllowList.ts).
        const assertDepositorAllowListedNow = async () => {
          await assertDepositorAllowListed({
            applicationEntryPoint: selectedApplication as Address,
            depositor: confirmedEthAddress,
          });
          assertDepositIdentity();
        };
        await assertDepositorAllowListedNow();

        // Position capacity, live, counting the depositor's other registered
        // but unactivated vaults. The submit gate read a cached cap and an
        // indexer count; a position that is already full must stop here,
        // before the chain switch and every signing prompt (only the liveness
        // probe above, which can ask a locked wallet to unlock, runs earlier)
        // and before the registration spends the peg-in fee. Re-run after
        // every wait that can outlast that answer: an ETH top-up and each
        // registration attempt.
        const assertPositionAcceptsRegistration = async () => {
          await assertPositionAcceptsBatch({
            stage: "registration",
            applicationEntryPoint: selectedApplication as Address,
            depositor: confirmedEthAddress,
            vaultCount: vaultAmounts.length,
            amount: depositAmountTotal,
          });
          assertDepositIdentity();
        };
        await assertPositionAcceptsRegistration();

        // Generate batch ID for tracking
        const batchId = uuidv4();

        logger.event(TELEMETRY_EVENT.DEPOSIT_STARTED, {
          level: "info",
          category: "deposit",
          tags: { providerId: shortId(primaryProvider) },
          batchId,
          vaultCount: vaultAmounts.length,
          amountBucket: amountBucket(satoshiToBtcNumber(depositAmountTotal)),
        });

        // ========================================================================
        // Step 1: Get shared resources
        // ========================================================================

        // Get ETH wallet client once (chain switch + wallet client are reusable)
        if (
          walletAccount?.toLowerCase() !== confirmedEthAddress.toLowerCase()
        ) {
          throw new Error(COPY.deposit.errors.depositChanged.body);
        }
        assertDepositIdentity();
        const connectedWalletClient =
          await getWalletClientOnExpectedChain(confirmedEthAddress);
        if (connectedWalletClient.chain?.id !== expectedChainId) {
          throw new Error(COPY.deposit.errors.depositChanged.body);
        }
        walletChainAligned = true;
        assertDepositIdentity();
        // Sent once the wallet and chain checks have passed, so an attempt
        // they reject is not counted. A retry is a new batch with a new
        // `batch_id`; `vault_registered` carries the same `batch_id`, and the
        // later milestones join on `vault_id`.
        trackEvent(ANALYTICS_EVENT.DEPOSIT_STARTED, {
          batch_id: batchId,
          amount_bucket: amountBucket(satoshiToBtcNumber(depositAmountTotal)),
          vault_count: vaultAmounts.length,
        });
        const walletClient: typeof connectedWalletClient = {
          ...connectedWalletClient,
          sendTransaction: (request) => {
            assertDepositIdentity();
            registrationSendStarted = true;
            return connectedWalletClient
              .sendTransaction(request)
              .then((hash) => {
                registrationSubmitted = true;
                setRegistrationWait("pending");
                registrationSlowTimer = setTimeout(
                  () => setRegistrationWait("slow"),
                  REGISTRATION_SLOW_AFTER_MS,
                );
                return hash;
              });
          },
        };

        // ========================================================================
        // Step 2: Create Batch Pre-PegIn (all vaults in one BTC tx)
        // ========================================================================

        // A single peg-in PSBT signs via signPsbt (the SDK's
        // signPsbtsWithFallback routes lone PSBTs there), ticking the counter
        // once. Multi-vault: one native batch call when the wallet supports
        // signPsbts — extension wallets sign it in one popup (counter 0 -> N),
        // hardware providers tick it per device ceremony.
        const signOnePeginPsbt: typeof confirmedBtcWallet.signPsbt = async (
          psbtHex,
          opts,
        ) => {
          advanceStep(DepositFlowStep.SIGN_PEGIN_BTC);
          const signed = await runCancellableSign(confirmedBtcWallet, () => {
            assertDepositIdentity();
            return confirmedBtcWallet.signPsbt(psbtHex, opts);
          });
          setPeginSigningProgress((prev) =>
            prev
              ? { ...prev, completed: Math.min(prev.completed + 1, prev.total) }
              : prev,
          );
          return signed;
        };
        // Native batch path: per-ceremony ticks where the provider reports
        // them, else the counter lands at N when the one call returns.
        const signPeginBatch: typeof confirmedBtcWallet.signPsbts = async (
          psbtHexes,
          opts,
        ) => {
          advanceStep(DepositFlowStep.SIGN_PEGIN_BTC);
          setPeginSigningProgress({ completed: 0, total: psbtHexes.length });
          const stopObserving = observeSigningProgress(
            confirmedBtcWallet,
            (tick) => setPeginSigningProgress({ ...tick }),
          );
          try {
            const signed = await runCancellableSign(confirmedBtcWallet, () => {
              assertDepositIdentity();
              return confirmedBtcWallet.signPsbts!(psbtHexes, opts);
            });
            setPeginSigningProgress({
              completed: psbtHexes.length,
              total: psbtHexes.length,
            });
            return signed;
          } finally {
            stopObserving();
          }
        };

        const phaseTrackingBtcWallet: typeof confirmedBtcWallet &
          Partial<DepositTermsApprover> = {
          ...confirmedBtcWallet,
          deriveContextHash: async (appName, context) => {
            assertDepositIdentity();
            advanceStep(DepositFlowStep.DERIVE_VAULT_SECRET);
            const root = await confirmedBtcWallet.deriveContextHash(
              appName,
              context,
            );
            assertDepositIdentity();
            return root;
          },
          signMessage: (message, type) => {
            assertDepositIdentity();
            return confirmedBtcWallet.signMessage(message, type);
          },
          signPsbt: signOnePeginPsbt,
          ...(typeof confirmedBtcWallet.signPsbts === "function"
            ? { signPsbts: signPeginBatch }
            : {}),
          // Object spread drops prototype methods — see forwardDepositApproval.
          ...forwardDepositApproval(confirmedBtcWallet),
        };

        // No hard pre-filter. `DuplicateHashlock` on `BTCVaultRegistry`
        // blocks *identical* UTXO-set reuse on-chain; the modal banner
        // advises on overlap with pending vaults. Residual: partial
        // overlap (e.g. {U1,U2} vs {U1,U3}) derives a different hashlock
        // — both register, only one Pre-PegIn can broadcast, the other
        // strands until expiry.

        // Everything the Pre-PegIn commits to is read against this one block:
        // the registry pointers the readers come from, the participant keys
        // below and the peg-in configuration beside them.
        // Unpinned, these are several successive `latest` observations, and the
        // params in particular would otherwise come from the React Query cache
        // that backs the UI — a snapshot taken when the modal opened and never
        // refreshed, so potentially minutes old and closed over at render.
        // Building a Bitcoin lock from a mixture of chain states is exactly the
        // failure the post-registration guards further down exist to catch, and
        // they can only catch it if the baseline they compare against was
        // internally consistent to begin with.
        const pinnedBlock = await resolvePinnedReadBlock();
        const {
          vaultKeeperReader,
          universalChallengerReader,
          operationKeyReader,
          protocolParamsReader,
        } = await getReadersAtBlock(pinnedBlock);
        const buildConfig =
          await protocolParamsReader.getPegInConfiguration(pinnedBlock);

        // The page gated the "update the app" check and sized the amount
        // against the cached snapshot; the lock is about to be built from this
        // pinned one. If a governance change landed in between they are
        // different parameter sets, and the amount the depositor approved was
        // validated against the wrong one. Stop here, where restarting is free.
        try {
          assertBuildConfigMatchesForm(buildConfig, config);

          // The guard above only sees the two version labels, and the deposit
          // bounds carry none — they come from the `getTBVProtocolParams` half
          // of the read, which is unversioned. So a tightened minimum or
          // maximum, a lowered HTLC output cap, or a lowered funding-input cap
          // passes it untouched.
          // Re-check what the depositor actually approved against the pinned
          // numbers.
          assertBuildWithinPinnedLimits(vaultAmounts, buildConfig);
        } catch (driftError) {
          // Both aborts tell the depositor to start again, and the only way to
          // do that is to close and reopen the form, which reads the cached
          // configuration — five minute `staleTime`, nothing else refreshes it.
          // So a restart would hand back the same snapshot that just caused
          // this and fail identically. Seed it with the pinned read, then
          // invalidate it.
          //
          // The justification is NOT that the pinned read is fresher: it is
          // `head - 2`, and `resolvePinnedReadBlock` says freshness is
          // explicitly not its goal, so a cache entry refilled at `latest`
          // moments ago can legitimately be newer. It is that this particular
          // value is the one the build just proved the cache disagrees with, on
          // the axis that failed. The seed stops a restarted form rendering the
          // stale bounds first; the invalidate then refetches at `latest`, so a
          // cache entry newer than the pinned block comes back within one round
          // trip, and any read already in flight is cancelled.
          //
          // Gated on the drift predicates, not on reaching the catch at all: an
          // unrelated throw from either assert must not rewrite a cache the
          // blocking ProtocolParamsProvider and the polling hook also read.
          if (
            isBuildConfigDriftError(driftError) ||
            isBuildLimitsDriftError(driftError)
          ) {
            queryClient.setQueryData(
              pegInConfigQueryOptions().queryKey,
              buildConfig,
            );
            void queryClient.invalidateQueries({
              queryKey: pegInConfigQueryOptions().queryKey,
            });
          }
          throw driftError;
        }

        const validatedKeys = await validateOnChainParticipantKeys({
          vaultRegistryReader: getVaultRegistryReader(),
          vaultKeeperReader,
          universalChallengerReader,
          operationKeyReader,
          vaultProviderEthAddress: selectedProviders[0] as Address,
          applicationEntryPoint: selectedApplication as Address,
          expectedVaultProviderBtcPubkey: vaultProviderBtcPubkey,
          expectedVaultKeeperBtcPubkeys: vaultKeeperBtcPubkeys,
          expectedUniversalChallengerBtcPubkeys: universalChallengerBtcPubkeys,
          blockNumber: pinnedBlock,
          onIndexerServingOperationKeys: (message) => logger.info(message),
          onIndexerHintsInconsistent: (message) =>
            logger.error(new Error(message), {
              tags: {
                component: "useDepositFlow",
                phase: "validate-participant-keys",
              },
            }),
        });

        // Computed here, from the two objects the pinned block produced, and
        // before anything is signed. The registry re-derives this hash when it
        // includes our registration and rejects the submission unless it
        // matches, so it has to describe the same chain state the Bitcoin
        // scripts below are about to commit to — hence the same `buildConfig`
        // and `validatedKeys` that feed `preparePeginTransaction`, and not the
        // React Query snapshot the form used.
        const expectedFingerprint = computeBuildPeginFingerprint({
          chainId: getETHChain().id,
          registryAddress: CONTRACTS.BTC_VAULT_REGISTRY,
          validatedKeys,
          buildConfig,
        });

        // Prime the peg-in signing sub-counter (one tx per vault) before the
        // commit pass drives the wallet popup(s).
        setPeginSigningProgress({ completed: 0, total: vaultAmounts.length });

        // Approval (policy) wallets dictate the change address (the ts-sdk's
        // `PrePeginChangeSource` records the Ledger rule); software wallets
        // keep change on the connected address.
        const prePeginChangeAddress = supportsDepositApproval(
          phaseTrackingBtcWallet,
        )
          ? await requireChangeAddress(phaseTrackingBtcWallet)
          : confirmedBtcAddress;

        for (;;) {
          assertDepositIdentity();
          let protocolFee: bigint;
          let ethBalance: bigint;
          try {
            [protocolFee, ethBalance] = await Promise.all([
              getPegInFeeFromChain(primaryProvider),
              ethClient
                .getPublicClient()
                .getBalance({ address: confirmedEthAddress }),
            ]);
          } catch (cause) {
            throw new Error(COPY.deposit.errors.ethBalanceUnavailable.body, {
              cause,
            });
          }
          assertDepositIdentity();
          if (
            typeof protocolFee !== "bigint" ||
            typeof ethBalance !== "bigint" ||
            protocolFee < 0n ||
            ethBalance < 0n
          ) {
            throw new Error(COPY.deposit.errors.ethBalanceUnavailable.body);
          }
          if (ethBalance <= protocolFee * BigInt(vaultAmounts.length)) {
            await waitForEthTopUp(
              Object.assign(new InsufficientFundsError(), {
                required: protocolFee * BigInt(vaultAmounts.length) + 1n,
                balance: ethBalance,
              }),
            );
            await assertDepositorAllowListedNow();
            await assertPositionAcceptsRegistration();
            continue;
          }
          break;
        }
        advanceStep(DepositFlowStep.DERIVE_VAULT_SECRET);
        const batchResult = await preparePeginTransaction(
          phaseTrackingBtcWallet,
          walletClient,
          {
            // Read atomically with the offchain params below. The contract
            // stamps whatever version is active at registration-tx time, so
            // the post-registration verifyRegisteredVaultVersions call
            // asserts the stamp matches this build-time value before the
            // BTC broadcast.
            vaultCoreVersion: buildConfig.activeVaultCoreVersion,
            pegInAmounts: vaultAmounts,
            protocolFeeRate: buildConfig.offchainParams.feeRate,
            minPeginFeeRate: buildConfig.offchainParams.minPeginFeeRate,
            mempoolFeeRate,
            changeAddress: prePeginChangeAddress,
            vaultProviderBtcPubkey: validatedKeys.vaultProviderBtcPubkeyXOnly,
            commissionBps: quotedCommissionBps,
            vaultKeeperBtcPubkeys: validatedKeys.vaultKeeperBtcPubkeysSorted,
            universalChallengerBtcPubkeys:
              validatedKeys.universalChallengerBtcPubkeysSorted,
            // `timelockPegin` is `Number(timelockAssert)` — the same contract
            // field the line below reads. Both must come off the same snapshot.
            timelockPegin: buildConfig.timelockPegin,
            timelockAssert: Number(buildConfig.offchainParams.timelockAssert),
            timelockRefund: buildConfig.timelockRefund,
            councilQuorum: buildConfig.offchainParams.councilQuorum,
            councilSize: buildConfig.offchainParams.securityCouncilKeys.length,
            availableUTXOs: capFundingUtxos(
              spendableUTXOs,
              resolveFundingInputCap(buildConfig.maxFundingInputCount),
            ),
          },
        );
        const {
          perVaultWotsKeys,
          wotsPkHashes,
          htlcSecretHexes,
          authAnchorHex,
        } = batchResult;

        // An account switch while the derive popup was open resets the wallet
        // connection and aborts this run. Stop before the PoP popup and the
        // on-chain registration commit the secrets that derive produced.
        assertDepositIdentity();

        // ========================================================================
        // Step 3: Sign PoP + batch register all vaults on Ethereum
        // ========================================================================

        // 3b. Sign PoP during SIGN_POP so the wallet popup is associated
        // with this step, not the following SUBMIT_PEGIN.
        advanceStep(DepositFlowStep.SIGN_POP);
        // Wrapped as a whole: the BIP-322 signMessage inside is the
        // cancellable device call, and its prep reads are cached/fast.
        const popSignature = await runCancellableSign(
          confirmedBtcWallet,
          () => {
            assertDepositIdentity();
            return signProofOfPossession(phaseTrackingBtcWallet, walletClient);
          },
        );

        // Guard: the BTC pubkey used for WOTS derivation (in preparePegin)
        // must match the pubkey that signed the PoP. A mismatch means the
        // wallet account changed between the two steps — registering would
        // bind WOTS keys to one identity and the PoP to another, making the
        // vault unactivatable.
        if (
          popSignature.depositorBtcPubkey !== batchResult.depositorBtcPubkey
        ) {
          throw new Error(
            "BTC wallet account changed during deposit flow. " +
              "The signing key no longer matches the key used for vault setup. " +
              "Please restart the deposit.",
          );
        }

        // 3c. Build batch request array.
        const batchRequests = batchResult.perVault.map((vault, i) => ({
          depositorSignedPeginTx: vault.peginTxHex,
          hashlock: computeHashlock(ensureHexPrefix(htlcSecretHexes[i])) as Hex,
          htlcVout: vault.htlcVout,
          depositorPayoutBtcAddress: confirmedBtcAddress,
          depositorWotsPkHash: wotsPkHashes[i],
        }));

        // 3d. Re-check UTXO availability before committing to ETH registration.
        // This catches the common case where UTXOs were spent during the
        // (potentially lengthy) PoP signing step. It does not eliminate the
        // race entirely — UTXOs could still be spent between this check and
        // the BTC broadcast — but it prevents the most likely failure mode.
        await assertUtxosAvailable(
          batchResult.fundedPrePeginTxHex,
          confirmedBtcAddress,
        );

        try {
          getPendingPegins(confirmedEthAddress);
        } catch (storageErr) {
          if (!(storageErr instanceof PendingPeginStorageReadError)) {
            throw storageErr;
          }
          logger.error(storageErr, {
            tags: {
              component: "useDepositFlow",
              phase: "storage-readable",
            },
          });
          throw storageErr;
        }

        // 3e. Single batch ETH transaction for all vaults.
        assertDepositIdentity();
        advanceStep(DepositFlowStep.SUBMIT_PEGIN);
        let batchRegistration;
        // The registration wait deliberately takes no abort signal. When the
        // depositor closes the modal and the registration confirms later, the
        // flow still reaches the pending-record write below, whose build stamps
        // a dashboard resume verifies; the depth gate's signal check then stops
        // the flow before any wallet prompt.
        try {
          for (;;) {
            assertDepositIdentity();
            await assertDepositorAllowListedNow();
            await assertPositionAcceptsRegistration();
            try {
              batchRegistration = await registerPeginBatchAndWait({
                btcWalletProvider: confirmedBtcWallet,
                walletClient,
                vaultProviderAddress: primaryProvider,
                unsignedPrePeginTx: batchResult.fundedPrePeginTxHex,
                requests: batchRequests,
                popSignature,
                quotedCommissionBps,
                quotedPeginFeeWei,
                expectedFingerprint,
              });
              break;
            } catch (err) {
              // A send can have an unknown result. Retry only before it starts.
              if (
                registrationSendStarted ||
                mapDepositError(err).kind !== "insufficient-eth"
              ) {
                throw err;
              }
              await waitForEthTopUp(err);
              await assertUtxosAvailable(
                batchResult.fundedPrePeginTxHex,
                confirmedBtcAddress,
              );
            }
          }
        } finally {
          clearTimeout(registrationSlowTimer);
          setRegistrationWait(null);
        }
        registeredVaultIds = batchRegistration.vaults.map(
          (vault) => vault.vaultId,
        );

        // 3f. Build pegin results from batch response
        const peginResults: PeginCreationResult[] =
          batchRegistration.vaults.map((vault, i) => ({
            vaultIndex: i,
            vaultId: vault.vaultId,
            peginTxHash: vault.peginTxHash,
            ethTxHash: batchRegistration.ethTxHash,
            fundedPrePeginTxHex: batchResult.fundedPrePeginTxHex,
            peginTxHex: batchResult.perVault[i].peginTxHex,
            selectedUTXOs: batchResult.selectedUTXOs,
            fee: batchResult.fee,
            depositorBtcPubkey: batchResult.depositorBtcPubkey,
          }));

        // One milestone per vault (scalar vaultId) so the whole post-registration
        // funnel — registered, broadcast, activated — joins on a single `vaultId`
        // field. `deposit.started` stays batch-level (it fires before any vaultId
        // exists); group the funnel by `batchId` and scale by `vaultCount`.
        for (const peginResult of peginResults) {
          logger.event(TELEMETRY_EVENT.DEPOSIT_REGISTERED, {
            level: "info",
            category: "deposit",
            tags: {
              vaultId: shortId(peginResult.vaultId),
              providerId: shortId(primaryProvider),
            },
            batchId,
            ethTxHash: shortId(batchRegistration.ethTxHash),
            vaultCount: peginResults.length,
          });
          trackEvent(ANALYTICS_EVENT.VAULT_REGISTERED, {
            batch_id: batchId,
            vault_id: peginResult.vaultId,
          });
        }

        // ========================================================================
        // Step 4a: Persist pending pegins BEFORE broadcast and before any
        // further network calls. Saved immediately after ETH registration so
        // a resume entry exists even if the version check (3g) or broadcast
        // fails. Status is PENDING (not CONFIRMING) — the resume flow will
        // show a "Broadcast" button for these entries. The local record is
        // a UX cache for the resume flow only; nothing about UTXO reuse
        // depends on its presence (chain-side PENDING/VERIFIED vaults are
        // the canonical claim source). A localStorage write failure here is
        // caught per-vault and surfaced as a soft warning so the user can
        // free up storage; the flow continues to broadcast either way.
        // ========================================================================

        for (const peginResult of peginResults) {
          const vaultAmount = vaultAmounts[peginResult.vaultIndex];

          if (vaultAmount === undefined) {
            logger.error(
              new Error("[Multi-Vault] Invalid vault index for vault"),
              {
                data: {
                  vaultIndex: peginResult.vaultIndex,
                  vaultId: peginResult.vaultId,
                },
              },
            );
            continue;
          }

          const pendingRecord = {
            id: peginResult.vaultId,
            peginTxHash: peginResult.peginTxHash,
            depositorBtcPubkey: peginResult.depositorBtcPubkey,
            amount: formatBtcValue(satoshiToBtcNumber(vaultAmount)),
            providerIds: [primaryProvider],
            applicationEntryPoint: selectedApplication,
            batchId,
            constructionIndex: peginResult.vaultIndex,
            batchTotal: vaultAmounts.length,
            status: LocalStorageStatus.PENDING,
            unsignedTxHex: peginResult.fundedPrePeginTxHex,
            selectedUTXOs: peginResult.selectedUTXOs.map((u) => ({
              txid: u.txid,
              vout: u.vout,
              value: String(u.value),
              scriptPubKey: u.scriptPubKey,
            })),
            // Persist the exact versions the BTC scripts were built against.
            // The resume broadcast path re-asserts these against the on-chain
            // vault before signing — current local config is not safe to
            // compare against, since both could drift to the same new value
            // while the BTC scripts stayed pinned to the construction-time
            // version.
            buildOffchainParamsVersion: buildConfig.offchainParamsVersion,
            buildAppVaultKeepersVersion:
              validatedKeys.expectedAppVaultKeepersVersion,
            buildUniversalChallengersVersion:
              validatedKeys.expectedUniversalChallengersVersion,
            buildVaultCoreVersion: buildConfig.activeVaultCoreVersion,
            // RFC-006: pin the keys the scripts were actually built with, so a
            // rotation landing before a later resume can't be broadcast over.
            buildParticipantOperationKeys: {
              vaultProvider: validatedKeys.vaultProviderBtcPubkeyXOnly,
              vaultKeepers: validatedKeys.vaultKeeperBtcPubkeysSorted,
              universalChallengers:
                validatedKeys.universalChallengerBtcPubkeysSorted,
            },
          };
          // Persist the resume record. A localStorage failure (quota /
          // private browsing) must NOT abort: the vault is already
          // registered on-chain, and aborting would skip the broadcast and
          // strand it. Continue, but warn the user that the local copy is
          // missing.
          try {
            addPendingPegin(confirmedEthAddress, pendingRecord);
          } catch (persistErr) {
            logger.error(persistErr, {
              tags: {
                component: "useDepositFlow",
                phase: "persist-pending-pegin",
              },
              data: { vaultId: peginResult.vaultId },
            });
            if (!warnings.some((w) => w.stage === "persistence")) {
              recordWarning({
                stage: "persistence",
                terminal: true,
                message: COPY.deposit.warnings.depositRecordNotSaved,
              });
            }
          }
        }

        // ========================================================================
        // Ethereum finality gate. Committing BTC to the HTLC while the
        // registration is still reorg-exposed can strand the deposit: the vault
        // record vanishes from the chain while the BTC stays locked until the
        // HTLC refund timelock (~3 days).
        //
        // Placed AFTER the pending records are persisted above. Those records
        // carry the build-version and participant-key stamps, and the resume
        // path SKIPS both of those checks when the stamp is absent — so a tab
        // close during this ~1.6 min wait must not be able to leave a
        // stamp-less record behind. As a bonus, the two verification reads
        // below now run against state that is itself 8 blocks past the
        // registration instead of racing it.
        // ========================================================================
        let registrationInfo;
        try {
          ({ basicInfo: registrationInfo } = await waitForEthRegistrationDepth({
            vaultIds: batchRegistration.vaults.map((v) => v.vaultId as Hex),
            onProgress: setEthConfirmationDetail,
            signal,
          }));
        } finally {
          setEthConfirmationDetail(null);
        }

        // Verify on-chain registration locked under the same versions we built scripts against.
        try {
          await verifyRegisteredVaultVersions({
            vaultRegistryReader: getVaultRegistryReader(),
            vaultIds: batchRegistration.vaults.map((v) => v.vaultId as Hex),
            expectedOffchainParamsVersion: buildConfig.offchainParamsVersion,
            expectedAppVaultKeepersVersion:
              validatedKeys.expectedAppVaultKeepersVersion,
            expectedUniversalChallengersVersion:
              validatedKeys.expectedUniversalChallengersVersion,
            expectedVaultCoreVersion: buildConfig.activeVaultCoreVersion,
          });
        } catch (err) {
          // Only a confirmed mismatch removes pending entries — transient RPC
          // failures keep them so the user can resume.
          if (isRegisteredVaultVersionMismatchError(err)) {
            for (const v of batchRegistration.vaults) {
              removePendingPegin(confirmedEthAddress, v.vaultId as Hex);
            }
          }
          throw err;
        }

        // RFC-006 read-after-mine. The vault froze its key epochs when
        // `submitPeginRequest` executed, so an operator rotating between our
        // key read and that execution would leave the registered vault bonded
        // to keys other than the ones baked into the Pre-PegIn we are about to
        // broadcast. Re-resolve against the frozen epochs and fail closed.
        //
        // Runs after the version check on purpose: a version mismatch has the
        // clearer message, and re-resolving against an already-drifted roster
        // version would report a key diff caused by a version diff.
        //
        // Outside the cleanup above by design. Key drift must leave the pending
        // records in place: they hold the build-time key stamp, which is the
        // only thing that lets a later resume re-detect the drift. Dropping
        // them would let the resume path fall back to the indexer's copy, pass
        // the `prePeginTxHash` check, and broadcast the Pre-PegIn this refused.
        await verifyRegisteredParticipantKeys({
          vaultRegistryReader: getVaultRegistryReader(),
          operationKeyReader,
          vaultIds: batchRegistration.vaults.map((v) => v.vaultId as Hex),
          expected: validatedKeys.participantKeys,
        });

        // ========================================================================
        // Step 4b: Broadcast Pre-PegIn transaction to Bitcoin
        // Broadcast immediately after ETH registration so the VP can verify
        // the Pre-PegIn inputs on the Bitcoin network when it processes the
        // Ethereum event.
        // ========================================================================

        // Advance before the probes: an unlock prompt or a probe failure
        // belongs to this step, not to the Ethereum registration.
        advanceStep(DepositFlowStep.BROADCAST_PRE_PEGIN);
        setPerVaultSteps(
          vaultAmounts.map(() => DepositFlowStep.BROADCAST_PRE_PEGIN),
        );

        // Ack window, from the gate's live observation. A tab left open across
        // the gate can reopen with too little of the window left for the
        // Pre-PegIn to confirm and be acknowledged; broadcasting then would
        // lock BTC into an HTLC only the refund path releases. One registration
        // tx gives every member the same `createdAt`, so one check covers the
        // batch (same rule as the resume path).
        await assertPrePeginBroadcastAckWindowOpen({
          vaultId: batchRegistration.vaults[0].vaultId as Hex,
          status: registrationInfo.status,
          createdAt: registrationInfo.createdAt,
          offchainParamsVersion: buildConfig.offchainParamsVersion,
        });

        // Position capacity, live, again: the finality gate stretched the
        // window since the registration check to minutes, and a cap lowered or
        // a slot filled meanwhile would let activation redeem the locked BTC
        // instead (same check as the resume path). This batch's registered
        // vaults are counted once, as the batch, not again as in-flight.
        await assertPositionAcceptsBatch({
          stage: "broadcast",
          vaultId: batchRegistration.vaults[0].vaultId as Hex,
          batchVaultIds: batchRegistration.vaults.map(
            (vault) => vault.vaultId as Hex,
          ),
          applicationEntryPoint: selectedApplication as Address,
          depositor: confirmedEthAddress,
          vaultCount: vaultAmounts.length,
          amount: depositAmountTotal,
        });

        // A flow abandoned during the minutes-long gate must not raise an
        // unlock prompt or signing popup (same rule as the resume path).
        signal.throwIfAborted();

        // The wallet may have locked during the gate wait; probe before the
        // signing popup so it fails with liveness copy, not a dead popup.
        await verifyBtcWalletLiveness(confirmedBtcWallet, confirmedBtcAddress, {
          probeConnection: shouldProbeWalletLiveness(
            btcConnector?.connectedWallet?.id,
          ),
        });

        // The inputs were validated before ETH registration; the gate
        // stretched that window to minutes, so re-check before signing. A
        // spent input is terminal for these vaults; a fetch failure is not.
        try {
          await assertUtxosAvailable(
            batchResult.fundedPrePeginTxHex,
            confirmedBtcAddress,
          );
        } catch (err) {
          postGateUtxoFetchFailed = !(err instanceof UtxoNotAvailableError);
          throw err;
        }

        // An abort landing during the probes must not raise the signing popup.
        signal.throwIfAborted();

        // No re-wrap: a wrapper here would replace the service's stage label.
        const prePeginBroadcastTxid = await broadcastPrePeginTransaction({
          unsignedTxHex: batchResult.fundedPrePeginTxHex,
          signal,
          btcWalletProvider: {
            signPsbt: async (psbtHex: string) => {
              const signedPsbtHex = await runCancellableSign(
                confirmedBtcWallet,
                () => {
                  assertDepositIdentity();
                  return confirmedBtcWallet.signPsbt(psbtHex);
                },
              );
              // The next step is the irreversible pushTx, so a late cancel
              // throws before the tx leaves, keeping the records PENDING and
              // resumable (Broadcast CTA).
              throwIfLateCancel(COPY.deposit.errors.prePeginSigningCanceled);
              return signedPsbtHex;
            },
            getPublicKeyHex: () => confirmedBtcWallet.getPublicKeyHex(),
            deriveContextHash: async (appName: string, context: string) => {
              assertDepositIdentity();
              const root = await confirmedBtcWallet.deriveContextHash(
                appName,
                context,
              );
              assertDepositIdentity();
              return root;
            },
            // Object spread drops prototype methods — see forwardDepositApproval.
            ...forwardDepositApproval(confirmedBtcWallet),
          },
          depositorBtcPubkey: batchResult.depositorBtcPubkey,
          expectedUtxos: utxosToExpectedRecord(batchResult.selectedUTXOs),
          depositTerms: batchResult.depositTerms,
          // Every vault in the batch shares this one Pre-PegIn, so any member names it.
          // vaultId is only echoed in the key-mismatch error; nothing stores or keys on it.
          vaultId: batchRegistration.vaults[0].vaultId as Hex,
        });

        // Broadcast succeeded — update pending pegins from PENDING to CONFIRMING
        for (const peginResult of peginResults) {
          updatePendingPeginStatus(
            confirmedEthAddress,
            peginResult.vaultId,
            LocalStorageStatus.CONFIRMING,
          );
        }

        // Per vault (scalar vaultId) so each committed vault has a broadcast
        // milestone that the per-vault stall alert can join against its
        // activation.activated. All siblings share one Pre-PegIn tx/txid.
        for (const peginResult of peginResults) {
          logger.event(TELEMETRY_EVENT.DEPOSIT_BROADCAST_SUCCEEDED, {
            level: "info",
            category: "deposit",
            tags: { vaultId: shortId(peginResult.vaultId) },
            batchId,
            prePeginTxid: shortId(prePeginBroadcastTxid),
            vaultCount: peginResults.length,
          });
          trackEvent(ANALYTICS_EVENT.DEPOSIT_BROADCAST, {
            vault_id: peginResult.vaultId,
          });
        }

        // The mempool now knows our Pre-PegIn spent these outpoints, so the
        // next `/address/<addr>/utxo` fetch will exclude them. Invalidate
        // the cache so a follow-up deposit picks fresh inputs instead of
        // the stale set this one just consumed.
        if (btcAddress) {
          void queryClient.invalidateQueries({
            queryKey: [UTXOS_QUERY_KEY, btcAddress],
          });
        }

        // All vaults share the same Pre-PegIn tx — if broadcast succeeded,
        // all pegins are live on Bitcoin.
        const broadcastedResults = peginResults;

        const provider = findProvider(primaryProvider as Hex);
        if (!provider) {
          throw new Error("Vault provider not found");
        }

        // Best-effort: subsequent gated calls re-derive on cache miss if
        // priming fails. Resolve each vault's frozen gRPC issuer separately;
        // siblings share a provider but the epoch is a per-vault contract.
        const vpBaseUrl = getVpProxyUrl(provider.id);
        try {
          const vpAddress = provider.id as Address;
          for (const r of broadcastedResults) {
            const authPins = await resolveVpAuthPins(
              vpAddress,
              r.vaultId as Hex,
            );
            const peginTxid = stripHexPrefix(r.peginTxHash);
            primeVpTokenRegistry({
              baseUrl: vpBaseUrl,
              peginTxid,
              authAnchorHex,
              providerAddress: vpAddress,
              ...authPins,
              depositorBtcPubkey: batchResult.depositorBtcPubkey,
            });
          }
        } catch (err) {
          logger.warn("Failed to fetch VP pubkey for registry priming", {
            providerId: provider.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }

        // ========================================================================
        // Step 5: WOTS + Payout signing
        // ========================================================================

        advanceStep(DepositFlowStep.AWAIT_BTC_CONFIRMATION);
        setPerVaultSteps(
          broadcastedResults.map(() => DepositFlowStep.AWAIT_BTC_CONFIRMATION),
        );
        // Snapshot the BTC-wait inputs. The Pre-PegIn broadcast txid is the tx
        // that lands on Bitcoin (multi-vault siblings share one broadcast).
        // requiredDepth is pinned to the offchain-params version this deposit
        // registered against — the VP gates on that version's minPrepeginDepth
        // (btc-vault claimer/pegin.rs check_prepegin_depth_and_transition), so
        // a later governance change must not move the displayed target. The
        // panel itself renders at the AWAIT_PAYOUT_TRANSACTIONS step (that's
        // where the minPrepeginDepth wait actually happens); we capture the
        // values here at broadcast time.
        setBtcConfirmationDetail({
          prePeginTxid: prePeginBroadcastTxid,
          requiredDepth: buildConfig.offchainParams.minPrepeginDepth,
          depositIds: broadcastedResults.map((r) => r.vaultId),
        });
        setIsWaiting(true);

        let baseStep: DepositFlowStep = DepositFlowStep.AWAIT_BTC_CONFIRMATION;
        let activePayoutVaultIndex: number | null = null;
        const advanceToDepositorGraph = () => {
          advanceStep(DepositFlowStep.SIGN_DEPOSITOR_GRAPH);
          const vaultIdx = activePayoutVaultIndex;
          if (vaultIdx === null) return;
          setPerVaultSteps((prev) =>
            prev.map((current, index) =>
              index === vaultIdx
                ? DepositFlowStep.SIGN_DEPOSITOR_GRAPH
                : current,
            ),
          );
        };
        const postBroadcastBtcWallet: typeof confirmedBtcWallet &
          Partial<DepositTermsApprover> = {
          ...confirmedBtcWallet,
          // Wallet requests clear the wait state. Polling restores it.
          deriveContextHash: async (appName, context) => {
            const returnStep = baseStep;
            if (baseStep === DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS) {
              advanceStep(DepositFlowStep.SIGN_AUTH_ANCHOR);
            } else if (baseStep === DepositFlowStep.SUBMIT_WOTS_KEYS) {
              advanceStep(DepositFlowStep.SUBMIT_WOTS_KEYS);
            }
            setIsWaiting(false);
            try {
              assertDepositIdentity();
              const root = await confirmedBtcWallet.deriveContextHash(
                appName,
                context,
              );
              assertDepositIdentity();
              return root;
            } finally {
              setIsWaiting(true);
              advanceStep(returnStep);
            }
          },
          signPsbt: async (psbtHex, opts) => {
            // Read the phase before the SDK reports progress.
            const isGraph = payoutClaimersDoneRef.current;
            if (isGraph) {
              advanceToDepositorGraph();
              setPayoutSigningProgress({
                phase: "graph",
                completed: 0,
                total: 1,
              });
            }
            setIsWaiting(false);
            try {
              const signed = await runCancellableSign(
                confirmedBtcWallet,
                () => {
                  assertDepositIdentity();
                  return confirmedBtcWallet.signPsbt(psbtHex, opts);
                },
              );
              throwIfLateCancel(COPY.deposit.errors.payoutSigningCanceled);
              if (isGraph) {
                setPayoutSigningProgress({
                  phase: "graph",
                  completed: 1,
                  total: 1,
                });
              }
              return signed;
            } finally {
              setIsWaiting(true);
            }
          },
          ...(confirmedBtcWallet.signPsbts
            ? {
                signPsbts: async (psbtHexes, opts) => {
                  // Read the phase before the SDK reports progress.
                  const phase = payoutClaimersDoneRef.current
                    ? "graph"
                    : "claimers";
                  if (phase === "graph") {
                    advanceToDepositorGraph();
                    setPayoutSigningProgress({
                      phase,
                      completed: 0,
                      total: psbtHexes.length,
                    });
                  }
                  const stopObserving = observeSigningProgress(
                    confirmedBtcWallet,
                    (tick) => setPayoutSigningProgress({ phase, ...tick }),
                  );
                  setIsWaiting(false);
                  try {
                    const signed = await runCancellableSign(
                      confirmedBtcWallet,
                      () => {
                        assertDepositIdentity();
                        return confirmedBtcWallet.signPsbts!(psbtHexes, opts);
                      },
                    );
                    throwIfLateCancel(
                      COPY.deposit.errors.payoutSigningCanceled,
                    );
                    if (phase === "graph") {
                      setPayoutSigningProgress({
                        phase,
                        completed: psbtHexes.length,
                        total: psbtHexes.length,
                      });
                    }
                    return signed;
                  } finally {
                    setIsWaiting(true);
                    stopObserving();
                  }
                },
              }
            : {}),
          ...forwardDepositApproval(confirmedBtcWallet),
          ...(supportsDepositApproval(confirmedBtcWallet)
            ? {
                approveDepositTerms: async (terms) => {
                  setIsWaiting(false);
                  try {
                    return await confirmedBtcWallet.approveDepositTerms(terms);
                  } finally {
                    setIsWaiting(true);
                  }
                },
              }
            : {}),
        };

        // Track per-vault outcomes so failed lanes don't block healthy siblings
        const wotsFailedVaultIds = new Set<string>();

        const MAX_WOTS_ATTEMPTS = 2;

        baseStep = DepositFlowStep.SUBMIT_WOTS_KEYS;

        const { readyVaultIds, terminalVaultIds } = await waitForWotsReadiness({
          vaults: broadcastedResults.map((result) => ({
            vaultId: result.vaultId,
            peginTxHash: result.peginTxHash,
          })),
          providerAddress: provider.id,
          signal,
        });

        for (const result of broadcastedResults) {
          signal.throwIfAborted();

          if (!readyVaultIds.has(result.vaultId)) {
            recordWarning({
              vaultId: result.vaultId,
              stage: "wots",
              terminal: terminalVaultIds.has(result.vaultId),
              message: terminalVaultIds.has(result.vaultId)
                ? COPY.deposit.warnings.wotsReadinessTerminal(
                    result.vaultIndex + 1,
                  )
                : COPY.deposit.warnings.wotsReadinessTimeout(
                    result.vaultIndex + 1,
                  ),
            });
            wotsFailedVaultIds.add(result.vaultId);
            continue;
          }

          // Mark the current vault being processed so the split-deposit UI
          // can show per-vault progression for the WOTS phase.
          setCurrentVaultIndex(result.vaultIndex);
          advanceStep(DepositFlowStep.SUBMIT_WOTS_KEYS);
          setPerVaultSteps((prev) =>
            prev.map((step, index) =>
              index === result.vaultIndex
                ? DepositFlowStep.SUBMIT_WOTS_KEYS
                : step,
            ),
          );

          let wotsSuccess = false;

          for (let attempt = 1; attempt <= MAX_WOTS_ATTEMPTS; attempt++) {
            try {
              await submitWotsPublicKey({
                vaultId: result.vaultId,
                peginTxHash: result.peginTxHash,
                depositorBtcPubkey: result.depositorBtcPubkey,
                providerAddress: provider.id,
                wotsPublicKeys: perVaultWotsKeys[result.vaultIndex],
                btcWallet: postBroadcastBtcWallet,
                unsignedPrePeginTxHex: batchResult.fundedPrePeginTxHex,
                signal,
              });
              wotsSuccess = true;
              // Mirrors the resume path: the dashboard row polls the VP for
              // `needsWotsKey` and would keep offering "Submit WOTS Key" until
              // the daemon advances. App-scoped, so it survives this modal.
              markWotsSubmitted(result.vaultId);
              setPerVaultSteps((prev) =>
                prev.map((step, index) =>
                  index === result.vaultIndex
                    ? DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS
                    : step,
                ),
              );
              break;
            } catch (error) {
              // Re-throw abort errors so they're suppressed by the outer catch
              if (signal.aborted) throw error;
              // The depositor cancelled a held device wait: stop instead of
              // retrying (or moving to the next vault) into the same prompt.
              if (deviceCancelSettledRef.current) throw error;

              if (attempt < MAX_WOTS_ATTEMPTS) {
                // submitWotsPublicKey is idempotent — if the VP already accepted
                // the key but the response was lost, the retry will detect that
                // the VP moved past the WOTS stage and return early.
                logger.warn(
                  `[Multi-Vault] WOTS submission failed for vault ${result.vaultId}, retrying (attempt ${attempt}/${MAX_WOTS_ATTEMPTS})`,
                );
                continue;
              }

              const errorMsg = postRegistrationWalletErrorMessage(
                error,
                String(error),
              );
              recordWarning({
                vaultId: result.vaultId,
                stage: "wots",
                terminal: false,
                message: COPY.deposit.warnings.wotsSubmissionFailed(
                  result.vaultIndex + 1,
                  errorMsg,
                ),
              });
              logger.error(error, {
                // Tagged so the Sentry-side cancellation drop keeps it: the
                // loop continues to the next vault, so a rejected prompt here
                // leaves THIS vault without its WOTS key while the deposit
                // proceeds. That partial state is the reportable event even
                // though the cause is a user cancellation.
                tags: { partialFailure: "multi-vault" },
                data: {
                  context: "[Multi-Vault] Failed to submit WOTS key for vault",
                  vaultId: result.vaultId,
                },
              });
            }
          }

          if (!wotsSuccess) {
            wotsFailedVaultIds.add(result.vaultId);
          }
        }

        // ========================================================================
        // Step 5b: Sign Payout Transactions
        // ========================================================================

        baseStep = DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS;
        advanceStep(DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS);
        setCurrentVaultIndex(null);

        const payoutCandidateResults = broadcastedResults.filter(
          (result) => !wotsFailedVaultIds.has(result.vaultId),
        );

        setPerVaultSteps((prev) =>
          prev.map((step, index) =>
            payoutCandidateResults.some((result) => result.vaultIndex === index)
              ? DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS
              : step,
          ),
        );

        const {
          readyVaultIds: payoutReadyVaultIds,
          terminalVaultIds: payoutTerminalVaultIds,
        } = await waitForPayoutReadiness({
          vaults: payoutCandidateResults.map((result) => ({
            vaultId: result.vaultId,
            peginTxHash: result.peginTxHash,
          })),
          providerAddress: provider.id,
          signal,
        });

        for (let vi = 0; vi < broadcastedResults.length; vi++) {
          const result = broadcastedResults[vi];

          signal.throwIfAborted();

          // A settled user cancel stops the loop: the next iteration would
          // prompt the device again (its presign resumes the held approval,
          // or re-runs the ceremony) seconds after the user asked to stop.
          // Remaining vaults are left unattempted (no warning), not failed.
          // Backstop only: the settle rejects into the catch below, whose
          // break is the operative stop.
          if (deviceCancelSettledRef.current) break;

          // Skip vaults whose WOTS key submission failed — the VP won't have
          // the keys needed, so payout signing would timeout.
          if (wotsFailedVaultIds.has(result.vaultId)) continue;

          if (!payoutReadyVaultIds.has(result.vaultId)) {
            if (payoutTerminalVaultIds.has(result.vaultId)) {
              recordWarning({
                vaultId: result.vaultId,
                stage: "payout",
                terminal: true,
                message: COPY.deposit.warnings.payoutReadinessTerminal(
                  result.vaultIndex + 1,
                ),
              });
            }
            setPerVaultSteps((prev) =>
              prev.map((step, index) =>
                index === vi ? DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS : step,
              ),
            );
            continue;
          }

          try {
            activePayoutVaultIndex = vi;
            setCurrentVaultIndex(vi);
            advanceStep(DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS);
            setPerVaultSteps((prev) =>
              prev.map((step, index) =>
                index === vi ? DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS : step,
              ),
            );
            setIsWaiting(true);
            payoutClaimersDoneRef.current = false;

            await signAndSubmitPayouts({
              vaultId: result.vaultId,
              peginTxHash: result.peginTxHash,
              depositorBtcPubkey: result.depositorBtcPubkey,
              providerBtcPubKey: provider.btcPubKey,
              registeredPayoutScriptPubKey:
                btcAddressToScriptPubKeyHex(confirmedBtcAddress),
              btcWallet: postBroadcastBtcWallet,
              depositorEthAddress: confirmedEthAddress,
              unsignedPrePeginTxHex: batchResult.fundedPrePeginTxHex,
              depositTerms: batchResult.depositTerms,
              signal,
              onProgress: (p) => {
                if (!p) return;
                setPayoutSigningProgress(p);
                const nextStep = payoutSigningStep(p.phase);
                advanceStep(nextStep);
                setPerVaultSteps((prev) =>
                  prev.map((step, index) => (index === vi ? nextStep : step)),
                );
                payoutClaimersDoneRef.current =
                  p.total > 0 && p.completed >= p.total;
              },
            });

            advanceStep(DepositFlowStep.AWAIT_VP_VERIFICATION);
            setPerVaultSteps((prev) =>
              prev.map((step, index) =>
                index === vi ? DepositFlowStep.AWAIT_VP_VERIFICATION : step,
              ),
            );
          } catch (error) {
            // If the user cancelled, stop immediately — don't continue with other vaults
            if (signal.aborted) throw error;

            // A settled self-cancel is a stop, not a per-vault failure: mark
            // THIS vault cancelled and end the loop. Routine drop-off — no
            // partial-failure telemetry.
            if (deviceCancelSettledRef.current) {
              // ResumeSignContent reads this to withhold its mount auto-run —
              // the handoff must not re-prompt the device after the cancel.
              markPayoutSignCanceled(result.vaultId);
              recordWarning({
                vaultId: result.vaultId,
                stage: "payout",
                terminal: false,
                message: COPY.deposit.warnings.payoutSigningCanceled(
                  result.vaultIndex + 1,
                ),
              });
              // Post-loop invariant: unsigned vaults rest at the payout wait,
              // not the mid-signing step onProgress last set.
              setPerVaultSteps((prev) =>
                prev.map((step, index) =>
                  index === vi
                    ? DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS
                    : step,
                ),
              );
              break;
            }

            if (isPayoutReadinessTimeout(error)) {
              setPerVaultSteps((prev) =>
                prev.map((step, index) =>
                  index === vi
                    ? DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS
                    : step,
                ),
              );
              continue;
            }

            const errorMsg = postRegistrationWalletErrorMessage(
              error,
              String(error),
            );
            recordWarning({
              vaultId: result.vaultId,
              stage: "payout",
              terminal: false,
              message: COPY.deposit.warnings.payoutSigningFailed(
                result.vaultIndex + 1,
                errorMsg,
              ),
            });
            logger.error(error, {
              // See the WOTS site above: the loop continues, so a rejected
              // prompt leaves this vault under-signed while the deposit
              // proceeds. Exempt from the cancellation drop.
              tags: { partialFailure: "multi-vault" },
              data: {
                context:
                  "[Multi-Vault] Failed to sign or submit payouts for vault",
                vaultId: result.vaultId,
                providerAddress: provider.id,
              },
            });
            // Post-loop invariant: unsigned vaults rest at the payout wait,
            // not the mid-signing step onProgress last set.
            setPerVaultSteps((prev) =>
              prev.map((step, index) =>
                index === vi ? DepositFlowStep.AWAIT_PAYOUT_TRANSACTIONS : step,
              ),
            );
            // Continue with other vaults
          } finally {
            activePayoutVaultIndex = null;
          }
        }

        setPayoutSigningProgress(null);
        setCurrentVaultIndex(null);

        // Inline payout signing is best-effort. Signed vaults are left at
        // AWAIT_VP_VERIFICATION, while vaults still waiting on payout prep stay
        // at AWAIT_PAYOUT_TRANSACTIONS. The in-modal continuation view polls
        // each vault and drives any remaining payout signing + activation.
        setIsWaiting(true);

        // Snapshot the warnings into hook state so the UI can show them
        // post-completion. (Returning them in the result alone isn't
        // enough — `DepositSignContent` reads from the hook, not the
        // return value, for everything else.)
        if (warnings.length > 0) {
          setLastWarnings([...warnings]);
        }

        // Return result
        return {
          pegins: peginResults,
          batchId,
          warnings: warnings.length > 0 ? warnings : undefined,
        };
      } catch (err: unknown) {
        // The primed registry entries stay on every exit, a cancel included:
        // the depositor may close the flow during the long deposit wait and
        // finish from the dashboard, and only the cached login lets that
        // presign reuse the approval the device still holds. A fresh login
        // derives on the device, which clears it. The cache is in memory
        // only, so a reload or a closed tab drops it; activation releases it.

        // Don't show error if flow was aborted (user intentionally closed modal)
        if (!signal.aborted) {
          // A canceled app wait rejects with DEVICE_WRONG_APP once the wait
          // was announced; after the settle that is our cancel, not a
          // wrong-app failure.
          const selfCanceled =
            deviceCancelSettledRef.current &&
            (isUserCancellation(err) || isDeviceWrongAppError(err));
          // A settled self-cancel gets its own copy — the generic mapper reads
          // the wallet's CONNECTION_REJECTED as "You rejected the request",
          // which misattributes it. Post-registration copy names the Retry
          // offered below; pre-registration copy names no button (none is).
          // Post-registration mapping adds the spent-input terminal callout.
          const content: DepositErrorContent = selfCanceled
            ? registeredVaultIds !== null
              ? {
                  title:
                    COPY.deposit.errors.signingCanceledAfterRegistration.title,
                  body: COPY.deposit.errors.signingCanceledAfterRegistration
                    .body,
                }
              : {
                  title: COPY.deposit.errors.signingCanceled.title,
                  body: COPY.deposit.errors.signingCanceled.body,
                }
            : registeredVaultIds !== null
              ? mapDepositErrorAfterRegistration(err)
              : // Submitted, but the wait ended without an answer: it can
                // still confirm, and a new deposit would register twice.
                registrationSubmitted && isTransientReceiptWaitError(err)
                ? COPY.deposit.errors.registrationUnconfirmed
                : mapDepositError(err);
          if (content === COPY.deposit.errors.peginFeeChanged) {
            void queryClient.invalidateQueries({
              queryKey: [DEPOSIT_PEGIN_FEE_QUERY_KEY],
            });
          }
          // The flow's allow-list answer is fresher than the form's cached
          // one, which can still read "allowed" (or nothing, failing open):
          // re-read it so the form blocks the depositor it just refused.
          if (content === COPY.deposit.errors.depositorNotAllowListed) {
            void queryClient.invalidateQueries({
              queryKey: [DEPOSITOR_ALLOWED_QUERY_KEY],
            });
          }
          // Post-registration the vaults are on-chain, so a self-cancel, a
          // mapped resumable bucket (device trouble, wallet reject, sign
          // failure), a wallet that locked during the gate or a UTXO re-check
          // that could not reach the mempool offers the in-modal resume.
          if (
            registeredVaultIds !== null &&
            (selfCanceled ||
              isResumableDepositError(content) ||
              err instanceof BtcWalletLivenessError ||
              postGateUtxoFetchFailed)
          ) {
            setResumableVaultIds(registeredVaultIds);
          }
          setError(content);
          logger.error(err, {
            tags: { depositStep: DepositFlowStep[currentStepRef.current] },
            data: {
              context: "Multi-vault deposit flow error",
              ...(err instanceof VpResponseValidationError && {
                detail: err.detail,
              }),
            },
          });
        }
        // Surface any warnings collected before the error (e.g. a failed
        // `addPendingPegin` write that came BEFORE a broadcast failure)
        // so the user sees both the error AND the localStorage warning.
        if (warnings.length > 0) {
          setLastWarnings([...warnings]);
        }
        return null;
      } finally {
        setRetryDeposit(null);
        setProcessing(false);
        if (!signal.aborted) {
          setCurrentVaultIndex(null);
        }
        abortControllerRef.current = null;
      }
    }, [
      advanceStep,
      runCancellableSign,
      throwIfLateCancel,
      gate,
      vaultAmounts,
      depositAmountSats,
      mempoolFeeRate,
      btcWalletProvider,
      btcConnector?.connectedWallet?.id,
      walletAccount,
      depositorEthAddress,
      selectedApplication,
      selectedProviders,
      quotedCommissionBps,
      quotedPeginFeeWei,
      vaultProviderBtcPubkey,
      vaultKeeperBtcPubkeys,
      universalChallengerBtcPubkeys,
      config,
      minDeposit,
      maxDeposit,
      btcAddress,
      spendableUTXOs,
      isUTXOsLoading,
      utxoError,
      findProvider,
      queryClient,
    ]);

  const cancelDeviceSign = useCallback(() => {
    // Cancel the ceremony on the provider that started it — never the live
    // prop, which a mid-prompt wallet swap can replace.
    const provider = deviceSignProviderRef.current;
    if (!deviceSignActiveRef.current) return;
    if (!supportsCancelSigning(provider)) return;
    deviceCancelRequestedRef.current = true;
    setDeviceCancelRequested(true);
    // Device-only cancel (aborting the flow controller reads as a closed
    // modal). Settles at the next device exchange boundary: pre-broadcast =
    // "Signing canceled" callout; post-broadcast payout stage = cancelled
    // warning and the loop stops.
    provider.cancelSigning();
  }, []);

  // The wait panel's Cancel ends a held device-app wait on the provider; the
  // held operation then rejects with DEVICE_WRONG_APP, which is not a user
  // cancellation. Recording the settle here is what makes the multi-vault
  // loops stop instead of prompting the next vault for the same app.
  const markDeviceWaitCanceled = useCallback(() => {
    deviceCancelSettledRef.current = true;
  }, []);

  // The ref is only ever set/cleared together with the `deviceSignActive`
  // state, so this render read stays in sync.
  const canCancelDeviceSign =
    deviceSignActive && supportsCancelSigning(deviceSignProviderRef.current);

  return {
    executeDeposit,
    abort,
    currentStep,
    currentVaultIndex,
    processing,
    error,
    retryDeposit,
    resumableVaultIds,
    /** Soft warnings from the most recent flow (empty until completion). */
    lastWarnings,
    isWaiting,
    payoutSigningProgress,
    peginSigningProgress,
    perVaultSteps,
    btcConfirmationDetail,
    ethConfirmationDetail,
    registrationWait,
    canCancelDeviceSign,
    deviceCancelRequested,
    cancelDeviceSign,
    markDeviceWaitCanceled,
  };
}
