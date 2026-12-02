/**
 * A Bitcoin wallet that locks while a deposit waits on it can be unlocked from
 * the deposit's lock notice, without a second signing request (#2746).
 *
 * After "Sign Transaction" the deposit asks the wallet for its accounts (the
 * liveness probe) before anything is signed. Here the fake UniSat locks at
 * that moment, so that request is left waiting, as a locked UniSat holds every
 * request until the user unlocks it. The app's lock probe then sees the lock
 * and the progress view shows "Bitcoin wallet is locked" with an "Unlock
 * wallet" action. The action only asks the wallet for its accounts again; it
 * never signs and never restarts the deposit.
 *
 * The fake follows UniSat's approval rules (approval-service `requestApproval`):
 * requests that wait on the unlock share one unlock approval, and a request
 * that needs an approval while one it cannot join is open is refused with
 * "Another approval request is already pending". In real UniSat that refusal
 * comes from an open sign window the wallet locked behind; the mocked backend
 * cannot reach a sign window, so the "not joinable" scenario stands the
 * deposit's waiting request in for it. The fake rejects with plain
 * `{ code, message }` objects, as UniSat's page provider does. A run against
 * the real UniSat 1.8.5 extension confirmed these rules, and that unlocking
 * inside the wallet's own window resolves every request waiting on it.
 *
 * The backend is `position-capacity.spec.ts`'s: once the wallet answers, the
 * deposit stops at the application's capacity refusal, before any signing
 * prompt. Every signing call of either wallet after Sign is logged and must
 * not happen, and the capacity check's chain reads show how many times the
 * deposit ran.
 */

import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  encodeFunctionResult,
  parseAbi,
  toFunctionSelector,
  toHex,
} from "viem";

import {
  connectInjectedWallets,
  injectPageWallets,
} from "./fixtures/pageWallets";
import { installRecordedBackend, type ReplayBackend } from "./fixtures/replay";
import { RECORDED_DEPLOYMENT } from "./fixtures/replay/contracts";
import { FLUID_CTA_SELECTOR } from "./real/actions/selectors";
import {
  assertRecordingCovered,
  blockOffsiteRequests,
  recordedPageWallets,
  STEP_MARKER,
} from "./visual/capture";

const GET_DEPOSITOR_VAULT_IDS_ABI = parseAbi([
  "function getDepositorVaultIds(address depositor) view returns (bytes32[] vaultIds)",
]);
const ALLOWED_TO_DEPOSIT_ABI = parseAbi([
  "function allowedToDeposit(address vaultReceiver, uint256 nVaultsToDeposit, uint256 amountToDeposit) view returns (bool)",
]);

/** The chain head the capacity check pins its reads to (any head will do). */
const STATED_CHAIN_HEAD = 1_000n;
/** One vault, inside the window `position-capacity.spec.ts` submits in. */
const AMOUNT_TO_SUBMIT_BTC = "0.02";

/** `COPY.deposit.form.selectVaultProvider`. */
const SELECT_PROVIDER_LABEL = "Select vault provider";
const SELECTABLE_PROVIDER_ROW = "button[aria-pressed]:not([disabled])";
/** `COPY.deposit.progress.buttons.signTransaction`. */
const SIGN_TRANSACTION_LABEL = "Sign Transaction";
/** `COPY.deposit.errors.positionCapacityExceeded.title`. */
const POSITION_FULL_TITLE = "Not enough room in your position";
/** `COPY.wallet.liveness.errorTitle`. */
const WALLET_NOT_RESPONDING_TITLE = "Wallet not responding";
/** `COPY.deposit.progress.buttons.close` / `.retry`. */
const CLOSE_LABEL = "Close";
const RETRY_LABEL = "Retry";

/** `COPY.wallet.locked.title`. */
const LOCKED_TITLE = "Bitcoin wallet is locked";
/** `COPY.wallet.locked.unlockButton`. */
const UNLOCK_LABEL = "Unlock wallet";
/** `COPY.wallet.locked.pendingDescription`. */
const PENDING_TEXT =
  "Your Bitcoin wallet already has a request open. Finish it in the wallet window, or open the wallet from your browser's toolbar.";
/** `COPY.wallet.locked.canceledDescription`. */
const CANCELED_TEXT =
  "Unlock was canceled. Unlock your Bitcoin wallet, then try again.";

/** The fake UniSat's methods that would put a prompt in front of a depositor. */
const UNISAT_PROMPTING_METHODS = [
  "deriveContextHash",
  "signPsbt",
  "signPsbts",
  "signMessage",
] as const;
/** The ETH provider's methods that would ask a depositor to sign. */
const ETH_PROMPTING_METHODS = [
  "eth_sendTransaction",
  "personal_sign",
  "eth_signTypedData_v4",
] as const;
/** Page global the wrapped methods log their calls to. */
const WALLET_PROMPT_LOG = "__walletLockedMidFlowPrompts";

/** What the spec drives the fake lock through, on `window.__walletLock`. */
interface WalletLockControl {
  locked: boolean;
  requestAccountsCalls: number;
  /** The user unlocks the wallet: every waiting request gets the account. */
  unlock(): void;
  /** The user cancels the unlock window: every waiting request is refused. */
  cancel(): void;
}

/**
 * Connect, fill the deposit form and stop at the pre-sign entry, with the
 * capacity refusal stated and every signing call logged.
 */
async function openDepositAtSignEntry(
  page: Page,
): Promise<{ backend: ReplayBackend; dialog: Locator }> {
  await blockOffsiteRequests(page);
  const backend = await installRecordedBackend(page, {
    statedMethods: { eth_blockNumber: toHex(STATED_CHAIN_HEAD) },
    statedAnswers: [
      {
        target: RECORDED_DEPLOYMENT.BTC_VAULT_REGISTRY,
        selector: toFunctionSelector(GET_DEPOSITOR_VAULT_IDS_ABI[0]),
        answer: () =>
          encodeFunctionResult({
            abi: GET_DEPOSITOR_VAULT_IDS_ABI,
            functionName: "getDepositorVaultIds",
            result: [],
          }),
      },
      {
        target: RECORDED_DEPLOYMENT.AAVE_ADAPTER,
        selector: toFunctionSelector(ALLOWED_TO_DEPOSIT_ABI[0]),
        answer: () =>
          encodeFunctionResult({
            abi: ALLOWED_TO_DEPOSIT_ABI,
            functionName: "allowedToDeposit",
            result: false,
          }),
      },
    ],
  });
  await injectPageWallets(page, recordedPageWallets());
  // Runs after the injection above (init scripts run in the order added), so
  // it wraps the methods the fake UniSat defines.
  await page.addInitScript(
    ([unisatMethods, logName]: readonly [readonly string[], string]) => {
      const calls: string[] = [];
      Object.defineProperty(window, logName, { value: calls });

      const wallet = (window as unknown as { unisat?: Record<string, unknown> })
        .unisat;
      if (wallet)
        for (const method of unisatMethods) {
          const original = wallet[method] as (...args: unknown[]) => unknown;
          wallet[method] = (...args: unknown[]) => {
            calls.push(`unisat.${method}`);
            return original(...args);
          };
        }

      type Request = (args: { method: string }) => Promise<unknown>;
      const wrapped = new WeakSet<object>();
      window.addEventListener("eip6963:announceProvider", (event) => {
        const provider = (
          event as CustomEvent<{ provider?: { request?: Request } }>
        ).detail?.provider;
        const original = provider?.request;
        if (!provider || !original || wrapped.has(provider)) return;
        wrapped.add(provider);
        provider.request = (args) => {
          calls.push(`ethereum.${args.method}`);
          return original.call(provider, args);
        };
      });
      window.dispatchEvent(new Event("eip6963:requestProvider"));
    },
    [UNISAT_PROMPTING_METHODS, WALLET_PROMPT_LOG] as const,
  );

  await page.goto("/vaults", { waitUntil: "domcontentloaded" });
  await connectInjectedWallets(page);
  await page.getByTestId("deposit-button").first().click();

  const dialog = page.locator(".portal-root");
  await dialog.locator("input").first().fill(AMOUNT_TO_SUBMIT_BTC);
  await dialog.getByRole("button", { name: SELECT_PROVIDER_LABEL }).click();
  await dialog.locator(SELECTABLE_PROVIDER_ROW).first().click();
  const submit = dialog.locator(FLUID_CTA_SELECTOR);
  await expect(submit).toBeEnabled();
  await submit.click();
  await dialog.locator(STEP_MARKER).first().waitFor();
  await expect(
    dialog.getByRole("button", { name: SIGN_TRANSACTION_LABEL, exact: true }),
  ).toBeVisible();

  // Connecting already asked the ETH provider; only what follows Sign counts.
  const beforeSign = await page.evaluate((logName) => {
    const calls = (window as unknown as Record<string, string[]>)[logName];
    return calls.splice(0, calls.length);
  }, WALLET_PROMPT_LOG);
  expect(
    beforeSign.some((call) => call.startsWith("ethereum.")),
    "The ETH provider wrapper must be live, or the prompt log proves nothing.",
  ).toBe(true);

  return { backend, dialog };
}

/**
 * Make the fake UniSat lock on its next accounts request, which is the
 * deposit's liveness probe. Locking lazily, rather than now, keeps the app's
 * 10 s lock poll from seeing the lock before Sign is clicked, which would turn
 * Sign into the pre-sign unlock button.
 *
 * The object is mutated in place because the connector holds this reference.
 * `joinable` says whether a second request while one waits shares its unlock
 * (UniSat's shared lock approval) or is refused as already pending.
 */
async function armWalletLock(
  page: Page,
  { joinable }: { joinable: boolean },
): Promise<void> {
  await page.evaluate(
    ({ address, joinable }) => {
      const unisat = (
        window as unknown as {
          unisat: {
            getAccounts: () => Promise<string[]>;
            requestAccounts: () => Promise<string[]>;
          };
        }
      ).unisat;
      let lockOnNextRequest = true;
      let waiting: {
        promise: Promise<string[]>;
        resolve: (accounts: string[]) => void;
        reject: (reason: unknown) => void;
      } | null = null;

      const control = {
        locked: false,
        requestAccountsCalls: 0,
        unlock() {
          control.locked = false;
          waiting?.resolve([address]);
          waiting = null;
        },
        cancel() {
          waiting?.reject({ code: 4001, message: "User Cancel" });
          waiting = null;
        },
      };

      unisat.getAccounts = async () => (control.locked ? [] : [address]);
      unisat.requestAccounts = () => {
        control.requestAccountsCalls += 1;
        if (lockOnNextRequest) {
          lockOnNextRequest = false;
          control.locked = true;
        }
        if (!control.locked) return Promise.resolve([address]);
        if (!waiting) {
          let resolve: (accounts: string[]) => void = () => {};
          let reject: (reason: unknown) => void = () => {};
          const promise = new Promise<string[]>((res, rej) => {
            resolve = res;
            reject = rej;
          });
          waiting = { promise, resolve, reject };
          return promise;
        }
        if (joinable) return waiting.promise;
        return Promise.reject({
          code: -32603,
          message: "Another approval request is already pending",
        });
      };

      Object.defineProperty(window, "__walletLock", { value: control });
    },
    { address: recordedPageWallets().btcAddress, joinable },
  );
}

/** Run a step on the fake lock (`unlock` or `cancel`). */
async function walletLock(
  page: Page,
  action: "unlock" | "cancel",
): Promise<void> {
  await page.evaluate((name) => {
    (window as unknown as { __walletLock: WalletLockControl }).__walletLock[
      name
    ]();
  }, action);
}

/** Wait until the fake UniSat has been asked for accounts at least `count` times. */
async function waitForAccountsRequests(
  page: Page,
  count: number,
): Promise<void> {
  await page.waitForFunction(
    (atLeast) =>
      (window as unknown as { __walletLock: WalletLockControl }).__walletLock
        .requestAccountsCalls >= atLeast,
    count,
  );
}

/**
 * Click Sign and wait for the lock notice. The deposit's liveness probe locks
 * the fake; a window focus then runs the app's lock probe at once instead of
 * on its next 10 s poll.
 */
async function signIntoLockedWallet(
  page: Page,
  dialog: Locator,
): Promise<Locator> {
  await dialog
    .getByRole("button", { name: SIGN_TRANSACTION_LABEL, exact: true })
    .click();
  await page.waitForFunction(
    () =>
      (window as unknown as { __walletLock: WalletLockControl }).__walletLock
        .locked,
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));

  const notice = dialog.getByRole("alert").filter({ hasText: LOCKED_TITLE });
  await expect(notice.getByRole("button")).toHaveText(UNLOCK_LABEL);
  await expect(notice.getByRole("button")).toBeEnabled();
  return notice;
}

/** Signing calls either wallet received after Sign. */
async function signingPrompts(page: Page): Promise<string[]> {
  const calls = await page.evaluate(
    (logName) => (window as unknown as Record<string, string[]>)[logName],
    WALLET_PROMPT_LOG,
  );
  return calls.filter(
    (call) =>
      call.startsWith("unisat.") ||
      (ETH_PROMPTING_METHODS as readonly string[]).includes(
        call.slice("ethereum.".length),
      ),
  );
}

/**
 * Chain reads the deposit pinned to a block, made to `target`. The app-wide
 * stuck-vault poll reads the vault list at `latest` at any moment, so a read
 * at `latest` is never the deposit's.
 */
function depositReadsTo(backend: ReplayBackend, target: string): number {
  return backend.chain.statedAsks.filter(
    (ask) => ask.blockTag !== "latest" && ask.target === target.toLowerCase(),
  ).length;
}

/** The deposit ended at the capacity refusal, which closes rather than retries. */
async function expectCapacityRefusal(dialog: Locator): Promise<void> {
  await expect(
    dialog.getByText(POSITION_FULL_TITLE, { exact: true }),
  ).toBeVisible();
  // Matched by visible text: the dialog's icon-only close button carries the
  // same accessible name.
  await expect(
    dialog
      .getByRole("button", { name: CLOSE_LABEL, exact: true })
      .filter({ hasText: CLOSE_LABEL }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: RETRY_LABEL, exact: true }),
  ).toHaveCount(0);
}

test("unlocking from the lock notice joins the waiting request and the deposit continues once", async ({
  page,
}) => {
  const { backend, dialog } = await openDepositAtSignEntry(page);
  await armWalletLock(page, { joinable: true });
  const notice = await signIntoLockedWallet(page, dialog);

  await notice.getByRole("button").click();
  // The action's request has joined the deposit's before the user unlocks.
  await waitForAccountsRequests(page, 2);
  await walletLock(page, "unlock");

  await expect(notice).toHaveCount(0);
  await expectCapacityRefusal(dialog);
  expect(await signingPrompts(page)).toEqual([]);
  // The deposit asked for its vault list and the application's capacity once
  // each: it went on from where it waited, and the unlock started no second run.
  expect(depositReadsTo(backend, RECORDED_DEPLOYMENT.BTC_VAULT_REGISTRY)).toBe(
    1,
  );
  expect(depositReadsTo(backend, RECORDED_DEPLOYMENT.AAVE_ADAPTER)).toBe(1);

  assertRecordingCovered(backend, "unlock from the lock notice", [
    "eth-rpc",
    "graphql",
    "vp-health",
    "mempool",
  ]);
});

test("a wallet with another approval open refuses the unlock, the notice says so, and the waiting request survives", async ({
  page,
}) => {
  const { backend, dialog } = await openDepositAtSignEntry(page);
  await armWalletLock(page, { joinable: false });
  const notice = await signIntoLockedWallet(page, dialog);

  await notice.getByRole("button").click();

  await expect(notice).toContainText(PENDING_TEXT);
  await expect(notice.getByRole("button")).toHaveText(UNLOCK_LABEL);
  await expect(notice.getByRole("button")).toBeEnabled();
  // The deposit's own request is still waiting on the wallet.
  await expect(
    dialog.getByText(POSITION_FULL_TITLE, { exact: true }),
  ).toHaveCount(0);
  expect(depositReadsTo(backend, RECORDED_DEPLOYMENT.AAVE_ADAPTER)).toBe(0);

  // The user unlocks in the wallet's open window, which lets the waiting
  // request go on (unlocking from the toolbar icon instead would reject it in
  // real UniSat); the app's next lock probe sees the account again.
  await walletLock(page, "unlock");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));

  await expect(notice).toHaveCount(0);
  await expectCapacityRefusal(dialog);
  expect(await signingPrompts(page)).toEqual([]);
  expect(depositReadsTo(backend, RECORDED_DEPLOYMENT.AAVE_ADAPTER)).toBe(1);

  assertRecordingCovered(backend, "unlock refused as already pending", [
    "eth-rpc",
    "graphql",
    "vp-health",
    "mempool",
  ]);
});

test("canceling the unlock window says so, and unlocking again does not restart the deposit", async ({
  page,
}) => {
  const { backend, dialog } = await openDepositAtSignEntry(page);
  await armWalletLock(page, { joinable: true });
  const notice = await signIntoLockedWallet(page, dialog);

  await notice.getByRole("button").click();
  await waitForAccountsRequests(page, 2);
  // Cancelling refuses every request waiting on the unlock: the deposit's
  // liveness probe and the notice's action alike.
  await walletLock(page, "cancel");

  await expect(notice).toContainText(CANCELED_TEXT);
  await expect(notice.getByRole("button")).toHaveText(UNLOCK_LABEL);
  await expect(notice.getByRole("button")).toBeEnabled();
  await expect(
    dialog.getByText(WALLET_NOT_RESPONDING_TITLE, { exact: true }),
  ).toBeVisible();
  // Before registration nothing is resumable: the deposit ends, so the CTA
  // closes rather than offering a retry.
  await expect(
    dialog
      .getByRole("button", { name: CLOSE_LABEL, exact: true })
      .filter({ hasText: CLOSE_LABEL }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: RETRY_LABEL, exact: true }),
  ).toHaveCount(0);

  await notice.getByRole("button").click();
  await waitForAccountsRequests(page, 3);
  await walletLock(page, "unlock");

  await expect(notice).toHaveCount(0);
  await expect(
    dialog.getByText(WALLET_NOT_RESPONDING_TITLE, { exact: true }),
  ).toBeVisible();
  // The unlock only unlocked: the ended deposit did not run again.
  expect(depositReadsTo(backend, RECORDED_DEPLOYMENT.BTC_VAULT_REGISTRY)).toBe(
    0,
  );
  expect(depositReadsTo(backend, RECORDED_DEPLOYMENT.AAVE_ADAPTER)).toBe(0);
  expect(await signingPrompts(page)).toEqual([]);

  assertRecordingCovered(backend, "unlock canceled", [
    "eth-rpc",
    "graphql",
    "vp-health",
    "mempool",
  ]);
});
