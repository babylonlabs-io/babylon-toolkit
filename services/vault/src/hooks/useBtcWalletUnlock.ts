import { useCallback, useState } from "react";

import { useBTCWallet } from "@/context/wallet";
import { logger } from "@/infrastructure";
import { normalizeError } from "@/utils/errors/normalizeError";
import { isUserCancellation } from "@/utils/errors/userCancellation";
import { isWalletApprovalPending } from "@/utils/errors/walletApprovalPending";

/**
 * How an unlock attempt ended.
 * - `unlocked`: the wallet answered and the provider cleared `locked`.
 * - `canceled`: the user closed or canceled the wallet's window.
 * - `pending`: the wallet already has another approval open and refused this
 *   request; the open approval is left in place.
 * - `failed`: anything else, such as the wallet not answering in time.
 */
export type WalletUnlockOutcome =
  | "unlocked"
  | "canceled"
  | "pending"
  | "failed";

interface UseBtcWalletUnlockResult {
  /**
   * Asks the wallet to unlock / re-authorize via `reconnect()`. When no other
   * request is waiting, the wallet opens its unlock prompt. When a request is
   * already waiting on the wallet's unlock, UniSat joins that unlock and
   * raises no window, so a click alone cannot bring the wallet forward; the
   * locked-wallet notice also says how to open the wallet from the browser
   * toolbar. On success the provider clears `locked`. Safe to call
   * repeatedly; the in-flight call is tracked by
   * {@link UseBtcWalletUnlockResult.isUnlocking}. Never rejects: resolves to
   * how the attempt ended.
   */
  unlock: () => Promise<WalletUnlockOutcome>;
  isUnlocking: boolean;
}

/**
 * Drives the BTC wallet unlock affordance shared by the navbar, the deposit
 * progress view and the locked-wallet notice. Re-runs the wallet's connect
 * flow to prompt an unlock and tracks the in-flight state. A canceled prompt
 * and a request the wallet refused because another approval is open are
 * expected and not logged; genuine failures are reported with the call-site
 * context.
 *
 * @param logContext - Identifies the call site in error logs.
 */
export function useBtcWalletUnlock(
  logContext: string,
): UseBtcWalletUnlockResult {
  const { reconnect } = useBTCWallet();
  const [isUnlocking, setIsUnlocking] = useState(false);

  const unlock = useCallback(async (): Promise<WalletUnlockOutcome> => {
    setIsUnlocking(true);
    try {
      await reconnect();
      return "unlocked";
    } catch (error) {
      if (isUserCancellation(error)) return "canceled";
      if (isWalletApprovalPending(error)) return "pending";
      logger.error(normalizeError(error), { data: { context: logContext } });
      return "failed";
    } finally {
      setIsUnlocking(false);
    }
  }, [reconnect, logContext]);

  return { unlock, isUnlocking };
}
