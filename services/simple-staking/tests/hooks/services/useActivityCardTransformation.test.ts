/** @jest-environment jsdom */
import { render, renderHook, screen } from "@testing-library/react";

import * as constants from "@/ui/common/constants";
import { useActivityCardTransformation } from "@/ui/common/hooks/services/useActivityCardTransformation";
import {
  DelegationV2,
  DelegationV2StakingState as State,
} from "@/ui/common/types/delegationsV2";
import {
  FinalityProvider,
  FinalityProviderState,
} from "@/ui/common/types/finalityProviders";

jest.mock("@babylonlabs-io/core-ui", () => ({
  Hint: ({ tooltip }: { tooltip: string }) => tooltip,
}));
jest.mock("@/ui/common/context/wallet/BTCWalletProvider", () => ({
  useBTCWallet: () => ({}),
}));
jest.mock("@/ui/common/state", () => ({ useAppState: () => ({}) }));
jest.mock("@/ui/common/hooks/client/api/useNetworkInfo", () => ({
  useNetworkInfo: () => ({}),
}));
const mockUseIsLedgerExitOnly = jest.fn();
jest.mock("@/ui/common/hooks/useIsLedgerExitOnly", () => ({
  useIsLedgerExitOnly: () => mockUseIsLedgerExitOnly(),
}));

const providers = new Map([
  ["fp", { state: FinalityProviderState.ACTIVE } as FinalityProvider],
]);

beforeEach(() => {
  mockUseIsLedgerExitOnly.mockReturnValue(false);
});

afterEach(() => {
  jest.restoreAllMocks();
});

it("hides Stake on a verified request for Ledger when staking is enabled", () => {
  jest.replaceProperty(constants, "STAKING_DISABLED", false);
  mockUseIsLedgerExitOnly.mockReturnValue(true);
  const verified = {
    state: State.VERIFIED,
    finalityProviderBtcPksHex: ["fp"],
  } as DelegationV2;
  const { result } = renderHook(() =>
    useActivityCardTransformation([verified], providers, jest.fn(), true),
  );

  expect(result.current[0].primaryAction).toBeUndefined();
});

it.each([false, true])(
  "shows eligible Activity actions with sunset=%s",
  (sunset) => {
    jest.replaceProperty(constants, "STAKING_DISABLED", sunset);
    const delegations = [
      State.VERIFIED,
      State.ACTIVE,
      State.TIMELOCK_WITHDRAWABLE,
      State.EARLY_UNBONDING_WITHDRAWABLE,
      State.TIMELOCK_SLASHING_WITHDRAWABLE,
      State.EARLY_UNBONDING_SLASHING_WITHDRAWABLE,
    ].map(
      (state) => ({ state, finalityProviderBtcPksHex: ["fp"] }) as DelegationV2,
    );
    const { result } = renderHook(() =>
      useActivityCardTransformation(delegations, providers, jest.fn(), true),
    );

    expect(result.current.map((card) => card.primaryAction?.label)).toEqual([
      sunset ? undefined : "Stake",
      "Unbond",
      "Withdraw",
      "Withdraw",
      "Withdraw",
      "Withdraw",
    ]);

    const status = result.current[0].details.find(
      ({ label }) => label === "Status",
    );
    render(status?.value);
    expect(
      screen.getByText(
        sunset
          ? "Babylon verified this request. You can no longer complete it."
          : "Stake is verified, you can start staking",
      ),
    ).toBeTruthy();
  },
);
