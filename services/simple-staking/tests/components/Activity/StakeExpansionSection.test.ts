/** @jest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import { createElement, type PropsWithChildren } from "react";

import { StakeExpansionSection } from "@/ui/common/components/Activity/components/StakeExpansionSection";
import * as constants from "@/ui/common/constants";
import type { DelegationWithFP } from "@/ui/common/types/delegationsV2";

jest.mock("@babylonlabs-io/core-ui", () => {
  const { createElement } = jest.requireActual<typeof import("react")>("react");
  const Passthrough = ({ children }: PropsWithChildren) => children;
  const Hint = ({
    children,
    tooltip,
  }: PropsWithChildren<{ tooltip: string }>) =>
    createElement("div", null, children, tooltip);
  return {
    Accordion: ({
      disabled,
      children,
    }: PropsWithChildren<{ disabled: boolean }>) =>
      disabled ? null : children,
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
const mockOpenHistory = jest.fn();
jest.mock("@/ui/common/state/StakingExpansionState", () => ({
  useStakingExpansionState: () => ({
    goToStep: jest.fn(),
    setFormData: jest.fn(),
    processing: false,
    openExpansionHistoryModal: mockOpenHistory,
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

describe.each([
  { sunset: true, ledger: false, blocked: true },
  { sunset: false, ledger: true, blocked: true },
  { sunset: false, ledger: false, blocked: false },
])(
  "StakeExpansionSection with sunset=$sunset and Ledger=$ledger",
  ({ sunset, ledger, blocked }) => {
    beforeEach(() => {
      jest.replaceProperty(constants, "STAKING_DISABLED", sunset);
      mockUseIsLedgerExitOnly.mockReturnValue(ledger);
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.clearAllMocks();
    });

    it("checks both extension actions and keeps history available", () => {
      mockHasVerifiedTimelockRenewal.mockReturnValue(false);

      render(createElement(StakeExpansionSection, { delegation }));

      expect(button("Renew Staking Term").disabled).toBe(blocked);
      expect(button("Verified Stake Extension").disabled).toBe(blocked);
      fireEvent.click(button("Extension History"));
      expect(mockOpenHistory).toHaveBeenCalledWith(delegation);
    });

    it("shows the completion hint only when the user can complete the renewal", () => {
      mockHasVerifiedTimelockRenewal.mockReturnValue(true);

      render(createElement(StakeExpansionSection, { delegation }));

      const hint = screen.queryByText(
        /Please check 'Verified Stake Extension'/,
      );
      expect(Boolean(hint)).toBe(!blocked);
    });
  },
);
