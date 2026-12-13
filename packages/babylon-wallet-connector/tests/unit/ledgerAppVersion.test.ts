import { expect, test } from "@playwright/test";

import { checkBabylonApp } from "../../src/core/wallets/btc/ledger/appVersion";

// The names the device reports, as @tomo-inc/ledger-bitcoin-babylon expects them.
const MAINNET_APP = "Babylon BTC Staking";
const TESTNET_APP = "Babylon BTC Test";

test.describe("checkBabylonApp", () => {
  test("refuses a Babylon app older than 1.0.2", () => {
    for (const version of ["1.0.1", "1.0.0", "0.9.9"]) {
      expect(checkBabylonApp({ name: MAINNET_APP, version }, MAINNET_APP)).toBe("outdated");
    }
  });

  test("accepts 1.0.2 and later", () => {
    for (const version of ["1.0.2", "1.0.3", "1.1.0", "2.0.0"]) {
      expect(checkBabylonApp({ name: MAINNET_APP, version }, MAINNET_APP)).toBe("supported");
    }
  });

  test("compares versions by number, not as text", () => {
    expect(checkBabylonApp({ name: MAINNET_APP, version: "1.0.10" }, MAINNET_APP)).toBe("supported");
    expect(checkBabylonApp({ name: MAINNET_APP, version: "0.10.0" }, MAINNET_APP)).toBe("outdated");
  });

  test("refuses a version it cannot read", () => {
    for (const version of ["1.0.2-rc1", "v1.0.2", "1.0", ""]) {
      expect(checkBabylonApp({ name: MAINNET_APP, version }, MAINNET_APP)).toBe("outdated");
    }
  });

  test("refuses the Bitcoin app and the device dashboard", () => {
    expect(checkBabylonApp({ name: "Bitcoin", version: "2.4.1" }, MAINNET_APP)).toBe("wrong-app");
    expect(checkBabylonApp({ name: "BOLOS", version: "2.1.0" }, MAINNET_APP)).toBe("wrong-app");
  });

  test("refuses the other network's Babylon app", () => {
    expect(checkBabylonApp({ name: TESTNET_APP, version: "1.0.2" }, MAINNET_APP)).toBe("wrong-app");
    expect(checkBabylonApp({ name: MAINNET_APP, version: "1.0.2" }, TESTNET_APP)).toBe("wrong-app");
  });

  test("applies the same minimum to the testnet app", () => {
    expect(checkBabylonApp({ name: TESTNET_APP, version: "1.0.1" }, TESTNET_APP)).toBe("outdated");
    expect(checkBabylonApp({ name: TESTNET_APP, version: "1.0.2" }, TESTNET_APP)).toBe("supported");
  });
});
