import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useBtcWalletUnlock } from "../useBtcWalletUnlock";

const reconnect = vi.hoisted(() => vi.fn());
const logError = vi.hoisted(() => vi.fn());

vi.mock("@/context/wallet", () => ({
  useBTCWallet: () => ({ reconnect }),
}));

vi.mock("@/infrastructure", () => ({
  logger: { error: logError, warn: vi.fn(), info: vi.fn() },
}));

describe("useBtcWalletUnlock", () => {
  beforeEach(() => {
    reconnect.mockReset();
    logError.mockReset();
  });

  it("resolves unlocked when the wallet reconnects", async () => {
    reconnect.mockResolvedValue(undefined);
    const { result } = renderHook(() => useBtcWalletUnlock("test unlock"));

    let outcome;
    await act(async () => {
      outcome = await result.current.unlock();
    });

    expect(outcome).toBe("unlocked");
    expect(logError).not.toHaveBeenCalled();
  });

  it("resolves canceled without logging when the user rejects the unlock", async () => {
    reconnect.mockRejectedValue(
      Object.assign(new Error("Connection to Unisat Wallet was rejected"), {
        code: "CONNECTION_REJECTED",
      }),
    );
    const { result } = renderHook(() => useBtcWalletUnlock("test unlock"));

    let outcome;
    await act(async () => {
      outcome = await result.current.unlock();
    });

    expect(outcome).toBe("canceled");
    expect(logError).not.toHaveBeenCalled();
  });

  it("resolves pending without logging when the wallet already has an approval open", async () => {
    reconnect.mockRejectedValue(
      Object.assign(
        new Error("Unisat Wallet already has another request open"),
        {
          code: "APPROVAL_PENDING",
        },
      ),
    );
    const { result } = renderHook(() => useBtcWalletUnlock("test unlock"));

    let outcome;
    await act(async () => {
      outcome = await result.current.unlock();
    });

    expect(outcome).toBe("pending");
    expect(logError).not.toHaveBeenCalled();
  });

  it("resolves failed and logs with its context when the wallet does not answer", async () => {
    const timeout = Object.assign(
      new Error("Unisat Wallet did not respond while requesting accounts."),
      { code: "CONNECTION_FAILED" },
    );
    reconnect.mockRejectedValue(timeout);
    const { result } = renderHook(() => useBtcWalletUnlock("test unlock"));

    let outcome;
    await act(async () => {
      outcome = await result.current.unlock();
    });

    expect(outcome).toBe("failed");
    expect(logError).toHaveBeenCalledWith(timeout, {
      data: { context: "test unlock" },
    });
  });
});
