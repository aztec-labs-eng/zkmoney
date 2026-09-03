/**
 * Contract deployment on top of the declarative framework at `@aztec/aztec/deploy`.
 *
 * This module owns what the framework does not: network defaults and secrets, the step graph
 * (contracts, fee-juice funding, seeding actions), and — when the pipeline hands it a path — the
 * deployment manifest's contracts envelope, the profile publisher's input. Idempotency, dependency ordering, funding, and crash resume live in the framework:
 * every address is deterministic in (class id, deployer, salt, initializer args), so an artifact or
 * config change moves the address and the inventory redeploys it on its own. There is no force flag
 * and no contract scoping — a run always walks the whole graph and no-ops whatever is already live.
 *
 * The deploy salt derives from the registry slot (`version`), so a new slot gets a fresh address
 * space while re-runs of an existing slot are no-ops. Two deliberate exceptions: the admin account
 * (salt 0 — one admin identity per environment across slots) and ClaimFPC (its pinned salt +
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
import { fileURLToPath } from "url"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec/stdlib/abi"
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
  ClaimFPCContract,
  OidcKeyRegistryContract,
  PublicKeyRegistry,
  SUPPORTED_OIDC_ISSUERS,
  processAud,
  processIssuer,
  claimFpcPasswordHash,
  getClaimFpcInstance,
  getSipaBroadcasterArtifact,
} from "@obsidion/sdk"
import {
  AZTEC_NODE_URL,
  AZTEC_NODE_API_KEY,
  L1_CHAIN_ID,
  SANDBOX_CLAIM_FPC_PASSWORD,
  SANDBOX_FPC_PASSWORD,
  TESTNET_NODE_URL,
  ZKJWT_VKEY_HASH,
} from "@obsidion/core/constants"
import type { ContractName } from "@obsidion/core/types"
import { requireManifestFactory, validateFactoryOnChain } from "./accountFactory.js"
import { createPublicClient, http } from "viem"
import type { Hex } from "viem"
import {
  buildClaimFpcConfig,
  hashClaimFpcConfig,
  loadOxideTupleForDeploy,
  resolveClaimFpcPerCallPins,
  resolveDomainOwnerPubKey,
} from "./claimFpcConfig.js"
import type { DeployOptions } from "./deploy.types.js"
import {
  ADMIN_ACCOUNT_ARTIFACT,
  buildManifestSlice,
  carryRetiredClaimFpc,
  manifestArtifacts,
  manifestClassIds,
  manifestOxideProvenance,
  resolveManifestHandoff,
  writeManifestEnvelope,
  type ManifestEnvelope,
} from "./manifestSlice.js"
import { resolveClaimFpcPin } from "./claimFpcPin.js"
import { parseGoogleClientIds } from "./googleClientIds.js"
import { resolveDeployStateDir } from "./deployStateDir.js"
import { bootstrapPasswordFpcForDeploy } from "./fpc/bootstrapPasswordFpcForDeploy.js"
import { assertFpcPassword } from "./secrets/assertFpcPassword.js"
import dotenv from "dotenv"
dotenv.config()

// Network defaults. Private-API RPC URLs (Alchemy, Infura) must come from env.
const BACKEND_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..")
const SANDBOX_OXIDE_MANIFEST_PATH = resolvePath(
  BACKEND_ROOT,
  "config-service/generated/oxide/sandbox.json",
)
const ACCOUNT_SERVICE_SANDBOX_ENV = resolvePath(BACKEND_ROOT, "account-service/.env.sandbox")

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

// FPC float: bridged into each FPC when its public balance drops below the threshold.
const FPC_FEE_JUICE_AMOUNT = process.env.FPC_FEE_JUICE_AMOUNT
  ? BigInt(process.env.FPC_FEE_JUICE_AMOUNT)
  : 1000n * 10n ** 18n
const FPC_MIN_BALANCE = process.env.FPC_MIN_BALANCE
  ? BigInt(process.env.FPC_MIN_BALANCE)
  : 100n * 10n ** 18n

// ClaimFPC float off sandbox: skim refuels are the funding path past bootstrap, so testnet+ gets a
// deliberately small float — it drains within hours of real use, which is what exercises the refuel
// race on staging. The threshold sits under the float so re-runs skip instead of stacking 100 FJ
// each run. Sandbox keeps the fat defaults — its e2e suites spend from the deployed FPC and have no
// skim pool to refuel from.
const CLAIM_FPC_FEE_JUICE_AMOUNT = 100n * 10n ** 18n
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
 * one cannot be fixed in place — the network's pinned salt (or password) must move. Silently keeping the stale
 * config would record a fresh configHash beside an instance that does not carry it.
 */
export function assertClaimFpcConfigMatches(
  intended: Record<string, unknown>,
  onchain: Record<string, unknown>,
  fpcAddress: AztecAddress,
): void {
  const scalar = (value: unknown): bigint => {
    if (typeof value === "bigint") return value
    if (typeof value === "number") return BigInt(value)
    const asObject = value as { toBigInt?: () => bigint; toString: () => string }
    if (typeof asObject?.toBigInt === "function") return asObject.toBigInt()
    return BigInt(asObject.toString())
  }
  // Structural: `rails` is an array of structs, and every field of every rail is part of the
  // deployment's sponsorship offer. Leaves normalize to bigint because the intended config holds
  // `Fr`s while `get_config` decodes the same values as plain numbers.
  const normalize = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(normalize).join(",")}]`
    const isStruct =
      value !== null &&
      typeof value === "object" &&
      typeof (value as { toBigInt?: unknown }).toBigInt !== "function"
    if (isStruct) {
      const record = value as Record<string, unknown>
      return `{${Object.keys(record)
        .sort()
        .map((key) => `${key}:${normalize(record[key])}`)
        .join(",")}}`
    }
    return scalar(value).toString()
  }
  const drifted = Object.keys(intended).filter(
    (key) => normalize(intended[key]) !== normalize(onchain[key]),
  )
  if (drifted.length > 0) {
    // A factory move is the expected drift shape now that oxide owns the factory: their manifest
    // moved while this instance stays bound to the old address. Name both and the full roll.
    const asAddress = (value: unknown) => `0x${scalar(value).toString(16).padStart(40, "0")}`
    const factoryDetail = drifted.includes("factory_address")
      ? ` The manifest's factory is ${asAddress(intended.factory_address)} but this instance is ` +
        `bound to ${asAddress(onchain.factory_address)}; a factory move needs a coordinated ` +
        `roll — a fresh ClaimFPC salt from oxide, an FPCFunderDAI redeploy, and a new instance.`
      : ""
    throw new Error(
      `ClaimFPC at ${fpcAddress.toString()} is already configured and its config drifted ` +
        `(${drifted.join(
          ", ",
        )}) — configure is one-shot, so a new config needs a fresh instance: ask oxide to seed a new ClaimFPC salt.` +
        factoryDetail,
    )
  }
}

interface ResolvedEnv {
  nodeUrl: string
  l1RpcUrl: string
  l1ChainId: number
  adminSecretKey: Fr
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
    l1FunderKey,
    googleClientIds,
    appleAud: process.env.APPLE_AUD || "xyz.obsidion.mobile",
  }
}

/**
 * Deploy the Obsidion contracts for one network + registry slot. Idempotent and resumable; safe to
 * re-run at any time.
 */
export async function deployContracts(options: DeployOptions): Promise<void> {
  const manifestHandoff = resolveManifestHandoff(options)

  // patches/@aztec__aztec.patch is load-bearing: without its universal hunk the ClaimFPC step
  // publishes deployer-bound at the wrong address, and without its fee-policy hunk the run
  // bridges fee juice to the admin. Fail before any tx when either is absent.
  const deployDist = createRequire(import.meta.url)
    .resolve("@aztec/aztec/deploy")
    .replace(/index\.js$/, "")
  if (!readFileSync(`${deployDist}runner.js`, "utf8").includes("universalDeploy")) {
    throw new Error("@aztec/aztec is unpatched — reinstall so patches/@aztec__aztec.patch applies")
  }
  if (!readFileSync(`${deployDist}fees.js`, "utf8").includes("payment-method")) {
    throw new Error(
      "@aztec/aztec lacks the payment-method fee policy — reinstall so patches/@aztec__aztec.patch applies",
    )
  }

  const { network, version } = options
  const env = resolveEnv(options)
  const isSandbox = network === Network.SANDBOX
  // Sandbox opts in rather than defaulting on: its canonical SponsoredFPC is free, so bootstrapping
  // there would add exactly the deploy-time cost this removes. CI sets the flag, so the path has
  // coverage that is not a production deploy.
  const usePasswordFpc = !isSandbox || process.env.PASSWORD_FPC_ON_SANDBOX === "true"

  console.log(`\n🚀 Deploying to ${network} (slot ${version}, node ${env.nodeUrl})`)

  // Always the locally compiled artifacts. Every binding below is by contract name, so the step
  // graph and the slice's class ids cannot come to disagree about which artifact belongs to which
  // contract.
  const catalogContracts = [
    DEFAULT_CONTRACTS.sponsorFPC,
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
  const passwordFpcArtifact = artifactByContract[DEFAULT_CONTRACTS.passwordFPC]
  const claimFpcArtifact = artifactByContract[DEFAULT_CONTRACTS.claimFpc]
  const oidcKeyRegistryArtifact = artifactByContract[DEFAULT_CONTRACTS.oidcKeyRegistry]
  const paylinkDirectArtifact = artifactByContract[DEFAULT_CONTRACTS.paylinkDirect]
  const paylinkEmailArtifact = artifactByContract[DEFAULT_CONTRACTS.paylinkEmail]
  const alphaAccountArtifact = artifactByContract[DEFAULT_CONTRACTS.obsidionAccountAlpha]

  // ─── Pre-spec computation: everything the steps need that is not chain state ───

  // ClaimFPC: eligibility constants bound to the live oxide deployment, immutable once configured.
  // The password gates `configure`; sandbox carries no SSM secrets, so a fixed password is fine there.
  const claimFpcPassword =
    isSandbox && !process.env.CLAIM_FPC_PASSWORD
      ? SANDBOX_CLAIM_FPC_PASSWORD
      : assertFpcPassword(process.env.CLAIM_FPC_PASSWORD, "CLAIM_FPC_PASSWORD")
  const {
    tuple: oxideTuple,
    manifestUrl: oxideManifestUrl,
    stack: oxideStack,
  } = await loadOxideTupleForDeploy(network, SANDBOX_OXIDE_MANIFEST_PATH)
  const { registry: oxideRegistry, namePortal: oxideNamePortal } = oxideTuple
  // Oxide owns the account factory on every network and their manifest is the only source.
  // Mainnet's manifest carries a zero placeholder until oxide ships their ERC-4337 stack there,
  // so mainnet deploys refuse here until they do. ClaimFPC binds the value immutably.
  if (!oxideRegistry) {
    throw new Error(
      "oxide manifest lacks registry — ClaimFPC cannot bind its eligibility constants without it",
    )
  }
  // Without the portal the registration rail has no sender to accept, so it would sponsor nobody.
  if (!oxideNamePortal) {
    throw new Error(
      "oxide manifest lacks namePortal — ClaimFPC's registration rail would admit no one",
    )
  }
  const accountFactory = requireManifestFactory(oxideTuple.accountFactory)
  // What a per-call rail's policy names on this network — the product surface it commits entries
  // for (claimFpcConfig.ts). Every deployment resolves it, since the shape is a deploy-time choice.
  const claimFpcSurface = {
    ...resolveClaimFpcPerCallPins(oxideTuple),
    artifacts: {
      token: await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken),
      paylinkDirect: paylinkDirectArtifact,
      paylinkEmail: paylinkEmailArtifact,
      account: alphaAccountArtifact,
      sipaBroadcaster: await getSipaBroadcasterArtifact(),
    },
  }
  // ClaimFPC bakes the factory in immutably at configure; a bad manifest value cannot be fixed in
  // place, so it is validated on-chain before it can reach the config.
  const l1Client = createPublicClient({ transport: http(env.l1RpcUrl) })
  await validateFactoryOnChain(l1Client, accountFactory as Hex, env.l1ChainId)
  const { config: claimFpcConfig, policyManifest: claimFpcPolicyManifest } =
    await buildClaimFpcConfig({
      claimFpcArtifact,
      surface: claimFpcSurface,
      l1: l1Client,
      registry: oxideRegistry as Hex,
      namePortal: oxideNamePortal as Hex,
      factory: accountFactory as Hex,
      chainId: env.l1ChainId,
      domainOwnerPubKey: await resolveDomainOwnerPubKey({
        accountServiceUrl: process.env.ACCOUNT_SERVICE_URL,
        envFile: ACCOUNT_SERVICE_SANDBOX_ENV,
      }),
    })
  const claimFpcConfigHash = hashClaimFpcConfig(claimFpcConfig)
  const claimFpcPwHash = await claimFpcPasswordHash(claimFpcPassword)

  // Oxide's manifest carries the salt AND the address its FPCFunder deposits to; deploying anywhere
  // else would fund nothing. Rederiving from the salt and comparing catches an artifact or password
  // that drifted from what oxide seeded.
  const claimFpcPin = resolveClaimFpcPin(network, oxideTuple)
  const claimFpcSalt = Fr.fromHexString(claimFpcPin.salt)
  const claimFpcCounterfactual = await getClaimFpcInstance(
    claimFpcArtifact,
    claimFpcPwHash,
    claimFpcSalt,
  )
  if (claimFpcCounterfactual.address.toString() !== claimFpcPin.address) {
    throw new Error(
      `ClaimFPC counterfactual ${claimFpcCounterfactual.address.toString()} diverges from the ` +
        `${network} address ${claimFpcPin.address} (${claimFpcPin.source}, salt ${claimFpcPin.salt})`,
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
      salt: claimFpcSalt,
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
    // PasswordFPC is not in the graph: it pays for this deploy, so it has to exist before the
    // framework resolves fees. It is bootstrapped above; refilling a live one is an operator
    // action, not something this run does.
  }

  // ─── Catalog: the instances this run deploys — the envelope's addresses come from it ───

  // PasswordFPC's address comes from the bootstrap, not from `ctx.contract(alias)`.
  const catalog: { alias: string }[] = [
    { alias: DEFAULT_CONTRACTS.sponsorFPC },
    { alias: DEFAULT_CONTRACTS.oidcKeyRegistry },
    { alias: DEFAULT_CONTRACTS.claimFpc },
  ]

  // The admin is a governance key and must never hold fee juice, so the graph pays through a
  // PasswordFPC that funded its own deployment. It has to be live before `fees` is built, not
  // merely before `runDeployment` — the framework resolves the whole fee session up front.
  const passwordFpc = !usePasswordFpc
    ? undefined
    : await bootstrapPasswordFpcForDeploy({
        nodeUrl: env.nodeUrl,
        nodeApiKey: AZTEC_NODE_API_KEY,
        adminSecretKey: env.adminSecretKey,
        l1FunderKey: env.l1FunderKey,
        l1RpcUrl: env.l1RpcUrl,
        l1ChainId: env.l1ChainId,
        salt: slotSalt(version),
        password: isSandbox ? SANDBOX_FPC_PASSWORD : assertFpcPassword(),
        maxFee: FPC_MAX_FEE,
        threshold: FPC_MIN_BALANCE,
        bridgeAmount: FPC_FEE_JUICE_AMOUNT,
        artifact: passwordFpcArtifact,
        stateDir: resolveDeployStateDir(network),
        local: isSandbox,
      })

  const fees: FeePolicy = passwordFpc ? passwordFpc.fees : { kind: "sponsored" }

  const spec: DeploymentSpec<Steps> = {
    // Sandbox passes the URL so the framework can reach the debug API for time-warping while
    // bridges settle; testnet+ passes a connected client so the node API key applies.
    node: isSandbox ? env.nodeUrl : createNode(env.nodeUrl, AZTEC_NODE_API_KEY),
    local: isSandbox,
    label: `${network}/${version}`,
    salt: slotSalt(version),
    // Per network: the state file only keys on its directory, and one slot exists per network.
    stateDir: resolveDeployStateDir(network),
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
      if (!manifestHandoff) return

      // The profile records only what this run deployed, and pins the oxide entry it read.
      const addresses: Record<string, string> = { adminAccount: ctx.account("admin").toString() }
      for (const entry of catalog) {
        addresses[entry.alias] = ctx.contract(entry.alias).toString()
      }
      if (passwordFpc) {
        addresses[DEFAULT_CONTRACTS.passwordFPC] = passwordFpc.result.instance.address.toString()
      }
      const classIds = await manifestClassIds(manifestArtifacts(artifactByContract))
      // Displace the still-live previous-generation ClaimFPC before overwriting the envelope.
      let previousEnvelope: ManifestEnvelope | undefined
      try {
        previousEnvelope = JSON.parse(readFileSync(manifestHandoff.slicePath, "utf8"))
      } catch {
        previousEnvelope = undefined
      }
      const retired = carryRetiredClaimFpc(
        previousEnvelope,
        ctx.contract(DEFAULT_CONTRACTS.claimFpc).toString(),
      )
      writeManifestEnvelope(manifestHandoff.slicePath, {
        network,
        slot: version,
        gitSha: manifestHandoff.gitSha,
        oxide: manifestOxideProvenance({
          manifestUrl: oxideManifestUrl,
          stack: oxideStack,
          tuple: oxideTuple,
        }),
        ...buildManifestSlice({
          classIds,
          addresses,
          claimFpcMeta: {
            configHash: claimFpcConfigHash,
            policyManifest: claimFpcPolicyManifest,
            retired,
          },
          zkJwtVkeyHash: ZKJWT_VKEY_HASH,
        }),
      })
      console.log(`📄 wrote the manifest contracts envelope to ${manifestHandoff.slicePath}`)
    },
  }

  await runDeployment(spec)
}
