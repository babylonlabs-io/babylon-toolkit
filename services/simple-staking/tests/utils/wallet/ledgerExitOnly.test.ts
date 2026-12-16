import type { SignPsbtOptions } from "@babylonlabs-io/btc-staking-ts";

import { ClientError } from "@/ui/common/errors";
import {
  isLedgerBtcWallet,
  withLedgerExitOnlySigning,
  withStakingSunsetSigning,
} from "@/ui/common/utils/wallet/ledgerExitOnly";

const signingRequest = (actionName: string) =>
  ({
    contracts: [],
    action: { name: actionName },
  }) as unknown as SignPsbtOptions;

const createWallet = () => ({
  signPsbt: jest.fn(async () => "signed-psbt-hex"),
  signMessage: jest.fn(async () => "signature"),
  getTransactionHex: jest.fn(async () => "tx-hex"),
});

describe("isLedgerBtcWallet", () => {
  it("recognises the v1 and v2 Ledger staking wallets", () => {
    expect(isLedgerBtcWallet("ledger_btc")).toBe(true);
    expect(isLedgerBtcWallet("ledger_btc_v2")).toBe(true);
  });

  it("does not treat other wallets, or no wallet, as a Ledger staking wallet", () => {
    expect(isLedgerBtcWallet("unisat")).toBe(false);
    expect(isLedgerBtcWallet("ledger_btc_vault")).toBe(false);
    expect(isLedgerBtcWallet(undefined)).toBe(false);
  });
});

describe("withStakingSunsetSigning", () => {
  const reason = "New BTC staking has ended. You can only unbond or withdraw.";

  it.each([
    "sign-btc-staking-transaction",
    "sign-btc-staking-expansion-transaction",
    "sign-btc-slashing-transaction",
    "sign-btc-unbonding-slashing-transaction",
    undefined,
  ])("refuses %s without prompting the wallet", async (action) => {
    const wallet = createWallet();
    const options = action ? signingRequest(action) : undefined;
    await expect(
      withStakingSunsetSigning(wallet).signPsbt("psbt-hex", options),
    ).rejects.toThrow(reason);
    expect(wallet.signPsbt).not.toHaveBeenCalled();
  });

  it("refuses proof of possession without prompting the wallet", async () => {
    const wallet = createWallet();
    await expect(
      withStakingSunsetSigning(wallet).signMessage("proof", "bip322-simple"),
    ).rejects.toThrow(reason);
    expect(wallet.signMessage).not.toHaveBeenCalled();
  });

  it.each(["sign-btc-unbonding-transaction", "sign-btc-withdraw-transaction"])(
    "passes %s to the wallet",
    async (action) => {
      const wallet = createWallet();
      const options = signingRequest(action);
      await expect(
        withStakingSunsetSigning(wallet).signPsbt("psbt-hex", options),
      ).resolves.toBe("signed-psbt-hex");
      expect(wallet.signPsbt).toHaveBeenCalledWith("psbt-hex", options);
    },
  );
});

describe("withLedgerExitOnlySigning", () => {
  it("passes an unbonding transaction request to the wallet", async () => {
    const wallet = createWallet();
    const options = signingRequest("sign-btc-unbonding-transaction");

    const signed = await withLedgerExitOnlySigning(wallet).signPsbt(
      "psbt-hex",
      options,
    );

    expect(signed).toBe("signed-psbt-hex");
    expect(wallet.signPsbt).toHaveBeenCalledWith("psbt-hex", options);
  });

  it("passes a withdrawal transaction request to the wallet", async () => {
    const wallet = createWallet();
    const options = signingRequest("sign-btc-withdraw-transaction");

    const signed = await withLedgerExitOnlySigning(wallet).signPsbt(
      "psbt-hex",
      options,
    );

    expect(signed).toBe("signed-psbt-hex");
    expect(wallet.signPsbt).toHaveBeenCalledWith("psbt-hex", options);
  });

  it("refuses a staking transaction request without prompting the wallet", async () => {
    const wallet = createWallet();

    await expect(
      withLedgerExitOnlySigning(wallet).signPsbt(
        "psbt-hex",
        signingRequest("sign-btc-staking-transaction"),
      ),
    ).rejects.toThrow(ClientError);
    expect(wallet.signPsbt).not.toHaveBeenCalled();
  });

  it("refuses a stake expansion transaction request without prompting the wallet", async () => {
    const wallet = createWallet();

    await expect(
      withLedgerExitOnlySigning(wallet).signPsbt(
        "psbt-hex",
        signingRequest("sign-btc-staking-expansion-transaction"),
      ),
    ).rejects.toThrow(ClientError);
    expect(wallet.signPsbt).not.toHaveBeenCalled();
  });

  it("refuses a slashing transaction request without prompting the wallet", async () => {
    const wallet = createWallet();

    await expect(
      withLedgerExitOnlySigning(wallet).signPsbt(
        "psbt-hex",
        signingRequest("sign-btc-slashing-transaction"),
      ),
    ).rejects.toThrow(ClientError);
    expect(wallet.signPsbt).not.toHaveBeenCalled();
  });

  it("refuses an unbonding slashing transaction request without prompting the wallet", async () => {
    const wallet = createWallet();

    await expect(
      withLedgerExitOnlySigning(wallet).signPsbt(
        "psbt-hex",
        signingRequest("sign-btc-unbonding-slashing-transaction"),
      ),
    ).rejects.toThrow(ClientError);
    expect(wallet.signPsbt).not.toHaveBeenCalled();
  });

  it("refuses a PSBT request that names no action without prompting the wallet", async () => {
    const wallet = createWallet();

    await expect(
      withLedgerExitOnlySigning(wallet).signPsbt("psbt-hex"),
    ).rejects.toThrow(ClientError);
    expect(wallet.signPsbt).not.toHaveBeenCalled();
  });

  it("refuses to sign a proof-of-possession message without prompting the wallet", async () => {
    const wallet = createWallet();

    await expect(
      withLedgerExitOnlySigning(wallet).signMessage(
        "proof-of-possession",
        "bip322-simple",
      ),
    ).rejects.toThrow(ClientError);
    expect(wallet.signMessage).not.toHaveBeenCalled();
  });
});
