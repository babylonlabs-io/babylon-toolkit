import "@/config/env";
import * as ecc from "@bitcoin-js/tiny-secp256k1-asmjs";
import { initEccLib } from "bitcoinjs-lib";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import type { Hex } from "viem";

import { V3ModalShell } from "@/components/shared/V3ModalShell";
import { DEPOSIT_VIEW_MAX_WIDTH_CLASS } from "@/components/simple/DepositProgressView/layout";
import { ResumeSignContent } from "@/components/simple/ResumeDepositContent";
import { useBTCWallet } from "@/context/wallet";
import "@/globals.css";
import { useBtcPublicKey } from "@/hooks/useBtcPublicKey";
import { PEGIN_DISPLAY_LABELS } from "@/models/peginStateMachine";
import Providers from "@/providers";
import { Router } from "@/router";
import type { VaultActivity } from "@/types/activity";

import {
  RECORDED_DEPOSITOR,
  RECORDED_VAULT_PROVIDER,
} from "./replay/contracts";

initEccLib(ecc);

// Minimal pending deposit activity for the resumed payout start card.
// `autoStart={false}` stops in `BtcActionGate` before signing begins.
const RESUME_PAYOUT_ACTIVITY: VaultActivity = {
  id: `0x${"11".repeat(32)}` as Hex,
  collateral: {
    amount: "0.02",
    symbol: "BTC",
  },
  providers: [{ id: RECORDED_VAULT_PROVIDER.ETH_ADDRESS }],
  displayLabel: PEGIN_DISPLAY_LABELS.PENDING,
  unsignedPrePeginTx: "",
  depositorWotsPkHash: `0x${"00".repeat(32)}`,
};

export function ResumePayoutStartHarness() {
  const [open, setOpen] = useState(false);
  const { connected: btcConnected } = useBTCWallet();
  const { publicKey: btcPublicKey } = useBtcPublicKey(btcConnected);

  return (
    <>
      <Router />
      {!open && (
        <button
          className="fixed bottom-4 left-4"
          data-testid="open-resume-payout-start"
          onClick={() => setOpen(true)}
        >
          Open resumed payout start card
        </button>
      )}
      <V3ModalShell open={open} onClose={() => setOpen(false)}>
        <div className={`mx-auto w-full ${DEPOSIT_VIEW_MAX_WIDTH_CLASS}`}>
          <ResumeSignContent
            activity={RESUME_PAYOUT_ACTIVITY}
            btcPublicKey={btcPublicKey}
            autoStart={false}
            depositorEthAddress={RECORDED_DEPOSITOR.ETH_ADDRESS}
            onClose={() => setOpen(false)}
            onSuccess={() => setOpen(false)}
          />
        </div>
      </V3ModalShell>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <MemoryRouter initialEntries={["/vaults"]}>
    <Providers>
      <ResumePayoutStartHarness />
    </Providers>
  </MemoryRouter>,
);
