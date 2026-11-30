import { expect, test, vi } from "vitest";

import { Network } from "@/core/types";
import { ERROR_CODES, WalletError } from "@/error";

import { UnisatProvider } from "../provider";

const config = {
  coinName: "Signet BTC",
  coinSymbol: "sBTC",
  networkName: "BTC signet",
  mempoolApiUrl: "https://mempool.space/signet",
  network: Network.SIGNET,
};

// UniSat's page provider rejects with a plain `{ code, message }` object, not
// an Error, so each rejection below has that shape.
function providerWhoseAccountsRequestRejects(rejection: unknown): UnisatProvider {
  return new UnisatProvider({ requestAccounts: vi.fn().mockRejectedValue(rejection) }, config);
}

test("maps UniSat's already-pending rejection to APPROVAL_PENDING", async () => {
  const provider = providerWhoseAccountsRequestRejects({
    code: -32603,
    message: "Another approval request is already pending",
  });

  const error = await provider.connectWallet().catch((e: unknown) => e);

  expect(error).toBeInstanceOf(WalletError);
  expect(error).toMatchObject({ code: ERROR_CODES.APPROVAL_PENDING, wallet: "Unisat" });
});

test("maps UniSat's User Cancel (4001) to CONNECTION_REJECTED", async () => {
  const provider = providerWhoseAccountsRequestRejects({ code: 4001, message: "User Cancel" });

  const error = await provider.connectWallet().catch((e: unknown) => e);

  expect(error).toBeInstanceOf(WalletError);
  expect(error).toMatchObject({ code: ERROR_CODES.CONNECTION_REJECTED, wallet: "Unisat" });
});

test("maps a rejection worded as rejected but carrying no code to CONNECTION_REJECTED", async () => {
  const provider = providerWhoseAccountsRequestRejects({ message: "User rejected the request." });

  const error = await provider.connectWallet().catch((e: unknown) => e);

  expect(error).toBeInstanceOf(WalletError);
  expect(error).toMatchObject({ code: ERROR_CODES.CONNECTION_REJECTED, wallet: "Unisat" });
});

test("keeps an unrecognised accounts-request failure as CONNECTION_FAILED with its message", async () => {
  const provider = providerWhoseAccountsRequestRejects({ code: -32603, message: "Unable to open approval window" });

  const error = await provider.connectWallet().catch((e: unknown) => e);

  expect(error).toBeInstanceOf(WalletError);
  expect(error).toMatchObject({
    code: ERROR_CODES.CONNECTION_FAILED,
    message: "Unable to open approval window",
    wallet: "Unisat",
  });
});
