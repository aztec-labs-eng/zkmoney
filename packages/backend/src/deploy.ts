/**
 * Contract deployment on top of the declarative framework at `@aztec/aztec/deploy`.
 *
 * This module owns what the framework does not: network defaults and secrets, the step graph
 * (contracts, fee-juice funding, seeding actions), the address-registry ledger the rest of the
 * system reads, and — when the pipeline hands it a path — the deployment manifest's contracts
 * envelope. Idempotency, dependency ordering, funding, and crash resume live in the framework:
 * every address is deterministic in (class id, deployer, salt, initializer args), so an artifact or
 * config change moves the address and the inventory redeploys it on its own. There is no force flag
 * and no contract scoping — a run always walks the whole graph and no-ops whatever is already live.
 *
 * The deploy salt derives from the registry slot (`version`), so a new slot gets a fresh address
 * space while re-runs of an existing slot are no-ops. Two deliberate exceptions: the admin account
 * (salt 0 — one admin identity per environment across slots) and ClaimFPC (fixed CLAIM_FPC_SALT +
 * universal deploy — oxide's skim pool deposits to the pinned address before our config exists).
 *
 * The admin is an initializerless Schnorr account: its address derives from the signing key and it
 * needs no deploy tx. Anything else that must act as this admin (oidc-jwk-cron) derives it the same
 * way — secret from ADMIN_SECRET_KEY, signing key `deriveMasterMessageSigningSecretKey(secret)`,
 * salt 0.
 */

import { readFileSync } from "fs"
import { createRequire } from "module"
import { dirname, resolve as resolvePath } from "path"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import type { ContractBase } from "@aztec/aztec.js/contracts"
import type { Wallet } from "@aztec/aztec.js/wallet"
import { sha256ToField } from "@aztec/foundation/crypto/sha256"
import { publishContractClass, publishInstance } from "@aztec/aztec.js/deployment"
import {
  PublicChecksArtifact,
  getStandardPublicChecks,
} from "@aztec/standard-contracts/public-checks"
import { STANDARD_PUBLIC_CHECKS_ADDRESS } from "@aztec/standard-contracts/public-checks/constants"
import { runDeployment } from "@aztec/aztec/deploy"
import type {
  Ctx,
  DeploymentSpec,
  FeePolicy,
  GeneratedContractClass,
  StepSpec,
  Steps,
} from "@aztec/aztec/deploy"
import {
  DEFAULT_CONTRACTS,
  Network,
  L1_RPC_URL,
  createNode,
  getHardcodedArtifact,
  SponsorFPCContract,
  ObsidionFPCContract,
  PasswordFPCContract,
  ClaimFPCContract,
  OidcKeyRegistryContract,
  PublicKeyRegistry,
  SUPPORTED_OIDC_ISSUERS,
  processAud,
  processIssuer,
  claimFpcPasswordHash,
  getClaimFpcInstance,
  CLAIM_FPC_SALT,
  getAppAttestCertChainVkeyHash,
  getAppAttestRootCaHash,
  getSipaBroadcasterArtifact,
} from "@obsidion/sdk"
import {
  AZTEC_NODE_URL,
  AZTEC_NODE_API_KEY,
  CLAIM_FPC_ADDRESS_PINS,
  L1_CHAIN_ID,
  SANDBOX_CLAIM_FPC_PASSWORD,
  TESTNET_NODE_URL,
  ZKJWT_VKEY_HASH,
} from "@obsidion/core/constants"
import type { ContractName } from "@obsidion/core/types"
import { createPublicClient, http } from "viem"
import type { Hex } from "viem"
import {
  buildClaimFpcConfig,
  hashClaimFpcConfig,
  loadOxideTupleForDeploy,
  resolveClaimFpcSipaPins,
  resolveDomainOwnerPubKey,
} from "./claimFpcConfig.js"
import type { DeployOptions, DeployRunResult } from "./deploy.types.js"
import {
  ALLOW_MAINNET_FACTORY_DEPLOY_ENV,
  resolveAccountFactoryForDeploy,
} from "./l1AccountFactory.js"
import {
  ADMIN_ACCOUNT_ARTIFACT,
  buildManifestSlice,
  manifestArtifacts,
  manifestClassIds,
  resolveManifestHandoff,
  writeManifestEnvelope,
} from "./manifestSlice.js"
import { parseGoogleClientIds } from "./googleClientIds.js"
import { DEFAULT_REGISTRY_PATH, saveDeploymentProgress } from "./registryRecord.js"
import { assertFpcPassword } from "./secrets/assertFpcPassword.js"
import dotenv from "dotenv"
dotenv.config()

// Network defaults. Private-API RPC URLs (Alchemy, Infura) must come from env.
const NETWORK_DEFAULTS = {
  sandbox: {
    nodeUrl: AZTEC_NODE_URL,
    l1RpcUrl: L1_RPC_URL.LOCAL,
    l1ChainId: L1_CHAIN_ID.LOCAL,
  },
  testnet: {
    nodeUrl: TESTNET_NODE_URL,
    l1RpcUrl: process.env.L1_RPC_URL_TESTNET || L1_RPC_URL.SEPOLIA,
    l1ChainId: L1_CHAIN_ID.SEPOLIA,
  },
  mainnet: {
    nodeUrl: process.env.NODE_URL_MAINNET || "",
    l1RpcUrl: process.env.L1_RPC_URL_MAINNET || "",
    l1ChainId: L1_CHAIN_ID.MAINNET,
  },
} as const

// Generous per-tx fee ceiling for the FPCs' immutable max_fee constructor arg: it must clear the
// inflated gas limits of the wallet's fee-estimation pass, so it is a sanity ceiling rather than a
// tight drain bound. Drain protection rests on each FPC's own gate (App Attest, password).
const FPC_MAX_FEE = 1000000000000000000000n // 1e21

// Admin fee-juice posture on testnet+: bridge `fundAmount` from L1 when the balance drops below
// `threshold`. Must cover the full graph's txs on a fresh slot.
const ADMIN_FEE_JUICE_FUND = 1000n * 10n ** 18n
const ADMIN_FEE_JUICE_THRESHOLD = 100n * 10n ** 18n

// FPC float: bridged into each FPC when its public balance drops below the threshold.
const FPC_FEE_JUICE_AMOUNT = process.env.FPC_FEE_JUICE_AMOUNT
  ? BigInt(process.env.FPC_FEE_JUICE_AMOUNT)
  : 1000n * 10n ** 18n
const FPC_MIN_BALANCE = process.env.FPC_MIN_BALANCE
  ? BigInt(process.env.FPC_MIN_BALANCE)
  : 100n * 10n ** 18n

// ClaimFPC float off sandbox: skim refuels are the funding path past bootstrap, so testnet+ gets a
// deliberately small float — it drains within hours of real use, which is what exercises the refuel
// race on staging. The threshold sits under the float so re-runs skip instead of stacking 20 FJ
// each run. Sandbox keeps the fat defaults — its e2e suites spend from the deployed FPC and have no
// skim pool to refuel from.
const CLAIM_FPC_FEE_JUICE_AMOUNT = 20n * 10n ** 18n
const CLAIM_FPC_MIN_BALANCE = 10n * 10n ** 18n

const MAX_KEYS_PER_ISSUER = 10

/** Per-slot address space: the deploy salt is a pure function of the registry slot. */
export function slotSalt(version: string): Fr {
  return sha256ToField([Buffer.from(`obsidion-deploy-slot:${version}`)])
}

/** Adapts a codegen'd contract class (whose `.at` takes the artifact) to the framework's shape. */
function generated<T extends ContractBase>(
  artifact: ContractArtifact,
  at: (address: AztecAddress, artifact: ContractArtifact, wallet: Wallet) => T,
): GeneratedContractClass<T> {
  return { artifact, at: (address, wallet) => at(address, artifact, wallet) }
}

function issuerToHash(issuer: string): bigint {
  return BigInt(processIssuer(issuer))
}

function padJwkIds(jwkIds: bigint[]): bigint[] {
  if (jwkIds.length > MAX_KEYS_PER_ISSUER) {
    throw new Error(`Too many JWKs for issuer: ${jwkIds.length} > ${MAX_KEYS_PER_ISSUER}`)
  }
  return [...jwkIds, ...Array(MAX_KEYS_PER_ISSUER - jwkIds.length).fill(0n)]
}

/**
 * `configure` is one-shot, so a live configured instance whose config differs from the intended
 * one cannot be fixed in place — the salt (or password) must move. Silently keeping the stale
 * config would record a fresh configHash beside an instance that does not carry it.
 */
function assertClaimFpcConfigMatches(
  intended: Record<string, unknown>,
  onchain: Record<string, unknown>,
  fpcAddress: AztecAddress,
): void {
  const normalize = (value: unknown): bigint => {
    if (typeof value === "bigint") return value
    if (typeof value === "number") return BigInt(value)
    const asObject = value as { toBigInt?: () => bigint; toString: () => string }
    if (typeof asObject?.toBigInt === "function") return asObject.toBigInt()
    return BigInt(asObject.toString())
  }
  const drifted = Object.keys(intended).filter(
    (key) => normalize(intended[key]) !== normalize(onchain[key]),
  )
  if (drifted.length > 0) {
    throw new Error(
      `ClaimFPC at ${fpcAddress.toString()} is already configured and its config drifted ` +
        `(${drifted.join(
          ", ",
        )}) — bump CLAIM_FPC_SALT (or the password) to deploy a fresh instance`,
    )
  }
}

interface ResolvedEnv {
  nodeUrl: string
  l1RpcUrl: string
  l1ChainId: number
  adminSecretKey: Fr
  registryPath: string
  l1FunderKey?: Hex
  googleClientIds: string[]
  appleAud: string
}

function resolveEnv(options: DeployOptions): ResolvedEnv {
  const { network } = options
  const networkDefaults = NETWORK_DEFAULTS[network]

  const nodeUrl = options.nodeUrl ?? networkDefaults.nodeUrl
  if (!nodeUrl) {
    throw new Error(
      `Aztec node URL is not configured for network=${network}. Pass --nodeUrl — mainnet has no ` +
        `default node until oxide's mainnet deployment is live.`,
    )
  }

  const l1RpcUrl = options.l1RpcUrl ?? networkDefaults.l1RpcUrl
  if (!l1RpcUrl) {
    const envVar = network === Network.MAINNET ? "L1_RPC_URL_MAINNET" : "L1_RPC_URL_TESTNET"
    throw new Error(
      `L1 RPC URL is not configured for network=${network}. Set ${envVar} in env (or pass ` +
        `--l1RpcUrl). Mainnet has no public fallback — provide your own private endpoint. ` +
        `Alchemy/Infura URLs carry private API keys and must not be hardcoded.`,
    )
  }
  const l1ChainId = options.l1ChainId ?? networkDefaults.l1ChainId

  // ADMIN_SECRET_KEY must come from env; we won't auto-generate (leaks to logs).
  if (!options.adminSecretKey && !process.env.ADMIN_SECRET_KEY) {
    throw new Error(
      "ADMIN_SECRET_KEY is required. Generate one out-of-band (e.g. `openssl rand -hex 32`) " +
        "and provide it via env or the configured secret manager.",
    )
  }
  const adminSecretKey = options.adminSecretKey ?? Fr.fromString(process.env.ADMIN_SECRET_KEY!)

  // Off sandbox every bridge (admin fee juice + FPC floats) signs with this key; on sandbox the
  // framework defaults to anvil's dev key and the fee-asset faucet.
  let l1FunderKey: Hex | undefined
  if (network !== Network.SANDBOX) {
    const raw = process.env.L1_PRIVATE_KEY
    if (!raw) {
      throw new Error("L1_PRIVATE_KEY env is required for testnet/mainnet fee-juice bridging")
    }
    l1FunderKey = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex
  }

  // Network-specific Google client env vars. Three-way so a mainnet deploy doesn't register
  // against the testnet Google client; the generic (unsuffixed) var remains the final fallback.
  const googleClientIdEnv =
    options.googleClientId ??
    (network === Network.SANDBOX
      ? process.env.GOOGLE_CLIENT_ID_SANDBOX
      : network === Network.MAINNET
      ? process.env.GOOGLE_CLIENT_ID_MAINNET
      : process.env.GOOGLE_CLIENT_ID_TESTNET) ??
    process.env.GOOGLE_CLIENT_ID
  const googleClientIds = parseGoogleClientIds(googleClientIdEnv)
  if (googleClientIds.length === 0) {
    throw new Error("GOOGLE_CLIENT_ID is not set")
  }

  return {
    nodeUrl,
    l1RpcUrl,
    l1ChainId,
    adminSecretKey,
    registryPath: options.registryPath ?? DEFAULT_REGISTRY_PATH,
    l1FunderKey,
    googleClientIds,
    appleAud: process.env.APPLE_AUD || "xyz.obsidion.mobile",
  }
}

/** One registry row the output hook writes after every run. */
interface LedgerEntry {
  /** Step alias in the spec — also the registry contract-name key. */
  alias: ContractName
  artifact: ContractArtifact
  configHash?: string
  metadata?: Record<string, unknown>
}

/**
 * Deploy the Obsidion contracts for one network + registry slot. Idempotent and resumable; safe to
 * re-run at any time. One exception to "the whole graph, every run": a mainnet run that had to
 * CREATE-deploy the L1 account factory returns a provision-only result before any L2 work — the
 * factory must propagate off this machine before ClaimFPC binds it.
 */
export async function deployContracts(options: DeployOptions): Promise<DeployRunResult> {
  const manifestHandoff = resolveManifestHandoff(options)

  // patches/@aztec__aztec.patch is load-bearing: without its universal hunk the ClaimFPC step
  // publishes deployer-bound at the wrong address. Fail before any tx when the patch is absent.
  const runnerPath = createRequire(import.meta.url)
    .resolve("@aztec/aztec/deploy")
    .replace(/index\.js$/, "runner.js")
  if (!readFileSync(runnerPath, "utf8").includes("universalDeploy")) {
    throw new Error("@aztec/aztec is unpatched — reinstall so patches/@aztec__aztec.patch applies")
  }

  const { network, version } = options
  const env = resolveEnv(options)
  const isSandbox = network === Network.SANDBOX

  console.log(`\n🚀 Deploying to ${network} (slot ${version}, node ${env.nodeUrl})`)

  // Always the locally compiled artifacts (what USE_HARDCODED_ARTIFACT used to select). Every
  // binding below is by contract name, so the step graph and the slice's class ids cannot come to
  // disagree about which artifact belongs to which contract.
  const catalogContracts = [
    DEFAULT_CONTRACTS.sponsorFPC,
    DEFAULT_CONTRACTS.obsidionFPC,
    DEFAULT_CONTRACTS.passwordFPC,
    DEFAULT_CONTRACTS.claimFpc,
    DEFAULT_CONTRACTS.oidcKeyRegistry,
    DEFAULT_CONTRACTS.paylinkDirect,
    DEFAULT_CONTRACTS.paylinkEmail,
    DEFAULT_CONTRACTS.obsidionAccountAlpha,
  ] as const
  const artifactByContract = Object.fromEntries(
    await Promise.all(
      catalogContracts.map(
        async (contract) => [contract, await getHardcodedArtifact(contract)] as const,
      ),
    ),
  )
  const sponsorFpcArtifact = artifactByContract[DEFAULT_CONTRACTS.sponsorFPC]
  const obsidionFpcArtifact = artifactByContract[DEFAULT_CONTRACTS.obsidionFPC]
  const passwordFpcArtifact = artifactByContract[DEFAULT_CONTRACTS.passwordFPC]
  const claimFpcArtifact = artifactByContract[DEFAULT_CONTRACTS.claimFpc]
  const oidcKeyRegistryArtifact = artifactByContract[DEFAULT_CONTRACTS.oidcKeyRegistry]
  const paylinkDirectArtifact = artifactByContract[DEFAULT_CONTRACTS.paylinkDirect]
  const paylinkEmailArtifact = artifactByContract[DEFAULT_CONTRACTS.paylinkEmail]
  const alphaAccountArtifact = artifactByContract[DEFAULT_CONTRACTS.obsidionAccountAlpha]

  // ─── Pre-spec computation: everything the steps need that is not chain state ───

  const [certChainVkeyHash, certChainRootCaHash] = await Promise.all([
    getAppAttestCertChainVkeyHash(),
    getAppAttestRootCaHash(),
  ])

  // ClaimFPC: policy bound to the live oxide deployment, immutable once configured. The password
  // gates `configure`; sandbox carries no SSM secrets, so a fixed password is fine there.
  const registryDir = dirname(env.registryPath)
  const claimFpcPassword =
    isSandbox && !process.env.CLAIM_FPC_PASSWORD
      ? SANDBOX_CLAIM_FPC_PASSWORD
      : assertFpcPassword(process.env.CLAIM_FPC_PASSWORD, "CLAIM_FPC_PASSWORD")
  const {
    tuple: oxideTuple,
    manifestUrl: oxideManifestUrl,
    stack: oxideStack,
  } = await loadOxideTupleForDeploy(network, resolvePath(registryDir, "sandbox.json"))

  // One L1 read client for the whole pre-spec phase: the factory resolver proves its chain id on
  // mainnet, and ClaimFPC's implementation() read rides the same proven client.
  const l1Client = createPublicClient({ transport: http(env.l1RpcUrl) })

  // The factory ClaimFPC binds and onboarding deploys through. Off mainnet it is the manifest's;
  // on mainnet it is the recorded registry value, or — explicitly armed — a fresh CREATE that ends
  // the run before any L2 work (the address must propagate before anything binds it). Arming is a
  // direct-CLI flow: a wrapper-driven run (the envelope pair set) publishes and rolls on exit 0
  // and must never mint the factory as a side effect.
  if (
    network === Network.MAINNET &&
    options.manifestSlicePath &&
    process.env[ALLOW_MAINNET_FACTORY_DEPLOY_ENV]
  ) {
    throw new Error(
      `${ALLOW_MAINNET_FACTORY_DEPLOY_ENV} is set on a pipeline-driven run — factory provisioning ` +
        "runs through the direct CLI only (pnpm run:deploy:mainnet)",
    )
  }
  const { factory: accountFactory, provisioned } = await resolveAccountFactoryForDeploy({
    network,
    tuple: oxideTuple,
    registryPath: env.registryPath,
    version,
    expectedChainId: env.l1ChainId,
    l1RpcUrl: env.l1RpcUrl,
    l1FunderKey: env.l1FunderKey,
    l1: l1Client,
  })
  if (provisioned) {
    return { provisionedFactory: accountFactory }
  }
  if (network === Network.MAINNET) {
    // Both gates sit before any transaction. Without a mainnet pin the counterfactual check below
    // silently no-ops and oxide's skim pool has no shared ClaimFPC address to refuel; the
    // acknowledgement is the registry↔SSM pre-flight made executable — the operator pastes the
    // factory account-service actually uses, and a divergence stops the run instead of being
    // burned into ClaimFPC's immutable config.
    if (!CLAIM_FPC_ADDRESS_PINS[network]) {
      throw new Error(
        "CLAIM_FPC_ADDRESS_PINS has no mainnet entry — coordinate the ClaimFPC address with " +
          "oxide and land the pin before the mainnet configuring run",
      )
    }
    const expected = process.env.EXPECT_MAINNET_FACTORY
    if (!expected || expected.toLowerCase() !== accountFactory.toLowerCase()) {
      throw new Error(
        `EXPECT_MAINNET_FACTORY${expected ? ` (${expected})` : ""} must equal the resolved ` +
          `factory ${accountFactory} — paste the value account-service actually uses (SSM ` +
          "OXIDE_ACCOUNT_FACTORY)",
      )
    }
  }
  const { registry: oxideRegistry, l2Token } = oxideTuple
  if (!oxideRegistry || !l2Token) {
    // Unreachable: the factory resolver already required both. Narrows the types below.
    throw new Error("oxide manifest lacks registry / l2Token")
  }
  const { config: claimFpcConfig, policyManifest: claimFpcPolicyManifest } =
    await buildClaimFpcConfig({
      sipa: resolveClaimFpcSipaPins(oxideTuple),
      l1: l1Client,
      registry: oxideRegistry as Hex,
      factory: accountFactory,
      chainId: env.l1ChainId,
      domainOwnerPubKey: await resolveDomainOwnerPubKey({
        network,
        accountServiceUrl: process.env.ACCOUNT_SERVICE_URL,
        envFile: resolvePath(registryDir, "../account-service/.env.sandbox"),
      }),
      token: AztecAddress.fromStringUnsafe(l2Token),
      artifacts: {
        token: await getHardcodedArtifact(DEFAULT_CONTRACTS.assertedToken),
        paylinkDirect: paylinkDirectArtifact,
        paylinkEmail: paylinkEmailArtifact,
        account: alphaAccountArtifact,
        sipaBroadcaster: await getSipaBroadcasterArtifact(),
      },
    })
  const claimFpcConfigHash = hashClaimFpcConfig(claimFpcConfig)
  const claimFpcPwHash = await claimFpcPasswordHash(claimFpcPassword)

  // The pin is the address oxide's skim pool deposits to; deploying anywhere else would fund
  // nothing. A divergence means the artifact, salt, or password moved — update
  // CLAIM_FPC_ADDRESS_PINS (the sdk's claimFpcAddressPin test recomputes it) and re-share the
  // address with oxide before deploying.
  const claimFpcCounterfactual = await getClaimFpcInstance(claimFpcArtifact, claimFpcPwHash)
  const claimFpcPin = CLAIM_FPC_ADDRESS_PINS[network]
  if (claimFpcPin && claimFpcCounterfactual.address.toString() !== claimFpcPin.address) {
    throw new Error(
      `ClaimFPC counterfactual ${claimFpcCounterfactual.address.toString()} diverges from the ` +
        `pinned ${network} address ${claimFpcPin.address}`,
    )
  }

  // PublicChecks: the canonical instance, required by paylink claim and other public-kernel paths.
  const publicChecks = await getStandardPublicChecks()
  if (!publicChecks.instance.address.equals(STANDARD_PUBLIC_CHECKS_ADDRESS)) {
    throw new Error(
      `PublicChecks instance address drift: expected ${STANDARD_PUBLIC_CHECKS_ADDRESS.toString()}, ` +
        `got ${publicChecks.instance.address.toString()}`,
    )
  }

  // OIDC seeding data: current JWKs per issuer, fetched from the issuers themselves.
  const publicKeyRegistry = new PublicKeyRegistry()
  const issuerJwks = Object.fromEntries(
    await Promise.all(
      SUPPORTED_OIDC_ISSUERS.map(async (issuer) => {
        const keys = await publicKeyRegistry.getPublicKeysByIssuer(issuer)
        return [issuer, keys.filter((k) => k.jwk_id != null).map((k) => BigInt(k.jwk_id!))] as const
      }),
    ),
  )
  const auds = [...env.googleClientIds, env.appleAud]

  // ─── The step graph ───

  const l1 = isSandbox
    ? {}
    : { l1FunderKey: env.l1FunderKey, l1RpcUrl: env.l1RpcUrl, l1ChainId: env.l1ChainId }

  const oidcRegistryAt = (ctx: Ctx) =>
    OidcKeyRegistryContract.at(ctx.contract("oidcKeyRegistry"), oidcKeyRegistryArtifact, ctx.wallet)

  const steps: Steps = {
    "sponsorFPC": {
      kind: "contract",
      mode: "publish",
      contract: generated(sponsorFpcArtifact, SponsorFPCContract.at),
      deployer: (r) => r.account("admin"),
    },
    "obsidionFPC": {
      kind: "contract",
      mode: "publish",
      contract: generated(obsidionFpcArtifact, ObsidionFPCContract.at),
      deployer: (r) => r.account("admin"),
      initializerArgs: (r) => [
        r.account("admin"),
        FPC_MAX_FEE,
        certChainRootCaHash,
        certChainVkeyHash,
      ],
    },
    "oidcKeyRegistry": {
      kind: "contract",
      mode: "publish",
      contract: generated(oidcKeyRegistryArtifact, OidcKeyRegistryContract.at),
      deployer: (r) => r.account("admin"),
      initializerArgs: (r) => [r.account("admin"), r.account("admin")],
    },
    // Universal deploy at a fixed salt: the address must be deterministic across slots and
    // environments (see the counterfactual pin check above). `universal` is honored by
    // patches/@aztec__aztec.patch — the admin still sends and pays, but the address preimage
    // omits the deployer — and rides a type assertion until the framework grows the flag.
    "claimFpc": {
      kind: "contract",
      mode: "publish",
      contract: generated(claimFpcArtifact, ClaimFPCContract.at),
      deployer: (r) => r.account("admin"),
      salt: CLAIM_FPC_SALT,
      initializerArgs: () => [claimFpcPwHash],
      universal: true,
    } as StepSpec,
    "claimFpc:configure": {
      kind: "action",
      from: (r) => r.account("admin"),
      call: (ctx) =>
        ClaimFPCContract.at(
          ctx.contract("claimFpc"),
          claimFpcArtifact,
          ctx.wallet,
        ).methods.configure(claimFpcPassword, claimFpcConfig as never),
      done: async (ctx) => {
        const fpc = ClaimFPCContract.at(ctx.contract("claimFpc"), claimFpcArtifact, ctx.wallet)
        const from = ctx.account("admin")
        const configured = (await fpc.methods.is_configured().simulate({ from })).result as boolean
        if (!configured) {
          return false
        }
        assertClaimFpcConfigMatches(
          claimFpcConfig as unknown as Record<string, unknown>,
          (await fpc.methods.get_config().simulate({ from })).result as Record<string, unknown>,
          ctx.contract("claimFpc"),
        )
        return true
      },
      dependsOn: ["claimFpc"],
    },
    "publicChecks:class": {
      kind: "action",
      from: (r) => r.account("admin"),
      call: (ctx) => publishContractClass(ctx.wallet, PublicChecksArtifact),
      done: async (ctx) =>
        (await ctx.wallet.getContractClassMetadata(publicChecks.contractClass.id))
          .isContractClassPubliclyRegistered,
    },
    "publicChecks:instance": {
      kind: "action",
      from: (r) => r.account("admin"),
      call: (ctx) => publishInstance(ctx.wallet, publicChecks.instance),
      done: async (ctx) =>
        (await ctx.wallet.getContractMetadata(publicChecks.instance.address)).isContractPublished,
      dependsOn: ["publicChecks:class"],
    },
    "fund:obsidionFPC": {
      kind: "fund",
      recipient: (r) => r.contract("obsidionFPC"),
      threshold: FPC_MIN_BALANCE,
      amount: FPC_FEE_JUICE_AMOUNT,
      from: (r) => r.account("admin"),
      ...l1,
    },
    "fund:claimFpc": {
      kind: "fund",
      recipient: (r) => r.contract("claimFpc"),
      threshold: isSandbox ? FPC_MIN_BALANCE : CLAIM_FPC_MIN_BALANCE,
      amount: isSandbox ? FPC_FEE_JUICE_AMOUNT : CLAIM_FPC_FEE_JUICE_AMOUNT,
      from: (r) => r.account("admin"),
      ...l1,
    },
    // Seeding is add-only: re-runs skip auds/JWKs that are already allowed, and rotation past the
    // deploy belongs to oidc-jwk-cron.
    ...Object.fromEntries(
      auds.map((aud): [string, StepSpec] => [
        `oidc:aud:${aud}`,
        {
          kind: "action",
          from: (r) => r.account("admin"),
          call: (ctx) => oidcRegistryAt(ctx).methods.add_aud(BigInt(processAud(aud))),
          done: async (ctx) =>
            (
              await oidcRegistryAt(ctx)
                .methods.is_aud_allowed(BigInt(processAud(aud)))
                .simulate({ from: ctx.account("admin") })
            ).result as boolean,
          dependsOn: ["oidcKeyRegistry"],
        },
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(issuerJwks)
        .filter(([, jwkIds]) => jwkIds.length > 0)
        .map(([issuer, jwkIds]): [string, StepSpec] => [
          `oidc:jwks:${issuer}`,
          {
            kind: "action",
            from: (r) => r.account("admin"),
            call: (ctx) =>
              oidcRegistryAt(ctx).methods.set_issuer_jwks(
                issuerToHash(issuer),
                padJwkIds(jwkIds),
                jwkIds.length,
              ),
            done: async (ctx) => {
              const registry = oidcRegistryAt(ctx)
              const from = ctx.account("admin")
              for (const jwkId of jwkIds) {
                const { result } = await registry.methods
                  .is_valid_jwk(issuerToHash(issuer), jwkId)
                  .simulate({ from })
                if (!result) {
                  return false
                }
              }
              return true
            },
            dependsOn: ["oidcKeyRegistry"],
          },
        ]),
    ),
    // Mainnet deliberately runs the drainable sponsorFPC dry — its deploys and app flows pay from
    // real fee juice, so no float is bridged into it there.
    ...(network !== Network.MAINNET
      ? {
          "fund:sponsorFPC": {
            kind: "fund",
            recipient: (r) => r.contract("sponsorFPC"),
            threshold: FPC_MIN_BALANCE,
            amount: FPC_FEE_JUICE_AMOUNT,
            from: (r) => r.account("admin"),
            ...l1,
          } satisfies StepSpec,
        }
      : {}),
    // The relayer + JWK cron consumers are sandbox-exempt, and sandbox deploys carry no
    // FPC_PASSWORD.
    ...(!isSandbox
      ? {
          "passwordFPC": {
            kind: "contract",
            mode: "publish",
            contract: generated(passwordFpcArtifact, PasswordFPCContract.at),
            deployer: (r) => r.account("admin"),
            initializerArgs: () => [assertFpcPassword(), FPC_MAX_FEE],
          } satisfies StepSpec,
          "fund:passwordFPC": {
            kind: "fund",
            recipient: (r) => r.contract("passwordFPC"),
            threshold: FPC_MIN_BALANCE,
            amount: FPC_FEE_JUICE_AMOUNT,
            from: (r) => r.account("admin"),
            ...l1,
          } satisfies StepSpec,
        }
      : {}),
  }

  // ─── Ledger: what the output hook records in deployed-contracts.json after every run ───

  const ledger: LedgerEntry[] = [
    { alias: DEFAULT_CONTRACTS.sponsorFPC, artifact: sponsorFpcArtifact },
    { alias: DEFAULT_CONTRACTS.obsidionFPC, artifact: obsidionFpcArtifact },
    { alias: DEFAULT_CONTRACTS.oidcKeyRegistry, artifact: oidcKeyRegistryArtifact },
    {
      alias: DEFAULT_CONTRACTS.claimFpc,
      artifact: claimFpcArtifact,
      configHash: claimFpcConfigHash,
      metadata: { policyManifest: claimFpcPolicyManifest },
    },
    ...(!isSandbox
      ? [{ alias: DEFAULT_CONTRACTS.passwordFPC, artifact: passwordFpcArtifact }]
      : []),
  ]

  const fees: FeePolicy = isSandbox
    ? { kind: "sponsored" }
    : {
        kind: "fee-juice",
        threshold: ADMIN_FEE_JUICE_THRESHOLD,
        fundAmount: ADMIN_FEE_JUICE_FUND,
        l1FunderKey: env.l1FunderKey,
        l1RpcUrl: env.l1RpcUrl,
        l1ChainId: env.l1ChainId,
      }

  const spec: DeploymentSpec<Steps> = {
    // Sandbox passes the URL so the framework can reach the debug API for time-warping while
    // bridges settle; testnet+ passes a connected client so the node API key applies.
    node: isSandbox ? env.nodeUrl : createNode(env.nodeUrl, AZTEC_NODE_API_KEY),
    local: isSandbox,
    label: `${network}/${version}`,
    salt: slotSalt(version),
    // Per network: the state file only keys on its directory, and one slot exists per network.
    stateDir: resolvePath(registryDir, ".deploy-state", network),
    accounts: { admin: { secret: env.adminSecretKey, salt: Fr.ZERO } },
    steps,
    fees,
    output: async (ctx) => {
      // The framework must land ClaimFPC exactly on the pinned counterfactual (oxide's skim pool
      // deposits there) — never record a divergent derivation.
      if (!ctx.contract("claimFpc").equals(claimFpcCounterfactual.address)) {
        throw new Error(
          `ClaimFPC resolved to ${ctx.contract("claimFpc").toString()} instead of the ` +
            `counterfactual ${claimFpcCounterfactual.address.toString()}`,
        )
      }
      const writeOptions: DeployOptions = { network, version, registryPath: env.registryPath }
      const adminArtifactHash = (await computeArtifactHash(ADMIN_ACCOUNT_ARTIFACT)).toString()
      saveDeploymentProgress(
        "adminAccount",
        ctx.account("admin").toString(),
        adminArtifactHash,
        writeOptions,
      )
      for (const entry of ledger) {
        // Deterministic addresses make the stamp sound on every run: a live instance at the
        // derived address can only carry this artifact (the address commits to the class id).
        const artifactHash = (await computeArtifactHash(entry.artifact)).toString()
        saveDeploymentProgress(
          entry.alias,
          ctx.contract(entry.alias).toString(),
          artifactHash,
          writeOptions,
          entry.configHash,
          entry.metadata,
        )
      }

      if (!manifestHandoff) return

      // The profile records only what this run deployed, and pins the oxide entry it read.
      const addresses: Record<string, string> = { adminAccount: ctx.account("admin").toString() }
      for (const entry of ledger) {
        addresses[entry.alias] = ctx.contract(entry.alias).toString()
      }
      const classIds = await manifestClassIds(manifestArtifacts(artifactByContract))
      writeManifestEnvelope(manifestHandoff.slicePath, {
        network,
        slot: version,
        gitSha: manifestHandoff.gitSha,
        oxide: {
          manifestUrl: oxideManifestUrl,
          stack: oxideStack,
          timestamp: oxideTuple.timestamp,
        },
        ...buildManifestSlice({
          accountFactory,
          classIds,
          addresses,
          claimFpcMeta: {
            configHash: claimFpcConfigHash,
            policyManifest: claimFpcPolicyManifest,
          },
          zkJwtVkeyHash: ZKJWT_VKEY_HASH,
        }),
      })
      console.log(`📄 wrote the manifest contracts envelope to ${manifestHandoff.slicePath}`)
    },
  }

  await runDeployment(spec)
  return {}
}
