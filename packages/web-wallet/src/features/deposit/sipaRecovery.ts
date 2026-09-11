/**
 * The `recoverERC20` exit in the browser: pulls a SIPA deposit the sweep path can never move back
 * out to an L1 address the user controls. front-core's `runSipaRecovery` owns the key derivation,
 * the signature and the store write; this file supplies the browser collaborators — an L1
 * submission channel and the pre-submit balance read that stops a recovery from settling a record
 * it never moved.
 *
 * Two channels, because the desktop launcher's Chrome profile carries no wallet extension:
 * an injected wallet both pays the gas and receives the funds, while the launcher hands the
 * prepared transaction to a helper page in the user's default browser and the funds go to an
 * address the user types (any EOA can submit — only `target` is paid).
 */
import { erc20Abi, isAddress, type Address, type Hex, type PublicClient } from "viem"
import {
  createRegistrationSipaDeriver,
  depositAmounts,
  depositSipaImplementation,
  deriveStealthKey,
  registrationSipaImplementation,
  runSipaRecovery,
  sipaDeployArgCandidates,
  SIPADepositStore,
  type SIPADepositRecord,
  type SipaRecoverCandidate,
  type SipaRecoveryDeps,
} from "@obsidion/front-core"
import { predictSIPA } from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getConfig, l1ChainFor, type WebWalletConfig } from "../../config/env"
import {
  getOxideGenerations,
  getOxideTuple,
  l1PublicClient,
  oxideEnvFor,
  requireTupleField,
} from "../../config/oxideTuple"
import { registrationRecordForSipa } from "../onboarding/webRegistration"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { isDesktopL1SubmitActive, submitViaDesktopBridge } from "../../platform/desktopBridge"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { getL1Clients } from "./l1Wallet"
import { readSipaDeployed } from "./sipaSweep"

/** How long a `sweeping` record has to sit before it offers recovery. Anchored on `startTime`. */
export const STUCK_SWEEP_MS = 4 * 60_000

/** Why a record offers the exit: `unsweepable` can never be swept, `stuck` still can. */
export type RecoveryReason = "unsweepable" | "stuck"

/** Progress of one L1 submission — shared by both exits. */
export type L1ExitStage = "signing" | "awaiting-browser" | "confirming"

/**
 * A `sweeping` or `broadcast` record nothing has moved for `STUCK_SWEEP_MS` — the state both exits
 * are offered from. A `broadcast` record this old means no relayer ever acknowledged the deposit
 * (e.g. it was funded on a since-retired deployment); the funding read in each exit still gates an
 * unfunded one. `sweepTxHash` here is a confirmed self-sweep: the funds are already in the portal
 * and the next sync scan advances the record, so it is waiting, not stuck.
 */
export function isStuckSweep(
  record: Pick<SIPADepositRecord, "phase" | "startTime" | "sweepTxHash">,
  now: number = Date.now(),
): boolean {
  return (
    (record.phase === "sweeping" || record.phase === "broadcast") &&
    !record.sweepTxHash &&
    now - record.startTime >= STUCK_SWEEP_MS
  )
}

/**
 * Whether `record` offers the recovery exit, and on which grounds. The note's message secret is
 * half the recovery key, so a record discovered without one cannot sign at all.
 */
export function recoveryReasonFor(
  record: Pick<SIPADepositRecord, "phase" | "messageSecret" | "startTime" | "sweepTxHash">,
  now: number = Date.now(),
): RecoveryReason | null {
  if (!record.messageSecret) return null
  if (record.phase === "recoverable") return "unsweepable"
  return isStuckSweep(record, now) ? "stuck" : null
}

/** Who the transaction pays and how it reaches L1. Shared by the recovery and self-sweep exits. */
export interface L1ExitChannel {
  /** Receives the recovered funds, or the pool tip on a self-sweep. */
  target: Address
  sendTransaction: (to: Address, data: Hex) => Promise<Hex>
  /** False on a reverted transaction. */
  waitForReceipt: (hash: Hex) => Promise<boolean>
}

export interface RecoveryDeps {
  channel: L1ExitChannel
  chainId: number
  /** Fallback token for records predating `tokenAddress` tracking. */
  token: Address
  /** The SIPA's live token balance. */
  readBalance: (sipa: Address, token: Address) => Promise<bigint>
  /** Deploy capability for an undeployed SIPA (see `SipaRecoveryDeps.deployment`). */
  deployment: SipaRecoveryDeps["deployment"]
  store: Pick<SIPADepositStore, "upsert">
  stealthKey: () => Promise<SipaRecoveryDeps["stealthKey"]>
  /** Injectable for tests. */
  run?: typeof runSipaRecovery
}

/**
 * Guard the recovery, then run it. The balance read is load-bearing: a `recoverERC20` over an
 * already-swept SIPA transfers nothing yet still confirms, which would settle the record as
 * `recovered` and hide a deposit that is on its way into the balance.
 */
export async function recoverSipaDeposit(
  record: SIPADepositRecord,
  deps: RecoveryDeps,
): Promise<Hex> {
  if (!record.messageSecret) {
    throw new Error(
      "This wallet is still looking up this deposit's details. Recovery becomes available once it has them.",
    )
  }
  const token = record.tokenAddress ?? deps.token
  const balance = await deps.readBalance(record.sipaAddress, token)
  if (balance === 0n) {
    // A record without its own token read the CURRENT deployment's token — on a historic-generation
    // SIPA that read is against the wrong contract, so zero is inconclusive there.
    throw new Error(
      record.tokenAddress
        ? "This deposit has already been swept. It will appear in your balance shortly."
        : "This deposit reads as already swept, but it predates token tracking — if it was made on an older deployment, contact support before assuming the funds moved.",
    )
  }
  return await (deps.run ?? runSipaRecovery)({
    record,
    stealthKey: await deps.stealthKey(),
    target: deps.channel.target,
    token,
    chainId: deps.chainId,
    deployment: deps.deployment,
    sendTransaction: deps.channel.sendTransaction,
    waitForReceipt: deps.channel.waitForReceipt,
    store: deps.store,
  })
}

/**
 * The injected wallet pays the gas and is itself the destination. Receipts are polled over the
 * app's own RPC, not the wallet's: connected over a scanned QR the wallet is a phone behind a
 * WalletConnect relay, and plenty of mobile wallets answer no reads at all. `readClient` overrides
 * that for callers whose environment cannot reach the RPC.
 */
export async function injectedWalletChannel(
  config: WebWalletConfig,
  opts: {
    from?: Hex
    onStage?: (stage: L1ExitStage) => void
    readClient?: PublicClient
  } = {},
): Promise<L1ExitChannel> {
  const { walletClient, account, chain } = await getL1Clients(config.l1ChainId, opts.from)
  const publicClient = opts.readClient ?? l1PublicClient(config)
  return {
    target: account,
    sendTransaction: async (to, data) => {
      const block = await publicClient.getBlock({ blockTag: "latest" })
      // EIP-7825 caps individual transactions on Ethereum and Sepolia independently of the
      // block limit. Local/other chains retain their own block limit.
      const transactionCap = chain.id === 1 || chain.id === 11155111 ? 16_777_216n : block.gasLimit
      const limit = block.gasLimit < transactionCap ? block.gasLimit : transactionCap
      // Bound the estimate too: some RPCs otherwise simulate against the larger block limit.
      // Propagate estimation errors before signing; never let a wallet substitute a fallback.
      const estimate = await publicClient.estimateGas({ to, data, account, gas: limit })
      if (estimate > limit) {
        throw new Error("This transaction exceeds the network's gas limit and cannot be submitted.")
      }
      const buffered = (estimate * 120n + 99n) / 100n
      const gas = buffered < limit ? buffered : limit
      opts.onStage?.("signing")
      return walletClient.sendTransaction({ to, data, account, chain, gas })
    },
    waitForReceipt: async (hash) => {
      opts.onStage?.("confirming")
      const receipt = await publicClient.waitForTransactionReceipt({ hash })
      return receipt.status === "success"
    },
  }
}

export interface DesktopBridgeChannelParams {
  /**
   * Who the transaction pays. Typed by the user on the deposit exits; on a withdrawal finalize the
   * burn already names the recipient, so it is passed through rather than asked for.
   */
  destination: Address
  chainId: number
  /** App-owned client: the helper page's wallet is not ours to poll. */
  publicClient: PublicClient
  /** Helper-page summary; the network row is appended. */
  display: { title: string; lines: [string, string][] }
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
}

/** Submission through the desktop launcher's helper page in the user's default browser. */
export function desktopBridgeChannel(params: DesktopBridgeChannelParams): L1ExitChannel {
  return {
    target: params.destination,
    sendTransaction: (to, data) => {
      params.onStage?.("awaiting-browser")
      return submitViaDesktopBridge({
        onHelperOpened: params.onHelperOpened,
        tx: { to, data, chainId: params.chainId },
        display: {
          title: params.display.title,
          lines: [...params.display.lines, ["Network", l1ChainFor(params.chainId).name]],
        },
      })
    },
    waitForReceipt: async (hash) => {
      params.onStage?.("confirming")
      const receipt = await params.publicClient.waitForTransactionReceipt({ hash })
      return receipt.status === "success"
    },
  }
}

/** The user's stealth keypair; unavailable while the session is locked. */
async function webStealthKey(): Promise<SipaRecoveryDeps["stealthKey"]> {
  const msk = await getAuthService().getSecretKey()
  if (!msk) throw new Error("Unlock your wallet with your passkey and try again.")
  return deriveStealthKey(msk)
}

export interface RecoverDepositOptions {
  /** Required in bridge mode: where the recovered funds go. */
  destination?: Address
  /** Injected-wallet mode: pins the submitting (and receiving) account to the app's selection. */
  from?: Hex
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
}

/** Recover `record` over whichever channel this build has. Resolves to the L1 recovery tx hash. */
export async function recoverDeposit(
  record: SIPADepositRecord,
  opts: RecoverDepositOptions = {},
): Promise<Hex> {
  const config = getConfig()
  const publicClient = l1PublicClient(config)
  const tuple = await getOxideTuple(config)
  const token = requireTupleField(tuple, "token") as Address

  let channel: L1ExitChannel
  if (isDesktopL1SubmitActive()) {
    const destination = opts.destination
    if (!destination || !isAddress(destination)) {
      throw new Error("Enter the Ethereum address that should receive the recovered funds.")
    }
    channel = desktopBridgeChannel({
      destination,
      chainId: config.l1ChainId,
      publicClient,
      display: {
        title: "Recover your zk.money deposit",
        lines: [
          ["Amount", `${depositAmounts(record).grossDisplay} ${record.tokenSymbol}`],
          ["Deposit address", record.sipaAddress],
          ["Recovered to", destination],
        ],
      },
      onHelperOpened: opts.onHelperOpened,
      onStage: opts.onStage,
    })
  } else {
    channel = await injectedWalletChannel(config, { from: opts.from, onStage: opts.onStage })
  }

  return await recoverSipaDeposit(record, {
    channel,
    chainId: config.l1ChainId,
    token,
    readBalance: (sipa, tok) => readSipaTokenBalance(publicClient, sipa, tok),
    // The pinned tuple alone cannot reproduce a pre-roll deposit; fall back to it only if the
    // manifest re-read fails, since it is already in hand.
    deployment: await recoveryDeployment(
      publicClient,
      record,
      await getOxideGenerations(config).catch(() => [tuple]),
    ),
    store: SIPADepositStore.get(new WebStorageAdapter()),
    stealthKey: webStealthKey,
  })
}

/**
 * Deploy capability over every generation on the rollup: an unswept deposit is counterfactual, so
 * recovery must be able to deploy it, and the address commits to the implementation of the
 * generation it was created under. Reconstructing from the pinned tuple alone strands every deposit
 * taken before a roll. Reads are best-effort per generation — one that cannot derive (predates
 * version-scoped implementations, unreadable factory) contributes no candidates, and recovery fails
 * closed rather than submitting a no-op.
 */
export async function recoveryDeployment(
  publicClient: PublicClient,
  record: SIPADepositRecord,
  generations: OxideEnvTuple[],
): Promise<SipaRecoveryDeps["deployment"]> {
  const deployments: Parameters<typeof sipaDeployArgCandidates>[1] = []
  for (const tuple of generations) {
    if (!tuple.sipaFactory || !tuple.pool || !/^\d+$/.test(tuple.rollupVersion ?? "")) continue
    // The factory keys the pointer on the pool and writes it once, so a retired pool still answers.
    const implementation = await depositSipaImplementation(
      publicClient,
      tuple.sipaFactory as Address,
      tuple.pool as Address,
    ).catch(() => null)
    if (!implementation) continue
    const registrationImplementation = await registrationSipaImplementation(
      publicClient,
      tuple.sipaFactory as Address,
      tuple.pool as Address,
    ).catch(() => undefined)
    deployments.push({
      sipaFactory: tuple.sipaFactory as Address,
      pool: tuple.pool as Address,
      rollupVersion: BigInt(tuple.rollupVersion!),
      implementation,
      registrationImplementation,
    })
  }

  return {
    readDeployed: (sipa) => readSipaDeployed(publicClient, sipa),
    candidates: [
      ...sipaDeployArgCandidates(record, deployments),
      ...(await registrationCandidates(record, generations)),
    ],
    predict: (candidate) =>
      predictSIPA(
        publicClient as never,
        candidate.sipaFactory,
        candidate.args.implementation,
        candidate.args.intentHash,
        candidate.args.recoveryAddress,
        candidate.args.rollupVersion,
        candidate.args.resweepable,
      ),
  }
}

/**
 * The CREATE2 args of a registration SIPA under each generation, or none for a plain deposit. A
 * registration SIPA commits to the registration intent (registration implementation,
 * non-resweepable), which the pending record does not persist — it is re-derived from the unlocked
 * master secret against each generation, since the intent's implementation and resolver operator
 * are the generation's own.
 */
async function registrationCandidates(
  record: SIPADepositRecord,
  generations: OxideEnvTuple[],
): Promise<SipaRecoverCandidate[]> {
  const pending = registrationRecordForSipa(record.sipaAddress)
  // Legacy records lack the payment committed into the address; do not substitute a current quote.
  if (!pending || pending.fee === undefined || pending.beneficiary === undefined) return []
  const msk = await getAuthService().getSecretKey()
  if (!msk) throw new Error("Unlock your wallet with your passkey and try again.")
  const config = getConfig()
  const candidates: SipaRecoverCandidate[] = []
  for (const generation of generations) {
    try {
      const { tuple, env, publicClient } = await oxideEnvFor(config, generation)
      const derive = createRegistrationSipaDeriver({
        publicClient,
        env,
        tuple,
        network: config.network,
      })
      const derivation = await derive({
        owner: pending.account as Address,
        nameHash: pending.nameHash,
        l2Address: pending.l2Address,
        fee: BigInt(pending.fee),
        beneficiary: pending.beneficiary,
        masterSecret: msk,
      })
      candidates.push({
        sipaFactory: requireTupleField(tuple, "sipaFactory") as Address,
        args: derivation.sipaArgs,
      })
    } catch (err) {
      console.warn(`registration SIPA not derivable under generation ${generation.version}`, err)
    }
  }
  return candidates
}

/** The SIPA's current token balance. */
export function readSipaTokenBalance(
  publicClient: PublicClient,
  sipa: Address,
  token: Address,
): Promise<bigint> {
  return publicClient.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [sipa],
  })
}
