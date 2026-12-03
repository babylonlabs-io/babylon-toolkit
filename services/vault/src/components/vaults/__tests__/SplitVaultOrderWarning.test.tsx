import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { VaultOrderParams } from "@/applications/aave/positionNotifications";
import { COPY } from "@/copy";

import { SplitVaultOrderWarning } from "../SplitVaultOrderWarning";

const SPLIT_RISK_PARAMS = {
  CF: 0.78,
  THF: 1.08,
  LB: 1.05,
  expectedHF: 0.99,
};

const mocks = vi.hoisted(() => ({
  applyReorderedOrder: vi.fn(),
  executeReorder: vi.fn().mockResolvedValue(true),
  splitOrder: {
    expectedVaultIds: [] as string[] | null,
    hasMismatch: false,
    isError: false,
  },
  orderParams: null as VaultOrderParams | null,
  status: "ready" as string,
  pendingWrite: null as { phase: "submitting" } | null,
}));

vi.mock("@/applications/aave/hooks/useSplitVaultOrder", () => ({
  useSplitVaultOrder: () => mocks.splitOrder,
}));

vi.mock("@/applications/aave/hooks/usePositionNotifications", () => ({
  usePositionNotifications: () => ({
    orderParams: mocks.orderParams,
    params: mocks.status === "ready" ? mocks.orderParams : null,
    status: mocks.status,
  }),
}));

vi.mock("@/applications/aave/hooks/useReorderVaults", () => ({
  useReorderVaults: () => ({
    executeReorder: mocks.executeReorder,
    isProcessing: false,
    pendingWrite: mocks.pendingWrite,
    error: null,
    notice: null,
  }),
}));

vi.mock("@/applications/aave/context", () => ({
  useReorderOverride: () => ({
    applyReorderedOrder: mocks.applyReorderedOrder,
  }),
}));

vi.mock("@/hooks/useProtocolGate", () => ({
  useProtocolGateState: () => ({ protocol: null, aave: null }),
}));

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      {children}
    </QueryClientProvider>
  );
}

describe("SplitVaultOrderWarning", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.executeReorder.mockResolvedValue(true);
    mocks.splitOrder = {
      expectedVaultIds: [],
      hasMismatch: false,
      isError: false,
    };
    // A valid 2-vault split whose construction order [sacrificial, protected]
    // the real optimizer accepts.
    mocks.orderParams = {
      ...SPLIT_RISK_PARAMS,
      vaults: [
        { id: "0xprotected", btc: 0.0357, name: "protected" },
        { id: "0xsacrificial", btc: 0.0143, name: "sacrificial" },
      ],
    };
    mocks.status = "ready";
    mocks.pendingWrite = null;
  });

  it("disables the restore action while another Aave transaction from this wallet is in progress", () => {
    mocks.splitOrder = {
      expectedVaultIds: ["0xsacrificial", "0xprotected"],
      hasMismatch: true,
      isError: false,
    };
    mocks.pendingWrite = { phase: "submitting" };

    render(
      <SplitVaultOrderWarning
        connectedAddress="0xuser"
        currentVaultIds={["0xprotected", "0xsacrificial"]}
        onSuccess={vi.fn()}
      />,
      { wrapper: Wrapper },
    );

    expect(
      screen.getByRole("button", {
        name: COPY.vaults.splitOrderWarning.action,
      }),
    ).toBeDisabled();
  });

  it("stays hidden while the contract order matches construction order", () => {
    render(
      <SplitVaultOrderWarning
        connectedAddress="0xuser"
        currentVaultIds={["0xsacrificial", "0xprotected"]}
        onSuccess={vi.fn()}
      />,
      { wrapper: Wrapper },
    );

    expect(
      screen.queryByTestId("split-vault-order-warning"),
    ).not.toBeInTheDocument();
  });

  it("restores construction order from the blocking warning in one click", async () => {
    const current = ["0xprotected", "0xsacrificial"];
    const expected = ["0xsacrificial", "0xprotected"];
    const onSuccess = vi.fn();
    mocks.splitOrder = {
      expectedVaultIds: expected,
      hasMismatch: true,
      isError: false,
    };

    render(
      <SplitVaultOrderWarning
        connectedAddress="0xuser"
        currentVaultIds={current}
        onSuccess={onSuccess}
      />,
      { wrapper: Wrapper },
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      COPY.vaults.splitOrderWarning.body,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: COPY.vaults.splitOrderWarning.action,
      }),
    );

    await waitFor(() => {
      expect(mocks.executeReorder).toHaveBeenCalledWith(expected, {
        kind: "baseline",
        expectedCurrentVaultIds: current,
      });
      expect(mocks.applyReorderedOrder).toHaveBeenCalledWith(expected);
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });
  });

  it("disables the restore action after a successful repair of this queue", async () => {
    mocks.splitOrder = {
      expectedVaultIds: ["0xsacrificial", "0xprotected"],
      hasMismatch: true,
      isError: false,
    };

    render(
      <SplitVaultOrderWarning
        connectedAddress="0xuser"
        currentVaultIds={["0xprotected", "0xsacrificial"]}
        onSuccess={vi.fn()}
      />,
      { wrapper: Wrapper },
    );
    const button = screen.getByRole("button", {
      name: COPY.vaults.splitOrderWarning.action,
    });
    fireEvent.click(button);

    await waitFor(() => expect(button).toBeDisabled());
  });

  it("disables the restore action while the optimizer cannot judge the order", () => {
    mocks.splitOrder = {
      expectedVaultIds: ["0xsacrificial", "0xprotected"],
      hasMismatch: true,
      isError: false,
    };
    mocks.orderParams = null;

    render(
      <SplitVaultOrderWarning
        connectedAddress="0xuser"
        currentVaultIds={["0xprotected", "0xsacrificial"]}
        onSuccess={vi.fn()}
      />,
      { wrapper: Wrapper },
    );

    expect(
      screen.getByRole("button", {
        name: COPY.vaults.splitOrderWarning.action,
      }),
    ).toBeDisabled();
  });

  it("disables the restore action when orderParams holds a different vault set", () => {
    mocks.splitOrder = {
      expectedVaultIds: ["0xsacrificial", "0xprotected"],
      hasMismatch: true,
      isError: false,
    };
    mocks.orderParams = {
      ...SPLIT_RISK_PARAMS,
      vaults: [
        { id: "0xprotected", btc: 0.0357, name: "protected" },
        { id: "0xsacrificial", btc: 0.0143, name: "sacrificial" },
        { id: "0xextra", btc: 0.01, name: "extra" },
      ],
    };

    render(
      <SplitVaultOrderWarning
        connectedAddress="0xuser"
        currentVaultIds={["0xprotected", "0xsacrificial"]}
        onSuccess={vi.fn()}
      />,
      { wrapper: Wrapper },
    );

    expect(
      screen.getByRole("button", {
        name: COPY.vaults.splitOrderWarning.action,
      }),
    ).toBeDisabled();
  });

  it("disables the restore action when expectedVaultIds contains duplicate IDs", () => {
    mocks.splitOrder = {
      expectedVaultIds: ["0xsacrificial", "0xsacrificial"],
      hasMismatch: true,
      isError: false,
    };

    render(
      <SplitVaultOrderWarning
        connectedAddress="0xuser"
        currentVaultIds={["0xprotected", "0xsacrificial"]}
        onSuccess={vi.fn()}
      />,
      { wrapper: Wrapper },
    );

    expect(
      screen.getByRole("button", {
        name: COPY.vaults.splitOrderWarning.action,
      }),
    ).toBeDisabled();
  });

  it("keeps restore enabled under stale-price when the optimizer accepts the split order", () => {
    mocks.splitOrder = {
      expectedVaultIds: ["0xsacrificial", "0xprotected"],
      hasMismatch: true,
      isError: false,
    };
    mocks.status = "stale-price";

    render(
      <SplitVaultOrderWarning
        connectedAddress="0xuser"
        currentVaultIds={["0xprotected", "0xsacrificial"]}
        onSuccess={vi.fn()}
      />,
      { wrapper: Wrapper },
    );

    expect(
      screen.getByRole("button", {
        name: COPY.vaults.splitOrderWarning.action,
      }),
    ).toBeEnabled();
  });

  it("warns that the order is unverified when the registry read fails", () => {
    mocks.splitOrder = {
      expectedVaultIds: null,
      hasMismatch: false,
      isError: true,
    };

    render(
      <SplitVaultOrderWarning
        connectedAddress="0xuser"
        currentVaultIds={["0xprotected", "0xsacrificial"]}
        onSuccess={vi.fn()}
      />,
      { wrapper: Wrapper },
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      COPY.vaults.splitOrderWarning.unverifiedBody,
    );
  });

  it("stays hidden when the optimizer would move away from construction order, including with zero debt", () => {
    // 0.0143 / 0.0357 split plus a third 0.01 BTC vault with zero debt: the
    // real optimizer prefers 0.0357 first over restoring [0.0143, 0.0357, 0.01].
    mocks.splitOrder = {
      expectedVaultIds: ["0xsacrificial", "0xprotected", "0xthird"],
      hasMismatch: true,
      isError: false,
    };
    mocks.orderParams = {
      ...SPLIT_RISK_PARAMS,
      totalDebtUsd: 0,
      vaults: [
        { id: "0xprotected", btc: 0.0357, name: "protected" },
        { id: "0xthird", btc: 0.01, name: "third" },
        { id: "0xsacrificial", btc: 0.0143, name: "sacrificial" },
      ],
    };

    render(
      <SplitVaultOrderWarning
        connectedAddress="0xuser"
        currentVaultIds={["0xprotected", "0xthird", "0xsacrificial"]}
        onSuccess={vi.fn()}
      />,
      { wrapper: Wrapper },
    );

    expect(
      screen.queryByTestId("split-vault-order-warning"),
    ).not.toBeInTheDocument();
  });
});
