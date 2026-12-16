/** @jest-environment jsdom */
import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { createElement, type PropsWithChildren } from "react";

import { Delegation } from "@/ui/common/components/Delegations/Delegation";
import { Delegations } from "@/ui/common/components/Delegations/Delegations";
import { MultistakingForm } from "@/ui/common/components/Multistaking/MultistakingForm/MultistakingForm";
import { MultistakingModal } from "@/ui/common/components/Multistaking/MultistakingModal/MultistakingModal";
import * as constants from "@/ui/common/constants";
import { StakingState, useStakingState } from "@/ui/common/state/StakingState";
import {
  DelegationState,
  type Delegation as Phase1Stake,
} from "@/ui/common/types/delegations";
import { GEO_BLOCK_MESSAGE } from "@/ui/common/types/services/healthCheck";

jest.mock("@babylonlabs-io/btc-staking-ts", () => ({}));
jest.mock("@babylonlabs-io/core-ui", () => {
  const { createElement } = jest.requireActual<typeof import("react")>("react");
  return {
    Button: "button",
    Card: "div",
    Heading: "h6",
    Text: "span",
    HiddenField: () => null,
    Hint: ({ children, tooltip }: PropsWithChildren<{ tooltip: string }>) =>
      createElement("div", null, children, tooltip),
    Form: ({ children }: PropsWithChildren) =>
      createElement("form", null, children),
    Popover: ({ open, children }: PropsWithChildren<{ open: boolean }>) =>
      open && children,
  };
});
jest.mock("react-tooltip", () => ({ Tooltip: () => null }));
jest.mock("@/infrastructure/babylon", () => ({}));
jest.mock("@/ui/common/context/wallet/BTCWalletProvider", () => ({
  useBTCWallet: () => ({ connected: true, network: "signet" }),
}));
jest.mock("@/ui/common/components/Modals/SubmitModal", () => ({
  SubmitModal: () => null,
}));
jest.mock("@/ui/common/context/Error/ErrorProvider", () => ({
  useError: () => ({}),
}));
jest.mock("@/ui/common/hooks/client/api/useDelegations", () => ({
  useDelegations: () => ({ data: mockPhase1Data }),
}));
jest.mock("@/ui/common/hooks/client/api/useNetworkInfo", () => ({
  useNetworkInfo: () => ({}),
}));
jest.mock("@/ui/common/hooks/services/useRegistrationService", () => ({
  useRegistrationService: () => ({}),
}));
jest.mock("@/ui/common/hooks/services/useV1TransactionService", () => ({
  useV1TransactionService: () => ({}),
}));
jest.mock("@/ui/common/state/DelegationState", () => ({
  useDelegationState: () => ({}),
}));
jest.mock("@/ui/common/hooks/useEventBus", () => ({
  useEventBus: () => ({ on: jest.fn() }),
}));
jest.mock("@/ui/common/state/BalanceState", () => ({
  useBalanceState: () => ({ stakableBtcBalance: 100000 }),
}));
const mockUseHealthCheck = jest.fn();
jest.mock("@/ui/common/hooks/useHealthCheck", () => ({
  useHealthCheck: () => mockUseHealthCheck(),
}));
const mockUseIsLedgerExitOnly = jest.fn();
jest.mock("@/ui/common/hooks/useIsLedgerExitOnly", () => ({
  useIsLedgerExitOnly: () => mockUseIsLedgerExitOnly(),
}));
const mockUseAppState = jest.fn();
jest.mock("@/ui/common/state", () => ({
  useAppState: () => mockUseAppState(),
}));
const mockUseNetworkFees = jest.fn();
jest.mock("@/ui/common/hooks/client/api/useNetworkFees", () => ({
  useNetworkFees: () => mockUseNetworkFees(),
}));
const mockUseAuthGuard = jest.fn();
jest.mock("@/ui/common/hooks/useAuthGuard", () => ({
  useAuthGuard: () => mockUseAuthGuard(),
}));
jest.mock("@/ui/common/state/MultistakingState", () => ({
  useMultistakingState: () => ({}),
}));
jest.mock(
  "@/ui/common/components/Multistaking/MultistakingForm/FinalityProvidersSection",
  () => ({ FinalityProvidersSection: () => null }),
);
jest.mock(
  "@/ui/common/components/Multistaking/MultistakingForm/AmountSection",
  () => ({ AmountSection: () => null }),
);
jest.mock(
  "@/ui/common/components/Multistaking/MultistakingForm/TimelockSection",
  () => ({ TimelockSection: () => null }),
);
jest.mock(
  "@/ui/common/components/Multistaking/MultistakingForm/StakingFeesSection",
  () => ({ StakingFeesSection: () => null }),
);
jest.mock(
  "@/ui/common/components/Multistaking/MultistakingModal/MultistakingModal",
  () => ({ MultistakingModal: jest.fn(() => null) }),
);
jest.mock("@/ui/common/hooks/client/rpc/queries/useBbnQuery", () => ({
  useBbnQuery: () => ({ balanceQuery: { data: 1 } }),
}));
jest.mock("@/ui/common/hooks/services/useStakingManagerService", () => ({
  useStakingManagerService: () => ({ isLoading: false }),
}));
const mockGetProvider = jest.fn();
jest.mock("@/ui/common/state/FinalityProviderState", () => ({
  useFinalityProviderState: () => ({
    getRegisteredFinalityProvider: mockGetProvider,
    getFinalityProviderName: () => "Provider",
  }),
}));

const title = "New BTC staking has ended";
const message =
  "You can no longer create, register, expand or renew BTC stakes. Your existing stakes stay visible, and you can still unbond and withdraw when eligible.";

beforeEach(() => {
  jest.replaceProperty(constants, "STAKING_DISABLED", true);
  mockUseHealthCheck.mockReturnValue({
    isApiNormal: true,
    isGeoBlocked: false,
  });
  mockUseIsLedgerExitOnly.mockReturnValue(false);
  mockUseAuthGuard.mockReturnValue({ connected: false });
  mockUseAppState.mockReturnValue({
    networkInfo: { params: { bbnStakingParams: { latestParam: {} } } },
  });
  mockUseNetworkFees.mockReturnValue({ data: { fastestFee: 5, hourFee: 1 } });
  mockGetProvider.mockReturnValue({});
});

afterEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

it("shows the regional restriction before the sunset notice", () => {
  mockUseHealthCheck.mockReturnValue({ isGeoBlocked: true });
  const { result } = renderHook(useStakingState, { wrapper: StakingState });
  expect(result.current.disabled).toEqual({
    title: "Unavailable In Your Region",
    message: GEO_BLOCK_MESSAGE,
  });
});

it("keeps the Ledger notice when staking is enabled", () => {
  jest.replaceProperty(constants, "STAKING_DISABLED", false);
  mockUseIsLedgerExitOnly.mockReturnValue(true);
  const { result } = renderHook(useStakingState, { wrapper: StakingState });
  expect(result.current.disabled).toEqual({
    title: "Staking Unavailable With Ledger",
    message:
      "New stakes, stake extensions and Phase-1 registrations are paused for Ledger. You can still unbond and withdraw. Update the Babylon BTC Staking app on your Ledger to the latest version before signing.",
  });
});

it.each(["ready", "missing fees", "missing parameters"])(
  "shows only the sunset notice and wallet connection with %s",
  (state) => {
    if (state === "missing fees")
      mockUseNetworkFees.mockReturnValue({ isError: true });
    if (state === "missing parameters")
      mockUseAppState.mockReturnValue({ isError: true });
    const { container } = render(createElement(MultistakingForm), {
      wrapper: StakingState,
    });

    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByText(/downtime/i)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Connect Wallets" }),
    ).toBeTruthy();
    expect(container.querySelector("form")).toBeNull();
    expect(MultistakingModal).not.toHaveBeenCalled();
  },
);

it("shows only the notice to a connected Ledger user after the sunset", () => {
  mockUseIsLedgerExitOnly.mockReturnValue(true);
  mockUseAuthGuard.mockReturnValue({ connected: true });
  const { container } = render(createElement(MultistakingForm), {
    wrapper: StakingState,
  });
  expect(screen.getByText(message)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(container.querySelector("form")).toBeNull();
  expect(MultistakingModal).not.toHaveBeenCalled();
});

it("mounts the staking form and modal when staking is enabled", () => {
  jest.replaceProperty(constants, "STAKING_DISABLED", false);
  const { container } = render(createElement(MultistakingForm), {
    wrapper: StakingState,
  });
  expect(container.querySelector("form")).not.toBeNull();
  expect(MultistakingModal).toHaveBeenCalled();
  expect(screen.queryByText(title)).toBeNull();
});

const mockPhase1Data = {
  delegations: [
    {
      state: DelegationState.ACTIVE,
      stakingTxHashHex: "stake",
      stakingTx: { startTimestamp: "" },
      isEligibleForTransition: true,
    } as Phase1Stake,
  ],
};

function renderPhase1(state: string, intermediateState?: string) {
  const onUnbond = jest.fn();
  const onWithdraw = jest.fn();
  const row = createElement(Delegation, {
    currentTime: Date.now(),
    delegation: { ...mockPhase1Data.delegations[0], state },
    intermediateState,
    onRegistration: jest.fn(),
    onUnbond,
    onWithdraw,
  });
  render(createElement("table", null, createElement("tbody", null, row)), {
    wrapper: StakingState,
  });
  return { onUnbond, onWithdraw };
}

describe.each([true, false])("Phase-1 labels with sunset=%s", (sunset) => {
  beforeEach(() => {
    jest.replaceProperty(constants, "STAKING_DISABLED", sunset);
    mockGetProvider.mockReturnValue(null);
  });

  it("labels the Phase-1 table", () => {
    render(createElement(Delegations), { wrapper: StakingState });
    const heading = screen.getByRole("heading");
    expect(heading.textContent).toBe(
      sunset ? "Phase-1 Stakes" : "Pending Registration",
    );
  });

  it("labels an active stake without a registration in progress", () => {
    renderPhase1(DelegationState.ACTIVE);
    expect(
      screen.getByText(sunset ? "Active" : "Pending Registration"),
    ).toBeTruthy();
  });

  it.each([
    [DelegationState.PENDING, "Stake is pending confirmation on Bitcoin"],
    [DelegationState.UNBONDING, "Stake unbonding is in progress"],
    [DelegationState.UNBONDED, "Stake has been unbonded"],
    [DelegationState.WITHDRAWN, "Stake has been withdrawn"],
  ])("shows the %s tooltip for an unregistered provider", (state, tooltip) => {
    renderPhase1(state);
    expect(
      screen.getByText(
        sunset
          ? tooltip
          : "Your Finality Provider is not registered on Babylon Genesis. You need to wait for their registration to become eligible to register your stake to Babylon Genesis",
      ),
    ).toBeTruthy();
  });

  it("preserves a registration in progress", () => {
    renderPhase1(
      DelegationState.ACTIVE,
      DelegationState.INTERMEDIATE_TRANSITIONING,
    );
    expect(screen.getByText("Active/Pending Registration")).toBeTruthy();
  });

  it("preserves a pending stake", () => {
    renderPhase1(DelegationState.PENDING);
    expect(screen.getByText("Pending")).toBeTruthy();
  });
});

it.each([true, false])(
  "keeps Phase-1 unbonding available with sunset=%s",
  (sunset) => {
    jest.replaceProperty(constants, "STAKING_DISABLED", sunset);
    const { onUnbond } = renderPhase1(DelegationState.ACTIVE);
    const register = screen.getByRole<HTMLButtonElement>("button", {
      name: "Register",
    });
    expect(register.disabled).toBe(sunset);
    fireEvent.click(screen.getByRole("button", { name: "" }));
    fireEvent.click(screen.getByText("Unbond"));
    expect(onUnbond).toHaveBeenCalledWith("stake");
  },
);

it.each([true, false])(
  "keeps Phase-1 withdrawals available with sunset=%s",
  (sunset) => {
    jest.replaceProperty(constants, "STAKING_DISABLED", sunset);
    const { onWithdraw } = renderPhase1(DelegationState.UNBONDED);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(onWithdraw).toHaveBeenCalledWith("stake");
  },
);

it("does not tell Phase-1 users to wait for a provider after the sunset", () => {
  mockGetProvider.mockReturnValue(null);
  renderPhase1(DelegationState.ACTIVE);
  expect(screen.getByText("Phase-1 registration has ended.")).toBeTruthy();
  expect(
    screen
      .getByText("Register")
      .closest("[data-tooltip-html]")
      ?.getAttribute("data-tooltip-html"),
  ).toBe(title);
});
