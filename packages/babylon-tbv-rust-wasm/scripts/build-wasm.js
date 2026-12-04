// scripts/build-wasm.js
//
// Builds the WASM module from the vault-wasm facade repository — a single
// binary bundling every supported btc-vault tx-graph version behind
// version-taking constructors that fail closed on unsupported versions. Since
// the testnet reset that is graph v1 only (post-reset Vault Core 1).

import { execFileSync } from 'node:child_process';
import shell from 'shelljs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Configuration - Update these when vault-wasm updates. Any rev bump swaps
// the binary that produces the frozen on-chain-binding secrets — run the
// golden-vector gate (README, "Updating the vault-wasm Version", step 4)
// before shipping, then update the binary's sha256 pinned in
// tests/build-wasm-pin.test.mjs.
const VAULT_WASM_REPO_URL = 'git@github.com:babylonlabs-io/vault-wasm.git';
// vault-wasm release v1.0.0: graph v1 is btc-vault v1.0.0 (ef190ac7),
// post-reset Vault Core 1, the only btc-vault release it bundles. The tag names
// the release; the commit is the pin. A tag can be moved, so the build checks
// that the tag still resolves to this commit and builds the commit.
const VAULT_WASM_TAG = 'v1.0.0';
const VAULT_WASM_COMMIT = '234f4e2d49de178cb20bffce7dbcf0c52d867d2b';
const REQUIRED_RUSTC_VERSION = '1.94';

const REPO_DIR = path.join(__dirname, '..', 'vault-wasm-temp');
const OUTPUT_DIR = path.join(__dirname, '..', 'dist', 'generated');

const buildWasm = async () => {
  try {
    console.log('Building vault-wasm (multi-version tx graph facade)...\n');

    // Ensure rustup toolchain is used
    const HOME = process.env.HOME;
    const RUSTUP_HOME = process.env.RUSTUP_HOME || `${HOME}/.rustup`;

    // The build must run on the toolchain vault-wasm's rust-toolchain.toml
    // names, not on whatever cargo/rustc happens to be first on PATH (a
    // Homebrew `rust` provides both and ignores rust-toolchain.toml). rustup
    // is the only thing that can resolve that file, so it is required here;
    // the toolchain's own bin directory is resolved further down, after
    // checkout, once that file exists on disk.
    if (!shell.which('rustup')) {
      console.error(
        'Error: rustup not found on PATH. Install it from https://rustup.rs',
      );
      process.exit(1);
    }

    // Setup LLVM for wasm32 target (required for secp256k1-sys compilation)
    let LLVM_BIN_PATH = process.env.LLVM_BIN_PATH;
    if (!LLVM_BIN_PATH) {
      const homebrewLlvmPath = '/opt/homebrew/opt/llvm/bin';
      if (shell.test('-d', homebrewLlvmPath)) {
        LLVM_BIN_PATH = homebrewLlvmPath;
        console.log(`Using Homebrew LLVM: ${LLVM_BIN_PATH}`);
      } else {
        const clangPath = shell.which('clang');
        if (clangPath) {
          LLVM_BIN_PATH = path.dirname(clangPath.toString());
          console.warn(
            'Warning: Homebrew LLVM not found. Using system clang:',
            LLVM_BIN_PATH,
          );
        } else {
          console.error(
            'Error: No clang found. Please install LLVM via Homebrew: brew install llvm',
          );
          process.exit(1);
        }
      }
    }

    // Prepend LLVM so the wasm32 C toolchain resolves. The pinned Rust
    // toolchain goes on PATH later, after its directory is resolved.
    shell.env.PATH = `${LLVM_BIN_PATH}:${shell.env.PATH}`;
    shell.env.RUSTUP_HOME = RUSTUP_HOME;

    // Set target-specific compiler variables for wasm32-unknown-unknown
    shell.env.CC_wasm32_unknown_unknown = `${LLVM_BIN_PATH}/clang`;
    shell.env.AR_wasm32_unknown_unknown = `${LLVM_BIN_PATH}/llvm-ar`;

    // Check prerequisites
    console.log('Checking prerequisites...');
    if (!shell.which('wasm-pack')) {
      console.error(
        'Error: wasm-pack not found. Install with: cargo install wasm-pack',
      );
      process.exit(1);
    }

    // Clean up any previous temp directory
    if (shell.test('-d', REPO_DIR)) {
      console.log('Cleaning up previous temp directory...');
      shell.rm('-rf', REPO_DIR);
    }

    // Clone the repository
    // Use execFileSync with argument array to avoid shell command injection
    console.log(`Cloning vault-wasm repository (tag: ${VAULT_WASM_TAG})...`);
    try {
      execFileSync(
        'git',
        ['clone', '--branch', VAULT_WASM_TAG, VAULT_WASM_REPO_URL, REPO_DIR],
        { stdio: 'inherit' },
      );
    } catch {
      console.error('Error: Failed to clone repository');
      process.exit(1);
    }

    // Fail closed on a moved tag rather than build whatever it now names.
    let taggedCommit;
    try {
      taggedCommit = execFileSync(
        'git',
        ['rev-parse', `${VAULT_WASM_TAG}^{commit}`],
        { cwd: REPO_DIR, encoding: 'utf8' },
      ).trim();
    } catch {
      console.error(`Error: Failed to resolve tag ${VAULT_WASM_TAG}`);
      shell.rm('-rf', REPO_DIR);
      process.exit(1);
    }
    if (taggedCommit !== VAULT_WASM_COMMIT) {
      console.error(
        `Error: tag ${VAULT_WASM_TAG} resolves to ${taggedCommit}, expected the pinned commit ${VAULT_WASM_COMMIT}`,
      );
      shell.rm('-rf', REPO_DIR);
      process.exit(1);
    }

    // Checkout specific commit
    console.log(`Checking out commit: ${VAULT_WASM_COMMIT}...`);
    try {
      execFileSync('git', ['checkout', VAULT_WASM_COMMIT], {
        cwd: REPO_DIR,
        stdio: 'inherit',
      });
    } catch {
      console.error('Error: Failed to checkout commit');
      shell.rm('-rf', REPO_DIR);
      process.exit(1);
    }

    // Ensure wasm32 target is installed for the toolchain specified in rust-toolchain.toml
    console.log('Adding wasm32-unknown-unknown target...');
    try {
      execFileSync('rustup', ['target', 'add', 'wasm32-unknown-unknown'], {
        cwd: REPO_DIR,
        stdio: 'inherit',
        env: {
          ...process.env,
          PATH: shell.env.PATH,
          RUSTUP_HOME: shell.env.RUSTUP_HOME,
        },
      });
    } catch {
      console.error('Error: Failed to add wasm32-unknown-unknown target');
      shell.rm('-rf', REPO_DIR);
      process.exit(1);
    }

    // Put the pinned toolchain's own bin directory first on PATH. `rustup
    // which`, run inside the checkout, resolves rust-toolchain.toml to the
    // absolute cargo/rustc for that channel; its directory is what wasm-pack
    // must see. Resolving the real binaries — rather than synthesizing
    // argv[0] proxy symlinks to the rustup binary — is what makes this work
    // on every install shape: Homebrew's rustup ships only the `rustup`
    // binary and does no argv[0] dispatch, so such a symlink named `cargo`
    // runs rustup's own CLI and every cargo invocation fails with an empty
    // error message.
    console.log('Resolving the toolchain from rust-toolchain.toml...');
    let toolchainBinDir = '';
    try {
      toolchainBinDir = path.dirname(
        execFileSync('rustup', ['which', 'cargo'], {
          cwd: REPO_DIR,
          env: { ...process.env, PATH: shell.env.PATH, RUSTUP_HOME },
        })
          .toString()
          .trim(),
      );
    } catch {
      console.error(
        'Error: `rustup which cargo` failed inside the checkout, so the ' +
          'toolchain named by vault-wasm rust-toolchain.toml could not be ' +
          'resolved. Building against a different toolchain is not safe here ' +
          '— the artifact is a frozen, on-chain-binding dependency.',
      );
      shell.rm('-rf', REPO_DIR);
      process.exit(1);
    }
    shell.env.PATH = `${toolchainBinDir}:${shell.env.PATH}`;

    // Fail loudly if that cargo does not actually run. wasm-pack shells out to
    // `cargo metadata` and reports its failure with an empty message, so an
    // unusable cargo surfaces downstream as a blank error.
    const toolchainEnv = {
      ...process.env,
      PATH: shell.env.PATH,
      RUSTUP_HOME,
    };
    let rustcVersion = '';
    try {
      rustcVersion = execFileSync('rustc', ['--version'], { env: toolchainEnv })
        .toString()
        .trim();
      execFileSync('cargo', ['--version'], { env: toolchainEnv });
    } catch {
      console.error(
        `Error: the toolchain at ${toolchainBinDir} does not provide a ` +
          'working rustc/cargo pair.',
      );
      shell.rm('-rf', REPO_DIR);
      process.exit(1);
    }
    console.log(`Using ${rustcVersion} from: ${toolchainBinDir}`);

    if (!rustcVersion.includes(REQUIRED_RUSTC_VERSION)) {
      console.warn(
        `\nWarning: resolved rustc is ${rustcVersion}, expected ` +
          `${REQUIRED_RUSTC_VERSION}. vault-wasm's rust-toolchain.toml is ` +
          `authoritative — update REQUIRED_RUSTC_VERSION if it moved.\n`,
      );
    }

    // Build with wasm-pack at the crate root. vault-wasm has no cargo
    // features to select — the per-version btc-vault deps enable `wasm-api`
    // themselves — so no `--features` tail (the old btc-vault `wasm` feature
    // does not exist here and would fail the build).
    console.log('Building WASM with wasm-pack from the vault-wasm crate root...');
    const wasmOutputDir = path.join(REPO_DIR, 'wasm-build-output');

    try {
      execFileSync(
        'wasm-pack',
        [
          'build',
          '--target',
          'web',
          '--scope',
          'babylonlabs-io',
          '--out-dir',
          wasmOutputDir,
        ],
        {
          cwd: REPO_DIR,
          stdio: 'inherit',
          env: {
            ...process.env,
            PATH: shell.env.PATH,
            RUSTUP_HOME: shell.env.RUSTUP_HOME,
            CC_wasm32_unknown_unknown: shell.env.CC_wasm32_unknown_unknown,
            AR_wasm32_unknown_unknown: shell.env.AR_wasm32_unknown_unknown,
          },
        },
      );
    } catch {
      console.error('Error: wasm-pack build failed');
      shell.rm('-rf', REPO_DIR);
      process.exit(1);
    }

    // Copy generated files to dist/generated. The Node loader
    // (src/wasm-loader-node.ts) uses readFile, then initSync.
    // No separate nodejs-target build is needed.
    console.log('Copying generated files...');
    const name = 'vault_wasm';

    shell.rm('-rf', OUTPUT_DIR);
    shell.mkdir('-p', OUTPUT_DIR);
    shell.cp(`${wasmOutputDir}/${name}.js`, `${OUTPUT_DIR}/${name}.js`);
    shell.cp(`${wasmOutputDir}/${name}.d.ts`, `${OUTPUT_DIR}/${name}.d.ts`);
    shell.cp(`${wasmOutputDir}/${name}_bg.wasm`, `${OUTPUT_DIR}/${name}_bg.wasm`);
    shell.cp(`${wasmOutputDir}/${name}_bg.wasm.d.ts`, `${OUTPUT_DIR}/${name}_bg.wasm.d.ts`);

    // Clean up
    console.log('Cleaning up...');
    shell.rm('-rf', REPO_DIR);

    console.log('\n✅ WASM build completed successfully!');
    console.log(`Generated files: ${OUTPUT_DIR}`);
  } catch (error) {
    console.error('Error during WASM build:', error);
    // Clean up on error
    if (shell.test('-d', REPO_DIR)) {
      shell.rm('-rf', REPO_DIR);
    }
    process.exit(1);
  }
};

buildWasm();
