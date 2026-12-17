import {
  BabylonBtcStakingManager,
  initBTCCurve,
  Staking,
  type BabylonProvider,
  type BtcProvider,
  type StakerInfo,
  type StakingInputs,
  type UTXO,
  type VersionedStakingParams,
} from "@babylonlabs-io/btc-staking-ts";
import * as ecc from "@bitcoin-js/tiny-secp256k1-asmjs";
import { networks, payments, Psbt, type Transaction } from "bitcoinjs-lib";
import { ECPairFactory } from "ecpair";

import { ClientError, ERROR_CODES } from "@/ui/common/errors";
import { withStakingSunsetSigning } from "@/ui/common/utils/wallet/ledgerExitOnly";

initBTCCurve();

const network = networks.testnet;
const ECPair = ECPairFactory(ecc);

const toXOnly = (publicKey: Uint8Array): Buffer =>
  Buffer.from(publicKey.subarray(1, 33));

const stakerKeyPair = ECPair.fromPrivateKey(Buffer.alloc(32, 1), { network });
const fpKeyPair = ECPair.fromPrivateKey(Buffer.alloc(32, 2), { network });
const covenantKeyPair = ECPair.fromPrivateKey(Buffer.alloc(32, 3), { network });

const stakerPayment = payments.p2wpkh({
  pubkey: Buffer.from(stakerKeyPair.publicKey),
  network,
});
const slashingPayment = payments.p2tr({
  internalPubkey: toXOnly(fpKeyPair.publicKey),
  network,
});

if (
  !stakerPayment.address ||
  !stakerPayment.output ||
  !slashingPayment.output
) {
  throw new Error("Failed to derive test Bitcoin scripts");
}

const stakerInfo: StakerInfo = {
  address: stakerPayment.address,
  publicKeyNoCoordHex: toXOnly(stakerKeyPair.publicKey).toString("hex"),
};

const covenantPkHex = toXOnly(covenantKeyPair.publicKey).toString("hex");

const stakingParams: VersionedStakingParams = {
  version: 0,
  btcActivationHeight: 0,
  covenantNoCoordPks: [covenantPkHex],
  covenantQuorum: 1,
  unbondingTime: 100,
  unbondingFeeSat: 1000,
  minStakingAmountSat: 50_000,
  maxStakingAmountSat: 10_000_000,
  minStakingTimeBlocks: 100,
  maxStakingTimeBlocks: 1000,
  slashing: {
    slashingPkScriptHex: slashingPayment.output.toString("hex"),
    slashingRate: 0.1,
    minSlashingTxFeeSat: 1000,
  },
};

const stakingInput: StakingInputs = {
  finalityProviderPksNoCoordHex: [toXOnly(fpKeyPair.publicKey).toString("hex")],
  stakingAmountSat: 100_000,
  stakingTimelock: 500,
};

const feeRate = 2;

const fundingUTXO: UTXO = {
  txid: "11".repeat(32),
  vout: 0,
  value: 200_000,
  scriptPubKey: stakerPayment.output.toString("hex"),
};

const staking = new Staking(
  network,
  stakerInfo,
  stakingParams,
  stakingInput.finalityProviderPksNoCoordHex,
  stakingInput.stakingTimelock,
);

const { transaction: stakingTx } = staking.createStakingTransaction(
  stakingInput.stakingAmountSat,
  [fundingUTXO],
  feeRate,
);
const { transaction: unbondingTx } =
  staking.createUnbondingTransaction(stakingTx);

const { psbt: slashingPsbt } =
  staking.createStakingOutputSlashingPsbt(stakingTx);
slashingPsbt.signInput(0, stakerKeyPair);
slashingPsbt.finalizeInput(0);
const slashingTx = slashingPsbt.extractTransaction();

const babylonProvider: BabylonProvider = {
  signTransaction: jest.fn(async () => new Uint8Array()),
};

function createGuardedManager() {
  const signedPsbts: string[] = [];
  const signPsbt = jest.fn(async (psbtHex: string): Promise<string> => {
    signedPsbts.push(psbtHex);
    const psbt = Psbt.fromHex(psbtHex, { network });
    for (let i = 0; i < psbt.inputCount; i++) {
      psbt.signInput(i, stakerKeyPair);
      psbt.finalizeInput(i);
    }
    return psbt.toHex();
  });
  const signMessage = jest.fn(async (): Promise<string> => {
    throw new Error("signMessage must not be called");
  });
  const getTransactionHex = jest.fn(async (): Promise<string> => {
    throw new Error("getTransactionHex must not be called");
  });

  const innerProvider: BtcProvider = {
    signPsbt,
    signMessage,
    getTransactionHex,
  };

  const manager = new BabylonBtcStakingManager(
    network,
    [stakingParams],
    withStakingSunsetSigning(innerProvider),
    babylonProvider,
  );

  return { manager, signedPsbts, signPsbt, signMessage };
}

function expectSpendsOutput(
  psbtHex: string,
  expectedTx: Transaction,
  expectedVout: number,
) {
  const psbt = Psbt.fromHex(psbtHex, { network });
  expect(psbt.txInputs).toHaveLength(1);
  const spentTxId = Buffer.from(psbt.txInputs[0].hash)
    .reverse()
    .toString("hex");
  expect(spentTxId).toBe(expectedTx.getId());
  expect(psbt.txInputs[0].index).toBe(expectedVout);
}

describe("withStakingSunsetSigning with BabylonBtcStakingManager", () => {
  it("allows the unbonding transaction", async () => {
    const { manager, signedPsbts, signPsbt, signMessage } =
      createGuardedManager();

    const { transaction } = await manager.createSignedBtcUnbondingTransaction(
      stakerInfo,
      stakingInput,
      stakingParams.version,
      stakingTx,
      unbondingTx,
      [{ btcPkHex: covenantPkHex, sigHex: "aa".repeat(64) }],
    );

    expect(signPsbt).toHaveBeenCalledTimes(1);
    expect(signMessage).not.toHaveBeenCalled();
    expectSpendsOutput(signedPsbts[0], stakingTx, 0);
    expect(transaction.getId()).toBe(unbondingTx.getId());
  });

  it("allows withdrawal after early unbonding", async () => {
    const { manager, signedPsbts, signPsbt, signMessage } =
      createGuardedManager();

    const { transaction } =
      await manager.createSignedBtcWithdrawEarlyUnbondedTransaction(
        stakerInfo,
        stakingInput,
        stakingParams.version,
        unbondingTx,
        feeRate,
      );

    expect(signPsbt).toHaveBeenCalledTimes(1);
    expect(signMessage).not.toHaveBeenCalled();
    expectSpendsOutput(signedPsbts[0], unbondingTx, 0);
    expect(transaction.outs).toHaveLength(1);
  });

  it("allows withdrawal after the timelock expires", async () => {
    const { manager, signedPsbts, signPsbt, signMessage } =
      createGuardedManager();

    const { transaction } =
      await manager.createSignedBtcWithdrawStakingExpiredTransaction(
        stakerInfo,
        stakingInput,
        stakingParams.version,
        stakingTx,
        feeRate,
      );

    expect(signPsbt).toHaveBeenCalledTimes(1);
    expect(signMessage).not.toHaveBeenCalled();
    expectSpendsOutput(signedPsbts[0], stakingTx, 0);
    expect(transaction.outs).toHaveLength(1);
  });

  it("allows withdrawal after slashing", async () => {
    const { manager, signedPsbts, signPsbt, signMessage } =
      createGuardedManager();

    const { transaction } =
      await manager.createSignedBtcWithdrawSlashingTransaction(
        stakerInfo,
        stakingInput,
        stakingParams.version,
        slashingTx,
        feeRate,
      );

    expect(signPsbt).toHaveBeenCalledTimes(1);
    expect(signMessage).not.toHaveBeenCalled();
    expectSpendsOutput(signedPsbts[0], slashingTx, 1);
    expect(transaction.outs).toHaveLength(1);
  });

  it("allows the Phase-1 partially signed unbonding transaction", async () => {
    const { manager, signedPsbts, signPsbt, signMessage } =
      createGuardedManager();

    const { transaction } =
      await manager.createPartialSignedBtcUnbondingTransaction(
        stakerInfo,
        stakingInput,
        stakingParams.version,
        stakingTx,
      );

    expect(signPsbt).toHaveBeenCalledTimes(1);
    expect(signMessage).not.toHaveBeenCalled();
    expectSpendsOutput(signedPsbts[0], stakingTx, 0);
    expect(transaction.getId()).toBe(unbondingTx.getId());
  });

  it("refuses a staking transaction before reaching the inner provider", async () => {
    const { manager, signPsbt, signMessage } = createGuardedManager();

    const refusal = manager.createSignedBtcStakingTransaction(
      stakerInfo,
      stakingInput,
      stakingTx,
      [fundingUTXO],
      stakingParams.version,
    );

    await expect(refusal).rejects.toBeInstanceOf(ClientError);
    await expect(refusal).rejects.toMatchObject({
      errorCode: ERROR_CODES.WALLET_CONFIGURATION_ERROR,
      message: expect.stringContaining(
        "New BTC staking has ended. You can only unbond or withdraw.",
      ),
    });
    expect(signPsbt).not.toHaveBeenCalled();
    expect(signMessage).not.toHaveBeenCalled();
  });
});
