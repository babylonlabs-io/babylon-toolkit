# Security Model — `babylon-toolkit`

`babylon-toolkit` is Babylon's frontend monorepo. It ships two browser dApps —
[`services/vault`](services/vault) (the BTC Vault depositor lifecycle) and
[`services/simple-staking`](services/simple-staking) (the BTC staking reference dApp) — and six
packages published to npm under `@babylonlabs-io/*` (`ts-sdk`, `babylon-tbv-rust-wasm`, `core-ui`,
`wallet-connector`, `babylon-proto-ts`, `ledger-vault-signer`).

There is no server here. No database, no session store, no privileged API key that moves value. It
is tempting to conclude that the security surface is therefore small. It is the opposite: **this
repository is the software that decides what bytes a user's own wallet signs.** It sizes Bitcoin
transactions, derives the secrets that are the only material capable of recovering a deposit,
pre-signs payout transactions built by a third party, and reveals an HTLC preimage on Ethereum. Every
one of those actions is irreversible, is attributed to the user, and has no server-side undo, no
admin key, and no reversal path.

Primary objective: **every value the user signs or commits on-chain is independently re-derived or
asserted against a trusted source — never accepted verbatim from an external party, and never
inferred from UI or browser state.**

This document describes the security model of this repository: threat model, trust boundaries,
critical invariants, and what must be preserved when making changes. It is split into five domains:

1. **Transaction construction and signing** (WASM value boundary, fee model, presigning, wallet flags)
2. **Vault secrets, activation, and recovery material** (frozen derivation API, HTLC secret, artifacts)
3. **External data trust** (vault provider, indexer, RPC, sidecar/utils APIs, screening)
4. **Browser runtime and delivery** (CSP, SRI, local storage, telemetry, static hosting)
5. **Supply chain and CI** (published packages, WASM pin, install policy, workflows)

## Reporting a vulnerability

**This repository is public. Do not open a GitHub issue, pull request, or discussion for a security
vulnerability.**

Report privately through either channel:

- Email `security@babylonlabs.io`
- [GitHub Private Vulnerability Reporting](https://github.com/babylonlabs-io/babylon-toolkit/security/advisories/new)

The organisation-wide policy in
[`babylonlabs-io/babylon`](https://github.com/babylonlabs-io/babylon/blob/main/SECURITY.md) governs
disclosure timelines and researcher conduct — including the requirement not to test against
Babylon's public mainnet, testnet, or frontends. Read it before testing.

Include: the commit hash, affected package/service and code pointers, a minimal proof of concept or
precise reproduction steps, expected versus actual behaviour, and a proposed severity using the
rubric below.

## Scope and non-goals

- This document covers the code in this repository. The **vault smart contracts**, the
  **BaBe / vaultd protocol**, and the **vault provider daemon** are out of scope; see
  `babylonlabs-io/vault-contracts` and `babylonlabs-io/btc-vault`.
- The transaction, vault-secret, external-data, and browser controls below primarily describe
  `services/vault` and its supporting SDK packages. `services/simple-staking` shares the repository's
  supply-chain controls but has its own signing flows and currently has no CSP meta tag; that missing
  browser control is a known gap, not an implied inheritance from the vault app.
- The backend services this frontend talks to each carry their own `SECURITY.md`:
  [`babylon-vault-indexer`](https://github.com/babylonlabs-io/babylon-vault-indexer),
  [`babylon-sidecar-api`](https://github.com/babylonlabs-io/babylon-sidecar-api),
  [`utils-api`](https://github.com/babylonlabs-io/utils-api),
  [`babylon-btc-monitor`](https://github.com/babylonlabs-io/babylon-btc-monitor). Read those for the
  server side of any boundary described here.
- **Nothing in this repository is an enforcement boundary.** The vault app is a static bundle running
  in a user-controlled browser. Every check it performs — address screening, geofencing, amount caps,
  kill-switch flags — is advisory, defeated by anyone willing to edit their own JavaScript. Controls
  that must actually hold belong in the contracts or in a server the user does not control. This
  document describes what these checks protect users _from mistakes and from a hostile
  counterparty_, not what they protect the protocol from.
- The repository **terminates no TLS and serves no HTTP**. Builds are static artifacts uploaded to
  S3 and served through a CDN. Response headers (HSTS, CSP-as-header, `X-Frame-Options` on the real
  origin), TLS policy, and edge rate limiting are **deployment responsibilities** — see _Delivery and
  response headers_.
- The user's **wallet, browser, extension set, and OS are trusted and unverified**. A malicious
  extension injected into the app's origin, or a wallet that silently signs something other than what
  it was handed, defeats every control described here. The mitigations below reduce what a _remote_
  attacker or a _hostile counterparty_ can do; they do not survive local compromise.
- There is **no authentication of users**. There are no accounts and no server-side sessions. The
  only bearer credential in the app is the vault-provider CWT, which the user's own Bitcoin key
  mints, scoped to one peg-in.

## At a glance (for reviewers)

- **Roles:** the dApp is a transaction _constructor_ and _signing orchestrator_. It reads from
  Ethereum, Bitcoin, an indexer, and a vault provider; it writes only through the user's wallet.
- **Security boundaries to preserve:**
  - Assertion of every WASM-returned value before it reaches a signed transaction
    (`packages/babylon-tbv-rust-wasm/src/value-guards.ts`, `.../src/index.ts`,
    `packages/babylon-ts-sdk/src/tbv/core/wasm/value-guards.ts`,
    `.../primitives/psbt/assertWasmPeginSizing.ts`, `.../primitives/psbt/constants.ts`,
    `.../primitives/psbt/pegin.ts`, `.../primitives/psbt/peginInput.ts`,
    `.../primitives/psbt/refund.ts`, `.../utils/transaction/fundPeginTransaction.ts`)
  - Agreement between the SDK fee model and the dApp estimate
    (`packages/babylon-ts-sdk/src/tbv/core/utils/fee/constants.ts`,
    `.../utils/fee/peginFeeMath.ts`,
    `.../utils/utxo/selectUtxos.ts`, `services/vault/src/hooks/deposit/useEstimatedBtcFee.ts`)
  - Local construction of every PSBT the depositor signs, from on-chain-sourced connector data
    (`packages/babylon-ts-sdk/src/tbv/core/services/deposit/signDepositorGraph.ts`,
    `.../services/deposit/runDepositorPresignFlow.ts`)
  - The frozen vault-secret derivation API and the `VAULT_WASM_COMMIT` pin
    (`packages/babylon-ts-sdk/src/tbv/core/vault-secrets/`,
    `packages/babylon-tbv-rust-wasm/scripts/build-wasm.js`,
    `packages/babylon-tbv-rust-wasm/dist/generated/vault_wasm_bg.wasm`,
    `packages/babylon-tbv-rust-wasm/tests/build-wasm-pin.test.mjs`)
  - Pinning each VP token subject to its authoritative on-chain operation key:
    the key frozen at the vault's VP epoch, for both the JSON-RPC and gRPC subjects
    (`packages/babylon-ts-sdk/src/tbv/core/clients/vault-provider/auth/serverIdentity.ts`)
  - Strict shape validation of everything read back from `localStorage`
    (`services/vault/src/storage/peginStorage.ts`)
  - Telemetry scrubbing, and the deliberate absence of Sentry tracing and session replay
    (`services/vault/src/utils/telemetry.ts`, `services/vault/sentry.client.config.ts`)
  - The CSP `<meta>` tag as the single source of truth, and the SRI build gate
    (`services/vault/index.html`, `services/vault/src/build/sriPlugin.ts`)
  - Install policy: frozen lockfile, store integrity verification, `minimumReleaseAge`, and the
    `onlyBuiltDependencies` allowlist (`.npmrc`, `pnpm-workspace.yaml`)
- **High-risk areas (extra review):** the nine critical-path groups enumerated in
  [CLAUDE.md → CRITICAL PATHS](CLAUDE.md#critical-paths--human-review-required) and mirrored in
  [`.github/CODEOWNERS`](.github/CODEOWNERS), plus:
  - `packages/babylon-ts-sdk/src/tbv/core/clients/vault-provider/` — the whole untrusted-counterparty
    surface, including `auth/` and `validators.ts`
  - `services/vault/src/services/artifacts/artifactDownloadService.ts`, `httpArtifactDownload.ts`,
    `tarWriter.ts`, `claimFile.ts` — the recovery kit, validated structurally but never proven
    decryptable
  - `services/vault/src/config/env.ts` — every deployment parameter, and the fallback path
  - `services/vault/index.html` — the CSP
  - `services/vault/vite.config.ts`, `services/vault/src/build/sriPlugin.ts` — build integrity
  - `.github/workflows/`, `.npmrc` — supply chain

## Assets and data classification

The frontend stores no server-side secrets. Its confidentiality assets are the user's own key
material and the derived secrets that key material produces; its integrity assets are every value
that reaches a signature.

### Confidential (MUST NOT be logged, telemetered, or persisted outside their intended store)

- **Vault-secret material** — the vault root, WOTS seed and terminals, HTLC preimages, and the
  auth-anchor preimage. These are derived in-browser from a wallet-produced context hash. Anyone
  holding them for a vault can impersonate the depositor's recovery position. They are enumerated by
  exact field name in the `SENSITIVE_FIELD_NAMES` denylist in
  `services/vault/src/utils/telemetry.ts`; that list is the redaction contract, not a convenience.
- **Vault-provider bearer tokens** (CWTs minted by `auth_createDepositorToken`). Scoped to one
  peg-in, short-lived, held in memory only. They must not reach `localStorage`, a URL, or telemetry.
- **BaBe Decryptor claimer artifacts** — the payload that lets a depositor claim independently of the
  VP. Downloaded to the user's disk; never transmitted anywhere by this app.
- **CI credentials** — `SENTRY_AUTH_TOKEN`, the AWS OIDC roles assumed by
  `.github/workflows/service-release-vault.yml` (the shared `gha-s3-frontend-push` of each AWS
  account, `gha-s3-frontend-push-real-money-devnet`, reserved for `vault-real-money-devnet`, a
  test environment on Bitcoin and Ethereum mainnet where testers sign real BTC, and
  `gha-s3-frontend-push-vault-mainnet` in the prod account, which publishes the mainnet bundle
  and is assumable only from `vault/v*` tag runs in the `vault-mainnet` environment), and the npm
  publish identity used by `package-release.yml`. Compromise of an AWS role means arbitrary
  JavaScript served to every vault user of the environments that role publishes for; compromise of
  the npm identity means arbitrary code in every downstream consumer.
- **`E2E_WALLET_MNEMONIC` / `E2E_WALLET_PASSWORD`** (`services/vault/e2e/real/secrets.ts`). Real
  signet/Sepolia funds. Sourced from the environment or a gitignored `.env.local`; must never be
  committed, printed, or added to a CI log.

### Sensitive (user-identifying; minimise, redact before emitting)

- **Bitcoin and Ethereum addresses, public keys, amounts, UTXO sets, and raw transaction hex.** None
  of these is secret — they are public chain data — but their _association with one browser session_
  is a wallet fingerprint. `scrubString` and `redactData` in `services/vault/src/utils/telemetry.ts`
  strip them from Sentry events and breadcrumbs by regex and by field name. Product analytics is the one
  deliberate exception: it sends the Ethereum address and the vault id, as an accepted risk (see
  _Product analytics (PostHog)_ below).

### Not confidential, but integrity-critical

- **Every value that enters a signature or an on-chain commitment**: HTLC output values, peg-in
  amounts, fee totals, payout amounts, the challenger set, `depositorWotsPkHash`, and the OP*RETURN
  auth-anchor preimage. Their correctness \_is* the security property.
- **The built bundle on S3 and its SRI hashes.** Whoever can write to the bucket decides what code
  runs in every user's browser with their wallet connected.

## Threat model (assumed adversaries)

- **A. Malicious or compromised vault provider.** Builds the transaction graph the depositor
  pre-signs, returns the challenger set, and issues bearer tokens. This is the strongest
  _protocol-level_ position against a depositor: it supplies the values and the metadata that shape
  what gets signed. Goal: obtain a signature over a spend the depositor did not intend, or withhold
  material the depositor needs to recover.
- **B. Malicious or compromised indexer / GraphQL endpoint.** Defines what the UI believes about
  every vault's status. Cannot forge a signature, but can induce a user to take an irreversible
  action (activate, broadcast, withdraw, repay) against a false picture of the world — which is
  exactly the failure the indexer's own `SECURITY.md` names as its primary risk.
- **C. Malicious or degraded RPC / mempool / sidecar / utils-api.** Defines "what Ethereum said",
  "what Bitcoin said", fee rates, provider logos, and the sanctions verdict. A wrong fee rate
  underfunds a transaction; a wrong contract read redirects the app to the wrong contract set.
- **D. Attacker in the page's origin.** A malicious or compromised browser extension, a successful
  XSS, or an attacker who can modify the delivered bundle (S3/CDN write, or a build-pipeline
  compromise). Owns the app outright: can rewrite what the wallet is asked to sign. This is the
  highest-impact adversary in this repository and the reason CSP, SRI, and supply-chain policy are
  load-bearing rather than hygiene.
- **E. Malicious or non-conforming wallet.** May sign something other than what it was handed, may
  ignore `useTweakedSigner: false` / `autoFinalized: false`, or may return success for a signature
  that is invalid. Wallet support for the non-standard taproot script-path flags is genuinely
  inconsistent — this is an observed condition, not a hypothetical.
- **F. Supply chain attacker.** A malicious npm release inside the dependency tree, a compromised
  GitHub Action, a hostile revision of the external `vault-wasm` repository that
  `build-wasm.js` clones when the WASM binary is rebuilt, or a swapped binary committed in place of
  `packages/babylon-tbv-rust-wasm/dist/generated/vault_wasm_bg.wasm`.
- **G. Operator misconfiguration.** A wrong or missing `NEXT_PUBLIC_*` value at build time. Because
  every deployment parameter — contract addresses, RPC URL, chain id, screening endpoint — is a
  build-time environment variable baked into a static bundle, a config mistake ships as a release.
  Historically the most likely failure mode for a frontend.

The user is not an adversary in this model. The user is where every impact lands.

## 1) Transaction construction and signing

This is the domain where a bug destroys value directly. The governing rules live in
[CLAUDE.md → CRITICAL PATHS](CLAUDE.md#critical-paths--human-review-required); this section states
_why_ they exist. Both documents must be updated together.

### The WASM value boundary

`packages/babylon-tbv-rust-wasm/src/index.ts` has guarded JS functions over a Rust/WASM module that
computes `htlcValue = peginAmount + depositorClaimValue + p2aAnchorValue + minPeginFee` internally.
JavaScript receives numbers with no inherent validation: `wasm-bindgen` will happily hand back `0n`,
and a `0n` HTLC value silently produces a transaction that funds nothing. SDK callers reach those
functions through a lazy boundary, `packages/babylon-ts-sdk/src/tbv/core/wasm/index.ts`, which forwards
without adding guards of its own — the facade's guards still apply.

The Pre-PegIn path adds an independent TypeScript check. It derives every canonical HTLC output and
the Taproot signing data before it creates a PSBT. It rejects a WASM transaction or signing field
that does not match. The canonical transaction constants for this check are in
`packages/babylon-ts-sdk/src/tbv/core/primitives/psbt/constants.ts`. The PegIn fee reserve in each
HTLC is bounded by the TypeScript fee model `computeMinPeginFeeSats`
(`packages/babylon-ts-sdk/src/tbv/core/utils/fee/peginFeeMath.ts`), so the WASM is no longer its own
oracle for that fee.

`packages/babylon-tbv-rust-wasm/src/challengeAssertOutputConnector.ts`, spread into both entries,
returns the scriptPubKey of the ChallengeAssert output connector. It range-checks the timelock and
label hashes before WASM and rejects a return that is not a P2TR scriptPubKey. The presign path does
not use the value on its own: it rebuilds each ChallengeAssert around it and compares the txid with
the vault provider's transaction (see "Presigning the depositor graph").

The same entry (`src/index.ts`, `src/index-node.ts`) also exports the wasm-bindgen classes directly.
That export is a second crossing, and it is unguarded. No value is checked at that export. The SDK's
public `loadTbvWasm()` (`@babylonlabs-io/ts-sdk/tbv/core/wasm`) returns this engine module, so it also
gives callers the classes. Every class consumer must cross-check at the call site. The only SDK
consumer is `packages/babylon-ts-sdk/src/tbv/core/primitives/psbt/refund.ts`.
It derives the canonical HTLC and signing data in TypeScript before it emits a refund PSBT.
#2361 records the decision to keep these classes unguarded.

The mitigation is `assertWasmBigint` / `assertPositiveBigintArray`
(`packages/babylon-tbv-rust-wasm/src/value-guards.ts`), applied to every value crossing the boundary
before it is used. The input guard is duplicated at
`packages/babylon-ts-sdk/src/tbv/core/wasm/value-guards.ts` for callers that must not statically
import the WASM engine. The two copies are pinned to identical behaviour by
`packages/babylon-ts-sdk/src/tbv/core/wasm/__tests__/value-guards.test.ts` and must be changed
together. Reviewer rule, restated from CLAUDE.md:

> **Every WASM output consumed by JS must be asserted against expected bounds before use.** If a
> WASM-returned value feeds a signed transaction, cross-check it against an independently computed
> expected value.

Adding a new WASM getter without a guard, or a new class consumer without call-site cross-checks, is
the easiest way to introduce a silent wrong-value bug in this repository. A facade guard can be the
only check on a path that does not feed a signed transaction. The independent Pre-PegIn checks must
remain in place for transaction outputs and signing data.

### Fee model consistency

Two independent implementations must agree before broadcast:

- `packages/babylon-ts-sdk/src/tbv/core/utils/fee/constants.ts` - shared transaction sizing and
  safety limits
- `packages/babylon-ts-sdk/src/tbv/core/utils/fee/peginFeeMath.ts` — the shared Pre-PegIn vsize/fee
  model
- `packages/babylon-ts-sdk/src/tbv/core/utils/utxo/selectUtxos.ts` — UTXO selection with iterative
  fee recalculation
- `services/vault/src/hooks/deposit/useEstimatedBtcFee.ts` — the dApp-side estimate, which delegates
  to the SDK model

A mismatch underfunds the transaction. The cross-check assertion belongs **at the broadcast site**,
not only at the estimator — an estimator that agrees with itself proves nothing.

The real SDK model and dApp estimator are covered by
[`.github/CODEOWNERS`](.github/CODEOWNERS) and
[`.github/workflows/critical-path-check.yml`](.github/workflows/critical-path-check.yml). The
critical-path inventory is hand-maintained in six places: this file, CLAUDE.md, CODEOWNERS, the SDK
ESLint config, `critical-path-check.yml`, and `claude-md-drift.yml`. The SDK ESLint config contains
only SDK paths because it applies package-level rules. The other five inventories cover the full
repository. Update each applicable inventory when a path moves or is added. The scheduled drift
workflow checks that listed paths exist and reports missing entries to a tracker issue, but it does
not block a pull request. Section 9 includes
`pegin-registration-client.ts` and `payout-script.ts` in the tree. It registers
`scriptPubKeyAddress.ts` ahead of the remaining optional-BTC work (#2228). That path stays in the
drift workflow's `pending` list until the file lands.

### Presigning the depositor graph

`packages/babylon-ts-sdk/src/tbv/core/services/deposit/signDepositorGraph.ts` orchestrates the
depositor's signature over the Payout transaction and one NoPayout transaction per challenger. The
transaction hexes come from the vault provider — adversary **A**.

The core design decision is that **PSBTs are built locally, never accepted from the VP**. Every field
that enters the Taproot sighash — `witnessUtxo`, `tapLeafScript`, `controlBlock`, `tapInternalKey` —
is constructed from on-chain connector parameters. A VP that could supply that metadata could make a
depositor's signature valid for a different spend while the displayed transaction looked correct.

The VP also supplies every Claim/Assert transaction pair. Before any wallet signing prompt, the SDK
requires every Assert input 0 to spend output 0 of its own Claim. For the depositor graph it also
requires the Claim to have exactly one input spending output 1 of the depositor's authoritative
PegIn transaction. A VP/VK claimer funds its Claim from its own wallet, and only the depositor can
spend PegIn output 1, so claimer Claims are not pinned to it. Without these checks, a
self-consistent payout PSBT can still belong to a recovery chain that this vault never funds.

Each NoPayout also spends output 0 of the challenger's ChallengeAssertX and ChallengeAssertY, and the
depositor's signature commits to those parents. The protocol takes no claimer signature on a
ChallengeAssert, so that commitment is all that binds them. A parent that does not spend this Assert,
or whose output 0 is not the timelocked ChallengeAssert output connector, lets the VP and one
colluding challenger spend Assert:0 through NoPayout with no dispute the depositor can answer, which
invalidates the depositor's Payout. Before any signing prompt the SDK rebuilds each challenger's
ChallengeAssertX and ChallengeAssertY from the Assert, at outputs `1 + i` and `1 + K + i` where `i` is
the challenger's position in the sorted `local ∪ universal` set, with output 0 paying the connector
scriptPubKey the WASM engine derives, and requires the VP's txids to match
(`packages/babylon-ts-sdk/src/tbv/core/primitives/psbt/challengeAssert.ts`). It also pins NoPayout's
version, locktime, input order and sequences, with `timelockChallengeAssert` on both ChallengeAssert
inputs (`packages/babylon-ts-sdk/src/tbv/core/primitives/psbt/noPayout.ts`).
`packages/babylon-ts-sdk/src/tbv/core/services/deposit/runDepositorPresignFlow.ts` runs these checks
right after it fetches the presign response, before the deposit-terms approval and every Payout
signing prompt, and `signDepositorGraph` repeats them for callers that use it directly.

The rebuild takes two inputs that the VP relays at presign and that it cannot authenticate: the
challenger's GC output label hashes, which the connector commits to, and the Assert, whose outputs
`1..2K` commit to each challenger's GC WOTS keys. The rebuilt ChallengeAssert is canonical only for
those values. Nothing in this repository authenticates either today. The presign fingerprint only
proves the VP serves the same hashes and Assert at activation. Closing the gap takes two
activation-gate checks, neither implemented
(`services/vault/src/services/artifacts/artifactBinding.ts`): check (c) compares the graph's label
hashes and GC WOTS keys with the values rebuilt from each challenger's BaBe artifacts, and check (d)
rebuilds the graph from canonical inputs, which is what ties the Assert's outputs to those keys. The
vault-wasm facade exports neither yet; https://github.com/babylonlabs-io/vault-wasm/issues/12 tracks
check (c). A VP and one colluding challenger can still relay hashes with no known preimage, or an
Assert that commits to WOTS keys other than the challenger's. Either leaves the claimer no
WronglyChallenged answer once `timelockChallengeAssert` has passed.

Two further invariants, both asymmetric in their failure mode:

- **Payout value.** Re-derive the expected payout from on-chain or WASM-computed sources and assert
  equality before signing. Never sign a value handed to us.
- **Challenger set.** `deriveLocalChallengers` computes `LocalChallengers` from the on-chain VK list,
  matching the Rust reference in `btc-vault crates/vault/src/tx_graph/graph.rs`. The VP-returned
  `challenger_presign_data` set must equal `local ∪ universal` **exactly**. Undersigning leaves
  recovery material missing for an active challenger; oversigning hands a signature to a key the
  protocol does not recognise. Neither direction is safe to round off.

Signatures produced are verified against the expected sighash
(`primitives/psbt/verifyScriptPathSchnorrSignature.ts`) rather than trusted because the wallet
returned success.

### The Ledger vault signer package

`packages/babylon-ledger-vault-signer/src/` is the host-side client for the Ledger vault app: APDU
framing, the intent-ceremony TLV encoder the depositor physically approves, the device envelope
gate, and (from #2219) the SIGN_PSBT merkleized-PSBT client. A wrong encoding here puts wrong terms
in front of a hardware signer with a trusted screen — the user approves what we built, so building
it wrong defeats the device. Encodings cite firmware/reference-client sources and carry
golden-vector tests; payload bytes are not logged (one tracing branch is a known gap, see the
matrix). The package's invariants and the guarantees it imports from the SDK, the
wallet-connector and the firmware are in its component model,
[`SECURITY_MODEL.md`](packages/babylon-ledger-vault-signer/SECURITY_MODEL.md). The golden vectors are generated from
Ledger's pinned reference client over pinned firmware fixtures — review of vector changes is
by whole-tree re-derivation and byte-identity (see the vendor README), and the generators in
`packages/babylon-ledger-vault-signer/scripts/` are treated as critical source, as is `packages/babylon-ledger-vault-signer/FIRMWARE.md`, the firmware pin those sources are checked against.

### Non-standard wallet signing flags

`packages/babylon-ts-sdk/src/tbv/core/utils/signing.ts` sets `useTweakedSigner: false` and
`autoFinalized: false` for taproot script-path spends. Wallet support is inconsistent and failures
are silent — a wallet that ignores the flags returns a signature that is well-formed and invalid.

**Every signature produced with these flags must be validated against the expected sighash before
the PSBT is treated as signed.** A wallet's success return is not evidence.

### Multi-vault splits and broadcast ordering

`packages/babylon-ts-sdk/src/tbv/integrations/aave/utils/vaultSplit.ts` sizes split outputs and
requires ordered broadcast. Assert `sum(splitOutputs) === totalDeposit - fees` before signing, and
assert broadcast ordering with explicit sequence checks — not by relying on array iteration order,
which a future refactor can reorder without any test noticing.

## 2) Vault secrets, activation, and recovery material

### The frozen derivation API

The functions listed under
[CLAUDE.md → CRITICAL PATHS §4](CLAUDE.md#critical-paths--human-review-required) are marked
`@stability frozen`. They feed `wallet.deriveContextHash` and produce on-chain commitments:
`depositorWotsPkHash`, the HTLC hashlock, and the OP_RETURN auth-anchor preimage.

**Any byte-level change to layout, ordering, label, or HKDF `info` rotates the secrets and
invalidates every existing deposit.** Users cannot derive matching keys, cannot activate, and cannot
resume. This is not a compatibility inconvenience — it is permanent loss of access for in-flight
deposits.

Treat any such change as a hard fork requiring: updated golden vectors in `btc-vault`
(`golden_vectors_pinned`), in vault-wasm (`lib.rs`), in `vault-secrets/__tests__/expand.test.ts` and in
`vault-secrets/__tests__/context.golden.test.ts`;
for the wallet-side derivation, updated conformance vectors in
`vault-secrets/__tests__/deriveContextHash.vectors.test.ts` and a coordinated release with every
external implementation that pins them (Ledger vault app, Keystone firmware, OneKey, UniSat); a
matching revision of `docs/specs/derive-context-hash.md` / `docs/specs/derive-vault-secrets.md`, the
readable form those implementers build from; and a migration plan for in-flight deposits.

### The `VAULT_WASM_COMMIT` pin

`packages/babylon-tbv-rust-wasm/scripts/build-wasm.js` pins `VAULT_WASM_COMMIT` and clones the
external vault-wasm facade repository **when the binary is rebuilt** (`pnpm run build-wasm`, run by
hand; the package's `build` does not run it). That commit — and the `btc-vault` revisions
it bundles — is the byte-level source of truth for the HKDF `info` encoding, labels, and i2osp
prefixes.

Two consequences, both easy to underrate:

- **A bump of this constant is equivalent to editing the frozen API.** If it changes any expander's
  output, it rotates every user's secrets. Re-run the JS golden-vector gate on every bump, without
  exception.
- **Rebuilding the binary is a network dependency on another repository.** `build-wasm.js` fetches
  and executes code from a remote git revision. The pin is what makes that safe; a floating branch or a
  force-pushed tag would not be. See _Supply chain_.

What ships is not a build from the pin but the committed
`packages/babylon-tbv-rust-wasm/dist/generated/vault_wasm_bg.wasm`, whose sha256
`tests/build-wasm-pin.test.mjs` pins. The binary embeds its builder's paths, so a faithful rebuild
of an unchanged pin on another machine has a new hash, and review cannot tell it from a binary whose
expanders differ. Treat any swap of that file as a bump: re-run the gate, then update the hash.

### HTLC secret and activation

`services/vault/src/services/vault/vaultActivationService.ts` submits the preimage that unlocks the
HTLC on-chain. A wrong secret locks funds permanently.
`services/vault/src/services/vault/activationGasLimit.ts` chooses the gas limit it is sent with; a
limit that is too low makes the registry redeem the vault instead of activating it.

When a hashlock is supplied, the SDK re-checks `sha256(secret) === hashlock` immediately before
assembling calldata — the last defence before the secret enters `eth_simulateV1` (the activation's
gas search and its pre-flight) and then the wallet. The vault app
always supplies the required hashlock; SDK consumers must do the same to receive this pre-check.
Preserve that placement: a check performed earlier in the flow proves nothing about the value that
actually ships. **Derive the secret only from the source that generated it; never infer it from UI or
storage state.**

Two redeems can reveal the secret without the activation deadline margin, once the mempool API
reports that the PegIn spent the HTLC. One is activate-and-redeem (Withdraw), the escape hatch for a
vault the chain still reports Verified. The other is the expired-vault redeem. Both skip the margin
on the premise that a valid PegIn witness, which holds the secret, already exists. That premise is
proven, not taken from the mempool API. The API's `outspend` answer can name the vault's public
PegIn txid as the HTLC's spender for a healthy vault, which would hide normal activation and offer
only the irreversible redeem. So
`provePeginSpendsHtlc` (`services/vault/src/clients/btc/outspend.ts`) fetches the PegIn by the txid
of the on-chain signed PegIn, and the Pre-PegIn by its registered txid. The SDK's
`verifyPeginHashlockSpend` then checks the PegIn's witness the way Bitcoin would:

- the leaf script and control block commit to the registered HTLC output;
- the leaf is the hashlock leaf;
- the preimage opens the registered hashlock;
- every signature the leaf requires verifies against the PegIn's script-path sighash.

A preimage with garbage signatures fails the proof, and so does the signed PegIn stored on
Ethereum, which has the same txid but no preimage. The participants' PegIn input signatures are
public: the registry serves them (`getPeginInputSignaturesForVault`), and the depositor's is in the
signed PegIn. The secret is therefore the only ingredient of a valid witness that is not public.
Until the secret is public, no API can pass the proof for a vault whose PegIn was never broadcast.

The row shows the stuck state, with Withdraw as its action in place of Activate, only on that proof,
and fails open to normal activation. Both confirms re-run it before the secret check and the
Ethereum wallet prompt. The expired-vault redeem fails closed without it. Withdraw
(`handleActivation` in `services/vault/src/hooks/deposit/useVaultActions.ts`) takes one of two
branches on its answer. Proven: the margin is skipped. Any other answer, a proof that could not be
read included: the redeem is held to the same activation deadline margin as a normal activation.
The secret is derived from the BTC wallet, or on a Ledger, before the confirm runs, so a refused
confirm still costs that derivation.

Withdraw is offered without the proof only after a failed activation. A row's Withdraw, offered on
the proof, also takes the margin branch when the confirm's re-run of the proof returns unavailable or
unproven; before, that confirm was refused. `classifyActivationFailure`
(`services/vault/src/utils/errors/activationFailureKind.ts`) names the failures after which the
failure screen may offer it beside Retry: a mined revert of the activation before the deadline; a
pre-send refusal that decodes to a vault or Aave contract error, or the gas planner's would-redeem
refusal; and a pause of the Aave scope alone. The contract-error rule is a deny list, applied to
mined reverts and pre-send refusals alike: any decoded error offers Withdraw unless it is one the
redeem's own path also raises (`TBV_Paused`, `BTCVaultNotFound`, `Unauthorized`,
`InvalidBTCVaultStatus`, `InvalidHashlock`, `InvalidSecret`, `ActivationDeadlineExpired`, and the two
uniqueness errors) or, before a send, `ActivationDelayNotElapsed`, which is a wait. A mined revert
that cannot be decoded offers it. A wallet rejection, an unknown send outcome, a protocol pause and a
passed deadline do not offer it. After a mined revert, a pre-send refusal or an Aave-scope pause the
contract accepts the call: `activateVaultWithSecretAndRedeem` runs no application code, and it checks
neither the application's status, its cap nor the activation delay, so the app applies no
application-status check, activation floor or split-order check to Withdraw. A protocol pause still
blocks it.

The Aave-pause offer is reachable only when the pause is first seen after the depositor confirmed
the activation step. `ActivateConfirmationModal` disables its confirm under a pause of either scope
(`isActivationBlocked`), and `ActivationGate` renders the activation step, where the failure screen
lives, only after that confirm. **Known gap:** under an Aave-scope pause already in place, a Verified
BTCVault that is not proven stuck is offered no Withdraw; the depositor waits for the pause to lift
or for the BTCVault to expire and refunds.

This branch requires all of the following:

- **The confirmation dialog.** The button opens the Withdraw dialog; it does not send. The dialog's
  not-proven text says the deposit is canceled, that the vault provider must then claim the BTC and
  pay it out minus its commission, that the peg-in fee is not refunded, and that the depositor gives
  up the refund that depends on no one else unless a mined transaction has already made the secret
  public. When the failure shown as the dialog opens is a mined activation revert, the text says
  instead that the secret is already public, so that refund is no longer assured. Confirm is
  disabled until the acknowledgement is ticked, and the dialog derives the secret itself after that
  click.
- **The margin at both check points.** The deadline is read from the registry (`createdAt`, the
  live `pegInActivationTimeout`) and a head block: once on the first reads, and again on a fresh
  head after the chain switch, as the last step before the write. With
  `ACTIVATION_INCLUSION_MARGIN_BLOCKS` or fewer blocks left, or with either read failing, nothing is
  submitted; the margin refusal is terminal, except when the PegIn proof was unavailable and the
  deadline has not passed: that refusal is retryable, since a later read may prove the spend, which
  needs no margin.
- **The hashlock check before calldata.** As for every reveal, on both branches: the handler checks
  `sha256(secret)` against the on-chain hashlock, and the SDK checks it again immediately before
  assembling calldata.

Only the proof skips the margin, removes Activate from a row or makes Withdraw a row's action. A
failed activation changes nothing on the row. After a Withdraw lands, the app reads it as withdrawn
from its own receipt, only when that receipt carries the registry's `VaultClaimableBy` log for the
depositor's key (a replacement transaction, or a contract wallet whose inner call failed, can confirm
without it; the dialog then reports an unknown outcome and writes no mark), and, once the vault is past Verified, from the indexer's `depositor_redeemed`
reason; that value changes wording only and no action.

The app sets the Withdraw transaction's gas limit (`activateVaultWithSecretAndRedeem` in
`vaultActivationService.ts`): one `eth_estimateGas` of the exact call on the app's RPC, times 1.5,
passed to the wallet. The pre-send simulation runs at that limit. An estimate that fails is a
pre-send refusal and nothing is sent. The headroom is there because the node's estimate leaves
almost none: a wallet that signs the bare estimate can mine an out-of-gas revert, with the secret in
calldata, if the call costs one more cold storage read at inclusion than it did at the estimate.
The activation gas planner is not used: it needs `eth_simulateV1` and refuses a call that redeems.

No indexer value decides whether a stuck vault's activate-and-redeem is offered, because the offer
has a deadline and an indexer that hid it until then would close the exit for good. `useStuckVaults`
lists the
depositor's vaults from the registry's `getDepositorVaultIds`, keeps those it reports Verified and
inside their activation window, and takes the HTLC outpoint and the PegIn txid from the registry's
record to probe Bitcoin and run the proof. A status read at the latest block, after the proof, must
still say Verified. `applyStuckVaults` then builds the row from those values and the proven Pre-PegIn
bytes, replacing an indexed row or standing in for one the indexer left out; only the row's sort
timestamp comes from the indexer. Past the deadline the vault leaves this path. The two redeems'
own checks run as before on the click. The Withdraw offered after a failed activation is not part
of this guarantee: it is reached from the activation flow, which starts from an indexed row.

Residual: the proof shows a valid PegIn, not that one was broadcast, nor that the HTLC is still
unspent. Once the secret is public, for example in a reverted activation's calldata, anyone can
assemble a valid PegIn from public data. An API can then show the stuck state, and hide normal
activation, for a PegIn that has not been broadcast. While the HTLC is unspent, the same party can
broadcast that PegIn and sweep the HTLC for real, so an independent source would not prevent it.
If the depositor's refund already spent the HTLC, the PegIn can never be broadcast, but the BTC is
already back with the depositor. Whether a swept vault that is still Verified should keep normal
activation alongside the escape hatch is a separate product decision.

Residual, for Withdraw without the proof:

- **A mined Withdraw revert publishes the secret and leaves the vault Verified.** The simulation
  and the margin are point-in-time. A protocol pause that lands after a passing simulation, or a
  transaction mined after the deadline because the wallet prompt outlasted the margin, reverts with
  the secret in calldata. The depositor must then land a retry before the deadline, or redeem the
  expired vault inside its grace window if the PegIn is broadcast.
- **The app does not remember that a secret is public.** After a mined revert, a Withdraw without
  the proof is still refused inside the margin, although sending it would disclose nothing new. The
  dialog's secret-public text depends on the failure shown as it opens: after a later attempt that
  is refused before a send, after the dialog's own Withdraw is mined and reverts, or after a reload,
  the dialog shows the not-proven text, whose refund sentence is conditional for that reason.
- **Withdraw on a vault whose HTLC is unspent trades a refund that needs no one else for a payout
  that needs the vault provider.** Before it, while the secret is still private, the depositor can
  let the vault expire and refund the HTLC alone after its timelock. After it, the vault is
  Redeemed, the secret is public, and the BTC returns only if the PegIn is broadcast and a claim
  pays out, minus the provider's commission. The dialog says so; the app does not check that the
  provider is reachable first.
- **A vault that is Redeemed with its HTLC unspent has no action in the app.** If no vault provider
  daemon broadcasts the PegIn, the HTLC stays refundable on Bitcoin after its timelock, but the app
  offers the refund only for an Expired vault.
- **The Ethereum RPC decides which pre-send refusals the depositor sees.** An RPC that answers the
  activation's simulations with a contract revert makes Activate unusable and puts Withdraw beside
  Retry. It cannot send the redeem: that still takes the dialog and the acknowledgement.

### Claimer artifacts — recovery material with structural validation only

`services/vault/src/services/artifacts/artifactDownloadService.ts` fetches the BaBe Decryptor
artifacts a depositor needs to claim their vault independently of the VP, over the provider's
authenticated HTTP artifact routes (`services/vault/src/services/artifacts/httpArtifactDownload.ts`).
Two properties matter:

- The kit is roughly **700 MB** for 8 challengers, so it is written to disk one session at a time
  and never held whole in memory. The vault id is re-derived from the pegin txid and the depositor's
  Ethereum address before any request. The manifest is byte-counted and shape-checked, and its
  transaction graph is bound to the requested vault and, when this device holds a presign record,
  must reproduce the fingerprint it recorded, all before any session is requested. A device that
  holds no presign record, or cannot read its record, still saves the kit, with no fingerprint
  comparison, but writes no receipt, so that save never satisfies the activation gate and the
  warning stays. Each session is written as one tar entry
  only after its SHA-256 equals the provider's ETag. `claim.json` (graph, verifying key, identity
  and per-session SHA-256) is the last entry, and the receipt carries the per-session hashes
  ([format](docs/specs/recovery-kit-format.md)).
- **This is a known gap.** None of that proves the artifacts decrypt: no client-side BaBe verifier
  exists. A VP can serve a well-formed package whose sessions cannot decrypt a challenge, and the app
  will accept it. For a download compared with a presign record and saved to a file the user chose,
  it then marks the artifacts downloaded (`services/vault/src/utils/artifactDownloadStorage.ts`)
  and stops warning the user. The user discovers the problem only when they need to claim. Closing
  this requires a client-side artifact verifier — treat it as a fund-recovery item, not a robustness
  improvement.

`hasArtifactsDownloaded` is a `localStorage` flag whose failure mode is deliberately safe: on quota
error or private browsing, the write silently fails and the gate keeps warning. Preserve that
direction. Never invert it into "assume downloaded on write failure".

### `localStorage` is an untrusted boundary that holds unrecoverable state

`services/vault/src/storage/peginStorage.ts` holds the funded Pre-PegIn transaction hex, selected
UTXOs, the derived vault id, and the build-time parameter versions — everything needed to resume or
broadcast a deposit. It is simultaneously:

- **The only copy** of some of that state. Clearing site data mid-flow can strand a deposit.
- **Attacker-writable** under adversary **D**, and user-editable via devtools by anyone.

`hasValidSecurityFields` therefore strict-checks every field used in a security-relevant path —
`id` and `peginTxHash` as `bytes32` hex, `status` against a closed enum, UTXO `txid` as 64-hex,
`vout` as a non-negative integer, `value` as a positive safe integer, `scriptPubKey` as even-length
raw hex, and `unsignedTxHex` as either the empty cross-device marker or non-empty hex. The comment on
that function names the concrete DoS it prevents: a non-string `id` would throw inside
`normalizeTransactionId`, land in the outer catch, and wipe the entire storage key — one tampered
entry destroying every pending deposit record.

Broadcastable statuses additionally require all four `build*Version` fields, which are asserted
against on-chain vault registration before any resume broadcast. Entries missing them are filtered
out of `getPendingPegins` rather than broadcast on stale parameters.

Invariant: **no value read from `localStorage` may reach PSBT construction, vault matching, or ID
normalisation without passing the validator.** Adding a field that drives a transaction and skipping
the validator reopens this hole.

## 3) External data trust

### Vault provider — the hostile-counterparty boundary

All VP traffic goes through the vault-provider proxy (`vpProxyUrl` in `services/vault/networks/<name>.json`,
`services/vault/src/utils/rpc/vpProxy.ts`), addressed per-VP as `${VP_PROXY_URL}/rpc/${vpAddress}` for
JSON-RPC and `${VP_PROXY_URL}/artifacts/${vpAddress}/<pegin txid>/{manifest,sessions/<key>}` for the recovery
artifact routes, which carry the JSON-RPC-subject bearer in an `Authorization` header and are fetched with
`redirect: "error"` so a redirect can never choose where the bearer goes.
The proxy is what dereferences provider-supplied URLs and enforces SSRF policy — the frontend never
fetches a provider-supplied URL directly, and must not start.

**Server identity is pinned to the chain.**
`packages/babylon-ts-sdk/src/tbv/core/clients/vault-provider/auth/serverIdentity.ts` verifies a
BIP-322 signature by the VP's persistent key over
`(SERVER_IDENTITY_DOMAIN, ephemeral_pubkey, expires_at)`, and pins `server_pubkey` against the
operation key read from the registry contract. Both subjects use the key selected by the vault's
frozen VP epoch: the provider issues every token the toolkit requests (`auth_createDepositorToken`)
under the identity frozen into the peg-in (btc-vault #2984), and the pin never follows a later
rotation. A mismatch rejects the token; there is no live re-read or retry. This is what makes the
proxy a transport rather than a trusted party: a compromised proxy cannot mint an identity it does
not hold the on-chain key for.

Related bounds worth preserving:

- `DEFAULT_MAX_PROOF_LIFETIME_SECS` (2h) caps how long a leaked VP ephemeral key stays usable. The
  bearer token's own TTL is a different trust boundary and does not bound this.
- `MAX_EXPIRES_AT_SECS` guards against a bogus far-future `expires_at` locking the token cache on a
  bad token forever. It is defined in
  `packages/babylon-ts-sdk/src/tbv/core/clients/vault-provider/auth/tokenProvider.ts`.
- `AUTH_GATED_METHODS` and `GRPC_AUTH_GATED_METHODS` (`auth/gatedMethods.ts`) are marked
  `@stability frozen` and must stay in sync with the VP server. The two sets differ by CWT subject;
  conflating them yields a token the server's interceptor rejects.

**Every VP response is validated at runtime.**
`packages/babylon-ts-sdk/src/tbv/core/clients/vault-provider/validators.ts` checks the
security-relevant fields — status enums, txids, pubkey lengths and hex shape — because the generic
JSON-RPC client casts responses without inspection. `VpResponseValidationError` deliberately splits
a safe user-facing `.message` from a technical `.detail` for logs; keep that separation, and keep
`VP_ERROR_PREVIEW_MAX_LEN` bounded so a hostile VP cannot flood logs through an error path.

`JsonRpcClient` caps each response at 2 MiB by default. Timeout and caller cancellation cover the full response body read.
Only read methods retry by default. **Write methods do not retry by default** - a repeated write can duplicate a submission.

### Indexer (GraphQL)

`services/vault/src/clients/graphql/client.ts` reads vault state from
`indexerUrl` from the network profile with a 30s timeout. The endpoint is unauthenticated and the data
is public; the risk is **integrity**, per adversary **B**.

The app's defence is not to trust the indexer for anything irreversible: statuses drive UI and
polling, but the values that enter a signature come from chain reads or local derivation. Reviewer
rule: **if a new code path lets an indexer-sourced value reach a transaction, a signature, or an
amount displayed as authoritative for an irreversible action, that is a design change, not a
refactor.** `services/vault/src/context/deposit/` already encodes this distinction — see
`terminalMilestones.ts`, which explicitly refuses to classify a vault from a `localStorage`-only
status and requires an indexer-sourced one, and `computeDepositPollingResult.ts`, which keeps
network-derived state independent of local storage so every tab converges.

The indexer's list also decides which vaults the app shows at all, so a recovery exit that must not
be lost is read from chain state instead. A stuck vault's activate-and-redeem is, as described
above. Neither the
vault list nor the position read holds the `/vaults` loader once a stuck vault is on the page or its
Withdraw modal is open, so a read that fails or hangs cannot take either away; the page warns that it
is incomplete instead. Three things still depend on the indexer. `AaveConfigContext.tsx` replaces
every page that needs Aave config with an error panel when the indexer serves no config or a wrong
one, and holds a loader while the query hangs, so the exit cannot be reached behind it. That is a
visible outage for every user, not a quiet hide of one vault. On a cold load, a hung vault list or
position read holds the loader until a stuck-vault read has found the vault. Past the activation
deadline, a vault the indexer leaves out loses its row again, and the expired-vault redeem is still
offered from the indexer's rows.

Aave reserve identity follows the same rule. `services/vault/src/applications/aave/services/fetchConfig.ts`
proves each indexed reserve's underlying, hub, asset ID and decimals against the Core Spoke's
`getReserve` before any market renders, and fails closed on disagreement. The hub is the contract
every rate and liquidity read targets, so an indexer that rewrote it would falsify the figures a
borrow is decided on. Everything else about a reserve stays indexer-sourced: the paused, frozen and
borrowable flags, collateral risk, dynamic config key and collateral factor, which can trail chain
state by the indexer's refresh interval, and the token symbol and name shown in the asset list and
activity.

### Ethereum RPC and the registry trust root

`services/vault/src/clients/eth-contract/client.ts` builds a single viem `PublicClient` over
`NEXT_PUBLIC_ETH_RPC_URL` with Multicall3 batching and `retryCount: 1` (viem's default of 3
amplifies 429s; React Query is the outer retry layer).

The RPC is a **trusted dependency with unverified output** — the app performs no header or proof
validation. More importantly: `contracts.btcVaultRegistry` in `services/vault/networks/<name>.json` is the address from which the
rest of the contract set is discovered. **A wrong registry address redirects the app to an
attacker's contracts wholesale.** Treat that profile field with the care of a key
configuration, not a URL.

### Environment configuration — profiles, the fail-fast path and its fallback

A deployment's contracts, endpoints and Bitcoin/Ethereum pairing live in a committed
profile, `services/vault/networks/<name>.json`, generated from the private
`babylonlabs-io/tbv-networks` registry by `scripts/sync-env.ts` (allowlisted fields only,
registry commit recorded). The profile's `kind` — `production`, `test` or `internal` —
decides the one pairing it may use (`mainnet+1`, `signet+11155111`, `mainnet+11155111`);
`kind` is set by hand and never taken from the registry. `NEXT_PUBLIC_TBV_NETWORK` names
the profile; the release workflow passes it from the matrix, not from a GitHub Environment,
and asserts the profile's `kind` against the matrix before the build. A wrong registry
address therefore needs a reviewed diff to this repository, not an environment edit.

The same validator (`src/config/network/profile.ts`) runs three times: when a profile is
generated, in `vite.config.ts` (an unknown or invalid profile fails the build; a dev server
inlines an error marker instead so the app can show its modal), and in
`services/vault/src/config/env.ts` at module load, together with the override URLs it reads
(`NEXT_PUBLIC_ETH_RPC_URL`, `NEXT_PUBLIC_MEMPOOL_API`, `NEXT_PUBLIC_TBV_UTILS_API`,
`NEXT_PUBLIC_TBV_SIDECAR_API_URL`, `NEXT_PUBLIC_TBV_VP_EXPLORER_URL`); a set-but-invalid RPC
override is an error, the other four are optional and ignored when invalid. The Reown id is
checked by wagmi initialisation, and feature flags are read lazily and never block. Errors
accumulate into
`envInitError`, which `GeoFencingProvider` turns into a **blocking** error modal before the
app is usable. After the build, `scripts/check-built-profile.ts` asserts the bundle inlines
the matrix profile's registry address and no other profile's; it proves consistency with
the committed profile, not that the profile's contracts are the right ones.

The subtlety worth understanding: on validation failure the runtime is **still initialised**,
with an inert signet/Sepolia fallback (`https://invalid.local`, zero addresses) that is a
constant in `env.ts`, never a generated file. This is deliberate — modules later in the
import graph read config at evaluation time and an uninitialised runtime would crash before
the blocking modal could render. It is only safe as long as the blocking modal genuinely blocks.
**Any change that lets the app render an actionable surface while `envInitError` is set converts a
loud misconfiguration into a silent one operating on fallback network parameters.**

`services/vault/env-manifest.json` lists every `NEXT_PUBLIC_*` name the app reads by class;
`scripts/check-env-manifest.ts` (run by `verify.yml`) fails when source, the release
workflow's build step or the Nx build inputs disagree with it, which is what keeps retired
variables from lingering in environments and new reads from going unlisted.

Note the interaction with CSP: `ALLOWED_URL_SCHEMES` accepts `http:`, but the CSP `connect-src`
permits only `self`, `https:`, `wss:`, and `localhost`. A plaintext non-localhost endpoint therefore
passes env validation and is then blocked at runtime by the browser. That is a safe outcome, but it
fails as a CSP violation rather than as a config error — do not rely on env validation alone to keep
production endpoints on TLS.

### Address screening — advisory, and silently optional

`services/vault/src/clients/address-screening/verifyAddress.ts` calls `utils-api`'s screening
endpoint and allows only `low` / `medium` risk. `AddressScreeningProvider` **hard-blocks on network
error** and deliberately does not cache that outcome, so a retry can succeed. That direction is
correct and matches the caller contract stated in `utils-api`'s own `SECURITY.md`.

Two properties that must be stated plainly rather than assumed:

- **It is fail-open when unconfigured.** `UTILS_API_URL` is parsed by `parseOptionalUrl`, which
  returns `undefined` for an absent _or malformed_ value after logging a warning; `verifyAddress`
  then returns `true` — allow — for every address. A typo in `NEXT_PUBLIC_TBV_UTILS_API` ships a
  build with screening entirely disabled and no user-visible signal. This is the frontend's
  equivalent of `utils-api`'s stub-screener risk, and it deserves the same treatment: a deployment
  gate, or a startup assertion that refuses to run unscreened in a production environment.
- **It is not an enforcement boundary.** The verdict is cached in `localStorage`
  (`addressScreeningStorage.ts`, 24h TTL, network-scoped key) and both the cache and the code are
  fully under the user's control. Client-side screening keeps honest users from tripping a
  compliance control; it stops nobody who wants past it. The same applies to geofencing
  (`GeoFencingProvider`) and to the `NEXT_PUBLIC_FF_*` kill-switches in `config/featureFlags.ts`:
  useful incident levers, not access control. Anything that must actually hold belongs on-chain.

### Provider metadata and other attacker-controlled strings

Provider names, logo URLs, and similar metadata originate from an on-chain registry any registered
provider can write, and reach the UI via the indexer and the sidecar. **Treat them as
attacker-controlled input.**

Today the app is safe here for a structural reason worth preserving explicitly: **no HTML-injection
sink — `dangerouslySetInnerHTML`, an `innerHTML` write, `eval`, or `new Function` — exists in
`services/vault/src` or in any package's source** (the only `innerHTML` references in the tree are
read-only assertions inside tests), so React's default escaping handles every rendered string. That
property is one convenience PR away from being lost. Introducing any HTML sink for provider-sourced content is a
security change requiring explicit argument, not a rendering detail.

External links use `target="_blank"`; keep `rel="noopener"` on all of them.

### Vault provider links

A link `/?vp=<provider Ethereum address>` pins that provider to the top of the deposit picker and
preselects it (`services/vault/src/utils/captureReferredVaultProvider.ts`). The address arrives in a
URL anyone can craft, and is then kept in `localStorage` under `tbv-referred-vault-provider`
(`services/vault/src/storage/referredVaultProviderStorage.ts`). **Treat both copies as untrusted
input.** Only an address shape is accepted, and the address is used only to reorder and preselect
among the providers the picker already lists, after the registry roster, the operator allowlist and
the proxy's hide list are applied. It never adds a provider, and an unhealthy or metadata-rejected
provider is neither pinned nor preselected. The chosen provider then passes `validateForm` and the
on-chain participant-key check at submit, like a provider the depositor clicked. Nothing
security-relevant reads the stored value. Keep it that way: a link must never select a provider
outside the listed set, and never skip the depositor's own submit.

## 4) Browser runtime and delivery

### Content Security Policy

The vault app's CSP lives **solely** in the `<meta http-equiv="Content-Security-Policy">` tag in
`services/vault/index.html`. `services/vault/vite.config.ts` documents why it is not also a
dev-server header: delivering it as a header would additionally govern the inline React Fast Refresh
preamble that `@vitejs/plugin-react` injects above the meta tag, which carries no nonce and would
white-screen `pnpm dev`. One source of truth, and it is the one that ships to the CDN.

`services/simple-staking/index.html` has no CSP meta tag. Unless its deployment adds an equivalent
response header, that dApp does not inherit the vault app's script or connection restrictions. Treat
this as a known gap when reviewing simple-staking browser changes.

Current policy:

```
default-src 'self';
script-src 'self' 'wasm-unsafe-eval';
connect-src 'self' https: wss: http://localhost:* ws://localhost:*;
img-src 'self' data: https: blob:;
style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;
font-src 'self' data: https://fonts.gstatic.com https://fonts.reown.com;
object-src 'none'; base-uri 'self'; form-action 'self';
worker-src 'self' blob:;
frame-src 'self' https://verify.walletconnect.com https://verify.walletconnect.org https://secure.walletconnect.org;
```

Reviewer notes:

- **`script-src` is the strong directive and must stay that way.** No `'unsafe-inline'`, no
  `'unsafe-eval'`; `'wasm-unsafe-eval'` is the narrow grant the Rust/WASM module requires. Adding
  either unsafe keyword to `script-src` would neuter the single most valuable control against
  adversary **D** and is a blocking review item.
- **`connect-src https: wss:` is the weakest directive** and is effectively "any TLS host". It is
  wide because the app talks to a per-environment set of RPC, indexer, sidecar, VP-proxy, mempool,
  and WalletConnect relay hosts that varies by deployment. It means CSP provides **no meaningful
  exfiltration control**: injected script can reach any HTTPS host. Narrowing this to an explicit
  per-environment allowlist is the highest-value CSP hardening available here, and it is the
  precondition for treating CSP as a containment boundary rather than a script-injection control.
- The `http://localhost:*` and `ws://localhost:*` carve-outs are **load-bearing for development**,
  not leftovers: `ws://localhost` is the Vite HMR socket (a page's `'self'` does not reliably match
  the `ws:` scheme) and `http://localhost:<port>` covers the Playwright mock servers in
  `playwright.config.ts`. Removing them breaks HMR and the e2e suite with silent CSP blocks rather
  than build errors. They are also a live relaxation in production builds — a reason to prefer an
  environment-specific CSP over one shared string.
- `style-src 'unsafe-inline'` is required by the current styling approach. It is a real weakness
  (CSS-based exfiltration, UI redress) but a much smaller one than a script grant.

### Subresource Integrity

`services/vault/src/build/sriPlugin.ts` adds `integrity` + `crossorigin` to every local script and
module-preload in the built `index.html`, and **throws at build time** if any local JS script is left
unprotected. Two details that are correct and non-obvious:

- Hashes are computed from the bytes Vite actually writes to disk, in `closeBundle`, not from the
  in-memory `chunk.code` during `generateBundle`. The entry chunk's sibling-import references are
  rewritten after `generateBundle`, so a hash taken there is stale and the browser rejects the entry
  script — a blank app with no error the build would catch.
- The unprotected-script check is a **build gate**, not a warning. Preserve it; a warning here would
  be ignored exactly once.

SRI protects against a modified asset served from the CDN. It does **not** protect `index.html`
itself — nothing does, on a static host. Whoever can write `index.html` in the bucket controls the
CSP, the SRI hashes, and the script list. This is why the S3/OIDC write path in
`.github/workflows/service-release-vault.yml` is treated as key material.

The workflow emits per-file and global `sha256sum` manifests alongside every upload. Those are the
artifact that makes "is what is being served what we built?" answerable — use them.

### Delivery and response headers

`SECURITY_HEADERS` in `vite.config.ts` (`X-Content-Type-Options`, `X-Frame-Options: DENY`,
`Referrer-Policy`, `Permissions-Policy`) applies to the **dev and preview servers only**. Production
is a static S3 origin behind a CDN.

**Known gap:** whether those headers — and HSTS, which is not set anywhere in this repository — reach
production users depends entirely on CDN configuration that lives outside this repo. The `<meta>`
CSP does ship, but `X-Frame-Options` and HSTS **cannot** be delivered via `<meta>`. Verify the edge
configuration sets them; do not infer their presence from this file. A dApp that can be framed is a
clickjacking target with a wallet attached.

### Telemetry and PII

`services/vault/sentry.client.config.ts` is unusually explicit about what it does _not_ enable, and
those absences are the control:

- **Performance tracing is off.** `beforeSend` (and therefore `scrubSentryEvent`) runs only on error
  and message events — never on transaction envelopes, which need a separate hook. With
  `browserTracingIntegration`, auto-instrumented fetch spans carry full request URLs, and this app
  fetches `${UTILS_API_URL}/address/screening?address=<btc-addr>`. Enabling tracing without a
  transaction-side URL scrubber transmits depositor addresses unredacted.
- **Session Replay is off**, for the same structural reason: replay envelopes bypass `beforeSend`,
  and `maskAllText` / `maskAllInputs` do not mask request URLs or `href` attributes — both of which
  carry the depositor's BTC address in this app.

**Re-enabling either is a privacy change, not a configuration tweak.** Each requires its own
redaction hook first.

`services/vault/src/utils/telemetry.ts` handles the rest: regex scrubbing of BTC/ETH/BBN addresses
and long hex, a field-name denylist for values the regexes cannot see (amounts are numbers; secrets
travel under known keys), and — importantly — binary handling. `isBinary` and `isByteArray` exist
because `Object.entries` on a `Uint8Array` spreads it into `{0: 222, 1: 173, …}`, leaking every byte
as a plain number, and because `Array.from(uint8Array)` (how the WOTS terminals are already stored)
defeats `ArrayBuffer.isView` entirely.

The denylist is keyed on **exact field names** deliberately, so redaction never depends on a value
happening to be 64+ hex. **A rename, truncation, or re-encoding in a future refactor must be
accompanied by a denylist update** — that is the failure mode this design is guarding against, and
it is silent.

The Sentry user id is a random UUID in `localStorage`, not a wallet address. Keep it that way.

### Product analytics (PostHog)

`services/vault/src/infrastructure/analytics/` sends product events to PostHog so that marketing can
attribute deposits, borrows and withdrawals to a traffic source. It is a separate channel from
Sentry, and unlike Sentry it **deliberately sends the connected Ethereum address**
(`wallet_address`; for a borrow or a withdrawal, the account that sent it) and the full vault id
(`vault_id`); this is not an oversight. It is an accepted risk, recorded in the vault model's
_Accepted risks_.

**What it links, through public chain data.** The address is a public key into the vault
registry and the indexer, which return the depositor's vaults and, for each, the BTC public key,
the exact deposit amount and the peg-in transaction. A vault id is a key to that one vault's
records. So anyone with access to the PostHog project can tie a
browsing session and its traffic source to the depositor's identity on **both** chains, not only
on Ethereum, and to the country PostHog derives from the visitor's IP and keeps (see
_Client IP_ below). The full vault id is kept, rather than Sentry's short id, because the revenue join
with on-chain data needs it. It reaches those records even from an event that carries no
`wallet_address`.

**It also links visits to each other.** The visit and session ids are per page load, but
`wallet_address` is the same on every visit: it joins a connected depositor's visits across
reloads, browsers and devices, with each visit's traffic source. For a connected depositor the
in-memory ids and _No person profiles_ below do not limit this: `$process_person_profile: false`
only stops PostHog building a profile, not anyone grouping events by `wallet_address`. The
`vault_id` on each deposit milestone and withdrawal links visits the same way: it is the same on
every visit that sends an event for that vault, so it joins the visit that registered a deposit to
later visits that broadcast, activated or withdrew it, on another device too, and also when the
address was cleared and those events carry none. Visits with no confirmed Ethereum session carry no
address, except on a borrow or withdrawal event, which names the account that sent the transaction;
a visit with neither an address nor a vault event stays unlinked apart from the campaign values
(see _Campaign values link visits_ below).

What bounds it:

- **Off unless configured.** Without `NEXT_PUBLIC_POSTHOG_HOST` nothing is sent. A host that is
  not https or carries credentials, a query or a fragment turns analytics off and is reported with
  `logger.error`; it does not block the app. Events
  wait for the geofence check, so an app that stops before it sends nothing: an invalid network
  profile or profile override, or a wallet setup error such as a missing Reown project id. The
  GraphQL-unavailable error is raised after the geofence passes, so page views are still sent.
- **Allow-listed payload.** What is sent is defined by the code in
  `services/vault/src/infrastructure/analytics/` and by each call site of `trackEvent`, which passes
  the event's own properties. `analyticsEvents.ts` lists the events and their fields,
  `trackEvent.ts` adds the wallet address (the event's own `wallet_address` when it carries one, as
  borrow and withdrawal events do, otherwise the session's), network, visit and session ids (from
  `analyticsSession.ts`) and the attribution fields (from `attribution.ts`: campaign parameters, the
  referrer's hostname and `via`) to every event, `AnalyticsTracker.tsx` decides which confirmed
  Ethereum address the session records for `wallet_address`, and `trackEvent.ts` puts a borrow or
  withdrawal event's own account through the same check, so `wallet_address` is never a value that
  is not an address (an event account that fails it is left out, not replaced by the session's),
  `wallet_connected` is sent through `walletConnections.ts` when `VaultWalletConnectionProvider.tsx`
  reports a Bitcoin connection (it decides whether one counts and whether it was restored) and when
  `AnalyticsTracker.tsx` sees the Ethereum session confirmed, and `routeTemplate.ts` turns the path
  into `$pathname`, a route template, never a concrete path or query. `wallet_connected` carries the
  chain (`eth` or `btc`) and whether the app restored the session (`restored`); deposit events carry
  a coarse amount band, the number of vaults in a deposit, a random batch id per deposit attempt and
  the vault id; borrow events carry the reserve's symbol: the registry's symbol, or for a token the
  registry does not list the indexer's label, unscrubbed except that a label starting with lowercase
  `0x` and at least 42 characters long (the address the indexer returns for a token with no
  `symbol()`) is replaced by the unknown-token placeholder, and cut to 32 characters (by code
  point). No other address shape is caught: a `0X`, `bc1` or `bbn1` label, a bare hex run or a
  legacy Bitcoin address is sent as it is, up to that cut. `withdraw_succeeded` carries the vault
  id, once per vault withdrawn. Borrow and withdrawal events send, as `wallet_address`, the account
  that sent the transaction rather than whichever wallet is connected when it is mined. The campaign
  values are the one part taken from the landing URL's query (or the website's cookie): only the
  allow-listed keys. UTM values have addresses and long hex scrubbed, then are truncated to 100
  characters (by code point, so no surrogate pair is split). As in MetaMask's Sentry scrubbing, an
  address with a `0x`, `bc1`, `tb1` or `bbn1` prefix (in any case) or a long hex run is caught
  anywhere, even joined to other text, and so is any bare run of 40 or more hex digits. These
  matches are taken from the original value and where two overlap the whole span is replaced, so an
  address glued to hex is never sent minus the part a hex match took. A `bc1`, `tb1` or `bbn1` match
  takes the whole run of letters and digits it starts, so an address joined after another is caught
  with it. A legacy Bitcoin address (mainnet `1`/`3`, testnet `m`/`n`/`2`, 25 to 35 characters) is
  caught when each end meets a non-alphanumeric character, the edge of the value or one of the
  matches above, which also takes the hex digits it shares with the address; one joined directly to
  any other letter or digit is sent. A campaign word shaped like a legacy address is replaced;
  scrubbing too much is the accepted direction. No scrub pattern uses lookbehind, which Safari
  before 16.4 rejects: the module runs at
  startup, so an unsupported pattern would stop the app. The app does not itself send the BTC
  address, transaction hashes, exact amounts or anything secret-bearing; as above, the address and
  vault id lead to the first three on-chain.
- **Campaign values link visits.** Every campaign value is sent on every event of the visit. A value
  that is the same each time, reloading a URL that still carries it or a `bbn_src` cookie that still
  holds it (30 days), repeats under a new visit id, so PostHog can join those visits to each other.
  A UTM value is shared by everyone who followed the same link, so it links visits only as far as
  the campaign is narrow. `gclid` and `twclid` are sent unchanged, because marketing needs them to
  match a visit to an ad click; a click id is unique to one click, so it joins those visits
  to each other and to the ad platform's click record. This linkage is accepted; it is the reason
  the per-load visit id does not, on its own, keep visits apart. A click id is sent only when it
  is a plain token (letters, digits, `-` and `_`, at most 255 characters); anything else is
  dropped. That shape still admits any address (hex, bech32, Babylon or legacy), none of which is
  scrubbed from a click id, so a link crafted with one as its click id would have it sent; this is
  accepted, as the link's author chose the value.
- **Client IP.** The browser posts to `NEXT_PUBLIC_POSTHOG_HOST`, which in a deployment is always
  the sidecar-api proxy (`https://sidecar-api.<env>.babylonlabs.io/posthog`); a deployment never
  posts to PostHog directly. The proxy forwards the visitor's IP to PostHog as `X-Forwarded-For`,
  so PostHog still sees the visitor's IP address. **The PostHog project must have _Discard client
  IP data_ enabled**; PostHog still derives the country before discarding the IP, and the country
  is kept on purpose. For a connected depositor that country sits on the events that carry their
  address, and this setting, which lives in the PostHog project rather than in this repository, is
  the only thing that keeps the raw IP off an identified user.
- **No project key in the bundle.** The app sends no `api_key`. The sidecar proxy holds the
  PostHog project key, adds it to each batch and drops any key a client sends. A key that earlier
  builds shipped must be rotated; after that the key cannot be copied from the bundle and used to
  post to PostHog without the proxy. The proxy route itself is public and unauthenticated, so
  anyone can still send fake events through it: treat event data as untrusted for attribution.
  Its abuse must be bounded by edge rate limiting on the route, a deployment control that is not
  yet in place, and by the PostHog project's billing limit.
- **Off until the visitor accepts.** The cookie consent banner
  (`services/vault/src/components/shared/CookieConsentBanner.tsx`) offers _Accept all_,
  _Essential only_ and _Deny_. `trackEvent` sends nothing unless the answer is _Accept all_; an
  event before that is dropped, not held. On _Accept all_ the current page view is sent. The answer
  is kept in `localStorage` (`tbv-cookie-consent`, `cookieConsentStorage.ts`); a missing, unknown or
  unreadable record means no answer, so analytics stays off. The banner shows only when analytics
  is configured. There is no in-app setting to change the answer yet (#3021).
- **No third-party script, no analytics storage.** Events are a plain `fetch` with
  `credentials: "omit"` and no referrer. The visit and session ids live in memory only. The app only
  reads the website's `bbn_src` cookie, when it builds the first event after _Accept all_ (the
  geofence can still drop that event), and treats its contents as untrusted input.
- **Wallet cookies follow the answer.** wagmi keeps the Ethereum connection in first-party
  `wagmi.*` cookies, which are essential and are written before the visitor answers. On _Deny_
  `walletCookieStorage.ts` deletes them, when the answer is given and on every page load after it,
  and stops writing them; the wallet then connects again on each visit.
- **Reown AppKit telemetry is outside the gate (known gap).** The wallet modal
  (`@reown/appkit` 1.8.12) posts its own events to `pulse.walletconnect.org`, each with the page
  URL and the connected address. Both AppKit initializers turn its analytics off, which stops the
  optional events, but AppKit still sends `INITIALIZE` and `CONNECT_SUCCESS` (`MANDATORY_EVENTS`
  in its `EventsController`) whatever the visitor answers. The CSP's `connect-src https:` does not
  block it. Re-check this on every AppKit bump.
- **Nothing before the geofence passes.** Every event is held in memory (at most 50) until the
  startup checks, the geofence and then the GraphQL health check, have finished, and is sent if
  the geofence passed. Held and later events are dropped for a geo-blocked visitor, who sees only
  the geo-block screen, and whenever the region is unknown: the health endpoint did not answer (a
  network error, CORS or an error status other than 451), in which case the app still opens, or a
  configuration error stopped the app before the check ran. The first outcome holds until the
  page reloads: retrying from the global error screen runs the geofence check again, but its
  answer changes nothing, so analytics stays off after a failed first check and on after a
  passed one.
- **Global Privacy Control opts out.** When `navigator.globalPrivacyControl` is true, nothing is
  sent.
- **No person profiles.** Every event carries `$process_person_profile: false`. This does not
  stop events being grouped by `wallet_address` (see above).

**Changing what any of that code sends is a privacy change.** Review it the same way you would
review re-enabling Sentry tracing.

### Wallet integration

`packages/babylon-wallet-connector` abstracts injected BTC and ETH wallets plus WalletConnect/Reown
(`NEXT_PUBLIC_REOWN_PROJECT_ID`, absence of which throws rather than degrading). Injected wallet
objects are attacker-adjacent by nature — any extension can inject one. Validate everything received
from a wallet API before use: addresses, public keys (`validateWalletPubkey`), and signatures. Never
treat a wallet's success return as proof of a correct signature; see _Non-standard wallet signing
flags_.

`deriveContextHash` output carries no trace of the account that produced it, yet the vault root it
returns at deposit time becomes every on-chain commitment. A root derived under another account
leaves the deposit unable to re-derive its secrets on resume, so it is stuck until the refund
timelock. Extension adapters (UniSat, OKX, OneKey, Utila) answer `getPublicKeyHex()` from a cache
while the extension derives under whatever account is selected, so two checks refuse a change they
can observe. Each adapter re-reads the selected account from the extension after the derive and,
when the extension reports identity events, refuses on any account, network or disconnect event
during it (`WALLET_ACCOUNT_CHANGED`). `PeginManager.preparePegin` then re-reads `getPublicKeyHex()`
and refuses the root unless it still matches the snapshot. Ledger and Keystone derive at a
host-chosen path; the injectable adapter passes the injected wallet through, so that wallet must
enforce this itself.

This is a mitigation, not a proof of which account derived the root. **Known gap:** a switch to
another account and back before the post-derive read passes both checks when no identity event
reaches the adapter in time. Which events reach it depends on each extension and is not verified
here against live builds. For a wallet that binds the account when the call is made, as the spec
requires, that window is the whole approval popup. A same-key network switch without a delivered
event passes the same way, and so does a hostile or non-conforming wallet. Closing the gap needs
the wallet to bind the derivation to an expected key and attest it, which is a `deriveContextHash`
spec change.

## 5) Supply chain and CI

For a frontend, the supply chain **is** the attack surface: a malicious transitive dependency
executes in the same origin as the signing flow, with the user's wallet connected.

### Install policy

`.npmrc` and `pnpm-workspace.yaml` encode the current posture:

- `prefer-frozen-lockfile` locally, `--frozen-lockfile` in every workflow
- `verify-store-integrity = true`
- `minimum-release-age = 1440` - dependency resolution excludes package versions younger than one
  day. Frozen installs use locked versions without this age check. The delay reduces the risk from
  a new malicious release that is removed within hours. **Do not lower it.**
- `onlyBuiltDependencies` — an explicit allowlist of packages permitted to run install scripts.
  Everything else installs without executing arbitrary code. Adding an entry here grants arbitrary
  code execution on every developer machine and CI runner; it is a security review, not a build fix.
- `engine-strict`, with root `engines.node` pinned to the exact version in `.nvmrc`, plus root
  `pnpm.overrides` pinning `@walletconnect/logger`, `axios` and `js-yaml` to exact versions across
  the whole dependency tree.

Every `dependencies`, `devDependencies`, `optionalDependencies` and `pnpm.overrides` entry is an
exact version or `workspace:*`; `syncpack list-mismatches` bans anything else in CI (see
`.syncpackrc.json`). `peerDependencies` keep ranges, because they state what consumers of the
published packages may install. CLAUDE.md additionally requires an explicit supply-chain audit
before adding a dependency, especially a crypto package.

**Known gap: there is no `pnpm audit` (or equivalent SCA) gate in
[`.github/workflows/verify.yml`](.github/workflows/verify.yml).** Nothing in CI fails on a known
vulnerable transitive dependency. Adding one — even advisory-only at first — is the cheapest
available improvement in this section.

### Published packages

Six packages ship to npm from `package-release.yml`, which runs with `id-token: write` for
provenance. Downstream consumers of `@babylonlabs-io/ts-sdk` and
`@babylonlabs-io/babylon-tbv-rust-wasm` inherit this repository's transaction-construction and
secret-derivation logic wholesale.

Consequences: a bug in the SDK is not confined to Babylon's own dApp, and a compromise of the npm
publish identity is a supply-chain event for every integrator. Release-affecting changes to
`package-release.yml`, `release.config.js`, or `tools/` warrant the same scrutiny as a change to a
critical path.

### The WASM build dependency

`packages/babylon-tbv-rust-wasm/scripts/build-wasm.js` clones an external repository at a pinned
commit and compiles it. It rebuilds the binary only when run by hand, never in CI or in the
package's `build`: CI runs it only from `tests/build-wasm-pin.test.mjs`, with stubbed tools and a
local stand-in remote, to check that it refuses a moved tag. Its output is committed under
`dist/generated/`, and the committed `vault_wasm_bg.wasm` is what ships. Two
controls cover it. The pin turns "execute code from a remote repo" into "execute this exact
reviewed revision"; a branch reference, a mutable tag, or a skipped verification would remove it.
The sha256 that `tests/build-wasm-pin.test.mjs` pins ties the shipped binary to a reviewed text
change: a different binary fails the package's tests, which run before every publish, until the
hash is updated, and a change to the binary is a critical-path change. See also _The `VAULT_WASM_COMMIT` pin_ —
the same constant is simultaneously a supply-chain pin and a protocol-compatibility pin, and the two
roles have different review requirements. Satisfy both.

### Workflows

- All third-party actions are **pinned to full commit SHAs** with a version comment. Preserve this;
  a tag reference is mutable.
- `verify.yml` builds the packages once, then runs in parallel jobs: syncpack, the service
  builds, lint, the release rehearsal and the API-docs check; `nx affected --target=test`; the
  packed SDK and wallet consumer checks and the SDK browser test; and the wallet, Vault and staking
  browser suites. Its final `verify` job, the required check, fails unless every other job
  succeeded. Note that unit tests are **affected-scoped** while build, lint and the browser suites
  are not — a change that alters behaviour without touching a project Nx considers affected runs
  fewer unit tests than a full sweep.
- `critical-path-check.yml` comments and labels PRs touching critical paths but **does not block**.
  Enforcement of the two-approval rule requires a GitHub ruleset scoped to those path globs with
  `required_approving_review_count: 2` — CODEOWNERS alone cannot express it, as the comment in
  `.github/CODEOWNERS` notes. Verify that ruleset exists; the file cannot.
- `service-release-vault.yml` assumes an AWS role via OIDC per environment and writes the built
  bundle to S3. Note `continue-on-error` is set for `prod: true` environments in multi-env runs
  off `main`, `release/v1.x` and tags, so a prod OIDC failure cannot block devnet — deliberate, and
  worth knowing when reading a green run. In practice that is `vault-testnet-3`: `vault-mainnet`
  runs only on tags, where it never applies.
  `vault-real-money-devnet` builds the `real-money-devnet` profile (`expected_kind` `production`)
  and publishes with its own role, which trusts this workflow on `refs/heads/main` alone; the
  shared role is denied on that environment's build and checksum prefixes. Off `main` its leg is
  left out of an all-environment run (a notice in the
  `setup` job names it) and refused when dispatched by name, so a green release-branch or tag run
  has not published it. It also has no immutable per-sha release manifest: that step stays
  `vault-testnet-3` only. Its checksums exist only in the checksum bucket,
  where its own publish role can write a newer version under the same key. That bucket is
  versioned with Object Lock, so an earlier version is kept, but a plain read returns the newest
  and no integrity checker watches this environment.
  `vault-mainnet` builds the `mainnet` profile (`expected_kind` `production`) and publishes with
  its own role in the prod account, which trusts this workflow only on `refs/tags/vault/v*` in the
  `vault-mainnet` environment and may only put objects under `vault/vault-mainnet/` in the build
  and checksum buckets; the shared roles are denied on those prefixes. That trust covers any
  `vault/v*` tag run, `-rc` tags included, with whatever this file says at the tagged commit, so
  the boundary is who may create `vault/v*` tags (the tag rulesets) plus the environment's
  required reviewers. The `setup` job keeping the leg only for a pushed final `vault/vX.Y.Z` tag
  (the pattern the deploy repository accepts for `vault-mainnet`) is defence in depth; a branch
  push, an `-rc` tag or an all-environment dispatch leaves it out (a notice names it), and it is
  not a dispatch choice.
  Before the build, every production-kind leg (`vault-real-money-devnet` and `vault-mainnet`)
  fails when the utils API, mempool, ordinals API, canonical, Reown or bucket variable is empty,
  when the mempool, utils API or ordinals API base is not an https URL with a host and free of
  `signet`/`testnet`, when any of those or the canonical origin does not parse as a URL (Node's
  `URL` on the runner) or carries credentials, a query or a fragment, when the ordinals API base
  ends with a slash (the app appends its path to the value as written), when the canonical
  origin is a testnet host, or when `NEXT_PUBLIC_ETH_RPC_URL` is set to anything but such an
  https URL free of `sepolia`/`holesky`/`hoodi`/`testnet`. A utils API value the app's own
  parser would drop turns address screening off, which is why the parse is checked here; the
  name match is a typo guard, not proof of the chain. `vault-mainnet` must leave
  `NEXT_PUBLIC_ETH_RPC_URL` unset, so its contract reads use the profile's RPC. It also pins
  its canonical origin to `https://tbv.babylonlabs.io` and both
  `NEXT_PUBLIC_TBV_UTILS_API` and `NEXT_PUBLIC_TBV_ORDINALS_API_URL` to exactly
  `https://utils-api.mainnet.babylonlabs.io`, and its mempool API to exactly
  `https://mempool.babylonlabs.io`, so a value copied from another environment fails. The
  ordinals API is the only inscription check for a wallet that keeps no inscription
  index or whose own lookup fails or times out; without it those UTXOs would be treated as
  inscription-free. The app still treats every UTXO as available while that API errors;
  submission waits while it loads (`useUTXOs.ts`).
  Re-running a tag run rebuilds with the environment's variables at that time and overwrites the
  same object keys; the buckets keep earlier versions, but the deploy reads the newest. The leg
  uploads checksums with the same role, has no immutable per-sha release manifest, and no
  integrity checker watches it yet.
  Each matrix entry names the profile it builds (`network`) and its `expected_kind`; the job
  checks the profile before the build and the bundle after it (see "Environment
  configuration"). Rollback is republishing the previous sha's tarball from the per-sha S3
  prefix via the deploy repository, except for `vault-mainnet`, which the deploy repository
  deploys only from a final `vault/vX.Y.Z` tag, so its rollback is the deploy repository's
  snapshot rollback or redeploying the previous final tag.
- `claude-md-drift.yml` checks the hand-maintained critical-path inventory weekly, records paths that
  no longer exist, and reports them to a tracker issue. Paths registered ahead of their code sit in a
  `pending` list that is exempt from the existence check and reported separately once the files land.
  It detects drift but does not gate merges;
  acting on the tracker or moving the existence check into `verify.yml` is still a human process.
- `pre-review-check.yml` fails a PR to `main` whose description has no `/pre-review` record taken on
  the PR's branch. It is the only workflow triggered by **`pull_request_target`**, so it runs with a
  write token, fork PRs included, from `main`'s copy of the workflow and `scripts/pre-review/`.
  **Never check out or run the PR's code in it**: every input comes from the event payload (the
  description from `$GITHUB_EVENT_PATH`), and author text reaches the bot's comment only inside a
  fenced block. It gates merges only once a ruleset makes it a required check; that ruleset lives
  outside this repository — verify it exists. The gate is **bypassable by design**: the
  `skip-pre-review` label, a hand-written snapshot line (it proves a record is present, not that a
  review ran), a PR opened by a bot account (for example with a GitHub App token), which the job
  skips, and a PR adding its own workflow with a same-named job (visible in its diff). Changes to
  `scripts/pre-review/` are tested before merge only by `pre-review-scripts.yml`, a read-only
  `pull_request` workflow.

### E2E secrets

`services/vault/e2e/real/` drives a real wallet against signet and Sepolia using
`E2E_WALLET_MNEMONIC` / `E2E_WALLET_PASSWORD`, loaded from the environment or a gitignored
`.env.local` in the wallet-connector package. Keep the mnemonic funded only with disposable testnet
value, never reuse it for anything else, and never let it reach a CI log or an artifact. The
gitignored local file prevents accidental inclusion by ordinary Git commands; no
repository-configured secret-scanning control is present, so review and credential hygiene remain the
only repository-local safeguards.

## Critical invariants (must not regress)

1. **Every WASM-returned value is asserted before use**, and any value feeding a signed transaction
   is cross-checked against an independently computed expectation.
2. **The SDK fee model and the dApp estimate agree**, verified at the broadcast site, not only at
   the estimator.
3. **Every PSBT the depositor signs is constructed locally** from on-chain-sourced connector data.
   No PSBT, sighash input, or payout value is accepted from the vault provider verbatim. Before any
   signing prompt, every VP-supplied Assert input 0 spends output 0 of its own Claim, the
   depositor graph's Claim has exactly one input spending the authoritative PegIn output 1, and
   every NoPayout's ChallengeAssert parents are the canonical transactions for that Assert and
   challenger, given the challenger's output label hashes and the Assert's GC WOTS keys as the VP
   relays them (neither is authenticated yet).
4. **The VP-returned challenger set equals `local ∪ universal` exactly** — no missing entries, no
   extras — with `LocalChallengers` derived from the on-chain VK list.
5. **Signatures produced with `useTweakedSigner: false` / `autoFinalized: false` are verified against
   the expected sighash** before the PSBT is treated as signed. Refund, reclaim and the depositor's
   PegIn are finalized from the locally built PSBT with only those verified 64-byte signatures
   (`finalizeScriptPathWithSignatures`); the wallet-returned PSBT is discarded.
6. **The vault-secret derivation primitives are byte-frozen.** Any change to layout, ordering, label,
   HKDF `info`, or `VAULT_WASM_COMMIT` output is a hard fork requiring golden-vector updates on both
   the Rust and JS sides and a migration plan.
7. **When a hashlock is supplied, `sha256(secret) === hashlock` is checked immediately before
   activation calldata is assembled.** The vault app always supplies it; SDK consumers must do the
   same. The secret is sourced from its generator, never from UI or storage state.
8. **Split outputs sum exactly to `totalDeposit - fees`** and broadcast order is asserted explicitly.
9. **Each VP token subject's `server_pubkey` is pinned to its authoritative on-chain operation
   key**, frozen at the vault's VP epoch for both subjects, with no live re-read or retry on a
   mismatch. Every VP RPC response passes runtime
   validation before any security-relevant field is used.
10. **No value read from `localStorage` reaches PSBT construction, vault matching, or ID
    normalisation without passing `hasValidSecurityFields`.**
11. **`script-src` carries no `'unsafe-inline'` and no `'unsafe-eval'`**, and the SRI build gate
    fails the build on any unprotected local script.
12. **No HTML sink** (`dangerouslySetInnerHTML`, `innerHTML`, `eval`, `new Function`) exists in
    application or package source.
13. **Sentry tracing and session replay stay disabled** until a transaction-side and replay-side URL
    redaction hook exists; the telemetry field denylist stays in sync with the field names secrets
    actually travel on.
14. **`minimumReleaseAge`, `verify-store-integrity`, frozen lockfiles, the `onlyBuiltDependencies`
    allowlist, and SHA-pinned actions** remain in force.
15. **A blocking `envInitError` blocks.** No actionable surface renders while the app is running on
    fallback network parameters.
16. **A vault root is refused when a wallet account change across `deriveContextHash` is
    observed.** The UniSat, OKX, OneKey and Utila adapters re-read the selected account after the
    derive and, when the extension reports identity events, refuse on any such event during it;
    `preparePegin` refuses the root unless `getPublicKeyHex()` still matches the depositor
    snapshot. An unobserved switch away and back is a known gap until the wallet attests the key it
    derived under.
17. **Only Bitcoin data proving the PegIn is a valid spend of the HTLC may remove normal activation
    from a Verified vault's row, make activate-and-redeem that row's action, or let a redeem skip
    the activation deadline margin**: the PegIn, fetched by the on-chain signed PegIn's txid, spends
    the on-chain HTLC outpoint with a witness Bitcoin would accept — the preimage of the on-chain
    hashlock and every signature the leaf requires. The proof shows a valid spend, not that it was
    broadcast or that the HTLC is unspent. A mempool API's spend report alone does none of the
    three. Without the proof, activate-and-redeem is offered only after a failed activation, behind
    the confirmation dialog and its acknowledgement, and is held to the same deadline margin as
    activation at both check points: on the first reads and on a fresh head before the write. A
    row's activate-and-redeem whose confirm no longer reads the proof as proven is held to it too. The
    expired-vault redeem is never submitted without the proof.
18. **No indexer answer decides whether a stuck vault's activate-and-redeem is offered before the
    activation deadline**: the vault, its status, key, HTLC outpoint, PegIn txid and Pre-PegIn all
    come from the registry and Bitcoin. A row left out or wrong in any of those cannot hide the
    exit, as long as the page itself renders. The activate-and-redeem offered after a failed
    activation is outside this invariant: it is reached from an indexed row's activation flow.

## Attack scenarios matrix

| Area                | Adversary | Scenario                                                                          | Impact                                                                  | Mitigation                                                                                                      | Test / evidence                                                   |
| ------------------- | --------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| WASM boundary       | F/-       | WASM returns a wrong Pre-PegIn value, output, or Taproot signing field            | **User fund loss**                                                      | Bounds guards plus independent TypeScript derivation of the output layout and signing data                      | WASM guards; Pre-PegIn, PegIn input, and refund tests             |
| Fee model           | —         | SDK and dApp fee models diverge; the tx is underfunded                            | User fund loss (stuck / failed deposit)                                 | Shared `peginFeeMath`; cross-check at broadcast                                                                 | SDK fee + `selectUtxos` tests                                     |
| Critical-path guard | G         | A critical path moves but one hand-maintained inventory keeps the stale path      | Integrity (process)                                                     | Five full inventories align; SDK ESLint mirrors its SDK subset; existence does not gate merges                  | SECURITY, CLAUDE, CODEOWNERS, ESLint, two workflows               |
| Presigning          | A         | VP supplies PSBT metadata making a signature valid for a different spend          | **User fund loss**                                                      | PSBTs built locally from on-chain connector data only                                                           | `signDepositorGraph` tests                                        |
| Presigning          | A         | VP supplies an unfunded Claim/Assert chain while requesting valid payout signatures | Deposit stalls; recovery chain is unusable                              | Bind depositor Claim to PegIn:1 and every Assert:0 to its Claim:0 before every signing prompt                   | graph fingerprint and depositor-presign tests                     |
| Presigning          | A         | VP returns a challenger set with an extra or missing key                          | Recovery material missing / signature to an unrecognised key            | `deriveLocalChallengers` + exact `local ∪ universal` equality assert                                            | `signDepositorGraph` tests                                        |
| Presigning          | A         | VP and a colluding challenger supply ChallengeAssert parents that do not spend the Assert, or pay output 0 elsewhere | **Loss of independent claim capability** — Assert:0 spent through NoPayout, invalidating the depositor's Payout | Rebuild each ChallengeAssertX/Y from the Assert around the WASM-derived output connector and match txids; pin NoPayout inputs and sequences; before every signing prompt | `challengeAssert.test.ts`, `noPayout.test.ts`, `signDepositorGraph.realGraph.test.ts`, `runDepositorPresignFlow.test.ts` |
| Presigning          | A         | VP and a colluding challenger relay output label hashes with no known preimage, or an Assert committing to GC WOTS keys other than the challenger's | **Loss of independent claim capability** — no WronglyChallenged answer once `timelockChallengeAssert` passes | **Known gap** — both are bound only by the presign fingerprint; activation-gate checks (c) and (d) are unimplemented, and vault-wasm does not export check (c) yet (https://github.com/babylonlabs-io/vault-wasm/issues/12) | close with activation-gate checks (c) and (d)                     |
| Wallet signing      | E         | Wallet ignores `useTweakedSigner: false`, returns an invalid signature as success | User fund loss (silent)                                                 | Sighash verification of every produced signature                                                                | `verifyScriptPathSchnorrSignature` tests                          |
| Wallet signing      | E         | Wallet returns a valid PegIn signature in a PSBT that also carries a key-path signature, its own final witness or scriptSig, or the signature under another leaf hash | Key-path signature, final witness or scriptSig: deposit stuck until the refund timelock, since the registered PegIn cannot be used and the Pre-PegIn is already broadcast. Signature under another leaf hash: the deposit is refused before registration and no BTC moves | The PegIn is finalized from the locally built PSBT with only the verified signature, and its txid must equal the PegIn built for that HTLC output | `PeginManager.walletPsbt.test.ts`, E2E `--inject-pegin-psbt-extras` |
| Ledger signer       | —         | With `__LEDGER_VAULT_APDU_TRACE__` on, a transport error is logged as the raw caught `error` object, which may carry APDU payload bytes | Payload bytes (keys, context preimage) in a debugging session's console; the same error is rethrown, and the wallet-connector copies a DMK error's `originalError.message` (or its `_tag`), or an `Error`'s `message`, into the returned `WalletError` and keeps the object as `cause`, while `withWalletErrorMapping` (every call through the wrapped sender: derive, approve, GET_VAULT_STATE, and the depositor-pubkey and policy reads) rethrows an unrecognised error raw, so whatever it carries also reaches the dApp's error handling without tracing | **Known gap** — normal traces print header, status word and length only; the error branch is unsanitized, and whether DMK transport errors include payload bytes is not established | log a fixed message and an allowlisted error classification, never the error object, its `message` or its `originalError.message`, and rethrow a sanitized error on every path, the raw-rethrow branch of `withWalletErrorMapping` included |
| Ledger signer       | —         | A PSBT carrying `PSBT_GLOBAL_VERSION = 2` and a conflicting `PSBT_GLOBAL_UNSIGNED_TX` passes `prepareSignPsbt`: the vendored `normalizeToV2` keeps the v2 fields for the device model, bitcoinjs builds the merge target from `UNSIGNED_TX` | The device signs one transaction and the signature is merged into another; the replay identity (`unsignedTxid`, `signingRequestKey`) and the flow classifications (`classifyRefundPsbt`, `classifyReclaimPsbt`, `classifyDelegatedClaimPsbt`, which decide standalone-or-intent signing, the zero-I/O refund pins and the claim kind) are computed from the transaction the device does not sign | **Known gap** — the SDK builders emit v0 PSBTs only, and the SDK verifies returned signatures against the requested PSBT downstream; the signer itself does not reject the hybrid | reject a PSBT whose global map carries `PSBT_GLOBAL_VERSION` in `prepareSignPsbt`, before device I/O |
| Vault secrets       | —/E       | Wallet derives the vault root under another account (switched during the derive popup) while funding and registration use the depositor snapshot | Deposit stuck until the refund timelock; secrets cannot be re-derived on resume | Adapter re-reads the selected account and refuses on any identity event the extension reports across the derive; `preparePegin` re-checks the reported key; flow aborts before PoP. **Known gap**: an unobserved switch away and back before the post-derive read (no or late identity event; the whole popup for a wallet that binds at call time), a same-key network switch on such an extension, or a hostile wallet; closing it needs a wallet-attested derivation key | `PeginManager.test.ts`, adapter `deriveContextHash.test.ts` |
| Vault secrets       | F/G       | `VAULT_WASM_COMMIT` bump or swap of the committed `vault_wasm_bg.wasm` rotates expander or WOTS keypair output | **Permanent loss of access for every in-flight deposit**                | Frozen API; JS + Rust golden-vector gates on every bump; sha256 pin on the committed binary                     | `vault-secrets/__tests__/expand.test.ts`, `delegated-claim/__tests__/wotsKeypair.golden.test.ts`, `golden_vectors_pinned`, `tests/build-wasm-pin.test.mjs` |
| Activation          | —         | Wrong preimage submitted to `activateVaultWithSecret`                             | Funds permanently locked                                                | SDK pre-check when `hashlock` is supplied; the vault app always supplies it                                     | SDK `activateVault` tests                                         |
| Activation          | —/C       | The wallet's gas estimate lands on the registry's catch-and-redeem path, so the activation transaction succeeds but redeems the vault instead of activating it | Position never opened; the BTC returns through the VP payout with the secret public in calldata | `planActivationGasLimit` searches the limit with `eth_simulateV1`, starting from the registry's `minActivationGas` gate as a provably failing lower bound (`BTCVaultRegistry.sol:728 @102e78c5`), and refuses a limit at which the registry emits the depositor-key `VaultClaimableBy`; the chosen limit is re-checked as the send's pre-flight and passed to the wallet | `activationGasLimit.test.ts`, `vaultActivationService.test.ts` |
| Activation          | B/—       | The deposit form's cap check reads a cached `maxVaultsPerPosition` and an indexer vault count, so a deposit into a position that is already full, or that the depositor's own unactivated deposits will fill (a concurrent tab, an earlier session), is registered and its Pre-PegIn broadcast | The registry redeems the vault at activation instead of activating it: the ETH peg-in fee, the activation gas and the BTC claim costs are lost, and the BTC returns through the VP payout | A fresh, fail-closed on-chain check before a new deposit's chain switch and every signing prompt (only the BTC wallet's liveness probe, which can ask a locked wallet to unlock, runs earlier), before each registration attempt, and before every new or resumed Pre-PegIn broadcast: the vault's application is asked `allowedToDeposit` for the deposit plus the depositor's other Pending and Verified vaults in that application, read from the registry's `getDepositorVaultIds` and each vault's on-chain status, never from the indexer; every chain read of one check is pinned to one block (the head less a small lag), so a load-balanced RPC answering from nodes at different heights cannot make a vault that activates mid-check disappear from both counts. At broadcast a Pending vault registered after the deposit is left out only when the mempool API answers "not found" for its Pre-PegIn (it has locked nothing, and its own broadcast check counts this deposit if its client runs this check); any other answer or a failed lookup counts it, and a refusal that rests on a failed lookup is reported as "couldn't check", not "full". So of two unbroadcast registered deposits that fit only one at a time the earlier is broadcast and the later refused. **Residual:** the reads reserve nothing, so a concurrent activation or broadcast, a limit change after the last check, a deposit registered in the blocks the pinned reads lag behind, a later deposit whose client does not run this check and broadcasts after this one's check, or a mempool API that denies a later deposit's broadcast Pre-PegIn can still lead to a redeem (closing it needs a contract-side reservation); a Pending vault past its acknowledgment window or a Verified vault past its activation window is over-counted until its expiry is reported, so an abandoned deposit holds its room until then; the later of two unbroadcast registered deposits that fit only one at a time loses its peg-in fee | `positionCapacity.test.ts`, `depositorVaultIds.test.ts`, `useDepositFlow.test.tsx`, E2E `position-capacity.spec.ts`, E2E `--inject-position-full` |
| Activation | C | A mempool API reports a healthy Verified BTCVault's HTLC as spent by its PegIn (an `outspend` naming the public PegIn txid, served with a fabricated witness), so the app shows "Activation incomplete", hides Activate and offers only activate-and-redeem | The depositor redeems a BTCVault that could have activated: the secret is revealed, the position never opens, and the BTC returns through the VP payout minus commission | The stuck state also requires the PegIn, fetched by the on-chain signed PegIn's txid, to spend the registered HTLC outpoint with a witness Bitcoin would accept: leaf committed to the HTLC output of the registered Pre-PegIn, preimage of the registered hashlock, every required signature valid (`verifyPeginHashlockSpend`); the row fails open to normal activation, so the forged report neither removes Activate nor makes activate-and-redeem the row's action. Both confirms re-run the proof before the secret check and the Ethereum wallet prompt: the expired-vault redeem refuses without it, and activate-and-redeem, whose confirm can run without it after a failed activation or when a row's proof no longer reads as proven, is then held to the activation deadline margin. **Residual:** the participants' PegIn signatures are public (`getPeginInputSignaturesForVault`), so once the secret is public (e.g. a reverted activation's calldata) anyone can assemble a valid PegIn and show the stuck state without broadcasting it — and, while the HTLC is unspent, could equally broadcast it and sweep the HTLC for real | SDK `verifyPeginHashlockSpend.test.ts` (incl. a real signet PegIn), `outspend.test.ts`, `useStuckVaults.test.ts`, `useVaultActions.test.ts`, `useClaimExpiredVault.test.tsx` |
| Activation | —/C | After a failed activation the depositor uses Withdraw (activate-and-redeem) on a Verified BTCVault whose HTLC is not proven spent; or an Ethereum RPC answers the activation's simulations with a contract revert, so Activate never works and Withdraw sits beside Retry | The secret is revealed and the position never opens. If the redeem lands, the BTC returns only through the PegIn broadcast and the VP payout, minus commission, in place of a refund that needs no one else. If it is mined and reverts, the secret is public and the BTCVault is still Verified | Without the proof, Withdraw is offered only for the failure kinds `classifyActivationFailure` allows (a mined revert or a decoded pre-send contract refusal that is not one the redeem's own path also raises, an Aave-scope pause), never on a row, and opens the confirmation dialog: the not-proven text names what is given up, or says the secret is already public when the failure shown is a mined activation revert, and the secret is derived only after the acknowledgement. The handler holds the redeem to the activation deadline margin on the first reads and on a fresh head before the write, fails closed on an unreadable window, and checks the hashlock before calldata. The app sets the gas limit (one node estimate × 1.5) and the pre-send simulation runs at it. **Residual:** a precondition that flips after the simulation (a protocol pause, or the deadline when the wallet prompt outlasts the margin) still mines a revert with the secret in calldata; the app does not remember a public secret, so inside the margin this Withdraw is refused even after a mined revert; a BTCVault that is Redeemed with its HTLC unspent has no action in the app if no VP daemon broadcasts the PegIn; VP liveness is not checked before the redeem; under an Aave-scope pause already in place the activation step is not reached, so this Withdraw is not offered there | `activationFailureKind.test.ts`, `ResumeDepositContent.test.tsx`, `DepositProgressView.test.tsx`, `useVaultActions.test.ts`, `vaultActivationService.test.ts`, `EmergencyWithdrawConfirmContent.test.tsx` |
| Artifacts           | A         | VP serves a well-formed artifact manifest and CBOR sessions that match their SHA-256 ETags but whose content cannot decrypt a challenge | **Loss of independent claim capability**, discovered only at claim time | **Known gap** — the vault id, the manifest and session shapes, the vault binding and, when this browser holds a readable presign record, the presign fingerprint are checked before any session is fetched, and each session is written to the tar only after its SHA-256 matches its ETag; decryptability is not (no client-side BaBe verifier) | close with a client-side artifact verifier before activation       |
| VP auth             | A/D       | Compromised proxy impersonates a vault provider                                   | Integrity of the whole deposit flow                                     | BIP-322 identity pinned per subject to the vault's frozen-epoch on-chain operation key; no live-key refresh; 2h ephemeral-key lifetime cap | `serverIdentity.test.ts`, `tokenRegistry.test.ts`                  |
| VP responses        | A         | Malformed or hostile VP response is cast without inspection                       | User fund loss / wedged flow                                            | `validators.ts` runtime checks; 2 MiB typed-response cap; no retry on writes                                    | `validators.test.ts`, `json-rpc-client.test.ts`                   |
| Indexer             | B         | Wrong vault status induces an irreversible user action                            | User fund loss (indirect)                                               | Signature-bound values never sourced from the indexer; `terminalMilestones` refuses storage-only classification | deposit-context tests                                             |
| Indexer | B | Indexer leaves a stuck vault out of its list, or reports a wrong status, depositor key, HTLC vout, PegIn hash or Pre-PegIn for it, until the activation deadline passes | Activate-and-redeem is never offered, and the contract refuses it after the deadline; the depositor must then rely on the expired-vault redeem | Stuck vaults are found from the registry's `getDepositorVaultIds` and on-chain records plus the Bitcoin proof, and their row is built from those values alone, replacing or standing in for the indexed row. **Residual:** the indexer-fed Aave config check can replace the page or hold a loader, which is a visible outage for all users; on a cold load a hung vault list or position read holds the `/vaults` loader until a stuck-vault read has found the vault; a protocol params read failure replaces the rows with the provider's error panel; past the deadline an omitted row disappears and the expired-vault redeem is offered only from indexer rows; the activate-and-redeem offered after a failed activation is reached only from an indexed row's activation flow, so an omitted row hides it together with Activate; a malicious Ethereum RPC can still hide the state | `useStuckVaults.test.ts`, `stuckVaultRows.test.ts`, `computeDepositPollingResult.test.ts`, `useVaultsPageEmptiness.test.ts`, E2E `stuck-from-chain.spec.ts` |
| Indexer             | B         | Indexer rewrites a reserve's hub, asset ID or decimals but keeps its underlying   | Borrow decided on false rates, liquidity or Max amount                  | Every indexed reserve's underlying, hub, asset ID and decimals proven via Core Spoke `getReserve`               | `fetchConfig.test.ts`                                             |
| Indexer             | B         | Indexer lists a vault ID the registry does not hold for the depositor, or omits a sibling, so sibling discovery aborts a refund or a resume | Refund or resume blocked while the bad listing persists; nothing is signed | Sibling candidates come from the registry's `getDepositorVaultIds`, read with `getProtocolInfoBatch` at one pinned block; a failed read aborts instead of dropping a candidate, and a short sibling set still refuses before signing. **Residual:** the indexer can still block a resume through its other inputs, by withholding them or serving a wrong value. A resume takes the Pre-PegIn hex from it, and a resume broadcast also takes the vault row and the batch list `assertResumePositionCapacity` verifies, so a fake or omitted batch member still blocks that broadcast for every wallet | `prePeginSiblings.test.ts`, `vaultRefundService.test.ts`, `rebuildDepositTerms.test.ts` |
| Indexer             | B         | Indexer withholds or corrupts a vault's row or its provider's row, or is down, while a depositor refunds an expired vault | Refund blocked while that lasts; nothing is signed and the BTC stays in the HTLC | Once a refund is offered, the preview and the broadcast take only the vault id from the indexer's row: an id the registry does not hold fails its chain read; any other id makes the preview and the spend checks describe that vault, and a broadcast signs only for a vault of the connected depositor. The Pre-PegIn bytes are raced from Bitcoin by the on-chain txid and from the vault's `PegInSubmitted` log; each answer has its witness dropped and must hash to the on-chain `prePeginTxHash`, and one read gives up after 20s. Participant keys and params come from chain at the vault's frozen epochs and stamped versions (`readRefundPrePeginContext`), and the depositor key from the wallet. A wrong participant key fails the HTLC comparison before the wallet prompt, and a wrong depositor key is refused earlier, at `fromFundedTransaction`'s CPFP anchor check. **Residual:** the list that offers the refund is still indexer-sourced, so the indexer can still keep the action from appearing or enabling: by withholding a row, by malforming a field so `transformVaultItem` drops the row, or by serving a well-formed wrong value for an input that decides the offer: `status` (only PENDING and VERIFIED rows get the chain expiry check), `depositorBtcPubKey` (the ownership check disables Withdraw), `unsignedPrePeginTx` (the maturity probe polls another txid), `offchainParamsVersion` (an unknown version leaves no timelock, so maturity stays unknown) or `htlcVout` (the spend probe can read the HTLC as already spent). Closing that needs the list and all of these inputs read from the registry, not only the ids from `getDepositorVaultIds`. Adversary C can block on its own, through either service: the RPC alone blocks the preview and the broadcast, because the vault record, keys and params have no other source; the mempool API alone blocks the broadcast through `pushTx`, a false 404 from it reads as nothing to refund, and without its confirmation count the offer stays closed unless the txid is already cached as mature. After a broadcast `useRefundState` copies row fields to local storage; that is bookkeeping and cannot block the refund | `vaultRefundService.test.ts`, `query.test.ts`, `readRefundPrePeginContext.test.ts`, E2E `refund-from-chain-expiry.spec.ts` |
| Aave writes         | C/—       | A broadcast borrow outlives the receipt wait (congestion, a low fee, a slow RPC) and is reported as failed, so the user signs it again | Unintended extra debt and liquidation exposure | The hash is kept and waited on in bounded rounds, and every Aave form for the account stays locked until it is mined, reverted or replaced (a mined or reverted transaction, or a replacement found by its receipt, is judged only once that transaction is `AAVE_WRITE_CONFIRMATIONS` blocks deep, except the Safe Transaction Service's "executed and reverted" answer; in memory only); before any Aave write the app RPC's `pending` vs `latest` nonce refuses while a transaction from the account is still in flight. **Residual:** a reload or second tab after a private-relay send; Safe proposals (no nonce guard); the nonce check fails open when the RPC cannot answer; "Stop waiting" while the wallet still holds the transaction | `pendingAaveWrite.test.ts`, `transactionInFlight.test.ts`, Aave `transaction.test.ts` |
| Aave writes         | —/C       | The block holding a borrow, repay, withdraw or reorder is reorganized out after its receipt arrived, and the transaction is not mined again, or is mined again with a different result | A repay or withdrawal shown as done that did not happen, so the user stops protecting a position near liquidation; or a borrow shown as failed or canceled that was then mined, so the user borrows again | The outcome (success, revert, or a replacement found by its receipt) is judged only from the receipt re-read once the transaction is `AAVE_WRITE_CONFIRMATIONS` (3) blocks deep: the block two above it is read by number and its ancestors are followed by hash down to the receipt's block, so a chain spliced from load-balanced backends on different forks cannot pass. For a Safe wallet, the Safe's own execution log for the proposal in that receipt decides (`ExecutionSuccess` or `ExecutionFailure`, or v1.0.0's `ExecutionFailed`), since the executor's outer transaction can succeed while the Safe's call fails, and a proposal's execution with no execution log from the Safe stays unconfirmed (every release since v1.1.1 logs the outcome of an execution that did not revert; only a v1.0.0 Safe, read from its `VERSION`, logs nothing on success); when the wallet returned the execution's own hash rather than the proposal's, the execution the Safe logged in it decides. When the wallet returned the proposal hash, a reverted execution of the proposal leaves the outcome open rather than failed: the proposal hash commits to the Safe's nonce, so an execution mined after another executor's run of the same proposal reverts while the proposal succeeded, and the watch asks the Safe Transaction Service again. A receipt that does not get there within one receipt round is held as unconfirmed under the account's Aave lock, and the watch judges a late receipt the same way, still searching by nonce for a replacement while the RPC keeps serving the original's receipt. **Residual:** a reorganization deeper than three blocks; an RPC that consistently serves a fork the chain no longer follows; the Safe Transaction Service's "executed and reverted" answer, which the SDK reports without its execution hash, so it cannot be checked; a replacement the app cannot read ends the write as "may have been replaced" from the account's nonce count, not at depth; a Safe proposal whose reverted execution the Safe Transaction Service keeps naming stays unconfirmed until "Stop waiting"; a Safe whose wallet returned its execution's own hash has that execution's revert reported as failed even when another owner's execution of the same proposal ran first, as before this change, a v1.0.0 Safe's proposal execution with no log is judged by its status, and a speed-up another account sent of that execution (a Safe owner's, or a relayer's for a relayed wallet) stays unconfirmed until "Stop waiting"; the repay's ERC-20 approve and the non-Aave writes (activation, expired-vault redeem, emergency withdraw) still take the first receipt; an RPC that refuses block reads keeps every Aave write unconfirmed until "Stop waiting" | `canonicalReceipt.test.ts`, `safeExecution.test.ts`, `pendingAaveWrite.test.ts`, Aave `transaction.test.ts`, E2E `--inject-reorg` |
| Aave writes         | C/E       | The wallet rejects a borrow or repay as "nonce too low" after that same transaction was broadcast and mined (it retried a broadcast whose answer it lost), while the app's RPC and the wallet's count both still show the account as before the send, and the app sends the call again | Unintended extra debt, or a repay paid twice | A stale-nonce rejection is sent again only when the node's text names the rejected nonce and that nonce is below the account's count the app RPC served before the wallet was asked to sign, so an earlier transaction used it; a count that moved meanwhile still refuses. Without that proof, for the first send or its one retry (a rejection that names no nonce, or one not yet used, or a count the app RPC could not serve before the send), the form says the transaction may have gone through and re-reads the position, instead of calling it a failure the user would retry. Each attempt submits through a client that lets the wallet take one submission, so viem cannot send the call again as `wallet_sendTransaction` after a -32000 refusal, before this check sees it. **Residual:** with no hash to wait on, the Aave lock is released at once, so a second borrow or repay the user sends before the position shows the first is held back only by the fail-open `pending` vs `latest` check; the proof trusts the app RPC not to report a count above the chain's and the wallet not to misreport the refused nonce; a reorg of the block that count came from; wallets whose nodes name no nonce (Nethermind, Erigon, Besu) lose the automatic retry | `walletNonce.test.ts`, `rejectedNonce.test.ts`, `walletSubmission.test.ts`, E2E `--inject-nonce-too-low` |
| Activation          | C/E       | The wallet rejects a vault activation, an expired-vault redeem or an emergency withdraw as "nonce too low" after broadcasting it, and the user sends it again | Gas spent on a duplicate that reverts | The same retry proof as the Aave writes row. Without it, the screen shows a status-unknown warning with no Retry, does not record a failure, and refreshes the vault status; a duplicate reverts on chain, because each call requires the status the first one changes. **Residual:** closing and reopening the screen starts a fresh attempt (the resume screen starts it on open), which reverts if the first transaction is still pending; the proof trusts the app RPC not to report a count above the chain's and the wallet not to misreport the refused nonce, and a fooled proof makes the app send a duplicate that reverts | `useVaultActions.test.ts`, `useClaimExpiredVault.test.tsx`, `ResumeDepositContent.test.tsx`, `ClaimExpiredVaultConfirmContent.test.tsx`, `EmergencyWithdrawConfirmContent.test.tsx` |
| Config              | G         | Wrong `contracts.btcVaultRegistry` points the app at attacker contracts   | **User fund loss**                                                      | Reviewed profile diff + the matrix `expected_kind` check + the post-build bundle check; blocking modal on failure — but a _valid wrong address_ passes                           | deployment review                                                 |
| Screening           | G         | Typo'd or unset `NEXT_PUBLIC_TBV_UTILS_API` disables screening silently           | Compliance bypass                                                       | `production`-kind release legs refuse an empty or unparseable value before the build. **Known gap** on every other leg and at runtime — `parseOptionalUrl` warns and returns `undefined`; `verifyAddress` then allows all | add a production startup gate                                     |
| Screening           | —         | User edits the `localStorage` verdict or the bundle                               | Compliance bypass                                                       | None possible client-side — documented as advisory, enforcement belongs server/contract-side                    | —                                                                 |
| Local storage       | D         | Tampered entry throws in `normalizeTransactionId` and wipes all pending deposits  | Availability, loss of resume state                                      | `hasValidSecurityFields` strict shape validation                                                                | `peginStorage.test.ts`                                            |
| Delivery            | D         | Attacker with S3/CDN write serves modified `index.html`                           | **Total compromise — arbitrary code with the user's wallet connected**  | OIDC-scoped role; SHA manifests per release; SRI protects assets but not `index.html`                           | deployment review                                                 |
| CSP                 | D         | Injected script exfiltrates derived secrets to an arbitrary HTTPS host            | Confidentiality of vault secrets                                        | `script-src` blocks injection; **`connect-src https:` provides no exfiltration control**                        | narrow `connect-src` per environment                              |
| CSP                 | D         | Script injection in simple-staking runs without an application-defined CSP        | Wallet action manipulation / data exposure                              | **Known gap** — no CSP meta tag; verify whether deployment supplies an equivalent response header               | `services/simple-staking/index.html`, deployment review           |
| Headers             | D         | App is framed for clickjacking; no HSTS on the prod origin                        | Integrity                                                               | **Known gap** — `X-Frame-Options`/HSTS are dev-server-only and cannot ship via `<meta>`                         | verify CDN configuration                                          |
| Telemetry           | —         | Re-enabling tracing or replay transmits depositor addresses                       | Confidentiality (PII)                                                   | Both deliberately disabled with documented reasons                                                              | `telemetry.test.ts`                                               |
| Telemetry           | —         | Refactor renames a secret-bearing field out of the denylist                       | Confidentiality of vault secrets (silent)                               | Exact-field-name denylist; binary and byte-array handling                                                       | `telemetry.test.ts`                                               |
| Telemetry           | —/G       | Analytics links a session, and a connected depositor's visits, to their identity  | Confidentiality (PII): addresses, sources, vault deposit progress, borrows and withdrawals | Accepted risk: allow-listed fields, off unless configured, off until the visitor accepts, GPC opts out          | `analytics/__tests__/trackEvent.test.ts`, `walletCookieStorage.test.ts`, `AnalyticsTracker.test.tsx`, `walletConnections.test.ts`, `useDepositFlow.test.tsx`, `useBroadcastState.test.ts`, `useVaultActions.test.ts`, `useBorrowTransaction.test.tsx`, `useWithdrawCollateralTransaction.test.tsx` |
| Supply chain        | F         | Malicious npm release lands in the tree                                           | **Total compromise**                                                    | `minimum-release-age=1440`, frozen lockfile, store integrity, `onlyBuiltDependencies`, pinned versions          | `.npmrc`, syncpack in CI                                          |
| Supply chain        | F         | Known-vulnerable transitive dependency ships                                      | Varies                                                                  | **Known gap** — no `pnpm audit`/SCA gate in `verify.yml`                                                        | add advisory gate                                                 |
| Supply chain        | F         | Published SDK carries a transaction-construction bug to integrators               | User fund loss, off-repo                                                | Provenance on publish; critical-path review                                                                     | `package-release.yml`                                             |
| E2E                 | F         | `E2E_WALLET_MNEMONIC` leaks into a log or the repo                                | Loss of testnet funds; credential hygiene signal                        | Gitignored `.env.local`; no repository-configured secret-scanning control                                       | review                                                            |

## Bug severity classification (org standard v1.0)

> **This section is a shared, versioned artifact.** It is intended to be byte-identical in every
> Babylon repository that carries a `SECURITY.md`, so that we and external auditors classify
> findings the same way everywhere. Change it in one place and propagate to all repositories in the
> same PR series — do not fork the wording per repo. Repository-specific content belongs in the
> _Severity anchors_ table below, not in the rubric.
>
> **Version:** 1.0 — 2026-07-27

Severity is **Impact × Likelihood**. Rate impact assuming the bug is exploited successfully; rate
likelihood on the preconditions an attacker actually needs.

### Impact

| Level                  | Definition                                                                                                                                                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **I4 — Catastrophic**  | Direct loss, theft, or permanent freezing of user or protocol funds. Also: causing an irreversible on-chain action to be taken on false information (a user or automated system acts on service output and cannot undo it).                                                    |
| **I3 — Severe**        | Compromise of a service or its credentials; bypass of an authentication, authorisation, or compliance gate; forged or corrupted state that is authoritative for a fund-safety decision but not yet acted on; disclosure of secret material (keys, tokens, DSNs, PII at scale). |
| **I2 — Moderate**      | Corruption or loss of non-authoritative state; sustained outage of a user-facing service; disclosure of non-public but non-secret information; a correctness bug that is detectable and recoverable without user loss.                                                         |
| **I1 — Minor**         | Degraded performance or partial availability with a clear recovery path; noisy or misleading failure modes; information disclosure with no practical use to an attacker.                                                                                                       |
| **I0 — Informational** | No security impact. Code quality, defence-in-depth hardening, documentation drift.                                                                                                                                                                                             |

### Likelihood

| Level           | Definition                                                                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **L3 — High**   | Remotely triggerable by an unauthenticated actor with no special preconditions, or reachable through normal protocol participation (e.g. registering as a provider).                              |
| **L2 — Medium** | Requires a realistic but non-default precondition: a specific race, an operator misconfiguration we have actually seen, a privileged-but-not-trusted position, or an unusual-but-reachable input. |
| **L1 — Low**    | Requires compromise of a trusted component or credential, physical/infrastructure access, or a conjunction of unlikely conditions.                                                                |

### Matrix

|                      | **L3 High**   | **L2 Medium** | **L1 Low**    |
| -------------------- | ------------- | ------------- | ------------- |
| **I4 Catastrophic**  | Critical      | Critical      | High          |
| **I3 Severe**        | Critical      | High          | Medium        |
| **I2 Moderate**      | High          | Medium        | Low           |
| **I1 Minor**         | Medium        | Low           | Low           |
| **I0 Informational** | Informational | Informational | Informational |

### Modifiers

Apply after the matrix, and state explicitly which modifier was applied:

- **↑ one level** if the bug is silent — it produces a wrong result with no error, log, or metric,
  so it can persist undetected.
- **↑ one level** if exploitation is not attributable to an actor (no way to identify or rate-limit
  the offender after the fact).
- **↓ one level** if a deployed compensating control outside the repository (edge rate limiting,
  network isolation, monitoring alert) reliably blocks or detects the path — cite the control.
- **No downgrade for "requires a malicious insider"** if the insider is a role the system explicitly
  distrusts in its threat model.

### Not a vulnerability

Report these as ordinary issues, not security findings: theoretical weaknesses with no reachable
path in this codebase; missing hardening with no exploitable consequence; findings that rely on
already-assumed-compromised trusted components (list them as assumption violations instead);
automated-scanner output without a demonstrated path; and denial of service that requires resources
disproportionate to the impact.

### What a report must contain

Commit hash · affected component and code pointers · minimal proof of concept or precise reproduction
steps · expected versus actual behaviour · proposed severity with the Impact and Likelihood levels
that produced it, and any modifier applied · suggested remediation if you have one.

### Severity anchors for `babylon-toolkit`

Concrete calibration examples for this repository. These are illustrations, not an exhaustive list.

| Severity          | Example finding in this repo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Critical**      | Any path that lets a VP-supplied value reach a signature without independent re-derivation — a payout amount, an HTLC value, or PSBT sighash metadata (I4 × L2, ↑ silent). Removal or weakening of a WASM value guard on a path feeding a signed transaction (I4 × L2). A `VAULT_WASM_COMMIT` bump that changes expander output and ships without golden-vector verification, invalidating in-flight deposits (I4 × L2). Accepting a claimer-artifact package that passes every structural check but cannot decrypt a challenge, discovered only at claim time (I4 × L1 → High, ↑ silent → Critical). A telemetry refactor that renames a secret-bearing field out of the denylist and silently discloses vault secrets (I3 × L2 → High, ↑ silent → Critical). Write access to the vault S3 bucket or the release OIDC role, i.e. arbitrary JavaScript in every user's browser with a wallet connected (I4 × L1 → High by matrix; ↑ raise to Critical, since it is unattributable and defeats every other control). `'unsafe-inline'` or `'unsafe-eval'` added to `script-src` (I3 × L3). |
| **High**          | Undersigning or oversigning the challenger set — recovery material missing for an active challenger, or a signature handed to an unrecognised key (I4 × L1). A wrong-but-valid `contracts.btcVaultRegistry` shipping to production (I4 × L1). A `localStorage`-sourced value reaching PSBT construction without passing `hasValidSecurityFields` (I3 × L2). Enabling Sentry tracing or replay without the corresponding URL scrubber, transmitting depositor addresses (I3 × L2).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Medium**        | Screening silently disabled by a typo'd `NEXT_PUBLIC_TBV_UTILS_API` (I3 × L2 by impact of the compliance bypass, ↓ because the gate is advisory client-side ⇒ Medium; state the reasoning). Missing `X-Frame-Options`/HSTS at the CDN, enabling clickjacking of the dApp (I2 × L2). A known-vulnerable transitive dependency shipping because no SCA gate exists (I2 × L2). A tampered `localStorage` entry wiping all pending deposit records (I2 × L2).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Low**           | An external link with `target="_blank"` and no `rel="noopener"` (I1 × L2). `connect-src https:` remaining broad in an environment where a narrow allowlist is feasible (I1 × L2 — raise if paired with any script-injection path). Verbose error text exposing an internal endpoint URL in a user-facing message (I1 × L2).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Informational** | `claude-md-drift.yml` reporting stale critical paths to a tracker issue rather than gating merges. `nx affected`-scoped tests in `verify.yml` while build and lint are full-sweep.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

## Contributor / reviewer checklist

When changing this repository, explicitly consider:

- [ ] Does the change touch a path in
      [CLAUDE.md → CRITICAL PATHS](CLAUDE.md#critical-paths--human-review-required)? If yes: two
      code-owner approvals, the author can walk every changed line unaided (for generated golden
      vectors: reviewer-repeated re-derivation instead; for the committed WASM binary: the checks
      its CLAUDE.md entry names), and the per-path rule is satisfied. Say so in the PR description.
- [ ] **New value crossing the WASM boundary:** is it asserted before use? Does anything downstream
      sign it, and if so is it cross-checked against an independent computation?
- [ ] **Any change to fee math or UTXO selection:** does the other implementation still produce the
      same fee for a representative fixture? Is the assertion at the broadcast site?
- [ ] **Any change to PSBT construction or signing:** could a VP-supplied value now reach a sighash
      input or an amount without re-derivation? This is blocking.
- [ ] **Any change to the challenger-set derivation:** does exact `local ∪ universal` equality still
      hold, in both directions?
- [ ] **Any change under `vault-secrets/` or `wots/`, to `VAULT_WASM_COMMIT`, or to the committed
      `vault_wasm_bg.wasm`:** treat as a hard fork.
      Golden vectors on both sides, docs, migration plan — or do not merge.
- [ ] **New external data source or a new field from an existing one:** is the response validated at
      runtime? Is there a timeout and a size bound? Does a failure fail closed?
- [ ] **New `localStorage` field:** does anything security-relevant read it, and if so does
      `hasValidSecurityFields` cover it?
- [ ] **New log line, telemetry event, or error message:** could it carry a derived secret, a bearer
      token, an address, an amount, or raw transaction bytes? Check `SENSITIVE_FIELD_NAMES`.
- [ ] **New CSP requirement:** can it be satisfied without touching `script-src`? Adding a
      `connect-src` host is routine; adding a script grant is not.
- [ ] **New script or asset in the built output:** does the SRI gate still pass? Did you weaken it to
      make it pass?
- [ ] **New dependency:** exact pinned version, audited, and does it need an `onlyBuiltDependencies`
      entry? If it does, justify the install-script grant explicitly.
- [ ] **New env var:** is it validated in `config/env.ts`? Is a wrong or missing value's failure mode
      loud or silent? Does it silently disable a control when unset?
- [ ] **New user-facing control that looks like a security boundary** (a cap, a block, a gate): is it
      actually enforced somewhere the user cannot edit? If not, say so in the code and here.

## When to update this file

- Any change that alters trust boundaries, the attacker model, mitigations, or required tests MUST
  update this file in the same PR.
- Any change to WASM value guards, fee-model agreement, PSBT construction, challenger-set derivation,
  the frozen vault-secret primitives, `VAULT_WASM_COMMIT`, the HTLC activation check, VP response
  validation or server-identity pinning, `localStorage` validation, the CSP, the SRI gate, telemetry
  scrubbing, or the install policy MUST be treated as a security-model change.
- Closing any of the gaps named above — artifact body validation, the unauthenticated challenger
  output label hashes and GC WOTS keys, the fail-open screening configuration, either dApp's CSP restrictions,
  production response headers, the missing SCA gate, or the Ledger signer's unsanitized
  trace-error log and hybrid-PSBT parser differential — MUST update the corresponding section and
  the severity anchors.
- This file, [CLAUDE.md](CLAUDE.md), [`.github/CODEOWNERS`](.github/CODEOWNERS),
  [`.github/workflows/critical-path-check.yml`](.github/workflows/critical-path-check.yml), and
  [`.github/workflows/claude-md-drift.yml`](.github/workflows/claude-md-drift.yml) contain the full
  critical-path inventory. The SDK ESLint config mirrors only the SDK subset. **Change each
  applicable inventory together.** They have drifted before.
- Security-relevant PRs SHOULD reference the relevant attack-matrix row(s); if a row is missing, add
  it.
- The **Bug severity classification** section is shared across repositories. Changes to it must be
  propagated to every repository carrying a `SECURITY.md`, with the version bumped.
