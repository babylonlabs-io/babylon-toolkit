/**
 * @jest-environment jsdom
 *
 * A .ts file, not .tsx: on this release line jest.config.js runs only the
 * node project's *.test.ts files, and renderHook needs the DOM set here.
 */
import { useChainConnector } from "@babylonlabs-io/wallet-connector";
import { renderHook } from "@testing-library/react";

import { useBTCWallet } from "@/ui/common/context/wallet/BTCWalletProvider";
import { useIsLedgerExitOnly } from "@/ui/common/hooks/useIsLedgerExitOnly";

jest.mock("@babylonlabs-io/wallet-connector", () => ({
  useChainConnector: jest.fn(),
}));
jest.mock("@/ui/common/context/wallet/BTCWalletProvider", () => ({
  useBTCWallet: jest.fn(),
}));

describe("useIsLedgerExitOnly", () => {
  it("is true when a Ledger is the connected BTC wallet", () => {
    (useBTCWallet as jest.Mock).mockReturnValue({ connected: true });
    (useChainConnector as jest.Mock).mockReturnValue({
      connectedWallet: { id: "ledger_btc" },
    });

    const { result } = renderHook(() => useIsLedgerExitOnly());

    expect(result.current).toBe(true);
  });

  it("is false when another wallet is the connected BTC wallet", () => {
    (useBTCWallet as jest.Mock).mockReturnValue({ connected: true });
    (useChainConnector as jest.Mock).mockReturnValue({
      connectedWallet: { id: "unisat" },
    });

    const { result } = renderHook(() => useIsLedgerExitOnly());

    expect(result.current).toBe(false);
  });

  it("is false once the BTC wallet has disconnected", () => {
    (useBTCWallet as jest.Mock).mockReturnValue({ connected: false });
    (useChainConnector as jest.Mock).mockReturnValue({
      connectedWallet: { id: "ledger_btc" },
    });

    const { result } = renderHook(() => useIsLedgerExitOnly());

    expect(result.current).toBe(false);
  });
});
