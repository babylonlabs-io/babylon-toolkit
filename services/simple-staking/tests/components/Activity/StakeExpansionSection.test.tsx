import { render, screen } from "@testing-library/react";
import type { PropsWithChildren } from "react";

import { StakeExpansionSection } from "@/ui/common/components/Activity/components/StakeExpansionSection";
import type { DelegationWithFP } from "@/ui/common/types/delegationsV2";

jest.mock("@babylonlabs-io/core-ui", () => {
  const Passthrough = ({ children }: PropsWithChildren) => <>{children}</>;
  const Hint = ({
    children,
    tooltip,
  }: PropsWithChildren<{ tooltip: string }>) => (
    <>
      {children}
      <span>{tooltip}</span>
    </>
  );
  return {
    Accordion: Passthrough,
    AccordionSummary: Passthrough,
    AccordionDetails: Passthrough,
    Hint,
    Text: Passthrough,
    ThemedIcon: Passthrough,
  };
});
jest.mock("@/ui/common/hooks/services/useExpansionHistoryService", () => ({
  useExpansionHistoryService: () => ({ getHistoryCount: () => 2 }),
}));

const mockHasVerifiedTimelockRenewal = jest.fn();
jest.mock(
  "@/ui/common/hooks/services/useVerifiedStakingExpansionService",
  () => ({
    useVerifiedStakingExpansionService: () => ({
      openVerifiedExpansionModalForDelegation: jest.fn(),
      getVerifiedExpansionInfoForDelegation: () => ({
        hasVerifiedExpansions: true,
        count: 1,
      }),
      hasVerifiedTimelockRenewal: () => mockHasVerifiedTimelockRenewal(),
    }),
  }),
);
jest.mock("@/ui/common/state", () => ({
  useAppState: () => ({ isLoading: false }),
}));
jest.mock("@/ui/common/state/DelegationV2State", () => ({
  useDelegationV2State: () => ({ delegations: [] }),
}));
jest.mock("@/ui/common/state/StakingExpansionState", () => ({
  useStakingExpansionState: () => ({
    goToStep: jest.fn(),
    setFormData: jest.fn(),
    processing: false,
    openExpansionHistoryModal: jest.fn(),
    expansionDisabled: false,
  }),
}));

const mockUseIsLedgerExitOnly = jest.fn();
jest.mock("@/ui/common/hooks/useIsLedgerExitOnly", () => ({
  useIsLedgerExitOnly: () => mockUseIsLedgerExitOnly(),
}));

const delegation = { stakingTxHashHex: "staking-tx-hash" } as DelegationWithFP;

const button = (name: string) =>
  screen.getByRole("button", { name: new RegExp(name) }) as HTMLButtonElement;

describe("StakeExpansionSection", () => {
  it("disables Renew Staking Term and Verified Stake Extension when a Ledger is connected", () => {
    mockUseIsLedgerExitOnly.mockReturnValue(true);
    mockHasVerifiedTimelockRenewal.mockReturnValue(false);

    render(<StakeExpansionSection delegation={delegation} />);

    expect(button("Renew Staking Term").disabled).toBe(true);
    expect(button("Verified Stake Extension").disabled).toBe(true);
  });

  it("does not send a Ledger user with a verified renewal to Verified Stake Extension", () => {
    mockUseIsLedgerExitOnly.mockReturnValue(true);
    mockHasVerifiedTimelockRenewal.mockReturnValue(true);

    render(<StakeExpansionSection delegation={delegation} />);

    expect(
      screen.queryByText(/Please check 'Verified Stake Extension'/),
    ).toBeNull();
  });

  it("enables Renew Staking Term and Verified Stake Extension for a non-Ledger wallet", () => {
    mockUseIsLedgerExitOnly.mockReturnValue(false);
    mockHasVerifiedTimelockRenewal.mockReturnValue(false);

    render(<StakeExpansionSection delegation={delegation} />);

    expect(button("Renew Staking Term").disabled).toBe(false);
    expect(button("Verified Stake Extension").disabled).toBe(false);
  });
});
