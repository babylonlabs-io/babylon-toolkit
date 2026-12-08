/**
 * Connecting Bitcoin from the wallet menu of an Ethereum-only session.
 *
 * Only Ethereum gates the session, so a Bitcoin wallet that fails to come
 * back leaves a confirmed Ethereum-only session. The usual way that happens is
 * a reload where the Bitcoin restore is declined: the connector restores
 * Bitcoin by asking the wallet again, while wagmi restores Ethereum on its
 * own. The wallet menu is then the only header control, so it must offer
 * Bitcoin.
 *
 * The walks reach that state through a reload rather than a wallet
 * `accountsChanged([])` event: for UniSat the provider reconnects from the
 * connector's still-held wallet straight after such an event, so the session
 * never stays Ethereum-only.
 */

import { expect, test, type Page } from "@playwright/test";

import {
  connectInjectedWallets,
  injectPageWallets,
} from "./fixtures/pageWallets";
import { installRecordedBackend } from "./fixtures/replay";
import {
  assertNoErrorSurface,
  blockOffsiteRequests,
  recordedPageWallets,
} from "./visual/capture";

/** core-ui `Portal` root. Every dialog renders inside one. */
const PORTAL_ROOT = ".portal-root";
/** Entry page hero heading, shown before any wallet connects. */
const ENTRY_HEADING = "Borrow against native Bitcoin with Trustless Bitcoin Vaults.";
/** First vite compile of a cold server. */
const APP_BOOT_TIMEOUT_MS = 30_000;

/** wallet-connector dialog headings. */
const CHAIN_LIST_HEADING = "Connect wallets";
const BTC_WALLET_LIST_HEADING = "Select Bitcoin wallet";
const CONNECTION_FAILED_HEADING = "Connection failed";
/** wallet-connector title for UniSat's APPROVAL_PENDING refusal. */
const APPROVAL_PENDING_HEADING = "Wallet Request Pending";
/** Part of the UniSat adapter's APPROVAL_PENDING message. */
const APPROVAL_PENDING_TEXT = "already has another request open";
/** Dialog controls: core-ui's close button and the error screen's button. */
const CLOSE_LABEL = "Close";
const DONE_LABEL = "Done";

/**
 * core-ui `WalletMenuCard` titles and `WalletMenu` disconnect labels. Every
 * match on them is exact: by default "Bitcoin Wallet" would also match the
 * "Connect Bitcoin wallet" entry, and "Disconnect wallet" the plural label.
 */
const ETH_CARD = "Ethereum Wallet";
const BTC_CARD = "Bitcoin Wallet";
const DISCONNECT_ONE_LABEL = "Disconnect wallet";
const DISCONNECT_BOTH_LABEL = "Disconnect wallets";
/** The wallet menu's Bitcoin connect entry and `COPY.wallet.btcAction.connect`. */
const CONNECT_BTC_TESTID = "wallet-menu-connect-btc";
const CONNECT_BTC_LABEL = "Connect Bitcoin wallet";

/** UniSat's refusal when the user closes or cancels its prompt. */
const USER_REJECTED = { code: 4001, message: "User rejected the request." };
/**
 * UniSat's refusal while another of its prompts is open. The adapter matches
 * the message; the code is UniSat's internal-error code.
 */
const APPROVAL_PENDING = {
  code: -32603,
  message: "Another approval request is already pending",
};

type BitcoinPromptOutcome = "approve" | "reject" | "pending";

type UnisatAccounts = {
  unisat: { requestAccounts: () => Promise<string[]> };
};

/**
 * Decline every UniSat prompt on every later load of the page, so the
 * connector's Bitcoin restore fails. Every call, not only the first: in
 * development StrictMode runs the connector setup twice, so a reload restores
 * twice.
 *
 * Assumes this script runs after the one `injectPageWallets` installed, so
 * `window.unisat` exists. Playwright leaves the order of init scripts
 * undefined; if this one ran first, it would throw, the restore would succeed,
 * and the walk would fail at its Ethereum-only check rather than pass.
 */
async function declineBitcoinPromptsOnLaterLoads(page: Page): Promise<void> {
  await page.addInitScript((refusal) => {
    const { unisat } = window as unknown as UnisatAccounts;
    unisat.requestAccounts = async () => {
      throw refusal;
    };
  }, USER_REJECTED);
}

/**
 * Decide how UniSat answers its next prompts. The object is changed in place,
 * because the connector holds this same reference.
 */
async function setBitcoinPrompt(
  page: Page,
  outcome: BitcoinPromptOutcome,
  btcAddress: string,
): Promise<void> {
  await page.evaluate(
    ([answer, address, rejected, pending]) => {
      const { unisat } = window as unknown as UnisatAccounts;
      unisat.requestAccounts = async () => {
        if (answer === "reject") throw rejected;
        if (answer === "pending") throw pending;
        return [address];
      };
    },
    [outcome, btcAddress, USER_REJECTED, APPROVAL_PENDING] as const,
  );
}

/** The header wallet menu trigger holds one wallet icon per connected chain. */
async function expectHeaderWalletIcons(
  page: Page,
  count: number,
): Promise<void> {
  await expect(
    page.getByTestId("wallet-menu-trigger").locator("img"),
  ).toHaveCount(count);
}

/** Open or close the header wallet menu and wait for the new state. */
async function toggleWalletMenu(page: Page, expanded: boolean): Promise<void> {
  const trigger = page.getByTestId("wallet-menu-trigger");
  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", String(expanded));
  // The menu body renders one commit after the trigger flips. The Ethereum
  // card is there in every state these walks open the menu in, so waiting for
  // it keeps the absence checks that follow from reading an empty menu.
  if (expanded) {
    await expect(page.getByText(ETH_CARD, { exact: true })).toBeVisible();
  }
}

/** The menu of an Ethereum-only session: Ethereum, and an offer of Bitcoin. */
async function expectEthereumOnlyMenu(page: Page): Promise<void> {
  await toggleWalletMenu(page, true);
  await expect(page.getByText(BTC_CARD, { exact: true })).toHaveCount(0);
  await expect(page.getByTestId(CONNECT_BTC_TESTID)).toHaveText(
    CONNECT_BTC_LABEL,
  );
  await expect(
    page.getByRole("button", { name: DISCONNECT_ONE_LABEL, exact: true }),
  ).toBeVisible();
  await toggleWalletMenu(page, false);
}

/**
 * Connect both wallets, then reload with the Bitcoin restore declined: the
 * Ethereum session comes back confirmed, Bitcoin does not.
 */
async function reachEthereumOnlySessionAfterReload(page: Page): Promise<void> {
  await blockOffsiteRequests(page);
  await installRecordedBackend(page);
  await injectPageWallets(page, recordedPageWallets());

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: ENTRY_HEADING })).toBeVisible({
    timeout: APP_BOOT_TIMEOUT_MS,
  });
  await connectInjectedWallets(page);
  await expectHeaderWalletIcons(page, 2);

  await declineBitcoinPromptsOnLaterLoads(page);
  await page.reload({ waitUntil: "domcontentloaded" });

  await expect(page.getByTestId("wallet-menu-trigger")).toBeVisible({
    timeout: APP_BOOT_TIMEOUT_MS,
  });
  await expect(
    page.locator(PORTAL_ROOT).getByTestId("chains-connect-button"),
  ).toHaveCount(0);
  await expectHeaderWalletIcons(page, 1);
}

/** Follow the menu's Bitcoin entry to the dialog's Bitcoin wallet list. */
async function openBitcoinWalletListFromMenu(page: Page): Promise<void> {
  await toggleWalletMenu(page, true);
  await page.getByTestId(CONNECT_BTC_TESTID).click();
  await expect(page.getByTestId("wallet-menu-trigger")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(
    page
      .locator(PORTAL_ROOT)
      .getByRole("heading", { name: BTC_WALLET_LIST_HEADING, exact: true }),
  ).toBeVisible();
}

/**
 * The dialog's chain list with no Bitcoin wallet chosen. A chosen wallet shows
 * its address as the only `[title]` in the Bitcoin row.
 */
async function expectChainListWithoutBitcoin(page: Page): Promise<void> {
  const dialog = page.locator(PORTAL_ROOT);
  await expect(
    dialog.getByRole("heading", { name: CHAIN_LIST_HEADING, exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByTestId("select-bitcoin-wallet-button").locator("[title]"),
  ).toHaveCount(0);
}

/** Close the dialog from its chain list without committing anything. */
async function closeDialog(page: Page): Promise<void> {
  const dialog = page.locator(PORTAL_ROOT);
  await dialog.getByRole("button", { name: CLOSE_LABEL, exact: true }).click();
  await expect(dialog.getByTestId("chains-connect-button")).toHaveCount(0);
}

/** Pick UniSat on the Bitcoin wallet list and commit the dialog. */
async function connectBitcoinFromWalletList(page: Page): Promise<void> {
  const dialog = page.locator(PORTAL_ROOT);
  await dialog.getByTestId("wallet-option-unisat").click();
  await expect(
    dialog.getByTestId("select-bitcoin-wallet-button").locator("[title]"),
  ).toBeVisible();
  const commit = dialog.getByTestId("chains-connect-button");
  await expect(commit).toBeEnabled();
  await commit.click();
  // The session is already confirmed, so committing only closes the dialog.
  await expect(commit).toHaveCount(0);
}

/** Both wallets in the header and the menu, and no Bitcoin offer left. */
async function expectBothWalletsConnected(page: Page): Promise<void> {
  await expectHeaderWalletIcons(page, 2);
  await toggleWalletMenu(page, true);
  await expect(page.getByText(BTC_CARD, { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: DISCONNECT_BOTH_LABEL, exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId(CONNECT_BTC_TESTID)).toHaveCount(0);
  await toggleWalletMenu(page, false);
}

test.describe("Wallet menu Bitcoin reconnect", () => {
  test("reconnects Bitcoin from the wallet menu after its restore was declined on reload", async ({
    page,
  }) => {
    const { btcAddress } = recordedPageWallets();
    await reachEthereumOnlySessionAfterReload(page);
    await expectEthereumOnlyMenu(page);

    await openBitcoinWalletListFromMenu(page);
    await setBitcoinPrompt(page, "approve", btcAddress);
    await connectBitcoinFromWalletList(page);

    await expectBothWalletsConnected(page);
    await assertNoErrorSurface(page, "Bitcoin reconnected from the menu");
  });

  test("keeps the Ethereum session and the Bitcoin offer when the Bitcoin prompt is declined, then connects on retry", async ({
    page,
  }) => {
    const { btcAddress } = recordedPageWallets();
    await reachEthereumOnlySessionAfterReload(page);

    await openBitcoinWalletListFromMenu(page);
    await setBitcoinPrompt(page, "reject", btcAddress);
    await page.locator(PORTAL_ROOT).getByTestId("wallet-option-unisat").click();

    // A declined prompt is routine drop-off: back to the chain list, no error.
    await expectChainListWithoutBitcoin(page);
    await expect(
      page
        .locator(PORTAL_ROOT)
        .getByRole("heading", { name: CONNECTION_FAILED_HEADING }),
    ).toHaveCount(0);
    await closeDialog(page);

    await expectHeaderWalletIcons(page, 1);
    await expectEthereumOnlyMenu(page);
    await assertNoErrorSurface(page, "Bitcoin prompt declined");

    await openBitcoinWalletListFromMenu(page);
    await setBitcoinPrompt(page, "approve", btcAddress);
    await connectBitcoinFromWalletList(page);

    await expectBothWalletsConnected(page);
  });

  test("explains a busy Bitcoin wallet and keeps the Ethereum session and the Bitcoin offer", async ({
    page,
  }) => {
    const { btcAddress } = recordedPageWallets();
    await reachEthereumOnlySessionAfterReload(page);

    await openBitcoinWalletListFromMenu(page);
    await setBitcoinPrompt(page, "pending", btcAddress);
    const dialog = page.locator(PORTAL_ROOT);
    await dialog.getByTestId("wallet-option-unisat").click();

    await expect(
      dialog.getByRole("heading", {
        name: APPROVAL_PENDING_HEADING,
        exact: true,
      }),
    ).toBeVisible();
    await expect(dialog.getByText(APPROVAL_PENDING_TEXT)).toBeVisible();

    await dialog.getByRole("button", { name: DONE_LABEL, exact: true }).click();
    await expectChainListWithoutBitcoin(page);
    await closeDialog(page);

    await expectHeaderWalletIcons(page, 1);
    await expectEthereumOnlyMenu(page);
    await assertNoErrorSurface(page, "Bitcoin wallet busy");
  });
});
