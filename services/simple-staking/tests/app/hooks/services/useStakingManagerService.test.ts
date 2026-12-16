/**
 * @jest-environment jsdom
 *
 * A .ts file, not .tsx: on this release line jest.config.js runs only the
 * node project's *.test.ts files, and renderHook needs the DOM set here.
 */
import {
  BabylonBtcStakingManager,
  type BtcProvider,
} from "@babylonlabs-io/btc-staking-ts";
import { useChainConnector } from "@babylonlabs-io/wallet-connector";
import { renderHook } from "@testing-library/react";
import { networks } from "bitcoinjs-lib";

import * as constants from "@/ui/common/constants";
import { useBTCWallet } from "@/ui/common/context/wallet/BTCWalletProvider";
import { ClientError } from "@/ui/common/errors";
import { useStakingManagerService } from "@/ui/common/hooks/services/useStakingManagerService";

jest.mock("@babylonlabs-io/btc-staking-ts", () => ({
  BabylonBtcStakingManager: jest.fn(() => ({})),
}));
jest.mock("@babylonlabs-io/wallet-connector", () => ({
  useChainConnector: jest.fn(),
}));
jest.mock("@/ui/common/context/wallet/BTCWalletProvider", () => ({
  useBTCWallet: jest.fn(),
}));
jest.mock("@/ui/common/context/wallet/CosmosWalletProvider", () => ({
  useCosmosWallet: jest.fn(() => ({ connected: true })),
}));
jest.mock("@/ui/common/hooks/client/rpc/mutation/useBbnTransaction", () => ({
  useBbnTransaction: jest.fn(() => ({ signBbnTx: jest.fn() })),
}));
jest.mock("@/ui/common/hooks/client/rpc/queries/useBbnQuery", () => ({
  useBbnQuery: jest.fn(() => ({ babyTipQuery: { data: 100 } })),
}));
jest.mock("@/ui/common/hooks/useEventBus", () => ({
  useEventBus: jest.fn(() => ({})),
}));
jest.mock("@/ui/common/hooks/useLogger", () => ({
  useLogger: jest.fn(() => ({ info: jest.fn() })),
}));
jest.mock("@/ui/common/state", () => ({
  useAppState: jest.fn(() => ({
    networkInfo: { params: { bbnStakingParams: { versions: [{}] } } },
  })),
}));
jest.mock("@/ui/common/config/network/bbn", () => ({
  getNetworkConfigBBN: jest.fn(() => ({ chainId: "bbn-test" })),
}));
jest.mock("@/ui/common/utils/mempool_api", () => ({ getTxHex: jest.fn() }));

const signingRequest = (name: string) =>
  ({ contracts: [], action: { name } }) as unknown as Parameters<
    BtcProvider["signPsbt"]
  >[1];
const stakingRequest = signingRequest("sign-btc-staking-transaction");

const signPsbt = jest.fn(async () => "signed-psbt-hex");

const providerGivenToManager = (): BtcProvider => {
  const { result } = renderHook(() => useStakingManagerService());
  result.current.createBtcStakingManager();
  return (BabylonBtcStakingManager as unknown as jest.Mock).mock.calls[0][2];
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.replaceProperty(constants, "STAKING_DISABLED", false);
  (useBTCWallet as jest.Mock).mockReturnValue({
    network: networks.testnet,
    connected: true,
    signPsbt,
    signMessage: jest.fn(),
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("useStakingManagerService", () => {
  it.each(["unisat", "ledger_btc"])(
    "allows only exits for %s after the sunset",
    async (id) => {
      jest.replaceProperty(constants, "STAKING_DISABLED", true);
      (useChainConnector as jest.Mock).mockReturnValue({
        connectedWallet: { id },
      });
      const provider = providerGivenToManager();

      await expect(
        provider.signPsbt("psbt-hex", stakingRequest),
      ).rejects.toThrow("New BTC staking has ended");
      expect(signPsbt).not.toHaveBeenCalled();
      await expect(
        provider.signPsbt(
          "psbt-hex",
          signingRequest("sign-btc-unbonding-transaction"),
        ),
      ).resolves.toBe("signed-psbt-hex");
    },
  );

  it("refuses to sign a staking transaction with a connected Ledger without prompting the device", async () => {
    (useChainConnector as jest.Mock).mockReturnValue({
      connectedWallet: { id: "ledger_btc" },
    });

    const provider = providerGivenToManager();

    await expect(provider.signPsbt("psbt-hex", stakingRequest)).rejects.toThrow(
      ClientError,
    );
    expect(signPsbt).not.toHaveBeenCalled();
  });

  it("lets a non-Ledger wallet sign a staking transaction", async () => {
    (useChainConnector as jest.Mock).mockReturnValue({
      connectedWallet: { id: "unisat" },
    });

    const provider = providerGivenToManager();

    await expect(provider.signPsbt("psbt-hex", stakingRequest)).resolves.toBe(
      "signed-psbt-hex",
    );
    expect(signPsbt).toHaveBeenCalledWith("psbt-hex", stakingRequest);
  });

  it("builds no staking manager while the BTC connector is being rebuilt, even though a wallet provider is still stored", () => {
    (useChainConnector as jest.Mock).mockReturnValue(null);

    const { result } = renderHook(() => useStakingManagerService());

    expect(result.current.isLoading).toBe(true);
    expect(result.current.createBtcStakingManager()).toBeNull();
    expect(BabylonBtcStakingManager).not.toHaveBeenCalled();
  });

  it("builds no staking manager when the BTC connector failed to reconnect, even though a wallet provider is still stored", () => {
    (useChainConnector as jest.Mock).mockReturnValue({ connectedWallet: null });

    const { result } = renderHook(() => useStakingManagerService());

    expect(result.current.isLoading).toBe(true);
    expect(result.current.createBtcStakingManager()).toBeNull();
    expect(BabylonBtcStakingManager).not.toHaveBeenCalled();
  });
});
