import {
  Button,
  Card,
  Heading,
  Text,
  CoStakingRewardsSubsection,
  RewardsPreviewModal,
  TokenReward,
  Container,
} from "@babylonlabs-io/core-ui";
import { useWalletConnect } from "@babylonlabs-io/wallet-connector";
import { useMemo, useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router";

import { Content } from "@/ui/common/components/Content/Content";
import { Section } from "@/ui/common/components/Section/Section";
import { AuthGuard } from "@/ui/common/components/Common/AuthGuard";
import { useCosmosWallet } from "@/ui/common/context/wallet/CosmosWalletProvider";
import { getNetworkConfigBBN } from "@/ui/common/config/network/bbn";
import { getNetworkConfigBTC } from "@/ui/common/config/network/btc";
import {
  AnalyticsCategory,
  AnalyticsMessage,
  trackEvent,
  trackViewTime,
} from "@/ui/common/utils/analytics";
import { useRewardsState as useBtcRewardsState } from "@/ui/common/state/RewardState";
import {
  RewardState,
  useRewardState as useBabyRewardState,
} from "@/ui/baby/state/RewardState";
import { ubbnToBaby } from "@/ui/common/utils/bbn";
import { maxDecimals } from "@/ui/common/utils/maxDecimals";
import { formatBalance } from "@/ui/common/utils/formatCryptoBalance";
import { isWalletRequestRejected } from "@/ui/common/utils/isWalletRequestRejected";
import { useCombinedRewardsService } from "@/ui/common/hooks/services/useCombinedRewardsService";
import { useLogger } from "@/ui/common/hooks/useLogger";
import {
  ClaimStatus,
  ClaimStatusModal,
  ClaimResult,
} from "@/ui/common/components/Modals/ClaimStatusModal/ClaimStatusModal";
import { useCoStakingState } from "@/ui/common/state/CoStakingState";
import {
  NAVIGATION_STATE_KEYS,
  type NavigationState,
} from "@/ui/common/constants/navigation";

const formatter = Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 2,
});

const MAX_DECIMALS = 6;

/** Sentry `flow` tag and breadcrumb category for the claim on this page. */
const CLAIM_REWARDS_FLOW = "claim_rewards";

/** Shown and reported when a claim throws a value with no readable message. */
const UNKNOWN_CLAIM_ERROR_MESSAGE = "Unknown error";

/**
 * Returns the thrown value as an Error. A wallet can throw a plain object in
 * place of an Error, so its string `message` is read. The object itself is not
 * serialised, because it can carry the wallet address.
 */
function toClaimError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (typeof error === "string") return new Error(error);
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message
  ) {
    return new Error(error.message);
  }

  return new Error(UNKNOWN_CLAIM_ERROR_MESSAGE);
}

function RewardsPageContent() {
  const { open: openWidget } = useWalletConnect();
  const { loading: cosmosWalletLoading, walletName } = useCosmosWallet();
  const logger = useLogger();
  const { logo, coinSymbol: bbnCoinSymbol } = getNetworkConfigBBN();
  const { coinSymbol: btcCoinSymbol } = getNetworkConfigBTC();
  const navigate = useNavigate();

  const {
    rewardBalance: btcRewardUbbn,
    processing: btcProcessing,
    showProcessingModal: btcShowProcessingModal,
    closeProcessingModal: btcCloseProcessingModal,
    openProcessingModal: btcOpenProcessingModal,
    setTransactionHash: btcSetTransactionHash,
  } = useBtcRewardsState();
  const {
    totalReward: babyRewardUbbn,
    loading: babyLoading,
    rewards: babyRewards,
  } = useBabyRewardState();

  const { claimCombined, estimateCombinedClaimGas } =
    useCombinedRewardsService();

  const { eligibility, hasValidBoostData } = useCoStakingState();

  // Convert BTC rewards from ubbn to BABY, using actual on-chain gauge values
  const baseBtcRewardBaby = maxDecimals(
    ubbnToBaby(Number(btcRewardUbbn?.btcStaker ?? 0)),
    MAX_DECIMALS,
  );
  const coStakingAmountBaby = maxDecimals(
    ubbnToBaby(Number(btcRewardUbbn?.coStaker ?? 0)),
    MAX_DECIMALS,
  );

  const babyRewardBaby = maxDecimals(
    ubbnToBaby(Number(babyRewardUbbn || 0n)),
    MAX_DECIMALS,
  );

  // Total rewards = BTC rewards (base + co-staking) + BABY rewards
  // Calculate BTC total in frontend instead of using pre-calculated value
  const totalBabyRewards = maxDecimals(
    baseBtcRewardBaby + coStakingAmountBaby + babyRewardBaby,
    MAX_DECIMALS,
  );

  const [previewOpen, setPreviewOpen] = useState(false);
  const [claimingBtc, setClaimingBtc] = useState(false);
  const [claimingBaby, setClaimingBaby] = useState(false);
  const [claimStatus, setClaimStatus] = useState<ClaimStatus | undefined>();
  const [claimResults, setClaimResults] = useState<ClaimResult[]>([]);
  const [combinedFeeUbbn, setCombinedFeeUbbn] = useState(0);

  const processing =
    btcProcessing || babyLoading || claimingBtc || claimingBaby;
  const showProcessingModal =
    claimingBtc ||
    claimingBaby ||
    btcShowProcessingModal ||
    Boolean(claimStatus);

  function NotConnected() {
    return (
      <div className="flex flex-col gap-2">
        <img
          src="/images/mascot-happy.png"
          alt="Mascot Happy"
          width={400}
          height={240}
          className="mx-auto mt-8 max-h-72 object-cover"
        />
        <Heading variant="h5" className="text-center text-accent-primary">
          No wallet connected
        </Heading>
        <Text variant="body1" className="text-center text-accent-secondary">
          Connect your wallet to check your staking activity and rewards
        </Text>
        <Button
          disabled={cosmosWalletLoading}
          variant="contained"
          fluid={true}
          size="large"
          color="primary"
          // Wrapped because `open` now takes an optional chain, and React would
          // otherwise hand it the click event as one.
          onClick={() => openWidget()}
          className="mt-6"
        >
          Connect Wallet
        </Button>
      </div>
    );
  }

  const handleStakeMoreClick = () => {
    trackEvent(
      AnalyticsCategory.CTA_CLICK,
      AnalyticsMessage.PREFILL_COSTAKING_AMOUNT,
      {
        component: "RewardsPage",
        babyAmount: eligibility.additionalBabyNeeded,
        hasCoStakingBoost:
          coStakingAmountBaby !== undefined && coStakingAmountBaby > 0,
        currentTotalRewards: totalBabyRewards,
        currentCoStakingBonus: coStakingAmountBaby ?? 0,
      },
    );
    navigate("/baby", {
      state: {
        [NAVIGATION_STATE_KEYS.PREFILL_COSTAKING]: true,
      } satisfies NavigationState,
    });
  };

  // Hoist reward checks to avoid duplicate declarations
  const hasBtcRewards =
    btcRewardUbbn &&
    (btcRewardUbbn.btcStaker > 0 || btcRewardUbbn.coStaker > 0);
  const hasBabyRewards = babyRewardUbbn && babyRewardUbbn > 0n;

  // Keep latest view metrics in a ref to avoid effect re-runs
  const latestViewDataRef = useRef({
    pageName: "RewardsPage" as const,
    hasBtcRewards: Boolean(hasBtcRewards),
    hasBabyRewards: Boolean(hasBabyRewards),
    totalRewardsBaby: totalBabyRewards,
    hasCoStakingBoost: Boolean(
      hasValidBoostData &&
        coStakingAmountBaby !== undefined &&
        coStakingAmountBaby > 0,
    ),
  });

  useEffect(() => {
    const hasCoStakingBoost =
      hasValidBoostData &&
      coStakingAmountBaby !== undefined &&
      coStakingAmountBaby > 0;

    latestViewDataRef.current = {
      pageName: "RewardsPage" as const,
      hasBtcRewards: Boolean(hasBtcRewards),
      hasBabyRewards: Boolean(hasBabyRewards),
      totalRewardsBaby: totalBabyRewards,
      hasCoStakingBoost,
    };
  }, [
    hasBtcRewards,
    hasBabyRewards,
    totalBabyRewards,
    coStakingAmountBaby,
    hasValidBoostData,
  ]);

  // Track page viewing time using the ref so cleanup logs the latest metrics
  useEffect(() => {
    const stop = trackViewTime(
      AnalyticsCategory.PAGE_VIEW,
      AnalyticsMessage.PAGE_LEFT,
      latestViewDataRef,
    );
    return () => stop();
  }, []);

  const handleClaimClick = async () => {
    if (processing) return;
    if (!hasBtcRewards && !hasBabyRewards) return;

    trackEvent(
      AnalyticsCategory.CTA_CLICK,
      AnalyticsMessage.CLAIM_ALL_REWARDS,
      {
        hasBtcRewards: Boolean(hasBtcRewards),
        hasBabyRewards: Boolean(hasBabyRewards),
        totalRewardsBaby: totalBabyRewards,
        btcRewardsBaby: baseBtcRewardBaby + (coStakingAmountBaby ?? 0),
        babyRewardsBaby: babyRewardBaby,
        coStakingBonusBaby: coStakingAmountBaby ?? 0,
      },
    );

    const babyRewardsToClaim = hasBabyRewards ? babyRewards : [];
    try {
      const fee = await estimateCombinedClaimGas({
        includeBtc: Boolean(hasBtcRewards),
        babyRewards: babyRewardsToClaim,
      });
      setCombinedFeeUbbn(fee);
    } catch (error) {
      // The claim can still proceed and repeats this estimate when it signs, so
      // a real failure is reported there.
      logger.warn("Failed to estimate combined claim gas", {
        category: CLAIM_REWARDS_FLOW,
        error: toClaimError(error).message,
      });
      setCombinedFeeUbbn(0);
    }

    setPreviewOpen(true);
  };

  useEffect(() => {
    if (!previewOpen) {
      return;
    }

    const stopTrackingPreview = trackViewTime(
      AnalyticsCategory.MODAL_VIEW,
      AnalyticsMessage.CLAIM_PREVIEW_VIEWED,
      {
        modalName: "RewardsPreviewModal",
      },
    );

    return () => {
      stopTrackingPreview();
    };
  }, [previewOpen]);

  const handleProceed = async () => {
    trackEvent(
      AnalyticsCategory.MODAL_INTERACTION,
      AnalyticsMessage.CONFIRM_CLAIM_REWARDS,
      {
        modalName: "RewardsPreviewModal",
      },
    );
    const startTime = performance.now();
    setPreviewOpen(false);
    // Ensure processing modal is visible for the entire dual-claim flow
    btcOpenProcessingModal();
    setClaimStatus(ClaimStatus.PROCESSING);
    setClaimResults([]);

    try {
      setClaimingBtc(Boolean(hasBtcRewards));
      setClaimingBaby(Boolean(hasBabyRewards));

      const babyRewardsToClaim = hasBabyRewards ? babyRewards : [];

      const result = await claimCombined({
        includeBtc: Boolean(hasBtcRewards),
        babyRewards: babyRewardsToClaim,
      });

      const results: ClaimResult[] = [];
      // When claiming both reward types, show a single combined result
      if (hasBtcRewards && hasBabyRewards) {
        results.push({
          label: `Claim rewards transaction for ${btcCoinSymbol} and ${bbnCoinSymbol} staking`,
          success: Boolean(result?.txHash),
          txHash: result?.txHash,
        });
      } else if (hasBtcRewards) {
        results.push({
          label: `Claim rewards transaction for ${btcCoinSymbol} staking`,
          success: Boolean(result?.txHash),
          txHash: result?.txHash,
        });
      } else if (hasBabyRewards) {
        results.push({
          label: `Claim rewards transaction for ${bbnCoinSymbol} staking`,
          success: Boolean(result?.txHash),
          txHash: result?.txHash,
        });
      }

      // Track successful claim transaction
      const duration = Math.round(performance.now() - startTime);
      trackEvent(
        AnalyticsCategory.FORM_INTERACTION,
        AnalyticsMessage.CLAIM_REWARDS_SUCCESS,
        {
          txHash: result?.txHash,
          durationMs: duration,
          durationSeconds: Math.round(duration / 1000),
          hasBtcRewards: Boolean(hasBtcRewards),
          hasBabyRewards: Boolean(hasBabyRewards),
          totalRewardsBaby: totalBabyRewards,
          btcRewardsBaby: baseBtcRewardBaby + (coStakingAmountBaby ?? 0),
          babyRewardsBaby: babyRewardBaby,
          coStakingBonusBaby: coStakingAmountBaby ?? 0,
        },
      );

      setClaimResults(results);
      setClaimStatus(ClaimStatus.SUCCESS);
    } catch (error) {
      const claimError = toClaimError(error);
      const errorMessage = claimError.message;

      // A declined wallet prompt is a user choice, not a failure.
      if (!isWalletRequestRejected(errorMessage)) {
        logger.error(claimError, {
          tags: { flow: CLAIM_REWARDS_FLOW, walletType: walletName },
        });
      }

      const results: ClaimResult[] = [];
      // When claiming both reward types, show a single combined error result
      if (hasBtcRewards && hasBabyRewards) {
        results.push({
          label: `Claim rewards transaction for ${btcCoinSymbol} and ${bbnCoinSymbol} staking`,
          success: false,
          errorMessage,
        });
      } else if (hasBtcRewards) {
        results.push({
          label: `Claim rewards transaction for ${btcCoinSymbol} staking`,
          success: false,
          errorMessage,
        });
      } else if (hasBabyRewards) {
        results.push({
          label: `Claim rewards transaction for ${bbnCoinSymbol} staking`,
          success: false,
          errorMessage,
        });
      }
      setClaimResults(results);
      setClaimStatus(ClaimStatus.ERROR);
    } finally {
      setClaimingBtc(false);
      setClaimingBaby(false);
    }
  };

  const handleClose = () => {
    if (previewOpen) {
      trackEvent(
        AnalyticsCategory.MODAL_INTERACTION,
        AnalyticsMessage.CANCEL_CLAIM_PREVIEW,
        {
          modalName: "RewardsPreviewModal",
        },
      );
    }
    setPreviewOpen(false);
  };
  // Note: Co-staking bonus is included in BTC rewards, not claimed separately
  const hasAnyRewards = hasBtcRewards || hasBabyRewards;
  const claimDisabled = !hasAnyRewards || processing;

  const isStakeMoreActive = hasValidBoostData;

  const stakeMoreCta = isStakeMoreActive
    ? `Stake ${formatter.format(eligibility.additionalBabyNeeded)} ${bbnCoinSymbol} to Unlock Full Rewards`
    : undefined;

  const transactionFees = useMemo(() => {
    return {
      token:
        combinedFeeUbbn > 0
          ? `${ubbnToBaby(combinedFeeUbbn).toFixed(6)} ${bbnCoinSymbol}`
          : "Calculated in next step",
      usd: "",
    };
  }, [combinedFeeUbbn, bbnCoinSymbol]);

  const tokens = useMemo(() => {
    const items: TokenReward[] = [];

    if (hasBtcRewards) {
      items.push({
        name: `${btcCoinSymbol} Staking`,
        amount: {
          token: formatBalance(baseBtcRewardBaby, bbnCoinSymbol),
          usd: "",
        },
      });
    }

    if (hasBabyRewards) {
      items.push({
        name: `${bbnCoinSymbol} Staking`,
        amount: {
          token: formatBalance(babyRewardBaby, bbnCoinSymbol),
          usd: "",
        },
      });
    }

    if (hasBtcRewards && coStakingAmountBaby && coStakingAmountBaby > 0) {
      items.push({
        name: `Co-staking`,
        amount: {
          token: formatBalance(coStakingAmountBaby, bbnCoinSymbol),
          usd: "",
        },
      });
    }

    return items;
  }, [
    hasBtcRewards,
    hasBabyRewards,
    baseBtcRewardBaby,
    coStakingAmountBaby,
    babyRewardBaby,
    btcCoinSymbol,
    bbnCoinSymbol,
  ]);

  const handleCloseProcessingModal = () => {
    // Reset all claim-related state variables
    btcCloseProcessingModal();
    btcSetTransactionHash("");
    // Ensure claiming flags are reset even if finally blocks didn't execute
    setClaimingBtc(false);
    setClaimingBaby(false);
    setClaimResults([]);
    setClaimStatus(undefined);
  };

  return (
    <Content>
      <Card className="container mx-auto flex max-w-[760px] flex-1 flex-col gap-[3rem] bg-surface px-4 py-6 max-md:border-0">
        <AuthGuard fallback={<NotConnected />}>
          <Container
            as="main"
            className="mx-auto flex max-w-[760px] flex-1 flex-col gap-[2rem]"
          >
            <Section title="Total Rewards">
              <CoStakingRewardsSubsection
                totalAmount={formatBalance(totalBabyRewards)}
                totalSymbol={bbnCoinSymbol}
                btcRewardAmount={formatBalance(baseBtcRewardBaby)}
                btcSymbol={btcCoinSymbol}
                babyRewardAmount={formatBalance(babyRewardBaby)}
                babySymbol={bbnCoinSymbol}
                coStakingAmount={
                  coStakingAmountBaby !== undefined
                    ? formatBalance(coStakingAmountBaby)
                    : undefined
                }
                avatarUrl={logo}
                onClaim={handleClaimClick}
                claimDisabled={claimDisabled}
                onStakeMore={
                  isStakeMoreActive ? handleStakeMoreClick : undefined
                }
                stakeMoreCta={stakeMoreCta}
              />
            </Section>
          </Container>
        </AuthGuard>
      </Card>

      <RewardsPreviewModal
        open={previewOpen}
        processing={processing}
        title="Claim All Rewards"
        onClose={handleClose}
        onProceed={handleProceed}
        tokens={tokens}
        transactionFees={transactionFees}
      />

      <ClaimStatusModal
        open={showProcessingModal}
        onClose={handleCloseProcessingModal}
        loading={processing}
        status={claimStatus}
        results={claimResults}
      />
    </Content>
  );
}

export default function RewardsPage() {
  return (
    <RewardState>
      <RewardsPageContent />
    </RewardState>
  );
}
