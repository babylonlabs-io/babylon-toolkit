/**
 * Photographs the resumed payout start card (`ResumeSignContent` gated by
 * `BtcActionGate` with `autoStart={false}`).
 *
 * God-mode demo deposits short-circuit in `PostDepositContinuationView` before
 * mounting `ResumeSignContent`, and the recorded depositor holds no pending
 * deposit to resume. The fixture mounts the real `V3ModalShell` and
 * `ResumeSignContent` with `autoStart={false}` once the injected wallets are
 * connected so CI compares the start card on both sides of a PR.
 */

import { expect, test } from "../fixtures";
import {
  connectInjectedWallets,
  injectPageWallets,
} from "../fixtures/pageWallets";

import {
  assertRecordingCovered,
  capture,
  ensureOutputDir,
  preparePage,
  recordedPageWallets,
  writeCaptures,
} from "./capture";
import {
  flowScreenshotFileName,
  RESUME_PAYOUT_START_STOP,
  VISUAL_VIEWPORTS,
} from "./targets";

test.beforeAll(ensureOutputDir);

for (const viewport of VISUAL_VIEWPORTS) {
  test(`capture the resumed payout start card at ${viewport.name}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const backend = await preparePage(page);
    await injectPageWallets(page, recordedPageWallets());

    await page.goto("/e2e/fixtures/resumePayoutStart.html", {
      waitUntil: "domcontentloaded",
    });
    await page.addStyleTag({
      content: ".tsqd-parent-container { display: none !important; }",
    });
    await connectInjectedWallets(page);
    await page.getByTestId("open-resume-payout-start").click();

    const modal = page.locator(".portal-root");
    const heading = modal.getByRole("heading", {
      name: "Sign payout transactions",
      exact: true,
    });
    const startButton = modal.getByTestId("btc-action-start");
    const cancelButton = modal.getByTestId("btc-action-cancel");

    await expect(heading).toBeVisible();
    await expect(startButton).toBeVisible();
    await expect(startButton).toHaveText("Sign Payouts");
    await expect(cancelButton).toBeVisible();
    await expect(heading).toBeInViewport({ ratio: 0.999 });
    await expect(startButton).toBeInViewport({ ratio: 0.999 });
    await expect(cancelButton).toBeInViewport({ ratio: 0.999 });
    await expect(page.locator(".tsqd-parent-container")).toBeHidden();

    const shot = await capture(
      page,
      flowScreenshotFileName(RESUME_PAYOUT_START_STOP, viewport),
      { fullPage: false },
    );

    assertRecordingCovered(backend, `resumed payout start ${viewport.name}`, [
      "eth-rpc",
      "graphql",
      "vp-health",
      "mempool",
    ]);
    await writeCaptures([shot]);
  });
}
