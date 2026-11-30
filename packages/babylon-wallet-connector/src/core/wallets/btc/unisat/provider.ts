import { Psbt, address as btcAddress, networks } from "bitcoinjs-lib";

import {
  DISCONNECT_EVENT,
  NETWORK_CHANGE_EVENT,
  isAccountChangeEvent,
  removeProviderListener,
  trackProviderIdentityChanges,
} from "@/constants/walletEvents";
import type {
  BTCConfig,
  IBTCProvider,
  InscriptionIdentifier,
  ProgressReporter,
  SignPsbtOptions,
  WalletInfo,
} from "@/core/types";
import { Network } from "@/core/types";
import { initBTCCurve } from "@/core/utils/initBTCCurve";
import { resolveUseTweakedSigner } from "@/core/utils/psbtOptionsMapper";
import { withTimeout } from "@/core/utils/withTimeout";
import { type LiveBtcIdentity, assertDeriveAccountUnchanged } from "@/core/wallets/btc/assertDeriveAccountUnchanged";
import {
  BitcoinChain,
  type BitcoinChainResponse,
  mapChainToNetwork,
  mapNetworkToChain,
} from "@/core/wallets/btc/bitcoinChain";
import { ERROR_CODES, WalletError, isUserRejectionMessage } from "@/error";

import logo from "./logo.svg";
import { MIN_UNISAT_VERSION, checkUnisatVersion } from "./version";

// Timeout budget for non-interactive UniSat reads (`getVersion`, `getChain`,
// `getPublicKey`). These take no user interaction, so if the extension hasn't
// answered in this window it is locked / asleep / mid-injection — fail with a
// recoverable error instead of hanging the connect flow forever.
const UNISAT_RPC_TIMEOUT_MS = 10_000;

// Timeout budget for interactive UniSat prompts (`requestAccounts`,
// `switchChain`). Generous enough that a human approving in the extension is
// never cut off, but still bounds an extension that never surfaces its popup.
const UNISAT_PROMPT_TIMEOUT_MS = 60_000;

// UniSat rejects deriveContextHash with this exact message when the selected
// account's keyring does not support deriveContextHash.
// https://github.com/unisat-wallet/wallet/blob/extension/v1.7.19/packages/wallet-background/src/controllers/wallet.ts#L1134-L1145
const UNISAT_UNSUPPORTED_ACCOUNT_MESSAGE = "Current keyring does not support deriveContextHash";

// UniSat runs one approval at a time. A request that needs an approval while
// another one it cannot join is open (for example a sign window the wallet
// locked behind) focuses that window and is rejected with this exact message.
// The open approval is left in place.
// https://github.com/unisat-wallet/wallet/blob/extension/v1.7.19/packages/approval-service/src/approval-service.ts (`requestApproval`)
const UNISAT_APPROVAL_PENDING_MESSAGE = "Another approval request is already pending";

// UniSat rejects an approval the user closes or cancels with this code (its
// `UserCancel`, EIP-1193 userRejectedRequest). Closing the window says "User
// rejected the request." (`handleWindowRemoved` → `rejectApproval` in the
// approval service above); a cancel says "User Cancel" (seen in the 1.8.5
// build), which does not contain "rejected".
const UNISAT_USER_REJECTED_CODE = 4001;

// UniSat's page provider rejects with a plain `{ code, message }` object, not
// an Error, so every prompt in connectWallet() reads the fields this way.
const isUnisatApprovalPending = (error: unknown): boolean =>
  (error as { message?: unknown })?.message === UNISAT_APPROVAL_PENDING_MESSAGE;
const hasUnisatUserRejectedCode = (error: unknown): boolean =>
  (error as { code?: unknown })?.code === UNISAT_USER_REJECTED_CODE;

export const WALLET_PROVIDER_NAME = "Unisat";

// Unisat derivation path for BTC Signet
// Taproot: `m/86'/1'/0'/0`
// Native Segwit: `m/84'/1'/0'/0`
export class UnisatProvider implements IBTCProvider {
  private provider: any;
  private walletInfo: WalletInfo | undefined;
  private config: BTCConfig;
  private identityVersion = 0;
  private walletInfoIdentityVersion = -1;
  private tracksIdentityChanges = false;
  private identityEventsTracked = false;

  constructor(wallet: any, config: BTCConfig) {
    this.config = config;

    // check whether there is an Unisat extension
    if (!wallet) {
      throw new WalletError({
        code: ERROR_CODES.EXTENSION_NOT_FOUND,
        message: "Unisat Wallet extension not found",
        wallet: WALLET_PROVIDER_NAME,
      });
    }

    this.provider = wallet;
  }

  // Builds the rejection used when a UniSat call exceeds its timeout budget.
  // Surfaced as CONNECTION_FAILED (not a version/network problem) with an
  // actionable recovery instruction.
  private timeoutError = (operation: string): WalletError =>
    new WalletError({
      code: ERROR_CODES.CONNECTION_FAILED,
      message: `Unisat Wallet did not respond while ${operation}. Open the extension to confirm it is unlocked, then try again.`,
      wallet: WALLET_PROVIDER_NAME,
    });

  // Builds the rejection used when UniSat refuses a prompt because another
  // approval it cannot join is already open. That approval is left in place.
  private approvalPendingError = (): WalletError =>
    new WalletError({
      code: ERROR_CODES.APPROVAL_PENDING,
      message:
        "Unisat Wallet already has another request open. Finish or close it in the Unisat window, then try again.",
      wallet: WALLET_PROVIDER_NAME,
    });

  // Asks UniSat for its accounts, mapping each refusal to a typed WalletError.
  private requestUnisatAccounts = async (): Promise<void> => {
    try {
      await withTimeout(this.provider.requestAccounts(), UNISAT_PROMPT_TIMEOUT_MS, () =>
        this.timeoutError("requesting accounts"),
      );
    } catch (error) {
      if (isUnisatApprovalPending(error)) throw this.approvalPendingError();
      const message = (error as Error)?.message;
      if (hasUnisatUserRejectedCode(error) || message?.includes("rejected")) {
        throw new WalletError({
          code: ERROR_CODES.CONNECTION_REJECTED,
          message: "Connection to Unisat Wallet was rejected",
          wallet: WALLET_PROVIDER_NAME,
        });
      }
      throw new WalletError({
        code: ERROR_CODES.CONNECTION_FAILED,
        message: message || "Failed to request accounts from Unisat Wallet",
        wallet: WALLET_PROVIDER_NAME,
      });
    }
  };

  connectWallet = async (onProgress?: ProgressReporter): Promise<void> => {
    onProgress?.("Connecting Unisat", "Approve the connection request in your Unisat extension");
    await this.requestUnisatAccounts();

    // Run after requestAccounts so origin permission is already granted —
    // getVersion() then resolves synchronously off PlatformEnv.VERSION with
    // no further user prompt.
    onProgress?.("Checking Unisat version");
    await this.ensureSupportedVersion();

    // Unisat silently returns a wrong-network (or empty) account if the wallet
    // is on a chain the dApp does not target. Align the wallet to the configured
    // network before reading the address/pubkey so the connection cannot succeed
    // with a stale mainnet account when signet is required (and vice-versa).
    const didSwitchChain = await this.ensureExpectedChain(onProgress);

    // Use requestAccounts (not getAccounts) so per-chain dApp approval is
    // re-established after a chain switch. requestAccounts is idempotent on
    // already-authorized chains, so this does not produce an extra prompt.
    onProgress?.(
      "Finalizing connection",
      didSwitchChain ? "Approve the connection request in your Unisat extension" : undefined,
    );
    await this.requestUnisatAccounts();
    this.trackIdentityChanges();
    const identityVersion = this.identityVersion;
    const { address, publicKeyHex } = await this.readLiveIdentity();

    if (publicKeyHex && address) {
      this.walletInfo = {
        publicKeyHex,
        address,
      };
      this.walletInfoIdentityVersion = identityVersion;
    } else {
      throw new WalletError({
        code: ERROR_CODES.CONNECTION_FAILED,
        message: "Could not connect to Unisat Wallet",
        wallet: WALLET_PROVIDER_NAME,
      });
    }
  };

  // Reads the extension's selected account without prompting and without
  // touching `walletInfo`, so the derive check can compare the two.
  private readLiveIdentity = async (): Promise<LiveBtcIdentity> => {
    const accounts: string[] = await withTimeout(this.provider.getAccounts(), UNISAT_RPC_TIMEOUT_MS, () =>
      this.timeoutError("reading accounts"),
    );
    const publicKeyHex: string = await withTimeout(this.provider.getPublicKey(), UNISAT_RPC_TIMEOUT_MS, () =>
      this.timeoutError("reading the public key"),
    );
    return { address: accounts[0], publicKeyHex };
  };

  isIdentityCurrent = (): boolean =>
    this.identityEventsTracked && this.walletInfoIdentityVersion === this.identityVersion;

  private trackIdentityChanges = (): void => {
    if (this.tracksIdentityChanges) return;
    this.identityEventsTracked = trackProviderIdentityChanges(this.provider, () => {
      this.identityVersion += 1;
    });
    this.tracksIdentityChanges = this.identityEventsTracked;
  };

  private ensureSupportedVersion = async (): Promise<void> => {
    // Missing method = an old build that pre-dates getVersion().
    if (typeof this.provider.getVersion !== "function") {
      throw new WalletError({
        code: ERROR_CODES.INCOMPATIBLE_WALLET_VERSION,
        message: `Your Unisat Wallet extension is out of date. Please update to version ${MIN_UNISAT_VERSION} or later and try again.`,
        wallet: WALLET_PROVIDER_NAME,
      });
    }

    // Locked wallet / busy / transient RPC error — not an upgrade issue, so
    // surface as CONNECTION_FAILED rather than telling the user to update.
    let raw: unknown;
    try {
      raw = await withTimeout(this.provider.getVersion(), UNISAT_RPC_TIMEOUT_MS, () =>
        this.timeoutError("reading its version"),
      );
    } catch (error) {
      throw new WalletError({
        code: ERROR_CODES.CONNECTION_FAILED,
        message: (error as Error)?.message || "Failed to read Unisat Wallet version",
        wallet: WALLET_PROVIDER_NAME,
      });
    }

    const result = checkUnisatVersion(raw);
    if (result === "ok") return;

    if (result === "below") {
      throw new WalletError({
        code: ERROR_CODES.INCOMPATIBLE_WALLET_VERSION,
        message: `Your Unisat Wallet extension is out of date (${raw}). Please update to version ${MIN_UNISAT_VERSION} or later and try again.`,
        wallet: WALLET_PROVIDER_NAME,
        version: raw as string,
      });
    }

    // Non-canonical version string (e.g. `v1.7.14`, `1.7.14-beta`, fork
    // build): fail closed without claiming "out of date" — could be a fresh
    // build that happens to emit a non-standard format.
    throw new WalletError({
      code: ERROR_CODES.INCOMPATIBLE_WALLET_VERSION,
      message: `Unable to verify your Unisat Wallet version${typeof raw === "string" ? ` (got "${raw}")` : ""}. Please install the official Unisat Wallet ${MIN_UNISAT_VERSION} or later and try again.`,
      wallet: WALLET_PROVIDER_NAME,
    });
  };

  private ensureExpectedChain = async (onProgress?: ProgressReporter): Promise<boolean> => {
    onProgress?.("Checking Bitcoin network");
    let currentChain: BitcoinChainResponse;
    try {
      currentChain = await withTimeout(this.provider.getChain(), UNISAT_RPC_TIMEOUT_MS, () =>
        this.timeoutError("reading its network"),
      );
    } catch (error) {
      throw new WalletError({
        code: ERROR_CODES.CONNECTION_FAILED,
        message: (error as Error)?.message || "Failed to read Unisat Wallet network",
        wallet: WALLET_PROVIDER_NAME,
      });
    }

    if (mapChainToNetwork(currentChain.enum) === this.config.network) return false;

    const expectedChain = mapNetworkToChain(this.config.network);
    const targetLabel = this.config.networkName || this.config.network;

    if (typeof this.provider.switchChain !== "function") {
      throw new WalletError({
        code: ERROR_CODES.UNSUPPORTED_NETWORK,
        message: `Unisat Wallet is on ${currentChain.name}, but ${targetLabel} is required. Switch networks in your Unisat extension and try again.`,
        wallet: WALLET_PROVIDER_NAME,
      });
    }

    try {
      onProgress?.(`Switching to ${targetLabel}`, "Approve the network switch in your Unisat extension");
      await withTimeout(this.provider.switchChain(expectedChain), UNISAT_PROMPT_TIMEOUT_MS, () =>
        this.timeoutError(`switching to ${targetLabel}`),
      );
    } catch (error) {
      if (error instanceof WalletError) throw error;
      if (isUnisatApprovalPending(error)) throw this.approvalPendingError();
      const errorMessage = (error as Error)?.message || "";
      if (hasUnisatUserRejectedCode(error) || isUserRejectionMessage(errorMessage)) {
        throw new WalletError({
          code: ERROR_CODES.CONNECTION_REJECTED,
          message: `Switching Unisat Wallet to ${targetLabel} was rejected`,
          wallet: WALLET_PROVIDER_NAME,
        });
      }
      throw new WalletError({
        code: ERROR_CODES.UNSUPPORTED_NETWORK,
        message: errorMessage || `Failed to switch Unisat Wallet to ${targetLabel}`,
        wallet: WALLET_PROVIDER_NAME,
      });
    }

    return true;
  };

  getAddress = async (): Promise<string> => {
    if (!this.walletInfo)
      throw new WalletError({
        code: ERROR_CODES.WALLET_NOT_CONNECTED,
        message: "Unisat Wallet not connected",
        wallet: WALLET_PROVIDER_NAME,
      });

    return this.walletInfo.address;
  };

  getPublicKeyHex = async (): Promise<string> => {
    if (!this.walletInfo)
      throw new WalletError({
        code: ERROR_CODES.WALLET_NOT_CONNECTED,
        message: "Unisat Wallet not connected",
        wallet: WALLET_PROVIDER_NAME,
      });

    return this.walletInfo.publicKeyHex;
  };

  getAccounts = async (): Promise<string[]> => {
    if (!this.walletInfo)
      throw new WalletError({
        code: ERROR_CODES.WALLET_NOT_CONNECTED,
        message: "Unisat Wallet not connected",
        wallet: WALLET_PROVIDER_NAME,
      });

    if (typeof this.provider.getAccounts !== "function") {
      throw new WalletError({
        code: ERROR_CODES.WALLET_METHOD_NOT_SUPPORTED,
        message: "Unisat Wallet does not support getAccounts",
        wallet: WALLET_PROVIDER_NAME,
      });
    }

    // `getAccounts` is the non-interactive read (unlike `requestAccounts`): a
    // locked wallet resolves with [] without surfacing the unlock popup, which
    // is what makes it usable as a silent lock-detection poll. Bounded by the
    // RPC timeout so a stalled extension can't hang the poll.
    return withTimeout(this.provider.getAccounts(), UNISAT_RPC_TIMEOUT_MS, () =>
      this.timeoutError("reading its accounts"),
    );
  };

  signPsbt = async (psbtHex: string, options?: SignPsbtOptions): Promise<string> => {
    if (!this.walletInfo)
      throw new WalletError({
        code: ERROR_CODES.WALLET_NOT_CONNECTED,
        message: "Unisat Wallet not connected",
        wallet: WALLET_PROVIDER_NAME,
      });
    if (!psbtHex)
      throw new WalletError({
        code: ERROR_CODES.PSBT_HEX_REQUIRED,
        message: "psbt hex is required",
        wallet: WALLET_PROVIDER_NAME,
      });

    const network = await this.getNetwork();
    try {
      let signOptions: { autoFinalized: boolean; toSignInputs: any[] };

      // If signInputs is provided, use it directly instead of auto-generating
      // This allows callers to specify exactly which inputs to sign
      if (options?.signInputs && options.signInputs.length > 0) {
        // UniSat's native field is `useTweakedSigner`; unlike OKX/OneKey/AppKit we
        // intentionally do NOT forward `disableTweakSigner`. `mapSignInputsToToSignInputs`
        // forwards both fields to cover older OKX versions that only understood the
        // legacy field — UniSat has always understood `useTweakedSigner`, so the
        // legacy field would be noise here.
        signOptions = {
          autoFinalized: options.autoFinalized ?? false,
          toSignInputs: options.signInputs.map((input) => {
            const useTweakedSigner = resolveUseTweakedSigner(input);
            return {
              index: input.index,
              publicKey: input.publicKey,
              address: input.address,
              sighashTypes: input.sighashTypes,
              ...(useTweakedSigner !== undefined && { useTweakedSigner }),
            };
          }),
        };
      } else {
        // Default behavior: auto-generate toSignInputs for all unsigned inputs
        const defaultOptions = this.getSignPsbtDefaultOptions(psbtHex, network);
        signOptions = {
          ...defaultOptions,
          autoFinalized: options?.autoFinalized ?? defaultOptions.autoFinalized,
        };
      }

      const signedHex = await this.provider.signPsbt(psbtHex, signOptions);
      return signedHex;
    } catch (error: Error | any) {
      if (isUserRejectionMessage(error?.message)) {
        throw new WalletError({
          code: ERROR_CODES.CONNECTION_REJECTED,
          message: "User rejected the PSBT signing request in Unisat Wallet",
          wallet: WALLET_PROVIDER_NAME,
        });
      }
      throw new WalletError({
        code: ERROR_CODES.SIGNATURE_EXTRACT_ERROR,
        message: error?.message || "Failed to sign PSBT with Unisat Wallet",
        wallet: WALLET_PROVIDER_NAME,
      });
    }
  };

  // Order of PSBTs in the array must be the same as the order of options
  signPsbts = async (psbtsHexes: string[], options?: SignPsbtOptions[]): Promise<string[]> => {
    if (!this.walletInfo)
      throw new WalletError({
        code: ERROR_CODES.WALLET_NOT_CONNECTED,
        message: "Unisat Wallet not connected",
        wallet: WALLET_PROVIDER_NAME,
      });
    if (!psbtsHexes || !Array.isArray(psbtsHexes) || psbtsHexes.length === 0)
      throw new WalletError({
        code: ERROR_CODES.PSBTS_HEXES_REQUIRED,
        message: "psbts hexes are required and must be a non-empty array",
        wallet: WALLET_PROVIDER_NAME,
      });

    const network = await this.getNetwork();
    try {
      const signOptions = psbtsHexes.map((psbtHex, index) => {
        const option = options?.[index];

        // If signInputs is provided, convert to toSignInputs format (like signPsbt does).
        // Forwards only `useTweakedSigner` — see the note in signPsbt above.
        if (option?.signInputs && option.signInputs.length > 0) {
          return {
            autoFinalized: option.autoFinalized ?? false,
            toSignInputs: option.signInputs.map((input) => {
              const useTweakedSigner = resolveUseTweakedSigner(input);
              return {
                index: input.index,
                publicKey: input.publicKey,
                address: input.address,
                sighashTypes: input.sighashTypes,
                ...(useTweakedSigner !== undefined && { useTweakedSigner }),
              };
            }),
          };
        }

        // Otherwise use default options
        return this.getSignPsbtDefaultOptions(psbtHex, network);
      });

      return await this.provider.signPsbts(psbtsHexes, signOptions);
    } catch (error: Error | any) {
      if (isUserRejectionMessage(error?.message)) {
        throw new WalletError({
          code: ERROR_CODES.CONNECTION_REJECTED,
          message: "User rejected the PSBT signing request in Unisat Wallet",
          wallet: WALLET_PROVIDER_NAME,
        });
      }
      throw new WalletError({
        code: ERROR_CODES.SIGNATURE_EXTRACT_ERROR,
        message: error?.message || "Failed to sign PSBTs with Unisat Wallet",
        wallet: WALLET_PROVIDER_NAME,
      });
    }
  };

  private getSignPsbtDefaultOptions(psbtHex: string, network: Network) {
    // Decoding a taproot scriptPubKey below needs the curve library, so register
    // it up front rather than after a failed first attempt.
    initBTCCurve();

    const toSignInputs: any[] = [];
    const psbt = Psbt.fromHex(psbtHex);
    psbt.data.inputs.forEach((input, index) => {
      let useTweakedSigner = false;
      if (input.witnessUtxo && input.witnessUtxo.script) {
        let btcNetwork = networks.bitcoin;

        if (network === Network.TESTNET || network === Network.SIGNET) {
          btcNetwork = networks.testnet;
        }

        let addressToBeSigned;
        try {
          addressToBeSigned = btcAddress.fromOutputScript(input.witnessUtxo.script, btcNetwork);
        } catch (error: Error | any) {
          throw new WalletError({
            code: ERROR_CODES.UNKNOWN_ERROR, // Or a more specific address generation error
            message: (error as Error)?.message || "Failed to determine address from output script",
            wallet: WALLET_PROVIDER_NAME,
          });
        }
        // check if the address is a taproot address
        const isTaproot = addressToBeSigned.indexOf("tb1p") === 0 || addressToBeSigned.indexOf("bc1p") === 0;
        // check if the address is the same as the wallet address
        const isWalletAddress = addressToBeSigned === this.walletInfo?.address;
        // tweak the signer if needed
        if (isTaproot && isWalletAddress) {
          useTweakedSigner = true;
        }
      }

      const signed = input.finalScriptSig || input.finalScriptWitness;

      if (!signed) {
        toSignInputs.push({
          index,
          publicKey: this.walletInfo?.publicKeyHex,
          sighashTypes: undefined,
          useTweakedSigner,
        });
      }
    });

    return {
      autoFinalized: true,
      toSignInputs,
    };
  }

  getNetwork = async (): Promise<Network> => {
    const chainInfo: BitcoinChainResponse = await withTimeout(this.provider.getChain(), UNISAT_RPC_TIMEOUT_MS, () =>
      this.timeoutError("reading its network"),
    );

    switch (chainInfo.enum) {
      case BitcoinChain.BITCOIN_MAINNET:
        return Network.MAINNET;
      case BitcoinChain.BITCOIN_SIGNET:
        return Network.SIGNET;
      case BitcoinChain.BITCOIN_TESTNET:
        // For testnet, we return Signet
        return Network.SIGNET;
      default:
        throw new WalletError({
          code: ERROR_CODES.UNSUPPORTED_NETWORK,
          message: "Unsupported network from Unisat Wallet",
          wallet: WALLET_PROVIDER_NAME,
        });
    }
  };

  signMessage = async (message: string, type: "bip322-simple" | "ecdsa"): Promise<string> => {
    if (!this.walletInfo)
      throw new WalletError({
        code: ERROR_CODES.WALLET_NOT_CONNECTED,
        message: "Unisat Wallet not connected",
        wallet: WALLET_PROVIDER_NAME,
      });

    return await this.provider.signMessage(message, type);
  };

  getInscriptions = async (): Promise<InscriptionIdentifier[]> => {
    if (!this.walletInfo)
      throw new WalletError({
        code: ERROR_CODES.WALLET_NOT_CONNECTED,
        message: "Unisat Wallet not connected",
        wallet: WALLET_PROVIDER_NAME,
      });
    if (this.config.network !== Network.MAINNET) {
      throw new WalletError({
        code: ERROR_CODES.INSCRIPTIONS_UNSUPPORTED_NETWORK,
        message: "Inscriptions are only available on Unisat Wallet BTC Mainnet",
        wallet: WALLET_PROVIDER_NAME,
        chainId: this.config.network,
      });
    }

    // max num of iterations to prevent infinite loop
    const MAX_ITERATIONS = 100;
    // Fetch inscriptions in batches of 100
    const limit = 100;
    const inscriptionIdentifiers: InscriptionIdentifier[] = [];
    let cursor = 0;
    let iterations = 0;
    try {
      while (iterations < MAX_ITERATIONS) {
        const { list } = await this.provider.getInscriptions(cursor, limit);
        const identifiers = list.map((i: { output: string }) => {
          const [txid, vout] = i.output.split(":");
          return {
            txid,
            vout,
          };
        });
        inscriptionIdentifiers.push(...identifiers);
        if (list.length < limit) {
          break;
        }
        cursor += limit;
        iterations++;
        if (iterations >= MAX_ITERATIONS) {
          throw new WalletError({
            code: ERROR_CODES.MAX_ITERATION_EXCEEDED,
            message: "Exceeded maximum iterations when fetching inscriptions",
            wallet: WALLET_PROVIDER_NAME,
          });
        }
      }
    } catch {
      throw new WalletError({
        code: ERROR_CODES.INSCRIPTION_FETCH_ERROR,
        message: "Failed to get inscriptions from Unisat Wallet",
        wallet: WALLET_PROVIDER_NAME,
      });
    }

    return inscriptionIdentifiers;
  };

  on = (eventName: string, callBack: () => void) => {
    if (!this.walletInfo)
      throw new WalletError({
        code: ERROR_CODES.WALLET_NOT_CONNECTED,
        message: "Unisat Wallet not connected",
        wallet: WALLET_PROVIDER_NAME,
      });

    // Unisat uses "accountsChanged" for account change events
    if (isAccountChangeEvent(eventName)) {
      return this.provider.on("accountsChanged", callBack);
    }

    if (eventName === NETWORK_CHANGE_EVENT) {
      return this.provider.on(NETWORK_CHANGE_EVENT, callBack);
    }

    if (eventName === DISCONNECT_EVENT) {
      return this.provider.on(DISCONNECT_EVENT, callBack);
    }
  };

  off = (eventName: string, callBack: () => void) => {
    if (!this.walletInfo)
      throw new WalletError({
        code: ERROR_CODES.WALLET_NOT_CONNECTED,
        message: "Unisat Wallet not connected",
        wallet: WALLET_PROVIDER_NAME,
      });

    // Unisat uses "accountsChanged" for account change events
    if (isAccountChangeEvent(eventName)) {
      return removeProviderListener(this.provider, "accountsChanged", callBack);
    }

    if (eventName === NETWORK_CHANGE_EVENT) {
      return removeProviderListener(this.provider, NETWORK_CHANGE_EVENT, callBack);
    }

    if (eventName === DISCONNECT_EVENT) {
      return removeProviderListener(this.provider, DISCONNECT_EVENT, callBack);
    }
  };

  getWalletProviderName = async (): Promise<string> => {
    return WALLET_PROVIDER_NAME;
  };

  getWalletProviderIcon = async (): Promise<string> => {
    return logo;
  };

  deriveContextHash = async (appName: string, context: string): Promise<string> => {
    if (!this.walletInfo)
      throw new WalletError({
        code: ERROR_CODES.WALLET_NOT_CONNECTED,
        message: "Unisat Wallet not connected",
        wallet: WALLET_PROVIDER_NAME,
      });

    // UniSat exposes deriveContextHash on `window.unisat`. If the installed
    // version is older than the one that shipped this method, we
    // surface a typed `WALLET_METHOD_NOT_SUPPORTED` so the caller can
    // gate on capability rather than receiving an opaque "X is not a
    // function" runtime error.
    if (typeof this.provider.deriveContextHash !== "function") {
      throw new WalletError({
        code: ERROR_CODES.WALLET_METHOD_NOT_SUPPORTED,
        message:
          "Unisat Wallet version does not support deriveContextHash. Update to a version that implements the deriveContextHash specification.",
        wallet: WALLET_PROVIDER_NAME,
      });
    }

    const expectedPublicKeyHex = this.walletInfo.publicKeyHex;
    const identityVersionAtStart = this.identityVersion;
    let contextHash: string;
    try {
      contextHash = await this.provider.deriveContextHash(appName, context);
    } catch (error) {
      // Pass through user-rejection as a typed connection-rejected
      // error so callers can distinguish "user said no" from other
      // failures. isUserRejectionMessage matches the specific phrasings
      // wallets use ("user rejected", "user denied", ...) — not the bare
      // word "rejected", since wallet-side validation errors (e.g.
      // "context format rejected by wallet") also contain "rejected"
      // but should keep their original diagnostic shape.
      if (isUserRejectionMessage((error as Error | undefined)?.message)) {
        throw new WalletError({
          code: ERROR_CODES.CONNECTION_REJECTED,
          message: "Unisat Wallet rejected the deriveContextHash approval",
          wallet: WALLET_PROVIDER_NAME,
        });
      }
      if ((error as Error | undefined)?.message === UNISAT_UNSUPPORTED_ACCOUNT_MESSAGE) {
        throw new WalletError({
          code: ERROR_CODES.WALLET_ACCOUNT_NOT_SUPPORTED,
          message: "The selected Unisat account cannot derive the context hash",
          wallet: WALLET_PROVIDER_NAME,
        });
      }
      // Everything else is rethrown unwrapped so the underlying
      // message and stack are preserved — collapsing wallet errors
      // would hide spec-validation failures the wallet must surface
      // (`appName` charset, `context` hex format, length bounds).
      throw error;
    }

    await assertDeriveAccountUnchanged({
      walletName: WALLET_PROVIDER_NAME,
      expectedPublicKeyHex,
      identityVersionAtStart,
      currentIdentityVersion: () => this.identityVersion,
      readLiveIdentity: this.readLiveIdentity,
    });
    return contextHash;
  };
}
