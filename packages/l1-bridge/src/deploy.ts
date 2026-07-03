/**
 * L1 Contract Deployment utilities
 *
 * Deploys the oxide TEEPortal, StealthDepositFactory, MockPredicate, and a
 * MockERC20 underlying token for sandbox / testnet bridge bringup.
 *
 * TEE attestation (registerTee + signed withdrawals) is wired separately —
 * the zero-address path here lets the portal accept deposits (MockPredicate
 * gates them open) but `withdraw` will revert with `UnregisteredTEE`.
 * Deploys here pass `address(0)` for the Nitro cert manager / validator and
 * a permissive Caps tuple. Use `deployBridgeContractsWithRealNitro` for the
 * full TEE-attested path.
 */
import { type PublicClient, type WalletClient, type Address, getContract, Hex } from "viem"
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { EthAddress } from "@aztec/foundation/eth-address"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import type { Chain } from "viem"
import {
  deployNitroValidator,
  deployFrozenNotesRefundVerifier,
  deployFrozenDepositRefundVerifier,
  deployUnprocessedDepositRefundVerifier,
  deployPool,
  deploySubsidyManager,
  deployTeePortal,
  PoolContract,
  TestCertManagerAbi,
  TestCertManagerBytecode,
  type TEEPortalContract,
} from "@oxide/l1-contracts"
import { deployL1Contract } from "@aztec/ethereum/deploy-l1-contract"
import type { P256PublicKey } from "@oxide/oxide-lib/types.js"
import {
  generateTestAttestation,
  type TestAttestationFixture,
} from "@oxide/end-to-end/dest/src/test_utils/gen_test_attestation.js"
import type { Buffer32 } from "@aztec/foundation/buffer"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

/** MockERC20 decimals — mirrors USDC (6 decimals) */
export const MOCK_TOKEN_DECIMALS = 6

const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000"
// Caps values mirroring oxide's `TEEPortalBase.t.sol`: refill 1e18 per second
// up to a 500_000e18 ceiling (the per-tx cap was dropped from the portal at
// oxide 2212e8f). Easily covers USDC-decimal test deposits without
// triggering Caps math.
const ONE_ETH = 10n ** 18n
const CAPS_RATE = ONE_ETH
const CAPS_GLOBAL_LIMIT = 500_000n * ONE_ETH

/**
 * Load compiled contract artifact from Foundry output. `solFile` lets the
 * caller point at a different `.sol` than the contract name (the Forge
 * out/ layout is keyed by source file, not contract).
 */
function loadArtifact(contractName: string, solFile: string = contractName): {
  abi: any
  bytecode: Hex
} {
  const artifactPath = join(__dirname, "..", "out", `${solFile}.sol`, `${contractName}.json`)
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8"))
  return {
    abi: artifact.abi,
    bytecode: artifact.bytecode.object,
  }
}

/**
 * Deploy a contract using Foundry-compiled bytecode
 */
async function deployContract(
  walletClient: WalletClient,
  publicClient: PublicClient,
  name: string,
  constructorArgs: any[] = [],
  solFile?: string,
): Promise<Address> {
  const { abi, bytecode } = loadArtifact(name, solFile ?? name)
  const account = walletClient.account!
  const chain = walletClient.chain!

  const hash = await walletClient.deployContract({
    account,
    chain,
    abi,
    bytecode,
    args: constructorArgs,
  })

  const receipt = await publicClient.waitForTransactionReceipt({ hash })

  if (!receipt.contractAddress) {
    throw new Error(`Failed to deploy ${name}`)
  }

  return receipt.contractAddress
}

/**
 * Deployment result with all contract addresses
 */
export interface DeploymentResult {
  tokenPortal: Address
  testToken: Address
  registryAddress: Address
  mockPredicate: Address
  stealthDepositFactory?: Address
}

/**
 * Aztec L1 wiring that `TEEPortal`'s constructor needs. Sourced from
 * `node.getNodeInfo().l1ContractAddresses`.
 */
export interface AztecL1Wiring {
  registry: Address
  rollup: Address
  inbox: Address
  outbox: Address
  rollupVersion: bigint
}

/**
 * Deploy ONLY the StealthDepositFactory — the single obsidion-owned L1
 * contract. This is the production deploy surface: the token and TEEPortal
 * are oxide-deployed (their addresses arrive via oxide's env-registry
 * manifest), so obsidion tooling must never deploy them on shared networks.
 */
export async function deployStealthDepositFactory(
  walletClient: WalletClient,
  publicClient: PublicClient,
): Promise<Address> {
  console.log("Deploying StealthDepositFactory...")
  const stealthDepositFactory = await deployContract(
    walletClient,
    publicClient,
    "StealthDepositFactory",
    [],
  )
  console.log(`  StealthDepositFactory deployed at: ${stealthDepositFactory}`)
  return stealthDepositFactory
}

/**
 * LOCAL/TEST HARNESS ONLY: deploy the full L1 bridge stack (MockERC20 +
 * TEEPortal + StealthDepositFactory) on a private chain (anvil/fork). On
 * shared networks the token and portal are oxide-owned — production tooling
 * deploys only the factory via `deployStealthDepositFactory` above. Callers:
 * ens-gateway local-ens setup, l1-bridge TS tests.
 *
 * Note: the portal is deployed but NOT initialized. Call `initializePortal`
 * after deploying the L2 bridge to bind it. The frozen-escape-door verifier
 * slots are set to `address(0)` — forced exits are out of scope for this path.
 */
export async function deployBridgeContracts(
  walletClient: WalletClient,
  publicClient: PublicClient,
  aztec: AztecL1Wiring,
): Promise<DeploymentResult> {
  const account = walletClient.account!
  const owner = account.address
  console.log(`Deploying contracts from ${owner}...`)

  // 1. MockERC20 underlying token (test-only).
  console.log("Deploying MockERC20...")
  const mockERC20Artifact = loadMockERC20Artifact()
  const tokenHash = await walletClient.deployContract({
    account,
    chain: walletClient.chain!,
    abi: mockERC20Artifact.abi,
    bytecode: mockERC20Artifact.bytecode,
    args: [],
  })
  const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenHash })
  const testToken = tokenReceipt.contractAddress!
  console.log(`  MockERC20 deployed at: ${testToken}`)

  // 2. Pool — v5 escrows via a Pool the portal registers on (constructor
  //    `(rollup, owner)`). Replaces the removed predicate concept.
  console.log("Deploying Pool...")
  const pool = await deployContract(walletClient, publicClient, "Pool", [aztec.rollup, owner])
  console.log(`  Pool deployed at: ${pool}`)

  // 3. TEEPortal — vendored from oxide. v5 constructor wiring:
  //   (owner, pool, certManager, nitroValidator, underlying, AztecWiring,
  //    rate, globalLimit, txLimit)
  // We pass address(0) for certManager/nitroValidator and all three refund
  // verifiers because this bringup skips TEE registration and forced exits.
  console.log("Deploying TEEPortal...")
  const aztecStruct = {
    inbox: aztec.inbox,
    outbox: aztec.outbox,
    rollup: aztec.rollup,
    registry: aztec.registry,
    frozenNotesRefundVerifier: ZERO_ADDRESS,
    frozenDepositRefundVerifier: ZERO_ADDRESS,
    unprocessedDepositRefundVerifier: ZERO_ADDRESS,
    rollupVersion: aztec.rollupVersion,
  }
  const tokenPortal = await deployContract(walletClient, publicClient, "TEEPortal", [
    owner,
    pool,
    ZERO_ADDRESS, // _certManager
    ZERO_ADDRESS, // _nitroValidator
    testToken,
    aztecStruct,
    CAPS_RATE,
    CAPS_GLOBAL_LIMIT,
  ])
  console.log(`  TEEPortal deployed at: ${tokenPortal}`)

  // 4. Register the portal on the pool via its ABI.
  const poolContract = getContract({
    address: pool,
    abi: loadArtifact("Pool").abi,
    client: { public: publicClient, wallet: walletClient },
  })
  const registerHash = await poolContract.write.registerPortal([tokenPortal], {
    account,
    chain: walletClient.chain!,
  })
  await publicClient.waitForTransactionReceipt({ hash: registerHash })
  console.log(`  Registered portal on pool ${pool}`)

  // 5. StealthDepositFactory — obsidion-side CREATE2 factory.
  console.log("Deploying StealthDepositFactory...")
  const stealthDepositFactory = await deployContract(
    walletClient,
    publicClient,
    "StealthDepositFactory",
    [],
  )
  console.log(`  StealthDepositFactory deployed at: ${stealthDepositFactory}`)

  return {
    tokenPortal,
    testToken,
    registryAddress: aztec.registry,
    // v5 has no predicate; retained for DeploymentResult compat.
    mockPredicate: ZERO_ADDRESS,
    stealthDepositFactory,
  }
}

/**
 * Bind the deployed TEEPortal to its L2 counterpart. One-shot, owner-only.
 */
export async function initializePortal(
  walletClient: WalletClient,
  publicClient: PublicClient,
  portalAddress: Address,
  l2BridgeAddress: AztecAddress,
): Promise<void> {
  const account = walletClient.account!
  const portalArtifact = loadArtifact("TEEPortal")

  const portal = getContract({
    address: portalAddress,
    abi: portalArtifact.abi,
    client: { public: publicClient, wallet: walletClient },
  })

  console.log("Initializing TEEPortal...")
  console.log(`  L2 Bridge: ${l2BridgeAddress}`)

  const initHash = await portal.write.initialize([l2BridgeAddress.toString()], {
    account,
    chain: walletClient.chain!,
  })
  await publicClient.waitForTransactionReceipt({ hash: initHash })
  console.log(`  Portal initialized`)
}

/**
 * Load MockERC20 artifact from test contract output
 */
function loadMockERC20Artifact(): { abi: any; bytecode: Hex } {
  const artifactPath = join(__dirname, "..", "out", "StealthDeposit.t.sol", "MockERC20.json")
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8"))
  return {
    abi: artifact.abi,
    bytecode: artifact.bytecode.object,
  }
}

/**
 * Mint test tokens to an address
 */
export async function mintTestTokens(
  walletClient: WalletClient,
  publicClient: PublicClient,
  tokenAddress: Address,
  recipient: Address,
  amount: bigint,
): Promise<void> {
  const mockERC20Artifact = loadMockERC20Artifact()
  const token = getContract({
    address: tokenAddress,
    abi: mockERC20Artifact.abi,
    client: { public: publicClient, wallet: walletClient },
  })
  const account = walletClient.account!

  const hash = await token.write.mint([recipient, amount], { account, chain: walletClient.chain! })
  await publicClient.waitForTransactionReceipt({ hash })
}

export { loadArtifact }

// ─────────────────────────────────────────────────────────────────────────────
// Real-Nitro deploy path. LOCAL/TEST HARNESS ONLY — same scope rule as
// `deployBridgeContracts`: token + portal are oxide-owned on shared networks;
// this exists for anvil-based harnesses (relayer setup-local.ts, create2flow
// e2e, sdk's assertedTokenOxideSandbox) that need a full local stack.
//
// Differs from `deployBridgeContracts` above in three ways:
//   1. Uses oxide's `@oxide/l1-contracts` deploy helpers (which read Foundry
//      output from `vendor/oxide/l1-contracts/out/`) instead of obsidion's
//      Forge artifacts. Both produce the same TEEPortal — the oxide helpers
//      just bundle the real Nitro cert manager + validator deploys we'd
//      otherwise have to wire by hand.
//   2. Returns a `TEEPortalContract` wrapper bound to the deployed address,
//      so `registerTeeSigner` can call typed `.write.registerTee(...)` /
//      `.setApprovedTeePcr0(...)` without round-tripping through ABI literals.
//   3. Produces a `TestAttestationFixture` pinned to the caller-supplied TEE
//      keys. The fixture's `attestationCose` is what `registerTee` consumes
//      after `NitroValidator.decodeAttestationTbs` splits it.
//
// This path requires `build-oxide-tee.mjs` to have run successfully (yarn
// install + 2 forge builds + gen_abis). The sentinel-file gating in that
// script means subsequent runs short-circuit cleanly.
// ─────────────────────────────────────────────────────────────────────────────

/** TEE signing keys the operator wants registered. The fixture binds these
 *  via `computeAttestationUserData`. Sourced from `LocalTEESignerClient`. */
export interface TEEDraftKeys {
  pubKeyX: Buffer32
  pubKeyY: Buffer32
  ethAddress: EthAddress
  // v5: the enclave's encryption key is a P-256 point (was a single x25519 Buffer32).
  encryptionPublicKey: P256PublicKey
}

export interface DeploymentResultWithNitro extends DeploymentResult {
  /** Oxide's typed wrapper around the deployed `TEEPortal`. Use instead of
   *  hand-rolled `getContract(TEEPortalAbi)` for typed writes/reads. */
  portal: TEEPortalContract
  /** Address of the deployed `NitroValidator`. `registerTeeSigner` calls
   *  `.read.decodeAttestationTbs` on this to split the COSE_Sign1 doc into
   *  (tbs, signature) before invoking `portal.registerTee`. */
  nitroValidatorAddress: Address
  certManagerAddress: Address
  /** v5 refund verifiers (formerly the two escape-door verifiers). */
  frozenNotesRefundVerifierAddress: Address
  frozenDepositRefundVerifierAddress: Address
  unprocessedDepositRefundVerifierAddress: Address
  /** v5 Pool subsidy manager + Pool the portal is registered on. */
  subsidyManagerAddress: Address
  poolAddress: Address
  /** Pre-built Nitro fixture bound to the caller-supplied TEE keys. Pass
   *  through to `registerTeeSigner` as `fixture`. */
  fixture: TestAttestationFixture
}

/**
 * Deploys `TestCertManager(rootArgs)` — a cert manager pinned to the generated
 * test root so it accepts our self-issued attestation chain. Replicates oxide's
 * `end-to-end-oxide` test util (which isn't part of the built package surface).
 */
async function deployTestCertManager(
  client: ReturnType<typeof createExtendedL1Client>,
  rootArgs: TestAttestationFixture["rootArgs"],
): Promise<EthAddress> {
  const { address } = await deployL1Contract(client, TestCertManagerAbi, TestCertManagerBytecode, [
    {
      certHash: rootArgs.certHash.toString() as Hex,
      notAfter: BigInt(rootArgs.notAfter),
      maxPathLen: BigInt(rootArgs.maxPathLen),
      subjectHash: rootArgs.subjectHash.toString() as Hex,
      pubKey: ("0x" + rootArgs.pubKey.toString("hex")) as Hex,
    },
  ])
  return address
}

/**
 * Deploy the full TEE-attested L1 bridge stack: TestCertManager (pinned to a
 * generated test root), real NitroValidator, MockPredicate (permissive),
 * EscapeDoorVerifier (HonkVerifier for the asserted_token_escape_door
 * circuit — wired so `withdrawFrozenNotes` doesn't revert on construction),
 * and TEEPortal. Also generates a Nitro attestation fixture pinned to the
 * supplied TEE draft keys.
 *
 * Caller responsibilities:
 *  - Deploy the L2 `AssertedTokenContract` afterwards.
 *  - Call `portal.initialize(l2BridgeAddress)` once the L2 address is known.
 *  - Call `registerTeeSigner(...)` to consume the fixture, register the TEE,
 *    and propagate the L1→L2 `register_signer` message into the L2 bridge's
 *    `approved_signers` map.
 *
 * `l1ChainTimestampMillis` exists because the rollup setup warps L1 time
 * forward; wall-clock-based attestation timestamps would fall outside
 * `TEE_ATTESTATION_MAX_AGE` and revert `StaleTEEAttestation`. Sandbox
 * callers should pass `(await l1Client.getBlock()).timestamp * 1000n`.
 */
export async function deployBridgeContractsWithRealNitro(
  walletClient: WalletClient,
  publicClient: PublicClient,
  aztec: AztecL1Wiring,
  teeKeys: TEEDraftKeys,
  options: {
    relayerPrivateKey: Hex
    l1Chain: Chain
    l1RpcUrl: string
    l1ChainTimestampMillis?: number
    /** Bind the portal to an already-deployed underlying ERC20 instead of a fresh MockERC20 (cross-rollup migration tests: the v5 portal must accept the exact tokens exited from v4). */
    existingTestToken?: Address
  },
): Promise<DeploymentResultWithNitro> {
  const account = walletClient.account!
  const owner = EthAddress.fromString(account.address)
  console.log(`Deploying L1 bridge contracts (real Nitro path) from ${owner.toString()}...`)

  // ExtendedViemWalletClient is what oxide's deploy helpers expect; reuse the
  // existing L1Withdrawer pattern. Wraps the wallet client with the public
  // client behaviour the helpers need (`waitForTransactionReceipt`, gas
  // estimation, etc).
  const extendedClient = createExtendedL1Client(
    [options.l1RpcUrl],
    options.relayerPrivateKey,
    options.l1Chain,
  )

  // 1. MockERC20 underlying — re-uses obsidion's existing artifact path.
  let testToken: Address
  if (options.existingTestToken) {
    testToken = options.existingTestToken
    console.log(`  Using existing underlying ERC20 at: ${testToken}`)
  } else {
    console.log("Deploying MockERC20 underlying token...")
    const mockERC20Artifact = loadMockERC20Artifact()
    const tokenHash = await walletClient.deployContract({
      account,
      chain: walletClient.chain!,
      abi: mockERC20Artifact.abi,
      bytecode: mockERC20Artifact.bytecode,
      args: [],
    })
    const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenHash })
    testToken = tokenReceipt.contractAddress!
    console.log(`  MockERC20 deployed at: ${testToken}`)
  }

  // 2. Generate fixture pinned to the TEE keys (no portal/L2 binding yet —
  //    PCR0 already commits to the bridge context via the enclave image, so
  //    user_data only needs the keypair). L1 timestamp matters: see jsdoc.
  console.log("Generating Nitro attestation fixture pinned to TEE keys...")
  const fixture = generateTestAttestation({
    pubKeyX: teeKeys.pubKeyX,
    pubKeyY: teeKeys.pubKeyY,
    // ethAddress is derived from (pubKeyX || pubKeyY) on-chain (and inside
    // the fixture); no longer an explicit input.
    // v5 encryption key is a P-256 point, registered as its two coordinates.
    encPubKeyX: teeKeys.encryptionPublicKey.x,
    encPubKeyY: teeKeys.encryptionPublicKey.y,
    timestampMillis: options.l1ChainTimestampMillis,
  })

  // 3. TestCertManager seeded with the generated root.
  console.log("Deploying TestCertManager...")
  const certManagerEth = await deployTestCertManager(extendedClient, fixture.rootArgs)
  console.log(`  TestCertManager: ${certManagerEth.toString()}`)

  // 4. Real NitroValidator (parses COSE_Sign1, walks cabundle through cert manager).
  console.log("Deploying NitroValidator...")
  const nitroValidatorEth = await deployNitroValidator(extendedClient, certManagerEth)
  console.log(`  NitroValidator: ${nitroValidatorEth.toString()}`)

  // 5. The three v5 refund Honk verifiers (frozen-notes / frozen-deposit /
  //    unprocessed-deposit). Wired into TEEPortal so the refund paths don't
  //    revert on construction; not exercised by this bringup.
  console.log("Deploying refund verifiers...")
  const frozenNotesVerifierEth = await deployFrozenNotesRefundVerifier(extendedClient)
  const frozenDepositVerifierEth = await deployFrozenDepositRefundVerifier(extendedClient)
  const unprocessedDepositVerifierEth = await deployUnprocessedDepositRefundVerifier(extendedClient)

  // 6. Pool. v5 escrows via a Pool the portal registers on; the portal
  //    constructor requires it, so it precedes the portal. The SubsidyManager
  //    (prover-claim tips; unused by this bringup) now takes the portal
  //    address in its constructor, so it moves to after the portal deploy.
  console.log("Deploying Pool...")
  const poolEth = await deployPool(extendedClient, EthAddress.fromString(aztec.rollup), owner)

  // 7. TEEPortal (typed wrapper return).
  console.log("Deploying TEEPortal...")
  const portal = await deployTeePortal(extendedClient, {
    owner,
    pool: poolEth,
    certManager: certManagerEth,
    nitroValidator: nitroValidatorEth,
    underlying: EthAddress.fromString(testToken),
    aztec: {
      inbox: EthAddress.fromString(aztec.inbox),
      outbox: EthAddress.fromString(aztec.outbox),
      rollup: EthAddress.fromString(aztec.rollup),
      registry: EthAddress.fromString(aztec.registry),
      frozenNotesRefundVerifier: frozenNotesVerifierEth,
      frozenDepositRefundVerifier: frozenDepositVerifierEth,
      unprocessedDepositRefundVerifier: unprocessedDepositVerifierEth,
      rollupVersion: aztec.rollupVersion,
    },
    rate: CAPS_RATE,
    globalLimit: CAPS_GLOBAL_LIMIT,
  })
  console.log(`  TEEPortal: ${portal.address.toString()}`)

  console.log("Deploying SubsidyManager...")
  const subsidyManagerEth = await deploySubsidyManager(extendedClient, owner, portal.address)
  console.log(`  SubsidyManager: ${subsidyManagerEth.toString()}`)

  // 8. Register the portal on the pool so escrow/withdraw route through it.
  const pool = new PoolContract(extendedClient, poolEth)
  await pool.registerPortal(portal.address, { waitForReceipt: true })
  console.log(`  Registered portal on pool ${poolEth.toString()}`)

  // 9. StealthDepositFactory — obsidion-side CREATE2 factory.
  console.log("Deploying StealthDepositFactory...")
  const stealthDepositFactory = await deployContract(
    walletClient,
    publicClient,
    "StealthDepositFactory",
    [],
  )
  console.log(`  StealthDepositFactory deployed at: ${stealthDepositFactory}`)

  return {
    tokenPortal: portal.address.toString() as Address,
    testToken,
    registryAddress: aztec.registry,
    // v5 has no predicate; the field is retained for DeploymentResult compat.
    mockPredicate: ZERO_ADDRESS,
    stealthDepositFactory,
    portal,
    nitroValidatorAddress: nitroValidatorEth.toString() as Address,
    certManagerAddress: certManagerEth.toString() as Address,
    frozenNotesRefundVerifierAddress: frozenNotesVerifierEth.toString() as Address,
    frozenDepositRefundVerifierAddress: frozenDepositVerifierEth.toString() as Address,
    unprocessedDepositRefundVerifierAddress: unprocessedDepositVerifierEth.toString() as Address,
    subsidyManagerAddress: subsidyManagerEth.toString() as Address,
    poolAddress: poolEth.toString() as Address,
    fixture,
  }
}
