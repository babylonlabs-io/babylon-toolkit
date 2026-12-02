import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";

import { isWalletApprovalPending } from "../walletApprovalPending";

describe("isWalletApprovalPending", () => {
  it("inlined APPROVAL_PENDING code matches wallet-connector source", () => {
    const codesPath = resolve(
      __dirname,
      "../../../../../../packages/babylon-wallet-connector/src/error/codes.ts",
    );
    const source = readFileSync(codesPath, "utf8");
    const match = source.match(/APPROVAL_PENDING:\s*"([^"]+)"/);

    expect(match).not.toBeNull();
    expect(match?.[1]).toBe("APPROVAL_PENDING");
  });

  it("matches an APPROVAL_PENDING code nested in a cause", () => {
    const error = new Error("Unlock failed", {
      cause: { code: "APPROVAL_PENDING" },
    });

    expect(isWalletApprovalPending(error)).toBe(true);
  });

  it("does not match a failed connection", () => {
    expect(
      isWalletApprovalPending({
        code: "CONNECTION_FAILED",
        message: "Another approval request is already pending",
      }),
    ).toBe(false);
  });
});
