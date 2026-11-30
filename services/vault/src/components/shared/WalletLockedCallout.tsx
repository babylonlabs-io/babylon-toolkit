/**
 * WalletLockedCallout
 *
 * The "Bitcoin wallet is locked" notice, with an "Unlock wallet" action. Shown
 * by Deposit Progress, Reclaim and Refund while the BTC wallet reports a lock.
 *
 * The action only asks the wallet to unlock (`useBtcWalletUnlock` →
 * `reconnect()`). It never signs and never retries a flow, so it cannot start
 * a second signing request. A wallet that can report a lock keeps that call
 * safe while another request is waiting (see `getAccounts` in
 * wallet-connector's `IBTCProvider`).
 *
 * The action does not always bring a window forward. When a request is
 * already waiting on UniSat's unlock, a click joins that unlock and raises
 * nothing; the unlock window may be hidden behind the browser. That is why
 * the default body says how to open the wallet from the browser toolbar.
 *
 * The body says how the last attempt from this notice ended. That state lives
 * here, not in the screen, because the notice unmounts once the wallet
 * unlocks, so a later lock starts from the default text.
 */

import { Callout, type CalloutAction, LockIcon } from "@babylonlabs-io/core-ui";
import { useCallback, useMemo, useState } from "react";

import { COPY } from "@/copy";
import {
  useBtcWalletUnlock,
  type WalletUnlockOutcome,
} from "@/hooks/useBtcWalletUnlock";

const LOCK_ICON_SIZE = 24;

const OUTCOME_DESCRIPTIONS: Record<WalletUnlockOutcome, string> = {
  unlocked: COPY.wallet.locked.description,
  canceled: COPY.wallet.locked.canceledDescription,
  pending: COPY.wallet.locked.pendingDescription,
  failed: COPY.wallet.locked.failedDescription,
};

interface WalletLockedCalloutProps {
  /**
   * Whether the notice carries its own unlock button. Off where another
   * control on the screen already unlocks (the deposit's pre-sign entry turns
   * its primary button into "Unlock wallet").
   */
  showUnlockAction?: boolean;
}

export function WalletLockedCallout({
  showUnlockAction = true,
}: WalletLockedCalloutProps) {
  const { unlock, isUnlocking } = useBtcWalletUnlock(
    "Wallet unlock from the locked-wallet notice",
  );
  const [outcome, setOutcome] = useState<WalletUnlockOutcome | null>(null);

  const handleUnlock = useCallback(async () => {
    setOutcome(null);
    setOutcome(await unlock());
  }, [unlock]);

  const actions = useMemo<CalloutAction[] | undefined>(
    () =>
      showUnlockAction
        ? [
            {
              label: isUnlocking
                ? COPY.wallet.locked.unlocking
                : COPY.wallet.locked.unlockButton,
              emphasis: "primary",
              disabled: isUnlocking,
              onClick: () => void handleUnlock(),
            },
          ]
        : undefined,
    [showUnlockAction, isUnlocking, handleUnlock],
  );

  return (
    <Callout
      variant="accent"
      role="alert"
      icon={<LockIcon size={LOCK_ICON_SIZE} color="text-accent-contrast" />}
      title={COPY.wallet.locked.title}
      actions={actions}
    >
      {outcome === null
        ? COPY.wallet.locked.description
        : OUTCOME_DESCRIPTIONS[outcome]}
    </Callout>
  );
}
