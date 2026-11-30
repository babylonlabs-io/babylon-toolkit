/**
 * Custom hook for vault actions (broadcast, activation)
 */

import {
  ensureHexPrefix,
  forwardDepositApproval,
  forwardDeriveContextHash,
  isRegisteredVaultVersionMismatchError,
  stripHexPrefix,
  supportsDepositApproval,
  verifyRegisteredVaultVersions,
  type DepositTerms,
} from "@babylonlabs-io/ts-sdk/tbv/core";
import {
  OnChainBtcVaultStatus,
  vpTokenRegistry,
} from "@babylonlabs-io/ts-sdk/tbv/core/clients";
import { canonicalizeBtcPubkey } from "@babylonlabs-io/ts-sdk/tbv/core/primitives";
import {
  activationDeadlineBlocksRemaining,
  validateSecretAgainstHashlock,
} from "@babylonlabs-io/ts-sdk/tbv/core/services";
import { calculateBtcTxHash } from "@babylonlabs-io/ts-sdk/tbv/core/utils";
import {
  getSharedWagmiConfig,
  useChainConnector,
} from "@babylonlabs-io/wallet-connector/btc-eth";
import { useEffect, useRef, useState } from "react";
import type { Hex } from "viem";
import { getAccount, getWalletClient, switchChain } from "wagmi/actions";

import { getMempoolApiUrl } from "@/clients/btc/config";
import { provePeginSpendsHtlc } from "@/clients/btc/outspend";
import {
  composeGateState,
  isActivateAndRedeemBlocked,
  isActivationBlocked,
  type ProtocolGateState,
} from "@/components/shared/protocolStatus";
import { getETHChain } from "@/config/network";
import { COPY } from "@/copy";
import { useBtcAction } from "@/hooks/useBtcAction";
import { useProtocolGateState } from "@/hooks/useProtocolGate";
import { logger } from "@/infrastructure";
import { ANALYTICS_EVENT, trackEvent } from "@/infrastructure/analytics";
import {
  captureFunnelFailure,
  shortId,
  TELEMETRY_EVENT,
  TELEMETRY_STAGE,
} from "@/infrastructure/telemetryEvents";
import {
  waitForEthRegistrationDepth,
  type RegistrationDepthProgress,
} from "@/services/vault/ethConfirmationGate";
import {
  deadlineHead,
  readHeadBlock,
  type HeadBlock,
} from "@/services/vault/headBlock";
import { assertPrePeginBroadcastAckWindowOpen } from "@/services/vault/prePeginBroadcastAckWindow";
import { ACTIVATION_INCLUSION_MARGIN_BLOCKS } from "@/utils/activationDeadline";
import {
  activationFloorBlocksRemaining,
  activationFloorMinutesRemaining,
} from "@/utils/activationFloor";
import {
  ActivationNotPossibleError,
  ActivationPausedError,
  classifyActivationFailure,
  ContractError,
  DepositorWalletMismatchError,
  isTerminalActivationError,
  isVaultRecordEmptyError,
  mapResumeBroadcastError,
  SendOutcomeUnknownError,
  WithdrawUnconfirmedError,
  type ActivationFailureKind,
  type DepositErrorContent,
} from "@/utils/errors";
import { chainMatchesFrame } from "@/utils/errors/causeChain";
import { assertVaultCoreVersionSupported } from "@/utils/vaultCoreVersionSupport";

import { getVaultFromChainWithGrace } from "../../clients/eth-contract/btc-vault-registry/query";
import { getOnChainPauseState } from "../../clients/eth-contract/pause-state/query";
import {
  getProtocolParamsReader,
  getVaultRegistryReader,
} from "../../clients/eth-contract/sdk-readers";
import type { TransactionResult } from "../../clients/eth-contract/transactionFactory";
import {
  ContractStatus,
  getNextLocalStatus,
  PeginAction,
  type LocalStorageStatus,
} from "../../models/peginStateMachine";
import {
  assertUtxosAvailable,
  broadcastPrePeginTransaction,
  fetchVaultById,
} from "../../services/vault";
import { assertActivationFollowsConstructionOrder } from "../../services/vault/activationOrder";
import type { ActivationRedeemReason } from "../../services/vault/activationRedeemReason";
import { activationRedeemReasonFromReveal } from "../../services/vault/activationRedeemReasonFromReveal";
import { appendActivationRevertNotice } from "../../services/vault/activationRevertNotice";
import { assertResumePositionCapacity } from "../../services/vault/positionCapacity";
import {
  rebuildDepositTerms,
  verifyResumeHtlcOutputs,
} from "../../services/vault/rebuildDepositTerms";
import { resolveFundedTxFeeAndUtxos } from "../../services/vault/resolveFundedTxFee";
import {
  activateVaultWithSecret,
  activateVaultWithSecretAndRedeem,
  activationAddedCollateral,
  activationRedeemedForDepositor,
} from "../../services/vault/vaultActivationService";
import {
  assertConnectedDepositorBtcKey,
  utxosToExpectedRecord,
} from "../../services/vault/vaultPeginBroadcastService";
import {
  verifyResumeParticipantKeys,
  verifyResumePayoutScripts,
} from "../../services/vault/verifyResumeParticipantKeys";
import type { PendingPeginRequest } from "../../storage/peginStorage";
import {
  shouldProbeWalletLiveness,
  verifyBtcWalletLiveness,
} from "../../utils/btc";

export interface BroadcastPrePeginParams {
  vaultId: Hex;
  /**
   * Every vault this Pre-PegIn commits, including `vaultId`. The broadcast
   * funds all of them, so the position-capacity check sizes the whole batch.
   * Indexer-derived, so verified rather than trusted: every listed vault must
   * be registered on chain to this Pre-PegIn, depositor and application, or
   * the broadcast is refused, and the vaults found must hold every HTLC
   * output of the transaction.
   */
  batchVaultIds: readonly Hex[];
  /**
   * ETH address selected for this action. It must match the live wallet and
   * the depositor registered on chain before signing.
   */
  depositorEthAddress: string;
  pendingPegin?: PendingPeginRequest;
  updatePendingPeginStatus?: (
    vaultId: string,
    status: LocalStorageStatus,
  ) => void;
  /**
   * Drop the local pending entry when a confirmed on-chain version
   * mismatch makes it permanently un-broadcastable. Mirrors the inline
   * deposit path's cleanup so the UI stops surfacing a Broadcast button
   * that will always fail and the selectedUTXOs are freed.
   */
  removePendingPegin?: (vaultId: string) => void;
  onRefetchActivities: () => void;
  /** `confirmedVaultIds` is the chain-verified set the capacity check funded. */
  onShowSuccessModal: (outcome: { confirmedVaultIds: readonly Hex[] }) => void;
}

export interface ActivateVaultParams {
  /** Derived vault ID: keccak256(abi.encode(peginTxHash, depositor)) */
  vaultId: Hex;
  /** HTLC secret hex entered by the user (with or without 0x prefix) */
  secretHex: string;
  /** Depositor's ETH address */
  depositorEthAddress: string;
  /**
   * Withdraw mode: call `activateVaultWithSecretAndRedeem`. Only a protocol
   * pause blocks it; the deadline margin applies unless the PegIn is proven
   * to have spent the HTLC; the order and floor gates never apply.
   */
  redeemImmediately?: boolean;
  /**
   * Vault IDs believed to share this Pre-PegIn. Discovery is untrusted: the
   * activation guard re-reads every candidate from chain and fails closed when
   * a lower HTLC index is absent.
   */
  siblingVaultIds?: readonly Hex[];
  pendingPegin?: PendingPeginRequest;
  /**
   * Stores CONFIRMED on `pendingPegin` once the reveal lands. A normal
   * activation the registry redeemed for the depositor passes the `"returned"`
   * outcome in that same write, and a Withdraw passes `"withdrawn"`.
   */
  updatePendingPeginStatus?: (
    vaultId: string,
    status: LocalStorageStatus,
    activationOutcome?: PendingPeginRequest["activationOutcome"],
  ) => void;
  onRefetchActivities: () => void;
  /** What the reveal receipt proves. A receipt with neither log is an activation into an application other than the Aave adapter. */
  onShowSuccessModal: (outcome: {
    /** The receipt carries the adapter's `CollateralAdded` log for this vault. */
    collateralAdded: boolean;
    /** The receipt carries the registry's `VaultClaimableBy` log for the depositor's on-chain BTC key. */
    redeemed: boolean;
    /** Why a normal activation was returned; null otherwise. */
    reason: ActivationRedeemReason | null;
  }) => void;
}

export interface UseVaultActionsReturn {
  // Broadcast state
  broadcasting: boolean;
  /**
   * Broadcast failure, already classified into user-facing copy. Mapped at the
   * catch site rather than stored as a string, so typed errors reach the
   * mapper with their prototype intact.
   */
  broadcastError: DepositErrorContent | null;
  /**
   * Live Ethereum confirmation depth while the finality gate holds a resume
   * broadcast. `null` outside that window — which is the overwhelmingly common
   * case, since a resumed deposit is usually long past the required depth.
   */
  ethConfirmationDetail: RegistrationDepthProgress | null;
  handleBroadcast: (params: BroadcastPrePeginParams) => Promise<void>;
  // Activation state
  activating: boolean;
  activationError: string | null;
  /** True when no retry can change the activation failure (a passed deadline, an EXPIRED vault, an endpoint that cannot run the activation check) — no Retry. */
  activationErrorTerminal: boolean;
  /**
   * True when the wallet refused the reveal as "nonce too low" but may have
   * broadcast it — a status-unknown warning, not a failure, and no Retry.
   */
  activationOutcomeUnknown: boolean;
  /** What kind of failure `activationError` is; `null` when there is none. */
  activationFailureKind: ActivationFailureKind | null;
  handleActivation: (params: ActivateVaultParams) => Promise<void>;
}

/**
 * Custom hook for vault actions (broadcast)
 */
/**
 * Marks an activation abort caused by an unreadable activation floor. Carried on
 * `Error.name` rather than a shared flag so the catch block classifies the error
 * that actually propagated — see `onFloorReadFailure`.
 */
const FLOOR_UNAVAILABLE_ERROR_NAME = "ActivationFloorUnavailableError";

export function useVaultActions(): UseVaultActionsReturn {
  const gate = useProtocolGateState();

  // Broadcast state
  const [broadcasting, setBroadcasting] = useState(false);
  const [broadcastError, setBroadcastError] =
    useState<DepositErrorContent | null>(null);
  const [ethConfirmationDetail, setEthConfirmationDetail] =
    useState<RegistrationDepthProgress | null>(null);

  // Activation state
  const [activating, setActivating] = useState(false);
  const [activationError, setActivationError] = useState<string | null>(null);
  const [activationErrorTerminal, setActivationErrorTerminal] = useState(false);
  const [activationOutcomeUnknown, setActivationOutcomeUnknown] =
    useState(false);
  const [activationFailureKind, setActivationFailureKind] =
    useState<ActivationFailureKind | null>(null);

  // Track mount: both handleBroadcast and handleActivation await slow
  // on-chain work and then setState. The consumer (Resume*Content inside
  // the deposit modal) can unmount mid-flight; without this guard those
  // post-await setters fire on an unmounted component.
  const mountedRef = useRef(true);
  // Cancels an in-flight broadcast. `mountedRef` only suppresses setState — it
  // does not stop the flow, and the Ethereum finality gate can hold
  // `handleBroadcast` for ~1.6 min, which is ample time for the user to close
  // the modal. Without this the abandoned flow would carry on and raise a BTC
  // wallet popup with no UI behind it.
  const broadcastAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    mountedRef.current = true; // reset on remount (StrictMode setup→cleanup→setup)
    return () => {
      mountedRef.current = false;
      // Abort on real unmount only. StrictMode re-runs the effect synchronously
      // in the same task, so this microtask fires after the remount has already
      // set mountedRef back to true — matching useDepositFlow's abort seam.
      queueMicrotask(() => {
        if (!mountedRef.current) {
          broadcastAbortRef.current?.abort();
          broadcastAbortRef.current = null;
        }
      });
    };
  }, []);

  // Connectors
  const { requireBtcWallet } = useBtcAction();
  const btcConnector = useChainConnector("BTC");

  /**
   * Handle broadcasting BTC transaction
   */
  const handleBroadcast = async (params: BroadcastPrePeginParams) => {
    const {
      vaultId,
      batchVaultIds,
      depositorEthAddress,
      pendingPegin,
      updatePendingPeginStatus,
      removePendingPegin,
      onRefetchActivities,
      onShowSuccessModal,
    } = params;

    if (!requireBtcWallet()) {
      setBroadcastError(COPY.deposit.errors.walletNotConnected);
      return;
    }

    setBroadcasting(true);
    setBroadcastError(null);

    const abortController = new AbortController();
    broadcastAbortRef.current = abortController;
    const { signal } = abortController;

    try {
      // Fetch vault data from GraphQL
      const vault = await fetchVaultById(vaultId);

      if (!vault) {
        throw new Error(COPY.deposit.errors.vaultNotFound);
      }

      if (vault.status !== ContractStatus.PENDING) {
        throw new Error(
          COPY.deposit.errors.cannotBroadcastInState(
            ContractStatus[vault.status],
          ),
        );
      }

      const graphqlUnsignedTxHex = vault.unsignedPrePeginTx;

      // Prefer the locally stored transaction when available, while keeping the
      // indexer comparison as a sanity check for drift or substitution.
      const localUnsignedTxHex = pendingPegin?.unsignedTxHex;
      if (
        localUnsignedTxHex &&
        stripHexPrefix(localUnsignedTxHex).toLowerCase() !==
          stripHexPrefix(graphqlUnsignedTxHex).toLowerCase()
      ) {
        throw new Error(COPY.deposit.errors.prePeginIndexerTxMismatch);
      }

      const unsignedTxHex = localUnsignedTxHex || graphqlUnsignedTxHex;

      // prePeginTxHash on-chain commits to all inputs/outputs — any tx
      // substitution between build and broadcast produces a different hash.
      //
      // Uses the grace variant: this runs ahead of the finality gate below, so
      // unlike the reads after it, it gets no protection from the gate's own
      // empty-read tolerance. Resuming seconds after a registration is the
      // documented #1835 repro.
      const onChainVault = await getVaultFromChainWithGrace(vaultId, signal);
      // Fail closed before any signing when this build's WASM can't
      // construct the vault's stamped graph version (e.g. an old deployed
      // build resuming a vault registered after a protocol version bump).
      await assertVaultCoreVersionSupported(onChainVault.vaultCoreVersion);
      const computedHash = calculateBtcTxHash(unsignedTxHex);
      if (
        computedHash.toLowerCase() !== onChainVault.prePeginTxHash.toLowerCase()
      ) {
        throw new Error(COPY.deposit.errors.prePeginIntegrityMismatch);
      }

      // Gate on a fresh on-chain status read. The GraphQL pre-check above is
      // an indexer/Redis value that can lag the chain; if a vault has moved
      // off PENDING since the indexer last refreshed, signing+broadcasting
      // here would lock BTC into a flow that can no longer activate normally.
      // Compare AND label against `OnChainBtcVaultStatus` (not the app-side
      // `ContractStatus`, which reassigns the contract's Expired(4) to the
      // indexer-only LIQUIDATED and would mislabel on-chain Expired).
      if (onChainVault.status !== OnChainBtcVaultStatus.PENDING) {
        const label =
          OnChainBtcVaultStatus[onChainVault.status] ??
          `UNKNOWN(${onChainVault.status})`;
        throw new Error(
          COPY.deposit.errors.cannotBroadcastInOnChainState(label),
        );
      }

      // Ethereum finality gate. Same rule as the inline deposit flow: the
      // Pre-PegIn must not be broadcast while the registration is still
      // reorg-exposed, or a reorg leaves the BTC locked in an HTLC whose vault
      // record no longer exists. Depth comes from `createdAt` (the ETH block
      // the registration mined at), which needs no transaction hash — the
      // reason this works on a cross-device resume with no local record.
      //
      // Deliberately ahead of the wallet-liveness probe and everything after
      // it: no popup, no UTXO read and no signing should happen for a deposit
      // we may refuse to broadcast.
      //
      // Runs unconditionally, with no "already deep enough" shortcut computed
      // from the `createdAt` read above. A shortcut would authorise the
      // broadcast from a vault reading taken several RPC round-trips earlier
      // and never look at the registry again; the wait re-reads live vault
      // state and hands back the observation the status check below uses. For
      // an already-final deposit — nearly every resume — it costs one extra
      // contract read and returns without polling or rendering a counter.
      let finalBasicInfo;
      try {
        ({ basicInfo: finalBasicInfo } = await waitForEthRegistrationDepth({
          vaultIds: [vaultId],
          // Publish only while the gate is actually holding. An already-final
          // deposit reports its (large) depth once on the way out, and
          // rendering that would flash a nonsensical "50000 of 8" counter.
          onProgress: (progress) => {
            if (progress.confirmations < progress.required) {
              setEthConfirmationDetail(progress);
            }
          },
          signal,
        }));
      } finally {
        if (mountedRef.current) setEthConfirmationDetail(null);
      }

      // The modal can be dismissed during a wait that spans minutes. Stop here
      // rather than surfacing a BTC wallet popup for a flow whose UI is gone.
      if (signal.aborted) return;

      // The PENDING gate above read pre-wait state and the wait can span
      // minutes. `prePeginTxHash` cannot go stale — vaultId commits to it, so
      // any re-mined registration under this id carries the same hash — but
      // `status` can, so re-assert it on the post-wait observation.
      if (finalBasicInfo.status !== OnChainBtcVaultStatus.PENDING) {
        const label =
          OnChainBtcVaultStatus[finalBasicInfo.status] ??
          `UNKNOWN(${finalBasicInfo.status})`;
        throw new Error(
          COPY.deposit.errors.cannotBroadcastInOnChainState(label),
        );
      }

      // Ack window, from the same post-wait observation. A Pre-PegIn that
      // cannot be confirmed and acknowledged before the deadline would lock
      // BTC into an HTLC only the refund path releases, so refuse here —
      // still ahead of every wallet prompt.
      await assertPrePeginBroadcastAckWindowOpen({
        vaultId,
        status: finalBasicInfo.status,
        createdAt: finalBasicInfo.createdAt,
        offchainParamsVersion: onChainVault.offchainParamsVersion,
      });
      if (signal.aborted) return;

      // Position capacity, from the same post-wait observation. Activation
      // runs the application's size check per vault and redeems on failure,
      // so a batch the position can no longer take — counting the depositor's
      // other registered, unactivated vaults, read from chain — would lock BTC
      // only to send it back through a payout. The refusal comes before this
      // attempt broadcasts anything or prompts the wallet; it cannot recall a
      // Pre-PegIn another device already broadcast while the on-chain status
      // still reads PENDING. The batch is sized from the hash-checked
      // transaction's HTLC outputs. Refuse an incomplete batch, an unavailable
      // check, or a vault registered to another Pre-PegIn, depositor or
      // application.
      const fundedVaultIds = await assertResumePositionCapacity({
        vaultId,
        target: {
          depositor: finalBasicInfo.depositor,
          amount: finalBasicInfo.amount,
          applicationEntryPoint: finalBasicInfo.applicationEntryPoint,
          prePeginTxHash: onChainVault.prePeginTxHash,
          htlcVout: onChainVault.htlcVout,
        },
        unsignedTxHex,
        batchVaultIds,
      });
      if (signal.aborted) return;

      // Presign refuses a non-standard payout script only after broadcast, so
      // check every funded vault here, in one batch.
      await verifyResumePayoutScripts({ vaultIds: fundedVaultIds });
      if (signal.aborted) return;

      // Get BTC wallet provider
      const btcWalletProvider = btcConnector?.connectedWallet?.provider;
      const connectedBtcAddress =
        btcConnector?.connectedWallet?.account?.address;
      if (!btcWalletProvider || !connectedBtcAddress) {
        throw new Error(
          "BTC wallet not connected. Please reconnect your wallet.",
        );
      }

      // Bind both wallets to the contract record. Indexer identity is untrusted.
      // The PSBT uses the on-chain key. An empty key is a malformed record.
      const depositorBtcPubkey = stripHexPrefix(
        finalBasicInfo.depositorBtcPubKey,
      );
      if (!depositorBtcPubkey) {
        throw new Error(COPY.deposit.errors.depositorBtcKeyMissing);
      }
      const assertDepositorEthWallet = () => {
        signal.throwIfAborted();
        const connectedDepositor = getAccount(getSharedWagmiConfig()).address;
        if (!connectedDepositor) {
          throw new Error(COPY.deposit.errors.ethWalletNotConnected);
        }
        if (
          connectedDepositor.toLowerCase() !==
            finalBasicInfo.depositor.toLowerCase() ||
          connectedDepositor.toLowerCase() !== depositorEthAddress.toLowerCase()
        ) {
          throw new DepositorWalletMismatchError({
            vaultId,
            expectedDepositor: finalBasicInfo.depositor,
            connectedDepositor,
          });
        }
      };
      const assertDepositorBtcWallet = () =>
        assertConnectedDepositorBtcKey({
          btcWalletProvider,
          depositorBtcPubkey,
          vaultId,
        });
      const assertDepositorWallet = async () => {
        signal.throwIfAborted();
        await assertDepositorBtcWallet();
        assertDepositorEthWallet();
      };

      // The wallet may have locked since the action started. Probe it with a
      // round-trip before any signing (a cached `getAddress()` would not reveal
      // a lock) so a locked/changed wallet fails fast with an actionable error
      // instead of a silent no-op (no signing popup appears).
      await verifyBtcWalletLiveness(btcWalletProvider, connectedBtcAddress, {
        probeConnection: shouldProbeWalletLiveness(
          btcConnector?.connectedWallet?.id,
        ),
      });

      // Check the depositor wallets after the probe. A locked wallet then gets
      // the liveness error, not a failed public-key read.
      await assertDepositorWallet();

      // Get depositor's BTC address for UTXO validation
      const depositorAddress = await btcWalletProvider.getAddress();

      // Validate UTXOs are still available BEFORE asking user to sign.
      // This prevents wasted signing effort if UTXOs have been spent
      // by unrelated transactions.
      await assertUtxosAvailable(unsignedTxHex, depositorAddress);

      // The registered hash binds the transaction. The wallet checks bind its
      // depositor. Also check local build versions when they belong to this
      // transaction. Resume without a local record uses the contract checks.
      const buildOffchainParamsVersion =
        pendingPegin?.buildOffchainParamsVersion;
      const buildAppVaultKeepersVersion =
        pendingPegin?.buildAppVaultKeepersVersion;
      const buildUniversalChallengersVersion =
        pendingPegin?.buildUniversalChallengersVersion;
      const buildVaultCoreVersion = pendingPegin?.buildVaultCoreVersion;
      if (
        localUnsignedTxHex &&
        buildOffchainParamsVersion !== undefined &&
        buildAppVaultKeepersVersion !== undefined &&
        buildUniversalChallengersVersion !== undefined &&
        buildVaultCoreVersion !== undefined
      ) {
        try {
          await verifyRegisteredVaultVersions({
            vaultRegistryReader: getVaultRegistryReader(),
            vaultIds: [vaultId],
            expectedOffchainParamsVersion: buildOffchainParamsVersion,
            expectedAppVaultKeepersVersion: buildAppVaultKeepersVersion,
            expectedUniversalChallengersVersion:
              buildUniversalChallengersVersion,
            expectedVaultCoreVersion: buildVaultCoreVersion,
          });
        } catch (err) {
          // Only a confirmed mismatch drops the entries — transient RPC
          // failures keep them so the user can retry. Mirrors the inline
          // deposit path's version-check cleanup in useDepositFlow. Every
          // sibling's record goes, since a sibling's record may be the one
          // this resume used and every record in the batch shares the
          // drifted versions.
          if (isRegisteredVaultVersionMismatchError(err)) {
            for (const id of batchVaultIds) {
              removePendingPegin?.(id);
            }
          }
          throw err;
        }
      }

      // RFC-006: the same guard the inline deposit path applies before
      // broadcast. Its only precondition is the stamp — a missing build
      // version says nothing about participant keys, so this sits outside the
      // version block rather than inheriting its conditions. Records written
      // before this shipped carry no stamp and skip the check.
      //
      // Deliberately NOT wrapped in the cleanup above: dropping the record on
      // drift would discard the stamp and this more specific refusal, leaving
      // only the output check below. The hash proves the transaction was not
      // substituted; it does not prove the vault's frozen epochs still resolve
      // to the keys inside its scripts.
      if (pendingPegin?.buildParticipantOperationKeys) {
        await verifyResumeParticipantKeys({
          vaultId,
          expected: pendingPegin.buildParticipantOperationKeys,
        });
      }

      // Both branches bind the transaction's HTLC outputs to the vault's frozen
      // keys and stamped parameters, with or without a local record. A mismatch
      // would lock BTC the in-app refund cannot spend. Do NOT drop the pending
      // record on this refusal.
      let expectedUtxos;
      let depositTerms: DepositTerms | undefined;
      // Approval wallets need fresh terms and prevouts for the device fee check.
      if (supportsDepositApproval(btcWalletProvider)) {
        const { expectedUtxos: resolvedUtxos, fundedTxFee } =
          await resolveFundedTxFeeAndUtxos(unsignedTxHex);
        expectedUtxos = resolvedUtxos;
        depositTerms = await rebuildDepositTerms({
          vaultId,
          target: onChainVault,
          fundedPrePeginTxHex: unsignedTxHex,
          connectedDepositorAddress: depositorEthAddress as Hex,
          depositorBtcPubkey,
          fundedTxFee,
          lifecycle: "broadcast",
          signal,
        });
      } else {
        await verifyResumeHtlcOutputs({
          vaultId,
          target: onChainVault,
          fundedPrePeginTxHex: unsignedTxHex,
          connectedDepositorAddress: depositorEthAddress as Hex,
          depositorBtcPubkey,
        });
        // Local UTXOs apply only to the local transaction. Otherwise, the service
        // resolves every input from the mempool.
        expectedUtxos =
          localUnsignedTxHex && pendingPegin?.selectedUTXOs?.length
            ? utxosToExpectedRecord(pendingPegin.selectedUTXOs)
            : undefined;
      }
      if (signal.aborted) return;
      await assertDepositorWallet();
      await broadcastPrePeginTransaction({
        unsignedTxHex,
        signal,
        btcWalletProvider: {
          ...forwardDeriveContextHash(btcWalletProvider),
          ...forwardDepositApproval(btcWalletProvider),
          getPublicKeyHex: () => btcWalletProvider.getPublicKeyHex(),
          signPsbt: async (psbtHex: string) => {
            signal.throwIfAborted();
            return btcWalletProvider.signPsbt(psbtHex);
          },
        },
        depositorBtcPubkey,
        expectedUtxos,
        ...(depositTerms && { depositTerms }),
        vaultId,
      });

      const nextStatus = getNextLocalStatus(
        PeginAction.SIGN_AND_BROADCAST_TO_BITCOIN,
      );

      if (updatePendingPeginStatus && nextStatus) {
        updatePendingPeginStatus(vaultId, nextStatus);
      }

      // The caller (useBroadcastState) marks siblings and emits the
      // broadcast.succeeded milestone, but only for the chain-verified set.
      onShowSuccessModal({ confirmedVaultIds: fundedVaultIds });
      onRefetchActivities();

      if (mountedRef.current) setBroadcasting(false);
    } catch (err) {
      if (mountedRef.current) {
        // Classify here, while the typed error is still intact — the same seam
        // useDepositFlow uses. Flattening to `err.message` first would strip
        // the prototype and name that every `instanceof` branch in the mapper
        // narrows on, silently downgrading precise errors to message matching:
        // a finality-gate timeout would fall through to the generic callout
        // instead of the Ethereum-confirmation one.
        // Every resume is post-registration, so a spent input gets the
        // terminal callout here too, not the SDK's new-deposit wording.
        setBroadcastError(mapResumeBroadcastError(err));
        // Mapping replaces the raw message with friendly copy, and only the
        // fallback branch carries `diagnostics`. Log the original so a mapped
        // failure is still diagnosable — `useBroadcastState`'s catch cannot do
        // it, because this function resolves rather than rethrowing.
        logger.error(err, {
          tags: { vaultId: shortId(vaultId) },
          data: { context: "Resume broadcast failed" },
        });
        setBroadcasting(false);
      }
    }
  };

  /**
   * Handle vault activation — reveal HTLC secret on Ethereum
   */
  const handleActivation = async (params: ActivateVaultParams) => {
    const {
      vaultId,
      secretHex,
      depositorEthAddress,
      redeemImmediately,
      siblingVaultIds = [vaultId],
      pendingPegin,
      updatePendingPeginStatus,
      onRefetchActivities,
      onShowSuccessModal,
    } = params;

    // Both modes reveal the secret, so both are EXITs guarded before the
    // reveal — but with different scopes: normal activation delegates into the
    // Aave adapter and blocks when EITHER scope is paused, while the
    // activate-and-redeem escape hatch never touches the adapter and blocks
    // only on a protocol-scope pause (an aave pause is what it escapes). Both
    // are preserved under Freeze (time-critical — a depositor with BTC locked
    // must still be able to exit). Guard the chokepoint behind the disabled
    // button; never reveal the secret on-chain while paused. Surface a paused
    // error (rather than a silent return) so the caller's spinner clears via
    // `!activationError` and the user gets feedback. A fresh on-chain re-check
    // below closes the stale-gate window.
    const isRevealBlocked = redeemImmediately
      ? isActivateAndRedeemBlocked
      : isActivationBlocked;
    const pausedMessage = redeemImmediately
      ? COPY.pegin.activateAndRedeemPaused
      : COPY.pegin.activationPaused;
    // Withdraw escapes an Aave-scope pause, so the error carries which scope blocked.
    const pausedError = (blockedBy: ProtocolGateState) =>
      new ActivationPausedError(
        pausedMessage,
        blockedBy.protocol === "paused" ? "protocol" : "aave",
      );
    if (isRevealBlocked(gate)) {
      setActivationError(pausedMessage);
      setActivationOutcomeUnknown(false);
      setActivationFailureKind(classifyActivationFailure(pausedError(gate)));
      return;
    }

    setActivating(true);
    setActivationError(null);
    setActivationErrorTerminal(false);
    setActivationOutcomeUnknown(false);
    setActivationFailureKind(null);

    // Telemetry discriminators for the catch below. `expectedInterruption`
    // marks the self-resolving pre-reveal states (protocol pause, the
    // indexer-lag non-VERIFIED race) that surface to the user but are routine,
    // not reveal failures. `revealed` flips once the secret reveal has landed
    // on-chain — anything thrown after that is post-success bookkeeping, and
    // capturing it as activation.reveal would report a failure for an
    // activation that succeeded.
    let expectedInterruption = false;
    let revealStarted = false;
    let revealed = false;
    // Withdraw only: whether the PegIn was proven to have spent the HTLC.
    let peginSpendProven = false;
    // Withdraw only: set when that proof could not be read from Bitcoin.
    let peginProofUnavailable: { cause: unknown } | null = null;

    try {
      // Read basic + protocol info in one parallel call. Indexer is
      // untrusted for signing-critical reads, so both come from on-chain.
      // `getVaultData` already throws if the vault is missing on-chain
      // (empty `depositorSignedPeginTx`), so no separate existence check
      // is needed here. Parallel reads also narrow the gap between the
      // status check and the contract write (the actual TOCTOU window
      // for the secret-leak failure mode this hook guards against).
      const reader = getVaultRegistryReader();
      // Read the vault data AND a FRESH pause state in parallel. The cached
      // `gate` can be ~20s stale; the secret must never reach `activateVault`
      // calldata if the protocol paused in that window. A failed pause read
      // falls back to the cached gate (activation is time-critical — an RPC
      // blip must not trap a depositor whose activation deadline is near).
      // The window reads (head block, activation delay, activation timeout)
      // are deliberately NOT `.catch`-ed like the pause read: an unreadable
      // input must reject rather than fall through, because proceeding would
      // put the secret into `simulateContract` calldata for a call the
      // contract may refuse.
      //
      // Withdraw is exempt from the floor on chain, and needs the deadline
      // reads only when the PegIn is not proven to have spent the HTLC.
      const floorEnabled = !redeemImmediately;
      // Re-throws (so the gate still fails closed) but re-labels first: an
      // unreadable window is an expected interruption, not a reveal failure.
      // Without this the `activation.reveal` funnel counts every click on a
      // misconfigured environment as a failed reveal, and the depositor sees
      // raw viem text instead of copy we own.
      const onFloorReadFailure = (cause: unknown): never => {
        // Deliberately does NOT set `expectedInterruption` here. This runs in a
        // `.catch` on a sibling of the `Promise.all` below, and `Promise.all`
        // settles on the FIRST rejection — so a slower floor read could flip
        // the flag for a `getVaultData` failure that has nothing to do with the
        // floor, suppressing a real reveal failure from telemetry. The tag is
        // read in the catch block, where the error that actually propagated is
        // the one being classified.
        const err = new Error(COPY.pegin.messages.activationWindowUnavailable, {
          cause,
        });
        err.name = FLOOR_UNAVAILABLE_ERROR_NAME;
        throw err;
      };
      // Same message, but captured. A deadline read that fails is not the
      // routine floor case: it is a stale or lagging node, or a protocol
      // parameter that fails validation (`getTBVProtocolParams` checks every
      // field, not only the timeout). Either one blocks every activation, so
      // it must reach the activation.reveal telemetry.
      const onDeadlineReadFailure = (cause: unknown): never => {
        throw new Error(COPY.pegin.messages.activationWindowUnavailable, {
          cause,
        });
      };
      // One reader for both reads. A reader that cannot resolve fails the
      // deadline read, so it is captured. The floor's catch wraps only its
      // own getter: if it wrapped the reader too, the floor chain would settle
      // first and file that failure as a routine floor interruption.
      const paramsReader = getProtocolParamsReader().catch(
        onDeadlineReadFailure,
      );
      const headBlockRead = readHeadBlock().catch(onDeadlineReadFailure);
      const activationTimeoutRead = paramsReader.then((r) =>
        r
          .getTBVProtocolParams()
          .then((params) => params.pegInActivationTimeout)
          .catch(onDeadlineReadFailure),
      );
      // Withdraw always reads the window, but a failed read only matters on
      // the not-proven branch, so it is held until the proof has answered.
      const heldWithdrawWindow = redeemImmediately
        ? Promise.allSettled([headBlockRead, activationTimeoutRead])
        : undefined;
      const [
        { basic: basicInfo, protocol: protocolInfo },
        freshPauseState,
        headRead,
        peginActivationDelay,
        pegInActivationTimeout,
      ] = await Promise.all([
        reader.getVaultData(vaultId),
        getOnChainPauseState().catch(() => null),
        redeemImmediately ? undefined : headBlockRead,
        floorEnabled
          ? paramsReader.then((r) =>
              r.getPeginActivationDelay().catch(onFloorReadFailure),
            )
          : undefined,
        redeemImmediately ? undefined : activationTimeoutRead,
      ]);

      const effectiveGate = freshPauseState
        ? composeGateState(freshPauseState)
        : gate;
      if (isRevealBlocked(effectiveGate)) {
        // Same user-visible outcome as the cached-gate early return above —
        // operator action, not a depositor failure, so telemetry stays quiet
        // on both paths.
        expectedInterruption = true;
        throw pausedError(effectiveGate);
      }

      if (!protocolInfo.hashlock || protocolInfo.hashlock === "0x") {
        throw new Error(COPY.deposit.errors.activationHashlockMissing);
      }

      // Gate on the on-chain status. The UI surfaces the "Activate" button
      // based on indexer-reported status; a poisoned or lagging indexer
      // reporting VERIFIED while the contract is still PENDING would let
      // the secret reach `simulateContract` calldata and leak to the RPC
      // layer. Exact-match VERIFIED (not >= 1) — ACTIVE/REDEEMED/etc. must
      // not pass. Compare AND label against `OnChainBtcVaultStatus` (not
      // the app-side `ContractStatus`, which reassigns the contract's
      // Expired(4) value to the indexer-only LIQUIDATED and would
      // mislabel on-chain Expired).
      if (basicInfo.status !== OnChainBtcVaultStatus.VERIFIED) {
        const label =
          OnChainBtcVaultStatus[basicInfo.status] ??
          `UNKNOWN(${basicInfo.status})`;
        const message = COPY.deposit.errors.cannotActivateInState(label);
        // EXPIRED is terminal — retrying can't revert the status to VERIFIED.
        // Other non-VERIFIED states (e.g. still-PENDING verification) stay
        // retryable, so only EXPIRED suppresses Retry.
        if (basicInfo.status === OnChainBtcVaultStatus.EXPIRED) {
          throw new ActivationNotPossibleError(message);
        }
        // The retryable branch exists to absorb the indexer-lag race above;
        // it is likely the most common landing in the catch and would inflate
        // the activation.reveal rate. EXPIRED stays captured — a genuine
        // dead-end, not a transient.
        expectedInterruption = true;
        throw new Error(message);
      }

      // The receipt proves the registry returned the vault only through a
      // claim made out to this key, so it is read and canonicalized here,
      // before the secret is used: a record without it fails while nothing is
      // public, rather than after the reveal has landed with an outcome that
      // cannot be read. An empty key is a malformed record.
      const depositorBtcPubkey = stripHexPrefix(basicInfo.depositorBtcPubKey);
      if (!depositorBtcPubkey) {
        throw new Error(COPY.deposit.errors.depositorBtcKeyMissing);
      }
      const expectedDepositorBtcPubkey =
        canonicalizeBtcPubkey(depositorBtcPubkey);

      // A normal activation appends this vault to the application's
      // liquidation queue. For a split deposit, enforce the Pre-PegIn HTLC
      // construction order before the secret can reach a wallet/RPC call.
      // Activate-and-redeem never adds collateral, so queue order is irrelevant
      // on that escape-hatch path. Only the routine refusal (the earlier
      // sibling is not active yet) keeps telemetry quiet. A missing or
      // unreadable lower slot and inconsistent registry data stay captured.
      if (!redeemImmediately) {
        try {
          await assertActivationFollowsConstructionOrder(
            vaultId,
            {
              depositor: basicInfo.depositor,
              applicationEntryPoint: basicInfo.applicationEntryPoint,
              htlcVout: Number(protocolInfo.htlcVout),
              prePeginTxHash: protocolInfo.prePeginTxHash,
            },
            siblingVaultIds,
          );
        } catch (orderError) {
          if (
            orderError instanceof Error &&
            orderError.message === COPY.pegin.messages.activationOrderBlocked
          ) {
            expectedInterruption = true;
          }
          throw orderError;
        }
      }

      // Activation ceiling. The dashboard's check (`useChainExpiryCheck`) is
      // UX-only and polls on a 60s cadence, so a vault can cross
      // the deadline between the last poll and this click. Checked here on the
      // fresh reads, and again on a fresh head right before the write below.
      //
      // Refusing is the safe direction. A late reveal reverts
      // `ActivationDeadlineExpired`, but `s` is public in the calldata either
      // way: the vault then expires with `ActivationTimeout`, and anyone can
      // broadcast the PegIn with that secret.
      //
      // Terminal, not retryable — the margin only shrinks. The exception is a
      // Withdraw whose PegIn proof could not be read: a later read may prove
      // the spend, which needs no margin.
      const assertDeadlineMargin = (head: bigint, timeout: bigint): void => {
        const remaining = activationDeadlineBlocksRemaining({
          currentBlock: head,
          createdAtBlock: basicInfo.createdAt,
          pegInActivationTimeout: timeout,
        });
        if (remaining <= ACTIVATION_INCLUSION_MARGIN_BLOCKS) {
          // A passed deadline stays terminal: the contract refuses then too.
          if (peginProofUnavailable && remaining > 0) {
            throw new Error(
              COPY.pegin.messages.withdrawWindowClosingUnchecked,
              { cause: peginProofUnavailable.cause },
            );
          }
          throw new ActivationNotPossibleError(
            redeemImmediately
              ? COPY.pegin.messages.withdrawWindowClosing
              : COPY.pegin.messages.activationWindowClosing,
          );
        }
      };
      // First margin check. Returns the lag-corrected head the re-check before
      // the write starts from, so that one never counts from an older head.
      const openDeadlineGate = (head: HeadBlock, timeout: bigint): bigint => {
        // A head below the registration block is provably stale, and it
        // would read as the whole window still ahead.
        if (head.number < basicInfo.createdAt) {
          throw onDeadlineReadFailure(
            new Error(
              `RPC head ${head.number} is below the vault's createdAt ${basicInfo.createdAt}`,
            ),
          );
        }
        const correctedHead = deadlineHead(head);
        assertDeadlineMargin(correctedHead, timeout);
        return correctedHead;
      };
      // The floor keeps the head as reported: adding lag there would open the
      // floor early, and a reveal before the floor reverts with the secret
      // public just as a late one does.
      const currentBlock = headRead?.number;
      // Set only where the margin applies: every activation, and a Withdraw
      // whose PegIn is not proven to have spent the HTLC.
      let deadlineGate: { highestHead: bigint; timeout: bigint } | undefined;
      if (!redeemImmediately) {
        if (headRead === undefined || pegInActivationTimeout === undefined) {
          throw onDeadlineReadFailure(
            new Error(
              "activation deadline inputs missing after a settled read",
            ),
          );
        }
        deadlineGate = {
          highestHead: openDeadlineGate(headRead, pegInActivationTimeout),
          timeout: pegInActivationTimeout,
        };
      }

      // Activation floor, re-checked on fresh reads immediately before the
      // secret is used. The dashboard gate can be up to a poll interval stale,
      // and `peginActivationDelay` is governance-mutable and read live by the
      // registry, so a raise between render and click would otherwise reach
      // simulation. Retryable: the floor clears purely by waiting.
      //
      // Never applied to Withdraw, on either branch: the registry exempts
      // `activateVaultWithSecretAndRedeem` from the activation delay.
      if (floorEnabled) {
        // Shaped so the absence of a value ABORTS rather than skips. Unreachable
        // today for the delay (a failed read rejects above), but the gate must
        // not quietly become fail-open if a future reader returns undefined
        // instead of throwing where the getter is missing.
        if (peginActivationDelay === undefined) {
          // `throw` at the call site: TS does not narrow through a
          // `never`-returning arrow held in a const.
          throw onFloorReadFailure(
            new Error("activation floor inputs missing after a settled read"),
          );
        }
        // Delay of 0 disables the floor: do not require block/`verifiedAt`.
        if (peginActivationDelay !== 0n) {
          if (currentBlock === undefined || protocolInfo.verifiedAt === 0n) {
            throw onFloorReadFailure(
              new Error("activation floor inputs missing after a settled read"),
            );
          }
          const blocksRemaining = activationFloorBlocksRemaining({
            currentBlock,
            verifiedAt: protocolInfo.verifiedAt,
            peginActivationDelay,
          });
          if (blocksRemaining > 0) {
            expectedInterruption = true;
            throw new Error(
              COPY.pegin.messages.activationWindowNotOpen(
                blocksRemaining,
                activationFloorMinutesRemaining(blocksRemaining),
              ),
            );
          }
        }
      }

      // Withdraw's two branches. A PegIn proven to spend the HTLC already
      // holds the secret, so only that proof skips the deadline margin.
      // Any other answer, an unreadable proof included, keeps the margin.
      if (redeemImmediately) {
        // Absence aborts rather than skips, as for the floor above.
        if (heldWithdrawWindow === undefined) {
          throw onDeadlineReadFailure(
            new Error("withdraw deadline inputs missing"),
          );
        }
        const proof = await provePeginSpendsHtlc(
          protocolInfo,
          getMempoolApiUrl(),
        );
        peginSpendProven = proof.status === "proven";
        if (proof.status === "unavailable") {
          peginProofUnavailable = { cause: proof.cause };
        }
        if (!peginSpendProven) {
          const [head, timeout] = await heldWithdrawWindow;
          if (head.status === "rejected") throw head.reason;
          if (timeout.status === "rejected") throw timeout.reason;
          deadlineGate = {
            highestHead: openDeadlineGate(head.value, timeout.value),
            timeout: timeout.value,
          };
        }
      }

      // Validate secret against hashlock before sending ETH tx.
      // SDK version is sync + requires 0x-prefixed inputs.
      const isValid = validateSecretAgainstHashlock(
        ensureHexPrefix(secretHex),
        ensureHexPrefix(protocolInfo.hashlock),
      );
      if (!isValid) {
        throw new Error(COPY.deposit.errors.invalidSecret);
      }

      // Get ETH wallet client
      const chain = getETHChain();
      const wagmiConfig = getSharedWagmiConfig();
      await switchChain(wagmiConfig, { chainId: chain.id });
      const walletClient = await getWalletClient(wagmiConfig, {
        account: depositorEthAddress as Hex,
      });

      // The chain switch can prompt and wait on the user, so the margin is
      // checked again on a fresh head as the last step before the secret is
      // used. Two gaps remain and cannot be closed from here: the activation
      // gas search (a few simulations, seconds) and `writeContract`, which
      // asks the wallet to sign and sends in one step, so the time the user
      // spends in that prompt is covered only by the margin's size.
      if (deadlineGate) {
        const freshHead = deadlineHead(
          await readHeadBlock().catch(onDeadlineReadFailure),
        );
        assertDeadlineMargin(
          freshHead > deadlineGate.highestHead
            ? freshHead
            : deadlineGate.highestHead,
          deadlineGate.timeout,
        );
      }

      // Reveal the secret on the contract — the normal activation or, in
      // escape-hatch mode, activate-and-redeem. Hashlock is forwarded so the
      // SDK re-checks `sha256(secret) === hashlock` as the last gate before
      // calldata is assembled.
      const revealArgs = {
        vaultId: ensureHexPrefix(vaultId),
        secret: ensureHexPrefix(secretHex),
        hashlock: ensureHexPrefix(protocolInfo.hashlock) as Hex,
        depositorBtcPubKey: expectedDepositorBtcPubkey,
        walletClient,
      };
      let revealResult: TransactionResult;
      let minActivationGasAtSend: bigint | null = null;
      revealStarted = true;
      if (redeemImmediately) {
        revealResult = await activateVaultWithSecretAndRedeem(revealArgs);
        // The escape hatch always emits the depositor's redeem log, so a
        // confirmed receipt without it (a replacement transaction, a contract
        // wallet whose inner call failed) is not a Withdraw: no success, no mark.
        if (
          !activationRedeemedForDepositor(
            revealResult,
            ensureHexPrefix(vaultId),
            expectedDepositorBtcPubkey,
          )
        ) {
          throw new WithdrawUnconfirmedError(
            COPY.deposit.emergencyWithdraw.errors.withdrawUnconfirmed,
          );
        }
      } else {
        const result = await activateVaultWithSecret(revealArgs);
        revealResult = result;
        minActivationGasAtSend = result.minActivationGas;
      }
      revealed = true;

      // Cross-device resume has no `pendingPegin`; fall back to the
      // contract-authoritative signed pegin tx so the entry doesn't leak.
      const peginTxidForRelease = pendingPegin?.peginTxHash
        ? stripHexPrefix(pendingPegin.peginTxHash)
        : stripHexPrefix(
            calculateBtcTxHash(protocolInfo.depositorSignedPeginTx),
          );
      vpTokenRegistry.release(peginTxidForRelease);

      const collateralAdded = activationAddedCollateral(
        revealResult,
        ensureHexPrefix(vaultId),
      );
      const redeemed = activationRedeemedForDepositor(
        revealResult,
        ensureHexPrefix(vaultId),
        expectedDepositorBtcPubkey,
      );
      // A normal activation the registry redeemed for the depositor. A
      // Withdraw always redeems, and is told apart by its own mode.
      const returned = redeemed && !redeemImmediately;
      // The registry's own application binding decides whether a cap may be inferred.
      const reason = returned
        ? activationRedeemReasonFromReveal({
            receipt: revealResult.receipt,
            vaultId: ensureHexPrefix(vaultId),
            minActivationGasAtSend,
            applicationEntryPoint: basicInfo.applicationEntryPoint,
          })
        : null;

      // Update localStorage status. A returned activation and a Withdraw store
      // their outcome in the same write: CONFIRMED alone reads as activated,
      // and a reload or another tab sees only this record.
      const withdrawnOutcome = redeemImmediately ? "withdrawn" : undefined;
      const nextStatus = getNextLocalStatus(
        redeemImmediately
          ? PeginAction.ACTIVATE_AND_REDEEM
          : PeginAction.ACTIVATE_VAULT,
      );
      if (pendingPegin && updatePendingPeginStatus && nextStatus) {
        updatePendingPeginStatus(
          vaultId,
          nextStatus,
          returned ? "returned" : withdrawnOutcome,
        );
      }

      logger.event(TELEMETRY_EVENT.ACTIVATION_ACTIVATED, {
        level: "info",
        category: "activation",
        tags: {
          vaultId: shortId(vaultId),
          // Present only on a Withdraw, so existing activation events keep
          // their shape. `stuck_proof` tells a proven-stuck recovery apart.
          ...(redeemImmediately
            ? {
                redeem: "true",
                stuck_proof: peginSpendProven ? "proven" : "not_proven",
              }
            : {}),
          // Present only on a normal activation the registry redeemed for the
          // depositor, for the same reason. A Withdraw always redeems, so
          // `redeem` already says it there.
          ...(returned ? { returned: "true" } : {}),
        },
      });
      // Only a vault that became collateral, read from the application's own
      // log: a vault redeemed in the activation, for the depositor or for a
      // keeper, never did.
      if (collateralAdded) {
        trackEvent(ANALYTICS_EVENT.VAULT_ACTIVATED, { vault_id: vaultId });
      }

      // Show success and refetch
      onShowSuccessModal({ collateralAdded, redeemed, reason });
      onRefetchActivities();

      if (mountedRef.current) setActivating(false);
    } catch (err) {
      // Capture regardless of mount — activation has no abort signal, so a real
      // reveal failure is worth knowing even if the modal closed mid-flight.
      // This is the only place the error is caught: handleActivation never
      // rethrows, so a capture in any caller's catch would be unreachable.
      // Skipped for expected pre-reveal interruptions, for anything thrown
      // after the reveal landed on-chain, and for a reveal the wallet refused
      // as "nonce too low" but may have broadcast — each would count a
      // non-failure against the activation.reveal rate.
      // A floor read that could not complete is an expected interruption, but
      // only when it is the error that actually surfaced.
      const floorUnavailable =
        err instanceof Error && err.name === FLOOR_UNAVAILABLE_ERROR_NAME;
      const sendOutcomeUnknown = err instanceof SendOutcomeUnknownError;
      // An unconfirmed Withdraw is captured, unlike a send that may have gone
      // through: its receipt is in hand and shows no redeem.
      const outcomeUnknown =
        sendOutcomeUnknown || err instanceof WithdrawUnconfirmedError;
      const fallbackMessage = redeemImmediately
        ? COPY.deposit.emergencyWithdraw.errors.withdrawFailed
        : COPY.deposit.errors.activationFailed;
      let errorMessage = err instanceof Error ? err.message : fallbackMessage;
      // Built once when the reveal ran so both the displayed message and any
      // preserved stack frames redact calldata and the validated hex secret.
      const revealHex = revealStarted
        ? new RegExp(
            `(?:0x)?(?:[\\da-f]{65,}|${stripHexPrefix(secretHex)})`,
            "gi",
          )
        : null;
      const requestDump =
        /(?:Request Arguments|Raw Call Arguments|Contract Call|Request body):/;
      if (isVaultRecordEmptyError(err)) {
        // Normalize the empty-record error so we don't leak the raw vault id
        // into the UI, and don't claim the vault is gone when a lagging RPC
        // node is the likelier cause.
        errorMessage = COPY.deposit.errors.vaultRegistrationNotYetVisible.body;
      } else if (revealHex) {
        // Keep the message, public transaction hashes and viem's Details line.
        // Remove request dumps, calldata and the validated hex secret.
        const [summary] = errorMessage.split(requestDump, 1);
        const [details] = (
          /^Details: .*$/m.exec(errorMessage.slice(summary.length))?.[0] ?? ""
        ).split(requestDump, 1);
        errorMessage =
          `${summary} ${details}`
            .replace(revealHex, COPY.deposit.errors.redactedHex)
            .trim() || COPY.deposit.errors.genericBody;
      }
      if (
        !expectedInterruption &&
        !floorUnavailable &&
        !revealed &&
        !sendOutcomeUnknown
      ) {
        const safeError = !revealStarted
          ? undefined
          : err instanceof ContractError
            ? new ContractError(errorMessage, err.code)
            : err instanceof WithdrawUnconfirmedError
              ? new WithdrawUnconfirmedError(errorMessage)
              : new Error(errorMessage);
        const tags: Record<string, string> = {};
        if (safeError && err instanceof Error) {
          safeError.name = err.name;
          if (typeof err.stack === "string" && revealHex) {
            let rawStack = err.stack;
            if (err.message) {
              for (const prefix of [
                `${err.name}: ${err.message}`,
                `${err.constructor.name}: ${err.message}`,
                `Error: ${err.message}`,
                err.message,
              ]) {
                if (rawStack.startsWith(prefix)) {
                  rawStack = rawStack.slice(prefix.length);
                  break;
                }
              }
            }
            const stackFrameLine =
              /^(?:\s+at\s+.*(?::\d+|\((?:native|<anonymous>|unknown)\)|\[native code\])|[^:\n]*@(?:[a-z][a-z0-9+.-]*:\/.*:\d+|\/.*:\d+|\[native code\]|<anonymous>))/i;
            const frames = rawStack
              .split("\n")
              .filter((line) => stackFrameLine.test(line))
              .map((line) =>
                line
                  .split(requestDump, 1)[0]
                  .replace(revealHex, COPY.deposit.errors.redactedHex),
              );
            if (frames.length > 0) {
              safeError.stack = `${safeError.name}: ${errorMessage}\n${frames.join("\n")}`;
            }
          }
          // safeError has no cause, so the names in its cause chain are what
          // keep distinct failures with the same code apart in Sentry.
          const causeNames: string[] = [];
          chainMatchesFrame(err.cause, (frame) => {
            if (frame instanceof Error) causeNames.push(frame.name);
            return false;
          });
          if (causeNames.length > 0) tags.revealCauses = causeNames.join(">");
        }
        const phase =
          err instanceof ContractError ? err.context?.phase : undefined;
        if (typeof phase === "string") tags.revealPhase = phase;
        captureFunnelFailure(TELEMETRY_STAGE.ACTIVATION_REVEAL, err, vaultId, {
          safeError,
          tags,
        });
      }
      // The reveal may have landed: show the vault's real status.
      if (outcomeUnknown) onRefetchActivities();
      if (mountedRef.current) {
        setActivationError(
          appendActivationRevertNotice(
            err,
            errorMessage,
            redeemImmediately ? "withdraw" : "activate",
          ),
        );
        // Classify from the typed error before it is flattened to a string — a
        // passed deadline, an already-EXPIRED vault or an endpoint that cannot
        // run the activation check is terminal (no Retry).
        setActivationErrorTerminal(isTerminalActivationError(err));
        setActivationOutcomeUnknown(outcomeUnknown);
        // Kept apart from the message so a mined revert survives a terminal error.
        setActivationFailureKind(classifyActivationFailure(err));
        setActivating(false);
      }
    }
  };

  return {
    broadcasting,
    broadcastError,
    ethConfirmationDetail,
    handleBroadcast,
    activating,
    activationError,
    activationErrorTerminal,
    activationOutcomeUnknown,
    activationFailureKind,
    handleActivation,
  };
}
