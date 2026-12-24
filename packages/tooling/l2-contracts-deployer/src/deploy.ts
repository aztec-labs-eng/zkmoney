/**
 * Contract deployment on top of the declarative framework at `@aztec-labs/aztec/deploy`.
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
 * (salt 0 — one admin identity per environment across slots) and ClaimFPC (its config and the
 * manifest's salt decide its address — the L1 funders pay that address before this run).
 *
 * The admin is an initializerless Schnorr account: its address derives from the signing key and it
 * needs no deploy tx. Anything else that must act as this admin derives it the same way
 * — secret from ADMIN_SECRET_KEY, signing key `deriveMasterMessageSigningSecretKey(secret)`,
 * salt 0.
 */

import { loadDeploymentJwks } from "./deployOidc.js"
import { publishContractClass, publishInstance } from "@aztec-labs/aztec.js/deployment"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { ContractBase } from "@aztec-labs/aztec.js/contracts"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"
import { sha256ToField } from "@aztec-labs/foundation/crypto/sha256"
import { planDeployment, runDeployment } from "@aztec-labs/aztec/deploy"
import type {
  Ctx,
  DeploymentSpec,
  GeneratedContractClass,
  StepSpec,
  Steps,
} from "@aztec-labs/aztec/deploy"
import {
  DEFAULT_CONTRACTS,
  Network,
  L1_RPC_URL,
  createNode,
  getHardcodedArtifact,
  SponsorFPCContract,
  OidcKeyRegistryContract,
  PublicKeyRegistry,
  SUPPORTED_OIDC_ISSUERS,
  processAud,
  processIssuer,
} from "@obsidion/sdk"
import { planClaimFpc } from "@obsidion/sdk/claim-fpc"
import {
  AZTEC_NODE_URL,
  AZTEC_NODE_API_KEY,
  L1_CHAIN_ID,
  CLAIM_FPC_FUNDING,
  SANDBOX_FPC_PASSWORD,
  TESTNET_V6_NODE_URL,
} from "@obsidion/core/constants"
import { requireManifestFactory, validateFactoryOnChain } from "./accountFactory.js"
import { createPublicClient, http } from "viem"
import { publicKeyToAddress } from "viem/accounts"
import { readDomainOwner } from "@obsidion/l1-contracts/name_registry.js"
import type { Hex } from "viem"
import {
  claimFpcDeployment,
  claimFpcMigrationClaimDeadline,
  claimFpcNamePortalRecipient,
  resolveDomainOwnerPubKey,
} from "./claimFpcConfig.js"
import { loadOxideTupleForDeploy } from "./oxideEnv.js"
import type { DeployOptions } from "./deploy.types.js"
import {
  buildManifestSlice,
  carryRetiredClaimFpc,
  readSeedEnvelope,
  manifestArtifacts,
  manifestClassIds,
  manifestOxideProvenance,
  resolveManifestHandoff,
  writeManifestEnvelope,
} from "./manifestSlice.js"
import { parseGoogleClientIds } from "./googleClientIds.js"
import { resolveDeployStateDir } from "./deployStateDir.js"
import { deploymentSlotSeed } from "./deploymentScope.js"
import {
  bootstrapPasswordFpcForDeploy,
  type DeployBootstrapOptions,
} from "./fpc/bootstrapPasswordFpcForDeploy.js"
import { derivePasswordFpcInstance } from "./fpc/bootstrapPasswordFpc.js"
import { assertClaimFpcPin, requireClaimFpcPin } from "./claimFpcPin.js"
import { assertFpcPassword } from "@obsidion/service-runtime/secrets/assertFpcPassword"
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
    nodeUrl: process.env.NODE_URL_TESTNET || TESTNET_V6_NODE_URL,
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
// tight drain bound. Drain protection rests on each FPC's own gate.
const FPC_MAX_FEE = 1000000000000000000000n // 1e21

// PasswordFPC and sponsorFPC fee juice, bridged into each when its balance drops below the
// threshold. ClaimFPC's is `CLAIM_FPC_FUNDING`.
const FPC_FEE_JUICE_AMOUNT = 1000n * 10n ** 18n
const FPC_MIN_BALANCE = 100n * 10n ** 18n

const MAX_KEYS_PER_ISSUER = 10

/** Deterministic contract salt for a slot within the selected deployment. */
export function slotSalt(version: string): Fr {
  return sha256ToField([Buffer.from(deploymentSlotSeed(version))])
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

// The contract steps whose addresses the envelope records.
const CATALOG = [DEFAULT_CONTRACTS.sponsorFPC, DEFAULT_CONTRACTS.oidcKeyRegistry] as const

/** A run's inputs, all read before anything is sent. */
interface ResolvedDeployment {
  spec: Omit<DeploymentSpec<Steps>, "fees" | "output">
  /** Set when the graph pays through a PasswordFPC, which has to be live before fees resolve. */
  passwordFpc?: DeployBootstrapOptions
  claimFpc: AztecAddress
  /** Writes the contracts envelope; absent without a manifest handoff. */
  writeEnvelope?: (addresses: Record<string, string>) => Promise<void>
}

async function resolveDeployment(options: DeployOptions): Promise<ResolvedDeployment> {
  const manifestHandoff = resolveManifestHandoff(options)
  // The previous generation's envelope, parsed and shape-checked before any chain call.
  const seedEnvelope = manifestHandoff ? readSeedEnvelope(manifestHandoff.slicePath) : undefined

  const { network, version } = options
  const env = resolveEnv(options)
  const isSandbox = network === Network.SANDBOX
  // Sandbox opts in rather than defaulting on: its canonical SponsoredFPC is free, so bootstrapping
  // there would add exactly the deploy-time cost this removes. CI sets the flag, so the path has
  // coverage that is not a production deploy.
  const usePasswordFpc = !isSandbox || process.env.PASSWORD_FPC_ON_SANDBOX === "true"

  console.log(`\n🚀 ${network} (slot ${version}, node ${env.nodeUrl})`)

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
    DEFAULT_CONTRACTS.linkLocator,
    DEFAULT_CONTRACTS.noticeboard,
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

  // ─── Pre-spec computation: everything the steps need that is not chain state ───

  // Required on every network, with no default: ClaimFPC's address commits to both.
  const claimFpcRecipient = await claimFpcNamePortalRecipient()
  const claimFpcDeadline = claimFpcMigrationClaimDeadline()
  const { tuple: oxideTuple, manifestUrl: oxideManifestUrl } = await loadOxideTupleForDeploy(
    network,
  )
  if (process.env.TARGET_DEPLOYMENT) {
    const info = await createNode(env.nodeUrl, AZTEC_NODE_API_KEY).getNodeInfo()
    if (
      String(info.rollupVersion) !== oxideTuple.rollupVersion ||
      info.l1ChainId !== env.l1ChainId
    ) {
      throw new Error("Aztec node does not serve the deployment's selected chain and rollup")
    }
  }
  // Oxide owns the account factory on every network and their manifest is the only source.
  // Mainnet's manifest carries a zero placeholder until oxide ships their ERC-4337 stack there,
  // so mainnet deploys refuse here until they do.
  const accountFactory = requireManifestFactory(oxideTuple.accountFactory) as Hex
  const l1Client = createPublicClient({ transport: http(env.l1RpcUrl) })
  const accountImplementation = await validateFactoryOnChain(
    l1Client,
    accountFactory,
    env.l1ChainId,
  )
  const claimFpcBinds = claimFpcDeployment({
    chainId: env.l1ChainId,
    manifest: oxideTuple,
    accountFactory,
    accountImplementation,
    domainOwnerPubKey: await resolveDomainOwnerPubKey({
      accountServiceUrl: process.env.ACCOUNT_SERVICE_URL,
    }),
    namePortalRecipient: claimFpcRecipient,
    migrationClaimDeadline: claimFpcDeadline,
  })
  if (process.env.TARGET_DEPLOYMENT) {
    const owner = await readDomainOwner(l1Client, claimFpcBinds.nameRegistry)
    if (owner.toLowerCase() !== publicKeyToAddress(claimFpcBinds.domainOwnerPubKey).toLowerCase()) {
      throw new Error("Domain-owner key does not match the selected Oxide NameRegistry")
    }
  }

  // Oxide's manifest carries the salt AND the address its FPCFunder deposits to; deploying anywhere
  // else would fund nothing. Rederiving the address from the salt catches an artifact or a config
  // that differs from the one the L1 deployer funded.
  const claimFpcPin = requireClaimFpcPin(network, oxideTuple)
  const { config: claimFpcConfig, instance: claimFpc } = await planClaimFpc(
    claimFpcArtifact,
    claimFpcBinds,
    Fr.fromHexString(claimFpcPin.salt),
  )
  assertClaimFpcPin(network, claimFpcPin, claimFpc.address.toString())
  const retiredClaimFpc = carryRetiredClaimFpc(seedEnvelope, claimFpc.address.toString())

  // OIDC seeding data: current JWKs per issuer, fetched from the issuers themselves. The E2E world
  // skips it on sandbox: no E2E test signs in with a real Google or Apple token, and the fetch made
  // its build depend on reaching appleid.apple.com. Other networks always fetch.
  const skipIssuerJwks = isSandbox && process.env.SKIP_OIDC_JWKS_ON_SANDBOX === "true"
  const issuerJwks: Record<string, bigint[]> = skipIssuerJwks
    ? {}
    : await loadDeploymentJwks(new PublicKeyRegistry(), SUPPORTED_OIDC_ISSUERS)
  const auds = [...env.googleClientIds, env.appleAud]

  // ─── The step graph ───

  const l1 = {
    l1FunderKey: env.l1FunderKey,
    l1RpcUrl: env.l1RpcUrl,
    l1ChainId: env.l1ChainId,
  }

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
    // ClaimFPC is two actions: a contract step cannot give an instance its immutables hash, which
    // is the config's. The address commits to the config, so nothing is left to set up on chain.
    "claimFpc:class": {
      kind: "action",
      from: (r) => r.account("admin"),
      call: (ctx) => publishContractClass(ctx.wallet, claimFpcArtifact),
      done: async (ctx) =>
        (await ctx.node.getContractClass(claimFpc.currentContractClassId)) !== undefined,
    },
    "claimFpc:instance": {
      kind: "action",
      from: (r) => r.account("admin"),
      call: (ctx) => publishInstance(ctx.wallet, claimFpc),
      done: async (ctx) => (await ctx.node.getContract(claimFpc.address)) !== undefined,
      dependsOn: ["claimFpc:class"],
    },
    "fund:claimFpc": {
      kind: "fund",
      recipient: () => claimFpc.address,
      threshold: CLAIM_FPC_FUNDING[network].bridgeBelow,
      amount: CLAIM_FPC_FUNDING[network].initial,
      from: (r) => r.account("admin"),
      dependsOn: ["claimFpc:instance"],
      ...l1,
    },
    // Seeding is add-only: re-runs skip auds/JWKs that are already allowed, and nothing here
    // rotates or removes them.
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
    // framework resolves fees. `deployContracts` bootstraps it first; refilling a live one is an
    // operator action, not something this run does.
  }

  return {
    spec: {
      // Sandbox passes the URL so the framework can reach the debug API for time-warping while
      // bridges settle; testnet+ passes a connected client so the node API key applies.
      node: isSandbox ? env.nodeUrl : createNode(env.nodeUrl, AZTEC_NODE_API_KEY),
      local: isSandbox,
      label: `${network}/${version}`,
      salt: slotSalt(version),
      stateDir: resolveDeployStateDir(network),
      accounts: { admin: { secret: env.adminSecretKey, salt: Fr.ZERO } },
      steps,
    },
    // The admin is a governance key and must never hold fee juice, so the graph pays through a
    // PasswordFPC that funded its own deployment.
    passwordFpc: usePasswordFpc
      ? {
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
        }
      : undefined,
    claimFpc: claimFpc.address,
    // The profile records only what this run deployed, and pins the oxide entry it read.
    writeEnvelope: manifestHandoff
      ? async (addresses) => {
          writeManifestEnvelope(manifestHandoff.slicePath, {
            network,
            slot: version,
            gitSha: manifestHandoff.gitSha,
            oxide: manifestOxideProvenance({ manifestUrl: oxideManifestUrl, tuple: oxideTuple }),
            ...buildManifestSlice({
              classIds: await manifestClassIds(manifestArtifacts(artifactByContract)),
              addresses,
              claimFpcMeta: { config: claimFpcConfig, retired: retiredClaimFpc },
            }),
          })
          console.log(`📄 wrote the manifest contracts envelope to ${manifestHandoff.slicePath}`)
        }
      : undefined,
  }
}

function envelopeAddresses(
  admin: AztecAddress,
  contract: (alias: string) => AztecAddress,
  claimFpc: AztecAddress,
  passwordFpc: AztecAddress | undefined,
): Record<string, string> {
  const addresses: Record<string, string> = { adminAccount: admin.toString() }
  for (const alias of CATALOG) addresses[alias] = contract(alias).toString()
  addresses[DEFAULT_CONTRACTS.claimFpc] = claimFpc.toString()
  if (passwordFpc) addresses[DEFAULT_CONTRACTS.passwordFPC] = passwordFpc.toString()
  return addresses
}

/**
 * Deploy the Obsidion contracts for one network + registry slot. Idempotent and resumable; safe to
 * re-run at any time.
 */
export async function deployContracts(options: DeployOptions): Promise<void> {
  const run = await resolveDeployment(options)
  // Live before `fees` is built, not merely before `runDeployment`: the framework resolves the
  // whole fee session up front.
  const passwordFpc = run.passwordFpc
    ? await bootstrapPasswordFpcForDeploy(run.passwordFpc)
    : undefined
  await runDeployment({
    ...run.spec,
    fees: passwordFpc ? passwordFpc.fees : { kind: "sponsored" },
    output: async (ctx) => {
      await run.writeEnvelope?.(
        envelopeAddresses(
          ctx.account("admin"),
          (alias) => ctx.contract(alias),
          run.claimFpc,
          passwordFpc?.result.instance.address,
        ),
      )
    },
  })
}

/**
 * Resolve the addresses a deploy of the same inputs lands on, funding and sending nothing, and
 * write the contracts envelope from them.
 */
export async function planContracts(options: DeployOptions): Promise<Record<string, string>> {
  const run = await resolveDeployment(options)
  // The plan uses fees only to label each account's funding.
  const plan = await planDeployment({ ...run.spec, fees: { kind: "sponsored" } })
  const admin = plan.accounts.find((account) => account.alias === "admin")?.address
  if (!admin) throw new Error("the plan resolved no admin account")
  const resolved = (alias: string): AztecAddress => {
    const address = plan.steps.find((step) => step.id === alias)?.address
    if (!address) throw new Error(`the plan resolved no address for ${alias}`)
    return address
  }
  const passwordFpc = run.passwordFpc
    ? (await derivePasswordFpcInstance(run.passwordFpc, admin)).address
    : undefined
  const addresses = envelopeAddresses(admin, resolved, run.claimFpc, passwordFpc)
  await run.writeEnvelope?.(addresses)
  return addresses
}
