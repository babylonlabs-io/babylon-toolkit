import { Callout } from "@babylonlabs-io/core-ui";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { Hex } from "viem";

import { UnconfirmedTransactionCallout } from "@/applications/aave/components/UnconfirmedTransactionCallout";
import { useReorderOverride } from "@/applications/aave/context";
import { usePositionNotifications } from "@/applications/aave/hooks/usePositionNotifications";
import { useReorderVaults } from "@/applications/aave/hooks/useReorderVaults";
import { useSplitVaultOrder } from "@/applications/aave/hooks/useSplitVaultOrder";
import {
  findOptimalVaultOrder,
  type Vault,
  type VaultOrderParams,
} from "@/applications/aave/positionNotifications";
import { NotificationCard } from "@/components/shared/NotificationCard";
import { isReorderBlocked } from "@/components/shared/protocolStatus";
import { COPY } from "@/copy";
import { useProtocolGateState } from "@/hooks/useProtocolGate";
import {
  invalidateSplitVaultOrderQuery,
  invalidateVaultQueries,
} from "@/utils/queryKeys";

/**
 * True when the "Apply Optimal Order" optimizer would move the position away
 * from `orderedIds` once debt is open. Restoring such an order would only make
 * the two prompts recommend opposite orders, so the split warning defers to it.
 * Evaluates the vault order using live debt when at or above dust and a
 * positive reference debt at zero or dust debt, independent of BTC price, so
 * zero-debt or stale-price states never mistake an early exit for agreement.
 * Null when the optimizer cannot judge the order yet (missing order params or
 * a different vault set), so Restore must wait.
 */
function optimizerRejectsOrder(
  orderParams: VaultOrderParams | null,
  orderedIds: readonly Hex[],
): boolean | null {
  if (orderParams === null) return null;
  if (orderParams.vaults.length !== orderedIds.length) return null;
  const vaultsById = new Map(
    orderParams.vaults.map((vault) => [vault.id.toLowerCase(), vault]),
  );
  const orderedVaults: Vault[] = [];
  const seen = new Set<string>();
  for (const id of orderedIds) {
    const key = id.toLowerCase();
    if (seen.has(key)) return null;
    const vault = vaultsById.get(key);
    if (!vault) return null;
    seen.add(key);
    orderedVaults.push(vault);
  }
  return (
    findOptimalVaultOrder({ ...orderParams, vaults: orderedVaults }) !== null
  );
}

export function SplitVaultOrderWarning({
  connectedAddress,
  currentVaultIds,
  onSuccess,
}: {
  connectedAddress: string | undefined;
  currentVaultIds: readonly string[];
  onSuccess: () => void;
}) {
  const { expectedVaultIds, hasMismatch, isError } =
    useSplitVaultOrder(currentVaultIds);
  const { orderParams } = usePositionNotifications(connectedAddress);
  const { executeReorder, isProcessing, pendingWrite, error, notice } =
    useReorderVaults();
  const { applyReorderedOrder } = useReorderOverride();
  const gate = useProtocolGateState();
  const queryClient = useQueryClient();
  // The queue this card already repaired. The position read lags the reorder,
  // so the button stays disabled until the queue it shows actually changes.
  const currentOrderKey = currentVaultIds.join(",");
  const [repairedOrderKey, setRepairedOrderKey] = useState<string | null>(null);

  const optimizerVerdict = useMemo(
    () =>
      expectedVaultIds === null
        ? null
        : optimizerRejectsOrder(orderParams, expectedVaultIds),
    [orderParams, expectedVaultIds],
  );

  if (isError) {
    return (
      <NotificationCard
        tone="urgent"
        title={COPY.vaults.splitOrderWarning.unverifiedTitle}
        data-testid="split-vault-order-warning"
      >
        <span>{COPY.vaults.splitOrderWarning.unverifiedBody}</span>
      </NotificationCard>
    );
  }

  if (!hasMismatch || expectedVaultIds === null || optimizerVerdict === true) {
    return null;
  }

  const handleRepair = async () => {
    const success = await executeReorder(expectedVaultIds, {
      kind: "baseline",
      expectedCurrentVaultIds: currentVaultIds as readonly Hex[],
    });
    if (!success) return;
    setRepairedOrderKey(currentOrderKey);
    applyReorderedOrder(expectedVaultIds);
    await Promise.all([
      invalidateVaultQueries(queryClient),
      invalidateSplitVaultOrderQuery(queryClient),
    ]);
    onSuccess();
  };

  return (
    <NotificationCard
      tone="urgent"
      title={COPY.vaults.splitOrderWarning.title}
      data-testid="split-vault-order-warning"
      actions={[
        {
          label: COPY.vaults.splitOrderWarning.action,
          onClick: () => void handleRepair(),
          emphasis: "primary",
          disabled:
            isProcessing ||
            pendingWrite !== null ||
            optimizerVerdict === null ||
            repairedOrderKey === currentOrderKey ||
            isReorderBlocked(gate),
        },
      ]}
    >
      <div className="flex flex-col gap-3">
        <span>{COPY.vaults.splitOrderWarning.body}</span>
        {pendingWrite?.phase === "unconfirmed" ? (
          <UnconfirmedTransactionCallout write={pendingWrite} />
        ) : error ? (
          <Callout variant="error" title={COPY.common.transactionFailedTitle}>
            {error}
          </Callout>
        ) : (
          notice && <Callout variant="warning">{notice}</Callout>
        )}
      </div>
    </NotificationCard>
  );
}
