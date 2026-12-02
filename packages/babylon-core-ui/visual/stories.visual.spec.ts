/**
 * Photographs every Storybook story.
 *
 * The story list is read from the built Storybook's `index.json` at run
 * time rather than hard-coded, so adding a story automatically adds
 * visual coverage and deleting one shows up in the diff report as a
 * removed screen. Nothing to maintain by hand.
 *
 * Docs entries (`type: "docs"`) are skipped: an MDX page is prose about
 * the components, and it re-renders every story inside it, so capturing
 * it would double the cost and report one change as many.
 *
 * Like the vault capture, this asserts nothing about how a story looks.
 * The judgement happens in the diff step against the same capture taken
 * at the PR's merge-base.
 */

import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { STORYBOOK_STATIC_DIR } from "../playwright.visual.config";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

const OUTPUT_DIR =
  process.env.VISUAL_OUT_DIR ?? path.join(currentDir, "__captures__");

/**
 * Name of the manifest written beside the PNGs, listing the screens this side
 * intended to produce. Must match the vault capture's
 * (`services/vault/e2e/visual/capture.ts`) and the name
 * `.github/workflows/visual-regression.yml` passes to `visual-diff.mjs`.
 */
const EXPECTED_SCREENS_MANIFEST = "expected-screens.txt";

/** Initial story size. The viewport expands after the story settles. */
const STORY_VIEWPORT = { width: 900, height: 600 };
const RESPONSIVE_DIALOG_STORY = "components-containers-overlays-dialog--responsive";
const DIALOG_RESIZE_WIDTHS = [767, 768];

/** Upper bound on waiting for a story's root to paint. */
const STORY_RENDER_TIMEOUT_MS = 20_000;

/** Gap between rendered-frame samples when waiting for a story to settle. */
const FRAME_SETTLE_QUIET_MS = 150;
/** Consecutive identical frames required. */
const FRAME_SETTLE_CONSECUTIVE_MATCHES = 2;
/** Upper bound on waiting for the frame to stop changing. */
const FRAME_SETTLE_TIMEOUT_MS = 15_000;

/**
 * Storybook keeps the functional loader spinning under reduced motion
 * (the reduced-motion reset in core-ui index.css re-enables it). Frozen
 * here for the same reason the vault
 * capture freezes it: otherwise every spinner story lands on a random
 * rotation and diffs against itself forever.
 */
const FREEZE_SPINNER_CSS = `
  .bbn-loader,
  .bbn-loader * {
    animation: none !important;
  }
`;

interface StorybookIndexEntry {
  id: string;
  type?: string;
  name?: string;
  title?: string;
}

async function readStoryIds(): Promise<string[]> {
  const indexPath = path.join(STORYBOOK_STATIC_DIR, "index.json");
  let raw: string;
  try {
    raw = await fs.readFile(indexPath, "utf8");
  } catch {
    throw new Error(
      `No built Storybook at ${indexPath}. Run "pnpm --filter @babylonlabs-io/core-ui run build-storybook" first.`,
    );
  }
  const index = JSON.parse(raw) as {
    entries?: Record<string, StorybookIndexEntry>;
  };
  const entries = Object.values(index.entries ?? {});
  const stories = entries
    .filter((entry) => entry.type === "story")
    .map((entry) => entry.id)
    // Sorted so the capture order - and therefore any partial output on
    // a failed run - is reproducible.
    .sort();

  if (stories.length === 0) {
    throw new Error(
      `Built Storybook at ${indexPath} contains no stories. The build likely failed silently.`,
    );
  }
  return stories;
}

/**
 * Return the captured frame after it stops changing.
 *
 * Full-page screenshots briefly resize Chromium to 1x1. This can remove
 * charts in the merge-base and produce a stable blank image.
 * After viewport frames match, expand the viewport to fit the page and
 * check again. Charts must settle from their initial fallback size first.
 */
async function waitForFrameSettled(page: Page): Promise<Buffer> {
  const deadline = Date.now() + FRAME_SETTLE_TIMEOUT_MS;
  let previous = await page.screenshot();
  let matches = 0;

  while (Date.now() < deadline) {
    await page.waitForTimeout(FRAME_SETTLE_QUIET_MS);
    const current = await page.screenshot();
    if (current.equals(previous)) {
      matches += 1;
      if (matches >= FRAME_SETTLE_CONSECUTIVE_MATCHES) {
        const size = await page.evaluate(() => ({
          width: document.documentElement.scrollWidth,
          height: document.documentElement.scrollHeight,
        }));
        const viewport = page.viewportSize()!;
        if (size.width <= viewport.width && size.height <= viewport.height) return current;
        await page.setViewportSize(size);
        matches = 0;
      }
    } else {
      matches = 0;
    }
    previous = current;
  }

  throw new Error(
    `Story never reached a stable frame within ${FRAME_SETTLE_TIMEOUT_MS}ms - something ` +
      `animates or refetches indefinitely. Freeze it here rather than accepting a flaky baseline.`,
  );
}

const storyIds = await readStoryIds();

test.beforeAll(async () => {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  // Declare which screens this side intends to produce, so the diff step can
  // tell "nothing changed" from "nothing was photographed". A story that
  // throws writes no PNG, and because both sides of the comparison run the
  // same stashed harness, it throws identically on both - a screen absent from
  // both never enters the diff's name set at all and the run reports clean.
  //
  // Written per side at collection time, not derived at diff time: both sides
  // build Storybook to the same `storybook-static/` path, so the baseline's
  // build overwrites the candidate's `index.json`, and the diff runs in a
  // later job that has no Storybook build at all. The expected set is not
  // recoverable there.
  //
  // `workers: 2` means this hook runs once per worker. Each writes its own
  // file and renames it onto the shared name - the content is identical either
  // way, and rename is atomic, so a reader never sees a half-written manifest.
  const manifest = path.join(OUTPUT_DIR, EXPECTED_SCREENS_MANIFEST);
  const staging = `${manifest}.${process.env.TEST_WORKER_INDEX ?? "0"}`;
  await fs.writeFile(
    staging,
    `${storyIds.flatMap((storyId) => [
      `${storyId}.png`,
      ...(storyId === RESPONSIVE_DIALOG_STORY ? DIALOG_RESIZE_WIDTHS.map((width) => `${storyId}-${width}.png`) : []),
    ]).join("\n")}\n`,
  );
  await fs.rename(staging, manifest);
});

for (const storyId of storyIds) {
  test(`capture story ${storyId}`, async ({ page }) => {
    await page.setViewportSize(STORY_VIEWPORT);

    // Keep the pointer outside the page so it cannot open hover tooltips.
    const OUTSIDE_PAGE_COORDINATE = -1;
    await page.mouse.move(OUTSIDE_PAGE_COORDINATE, OUTSIDE_PAGE_COORDINATE);
    await page.goto(`/iframe.html?id=${encodeURIComponent(storyId)}&viewMode=story`, {
      waitUntil: "domcontentloaded",
    });

    // Gate on Storybook's OWN render signal rather than on the DOM having
    // content. `sb-show-main` means "the story finished rendering",
    // which is the question we actually care about.
    //
    // Two DOM-based gates were tried first and both were wrong. Checking
    // `#storybook-root` has children fails on modal/dialog/tooltip
    // stories, which portal onto `document.body` and leave the root
    // permanently empty. Checking for *any* painted element then fails on
    // stories that intentionally render nothing (TopBanner's `Hidden`).
    // `sb-show-main` is correct for all three.
    // Waits for ANY terminal mode, not just the successful one. Storybook's
    // `showMode` removes every other mode class as it adds one, so a story
    // that throws never gets `sb-show-main` — gating on that alone made this
    // time out after the full 20s and left the error check below unreachable,
    // turning an actionable message into an opaque timeout.
    await page.waitForFunction(
      () => {
        const { classList } = document.body;
        return (
          classList.contains("sb-show-main") ||
          classList.contains("sb-show-errordisplay") ||
          classList.contains("sb-show-nopreview")
        );
      },
      undefined,
      { timeout: STORY_RENDER_TIMEOUT_MS },
    );

    // A story that threw renders Storybook's error panel instead. That is
    // stable, so it would happily become a baseline and the broken story
    // would never be noticed again. Fail loudly instead.
    const failureClass = await page.evaluate(() => {
      const { classList } = document.body;
      if (classList.contains("sb-show-errordisplay")) return "errordisplay";
      if (classList.contains("sb-show-nopreview")) return "nopreview";
      return null;
    });
    if (failureClass !== null) {
      throw new Error(
        `Story "${storyId}" rendered Storybook's ${failureClass} panel instead of the component. ` +
          `Fix the story - capturing it would bake the error screen in as the expected look.`,
      );
    }

    await page.addStyleTag({ content: FREEZE_SPINNER_CSS });
    await page.evaluate(async () => {
      await document.fonts.ready;
      // Wait for every <img> to be decoded, not merely loaded. Token and
      // provider icons otherwise land decoded on one run and blank on the
      // next, which showed up as a small but permanent diff on the icon
      // area of four stories. `decode()` rejects for a broken image; that
      // is the story's problem, not the capture's, so it is swallowed.
      await Promise.all(
        Array.from(document.images).map((img) =>
          img.decode().catch(() => undefined),
        ),
      );
    });
    const resizeFrames: { width: number; buffer: Buffer }[] = [];
    if (storyId === RESPONSIVE_DIALOG_STORY) {
      const checkbox = page.getByRole("checkbox", { name: "Don't show again" });
      const body = page.getByTestId("responsive-dialog-body");
      await expect(body).toHaveAttribute("data-animation-count", "1");
      await checkbox.check();
      for (const width of DIALOG_RESIZE_WIDTHS) {
        await page.setViewportSize({ width, height: STORY_VIEWPORT.height });
        await expect(page.locator(width < 768 ? ".bbn-dialog-mobile" : ".bbn-dialog-wrapper")).toBeVisible();
        await expect(checkbox).toBeChecked();
        await expect(page.getByRole("dialog")).toBeVisible();
        await expect(page.locator(width < 768 ? ".bbn-dialog-mobile" : ".bbn-dialog")).toHaveCSS("border-radius", "16px");
        resizeFrames.push({ width, buffer: await waitForFrameSettled(page) });
        await expect(body).toHaveAttribute("data-animation-count", "1");
      }
    }
    const buffer = await waitForFrameSettled(page);
    if (storyId.startsWith("components-data-display-charts-")) {
      expect(await page.locator('svg[role="img"]').first().isVisible()).toBe(true);
    }
    await fs.writeFile(path.join(OUTPUT_DIR, `${storyId}.png`), buffer);
    for (const frame of resizeFrames) {
      await fs.writeFile(path.join(OUTPUT_DIR, `${storyId}-${frame.width}.png`), frame.buffer);
    }

    expect(buffer.byteLength).toBeGreaterThan(100);
  });
}
