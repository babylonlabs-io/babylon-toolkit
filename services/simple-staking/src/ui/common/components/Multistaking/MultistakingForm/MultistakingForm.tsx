import { Form } from "@babylonlabs-io/core-ui";
import { useCallback, useMemo } from "react";
import { DeepPartial } from "react-hook-form";

import { AuthGuard } from "@/ui/common/components/Common/AuthGuard";
import { STAKING_DISABLED } from "@/ui/common/constants";
import { useFormPersistenceState } from "@/ui/common/state/FormPersistenceState";
import {
  useMultistakingState,
  type MultistakingFormFields,
} from "@/ui/common/state/MultistakingState";
import { StakingStep, useStakingState } from "@/ui/common/state/StakingState";
import FF from "@/ui/common/utils/FeatureFlagService";

import { ConnectButton } from "./ConnectButton";
import { FormAlert } from "./FormAlert";
import { MultistakingFormContent } from "./MultistakingFormContent";

export function MultistakingForm() {
  const { stakingInfo, setFormData, goToStep, disabled, blocked } =
    useStakingState();
  const { validationSchema } = useMultistakingState();
  const { btcStakeDraft, setBtcStakeDraft } = useFormPersistenceState();

  const isVariableStakingTerm =
    FF.IsTimelockSelectorEnabled &&
    stakingInfo &&
    stakingInfo.minStakingTimeBlocks !== stakingInfo.maxStakingTimeBlocks;

  const defaultValues = useMemo<Partial<MultistakingFormFields>>(
    () => ({
      finalityProviders: btcStakeDraft?.finalityProviders,
      amount: btcStakeDraft?.amount,
      term:
        btcStakeDraft?.term ??
        (isVariableStakingTerm
          ? stakingInfo?.minStakingTimeBlocks
          : stakingInfo?.defaultStakingTimeBlocks),
      feeRate: btcStakeDraft?.feeRate ?? stakingInfo?.defaultFeeRate ?? 0,
      feeAmount: btcStakeDraft?.feeAmount,
    }),
    [
      btcStakeDraft,
      stakingInfo?.defaultStakingTimeBlocks,
      stakingInfo?.defaultFeeRate,
      stakingInfo?.minStakingTimeBlocks,
      isVariableStakingTerm,
    ],
  );

  const handlePreview = useCallback(
    (formValues: Required<MultistakingFormFields>) => {
      setFormData({
        finalityProviders: Object.values(formValues.finalityProviders),
        term: formValues.term,
        amount: formValues.amount,
        feeRate: formValues.feeRate,
        feeAmount: formValues.feeAmount,
      });

      goToStep(StakingStep.PREVIEW);
    },
    [setFormData, goToStep],
  );

  const handleChange = (data: DeepPartial<MultistakingFormFields>) => {
    const sanitizedFinalityProviders: Record<string, string> = {};

    Object.entries(data.finalityProviders ?? {}).forEach(([key, value]) => {
      if (typeof value === "string") {
        sanitizedFinalityProviders[key] = value;
      }
    });

    setBtcStakeDraft({
      ...data,
      finalityProviders: sanitizedFinalityProviders,
    });
  };

  if (STAKING_DISABLED) {
    return (
      <>
        <FormAlert {...disabled} />
        <AuthGuard fallback={<ConnectButton />} geoBlocked={blocked} />
      </>
    );
  }

  if (!stakingInfo) {
    return null;
  }

  return (
    <Form
      schema={validationSchema}
      mode="onChange"
      reValidateMode="onChange"
      defaultValues={defaultValues}
      onChange={handleChange}
      onSubmit={handlePreview}
    >
      <MultistakingFormContent />
    </Form>
  );
}
