import { getActionButton } from "@/ui/common/components/ActivityCard/utils/actionButtonUtils";
import {
  DelegationV2StakingState,
  type DelegationWithFP,
} from "@/ui/common/types/delegationsV2";
import { FinalityProviderState } from "@/ui/common/types/finalityProviders";

const delegationIn = (state: DelegationV2StakingState) =>
  ({
    state,
    fp: { state: FinalityProviderState.ACTIVE },
  }) as unknown as DelegationWithFP;

const onAction = jest.fn();

describe("getActionButton", () => {
  it("hides Stake on a verified delegation when new stakes are blocked", () => {
    const button = getActionButton(
      delegationIn(DelegationV2StakingState.VERIFIED),
      onAction,
      true,
      false,
      true,
    );

    expect(button).toBeUndefined();
  });

  it("shows Stake on a verified delegation when new stakes are allowed", () => {
    const button = getActionButton(
      delegationIn(DelegationV2StakingState.VERIFIED),
      onAction,
      true,
      false,
      false,
    );

    expect(button?.label).toBe("Stake");
  });

  it("keeps Unbond on an active delegation when new stakes are blocked", () => {
    const button = getActionButton(
      delegationIn(DelegationV2StakingState.ACTIVE),
      onAction,
      true,
      false,
      true,
    );

    expect(button?.label).toBe("Unbond");
  });

  it("keeps Withdraw on a timelock-withdrawable delegation when new stakes are blocked", () => {
    const button = getActionButton(
      delegationIn(DelegationV2StakingState.TIMELOCK_WITHDRAWABLE),
      onAction,
      true,
      false,
      true,
    );

    expect(button?.label).toBe("Withdraw");
  });
});
