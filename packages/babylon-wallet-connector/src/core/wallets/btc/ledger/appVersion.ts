/**
 * The Babylon BTC Staking app before 1.0.2 takes its Schnorr signing nonces
 * from the device's random generator instead of deriving them as BIP-340
 * specifies, which can leak the signing key once enough signatures are public.
 * 1.0.2 is the first released version with the fix.
 */
const MIN_BABYLON_APP_VERSION = [1, 0, 2] as const;

export const MIN_BABYLON_APP_VERSION_LABEL = MIN_BABYLON_APP_VERSION.join(".");

// The app names @tomo-inc/ledger-bitcoin-babylon maps to mainnet and to testnet.
export const BABYLON_APP_NAME_MAINNET = "Babylon BTC Staking";
export const BABYLON_APP_NAME_TESTNET = "Babylon BTC Test";

export type BabylonAppCheck = "supported" | "wrong-app" | "outdated";

const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * Checks the app the device reports as open against the one this network
 * needs. A version that is not plain MAJOR.MINOR.PATCH counts as outdated, so
 * an unexpected answer refuses the connection rather than allowing it.
 */
export const checkBabylonApp = (openApp: { name: string; version: string }, expectedName: string): BabylonAppCheck => {
  if (openApp.name !== expectedName) return "wrong-app";

  const match = VERSION_PATTERN.exec(openApp.version);
  if (!match) return "outdated";

  const version = match.slice(1).map(Number);
  for (let i = 0; i < MIN_BABYLON_APP_VERSION.length; i++) {
    if (version[i] !== MIN_BABYLON_APP_VERSION[i]) {
      return version[i] > MIN_BABYLON_APP_VERSION[i] ? "supported" : "outdated";
    }
  }
  return "supported";
};
