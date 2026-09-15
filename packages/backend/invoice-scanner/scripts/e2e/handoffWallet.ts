/**
 * The PAYER's wallet, in this process, against the same sandbox the service runs on.
 *
 * It is a SECOND account, and that is the whole point of the handoff: the service computes terms
 * that carry no payer, and the wallet fills in its own address, derives the escrow from the terms
 * and signs. A run where the service's depositor paid would prove nothing about the change.
 *
 * Composition-root code, built the way `src/chain/sandboxDepositor.ts` builds the service's own
 * account: the served profile names the node, the contracts and the oxide manifest; an
 * `ObsidionAccount` signs with a P-256 key on disk where a person holds a passkey; and the
 * ClaimFPC sponsors the payment so the payer needs no fee juice.
 *
 * Sandbox only. The keys here are throwaway and written beside the PXE store.
 */

import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { Fr } from "@aztec/aztec.js/fields"
import { keccak256, toBytes } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { invoiceSwapLeg, type InvoiceSwapLeg, type InvoiceTerms } from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  fetchConfigProfile,
  isL2ContractEntry,
  resolveVersion,
  toContractServiceConfig,
} from "@obsidion/config-client"

/** The profile this sandbox code is written against; another profile's addresses would be paid on. */
function assertSandboxProfile<T extends { profileId: string; network: string }>(profile: T): T {
  if (profile.profileId !== "sandbox" || profile.network !== "sandbox") {
    throw new Error(
      `expected the sandbox profile, got "${profile.profileId}" on ${profile.network}`,
    )
  }
  return profile
}
import { Network, WITHDRAW_PROCESSOR_TIP, tokenDecimalsForNetwork } from "@obsidion/core/constants"

/** The ClaimFPC rail the e2e payer rides: its gate consumes the NameClaim minted here. */
const SPONSOR_RAIL = "registration-broadcast"
import {
  ClaimSponsorContext,
  ContractService,
  DEFAULT_CONTRACTS,
  NodeContractServiceStorage,
  PaylinkService,
  TokenService,
  WebAuthnAlphaAuthProvider,
  createNode,
  hasClaimFpcSubscription,
  loadClaimFpcPolicy,
  loadTeeSigner,
  registerSponsorFpc,
} from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { createPublicClient, erc20Abi, fallback, http, parseAbi, type Hex } from "viem"
import { foundry } from "viem/chains"

import { mintSandboxNameClaim } from "../../src/chain/sponsorClaim.js"
import { serviceWebAuthnKey } from "../../src/chain/webauthnSigner.js"
import {
  readParkedDeposits,
  storeParkedDeposits,
  writeParkedDeposits,
  type ParkedDeposit,
} from "../../src/chain/sandboxDepositor.js"

/** The two portal reads that size a withdrawal: what L1 skims, and whether it still does. */
const PORTAL_CUT_ABI = parseAbi([
  "function FPC_FUNDING_CUT() view returns (uint256)",
  "function $frozen() view returns (bool)",
])

/** The funding rail: L1 mint, portal deposit, blocks driven until the message ripens. */
const FUND_SCRIPT = fileURLToPath(
  new URL("../../../scripts/fundSandboxOxideDeposit.ts", import.meta.url),
)
/** What that script reads the tuple from. Absent in a worktree, which has no generated config. */
const FUND_MANIFEST = fileURLToPath(
  new URL("../../../config-service/generated/oxide/sandbox.json", import.meta.url),
)

export interface PayerWallet {
  /** The payer's L2 address. Must differ from the service's depositor. */
  address: AztecAddress
  token: { address: string; symbol: string; decimals: number }
  paylink: PaylinkService
  balance(): Promise<bigint>
  /** Tops the account up through the bridge's deposit rail when it holds less than `need`. */
  ensureFunded(need: bigint): Promise<{ before: bigint; after: bigint; funded: bigint }>
  /** What the portal deducts before the deposit address, read live. */
  deductions(): Promise<{ tip: bigint; cut: bigint }>
  /** The ClaimFPC context this payment is dispatched under, or null when nothing sponsors. */
  sponsor(): Promise<ClaimSponsorContext | null>
  /** L1, for the run's own balance reads. */
  l1Token: Hex
  l1RpcUrl: string
  /** The deployment's `SwapEscrowFactory`, which the terms must name. */
  swapFactory: Hex
  /** The withdrawal's swap leg for these terms, paying Bridge's `depositAddress` in USDC. */
  swapLeg(terms: InvoiceTerms, depositAddress: Hex): Promise<InvoiceSwapLeg>
  stop(): Promise<void>
}

/**
 * `OxideConstants.TX_AMOUNT_CAP`, the portal's per-deposit ceiling. Mirrored rather than imported:
 * `@oxide/oxide-lib` is not resolvable from this package. Source of truth is
 * `vendor/oxide/yarn-project/oxide-lib/src/oxide_constants.gen.ts`.
 */
const TX_AMOUNT_CAP = 2_583n * 10n ** 18n

export interface PayerWalletOptions {
  profileUrl: string
  /** The payer's account key. Anything but the service depositor's. */
  secretKey: string
  dataDirectory: string
  log?: (line: string) => void
}

export async function createPayerWallet(options: PayerWalletOptions): Promise<PayerWallet> {
  const log = options.log ?? (() => {})

  const profile = assertSandboxProfile(await fetchConfigProfile(options.profileUrl))
  const { version } = resolveVersion(profile)
  const snapshot = toContractServiceConfig(profile)
  const network = Network.SANDBOX

  const l2Address = (name: string): string => {
    const entry = version.contracts[name]
    if (!entry || !isL2ContractEntry(entry) || !entry.address) {
      throw new Error(`the sandbox profile has no deployed ${name}`)
    }
    return entry.address
  }

  const node = createNode(version.nodeUrl)
  const nodeInfo = await node.getNodeInfo()
  const wallet = await ObsidionWalletBackend.create(node, {
    proverEnabled: Boolean(nodeInfo.realProofs),
    dataDirectory: options.dataDirectory,
  })

  // The service's depositor built the singleton for its own PXE; this one is the payer's, and the
  // service holds its own instance by reference rather than reaching for the singleton again.
  ContractService.resetInstance()
  const contractService = ContractService.getInstance(
    new NodeContractServiceStorage(network),
    wallet.node,
    wallet.pxe,
    network,
    { source: "profile", config: snapshot },
  )
  await contractService.registerContractWithName(DEFAULT_CONTRACTS.sponsorFPC)
  // The payer holds its balance in the oxide token, so its PXE needs that artifact before any
  // scope sync reads a note from it. Its address comes from the oxide manifest, not the profile.
  await contractService.registerContractWithName(DEFAULT_CONTRACTS.oxideToken)
  wallet.setOwnSponsorFPCAddress(
    AztecAddress.fromStringUnsafe(l2Address(DEFAULT_CONTRACTS.sponsorFPC)),
  )

  const secret = Fr.fromString(options.secretKey)
  const webauthn = serviceWebAuthnKey(options.dataDirectory)
  const authProvider = new WebAuthnAlphaAuthProvider(
    webauthn.pubkeyX,
    webauthn.pubkeyY,
    webauthn.sign,
  )
  const account = await wallet.createSponsoredAccount(secret, authProvider)
  const address = account.getAddress()
  log(`payer account ${address.toString()}`)

  const oxide = contractService.getOxideClient()
  if (!oxide) throw new Error("the sandbox profile names no oxide manifest")
  await oxide.initialize()
  const tuple = oxide.getCurrentTuple()
  if (!tuple) throw new Error(`no current oxide tuple at ${snapshot.oxide?.manifestUrl}`)

  const l1 = createPublicClient({
    chain: foundry,
    transport: fallback([http(version.l1RpcUrl, { timeout: 10_000 })]),
  })
  const teeSigner = await loadTeeSigner(
    tuple.enclaveUrl,
    tuple.portal as Hex,
    l1 as unknown as Parameters<typeof loadTeeSigner>[2],
  )

  const tokenService = await TokenService.create(wallet, account, undefined, teeSigner)
  const token = {
    address: tokenService.tokenAddress.toString(),
    symbol: (await tokenService.fetchTokenInformation()).symbol,
    decimals: tokenDecimalsForNetwork(network),
  }

  const paylink = new PaylinkService(
    wallet,
    account,
    tokenService,
    contractService,
    AztecAddress.fromStringUnsafe(l2Address(DEFAULT_CONTRACTS.oidcKeyRegistry)),
    teeSigner,
  )

  const sponsorship = await (async () => {
    const { rail, fpcAddress } = await loadClaimFpcPolicy(contractService, SPONSOR_RAIL)
    if (!fpcAddress) return null
    const fpcArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.claimFpc,
      fpcAddress,
    )
    const sponsor = {
      fpcAddress,
      fpcArtifact,
      railId: rail.railId,
      gate: rail.gate,
      policy: rail.policy,
    }
    await registerSponsorFpc(wallet, sponsor)
    return sponsor
  })().catch((err) => {
    log(`no ClaimFPC to sponsor through: ${String(err)}`)
    return null
  })

  const portal = tuple.portal as Hex
  const swapFactory = tuple.swapEscrowFactory as Hex | undefined
  if (!swapFactory) throw new Error("the oxide tuple names no swapEscrowFactory")
  const broadcaster = tuple.l2SipaBroadcaster
  if (!broadcaster) throw new Error("the oxide tuple names no l2SipaBroadcaster")
  // The swap escrow's recovery signer: one key per payer, so a swap the route cannot deliver
  // refunds its DAI to the run's own account.
  const swapRecovery = privateKeyToAccount(
    keccak256(toBytes(`invoice-swap-recovery:${options.secretKey}`)),
  )
  const deductions = async () => {
    const [cut, frozen] = await Promise.all([
      l1.readContract({ address: portal, abi: PORTAL_CUT_ABI, functionName: "FPC_FUNDING_CUT" }),
      l1.readContract({ address: portal, abi: PORTAL_CUT_ABI, functionName: "$frozen" }),
    ])
    return { tip: WITHDRAW_PROCESSOR_TIP, cut: frozen ? 0n : cut }
  }

  return {
    address,
    token,
    paylink,
    balance: () => tokenService.getBalance(account),
    swapFactory,
    async swapLeg(terms, depositAddress) {
      return invoiceSwapLeg({
        wallet,
        terms,
        depositAddress,
        recovery: swapRecovery.address,
        nonce: Fr.random(),
        deductions: await deductions(),
        addresses: { swapEscrowFactory: swapFactory, dai: tuple.token as Hex, broadcaster },
      })
    },

    async deductions() {
      const [cut, frozen] = await Promise.all([
        l1.readContract({ address: portal, abi: PORTAL_CUT_ABI, functionName: "FPC_FUNDING_CUT" }),
        l1.readContract({ address: portal, abi: PORTAL_CUT_ABI, functionName: "$frozen" }),
      ])
      return { tip: WITHDRAW_PROCESSOR_TIP, cut: frozen ? 0n : cut }
    },

    async sponsor() {
      if (!sponsorship) return null
      const { fpcAddress, fpcArtifact } = sponsorship
      // The broadcast rail buys one batch per NameClaim and never refills; a payer already
      // subscribed has spent it.
      const subscribed = await hasClaimFpcSubscription(
        wallet,
        fpcAddress,
        fpcArtifact,
        address,
        sponsorship.railId,
      )
      if (subscribed) return null
      const claim = await mintSandboxNameClaim({
        l1RpcUrl: version.l1RpcUrl,
        chainId: nodeInfo.l1ChainId,
        registry: tuple.registry as Hex,
        factory: tuple.accountFactory as Hex,
        l2Address: address.toString(),
        handle: `invoice-payer-${address.toString().slice(2, 10)}`,
      })
      log(`claiming a ClaimFPC subscription against ${claim.oxideAccount}`)
      return {
        ...sponsorship,
        subscribe: { gate: { kind: "nameClaim" as const, ...claim } },
      }
    },

    async ensureFunded(need: bigint) {
      // A parked deposit from an earlier run is stored first: it is free and local, and the next
      // spend claims it.
      await storeParkedDeposits(options.dataDirectory, tokenService, address)
      const before = await tokenService.getBalance(account)
      if (before >= need) return { before, after: before, funded: 0n }

      // Headroom over the shortfall: the escrow pulls once, and a second L1 leg costs minutes.
      // The portal refuses a single deposit over TX_AMOUNT_CAP with `Caps__TxLimitSurpassed`, and
      // an empty balance reaches it: twice a 2,000 shortfall is over the 2,583 cap. Take the cap
      // instead, which still clears the target in one leg.
      const wanted = (need - before) * 2n
      const funded = wanted > TX_AMOUNT_CAP ? TX_AMOUNT_CAP : wanted
      log(`payer holds ${before}, needs ${need} — bridging ${funded} more`)
      const params = await fundOverL1(address.toString(), funded, log)
      const parked = readParkedDeposits(options.dataDirectory)
      parked.push(params)
      writeParkedDeposits(options.dataDirectory, parked)
      await storeParkedDeposits(options.dataDirectory, tokenService, address)
      const after = await tokenService.getBalance(account)
      return { before, after, funded }
    },

    l1Token: tuple.token as Hex,
    l1RpcUrl: version.l1RpcUrl,
    stop: () => wallet.pxe.stop(),
  }
}

/**
 * One L1 deposit into the payer's account through the backend's own funding rail, whose STORE
 * PARAMS the caller then stores into this PXE.
 *
 * The script reads the generated oxide manifest beside the config service. A worktree has none, so
 * the repo's own checkout answers instead — the chain is the same one either way.
 */
async function fundOverL1(
  recipient: string,
  amountWei: bigint,
  log: (line: string) => void,
): Promise<ParkedDeposit> {
  const script = existsSync(FUND_MANIFEST)
    ? FUND_SCRIPT
    : FUND_SCRIPT.replace(/\/\.claude\/worktrees\/[^/]+\//, "/")
  if (script !== FUND_SCRIPT) log(`no generated oxide manifest here; funding through ${script}`)
  if (!existsSync(script)) throw new Error(`no funding script at ${script}`)

  const out = await run("npx", ["tsx", script, recipient, amountWei.toString()], log)
  const line = out.split("\n").find((l) => l.startsWith("DEPOSIT_PARAMS: "))
  if (!line) throw new Error("the funding rail printed no DEPOSIT_PARAMS line")
  return JSON.parse(line.slice("DEPOSIT_PARAMS: ".length)) as ParkedDeposit
}

function run(command: string, args: string[], log: (line: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: process.env, stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString()
      for (const line of chunk.toString().split("\n")) if (line.trim()) log(`  ${line}`)
    })
    child.stderr.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().split("\n")) if (line.trim()) log(`  ${line}`)
    })
    child.on("error", reject)
    child.on("exit", (code) =>
      code === 0 ? resolve(out) : reject(new Error(`${command} ${args[1]} exited ${code}`)),
    )
  })
}
