import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { COPY } from "@/copy";
import type { WalletUnlockOutcome } from "@/hooks/useBtcWalletUnlock";

import { WalletLockedCallout } from "../WalletLockedCallout";

const unlockState = vi.hoisted(() => ({
  unlock: vi.fn<() => Promise<WalletUnlockOutcome>>(),
  isUnlocking: false,
}));
vi.mock("@/hooks/useBtcWalletUnlock", () => ({
  useBtcWalletUnlock: () => unlockState,
}));

afterEach(() => {
  unlockState.unlock.mockReset();
  unlockState.isUnlocking = false;
});

describe("WalletLockedCallout", () => {
  it("asks the wallet to unlock once when Unlock wallet is clicked", () => {
    unlockState.unlock.mockResolvedValue("unlocked");
    render(<WalletLockedCallout />);

    fireEvent.click(screen.getByRole("button", { name: "Unlock wallet" }));

    expect(unlockState.unlock).toHaveBeenCalledTimes(1);
  });

  it("disables the action and says Unlocking wallet... while an unlock is in flight", () => {
    unlockState.isUnlocking = true;
    render(<WalletLockedCallout />);

    expect(
      screen.getByRole("button", { name: "Unlocking wallet..." }),
    ).toBeDisabled();
  });

  it("explains that the wallet already has a request open when it refuses the unlock", async () => {
    unlockState.unlock.mockResolvedValue("pending");
    render(<WalletLockedCallout />);

    fireEvent.click(screen.getByRole("button", { name: "Unlock wallet" }));

    expect(
      await screen.findByText(
        "Your Bitcoin wallet already has a request open. Finish it in the wallet window, or open the wallet from your browser's toolbar.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(COPY.wallet.locked.description),
    ).not.toBeInTheDocument();
  });

  it("says the unlock was canceled when the user cancels it", async () => {
    unlockState.unlock.mockResolvedValue("canceled");
    render(<WalletLockedCallout />);

    fireEvent.click(screen.getByRole("button", { name: "Unlock wallet" }));

    expect(
      await screen.findByText(
        "Unlock was canceled. Unlock your Bitcoin wallet, then try again.",
      ),
    ).toBeInTheDocument();
  });

  it("points to the browser toolbar when the unlock fails", async () => {
    unlockState.unlock.mockResolvedValue("failed");
    render(<WalletLockedCallout />);

    fireEvent.click(screen.getByRole("button", { name: "Unlock wallet" }));

    expect(
      await screen.findByText(COPY.wallet.locked.failedDescription),
    ).toBeInTheDocument();
  });

  it("drops the previous attempt's text when Unlock wallet is clicked again", async () => {
    unlockState.unlock.mockResolvedValueOnce("pending");
    render(<WalletLockedCallout />);
    fireEvent.click(screen.getByRole("button", { name: "Unlock wallet" }));
    await screen.findByText(COPY.wallet.locked.pendingDescription);

    unlockState.unlock.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "Unlock wallet" }));

    expect(
      await screen.findByText(COPY.wallet.locked.description),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(COPY.wallet.locked.pendingDescription),
    ).not.toBeInTheDocument();
  });

  it("shows no unlock action where the screen already offers one", () => {
    render(<WalletLockedCallout showUnlockAction={false} />);

    expect(screen.getByText(COPY.wallet.locked.title)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
