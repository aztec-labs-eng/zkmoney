/**
 * The L2→L1 withdrawal rail, composing the shared machinery
 * (`TokenService.exitToL1PrivateSponsored`, the session's withdrawal store and
 * tracker, `resolveWithdrawalWiring`) over the front's collaborators. The burn is
 * ClaimFPC-sponsored — the wallet has no fee service, so the FPC batch is the only fee
 * rail — and finalization is oxide's headless relayer: once the burn is mined
 * this module only wakes the session's withdrawal tracker.
 *
 * The tracker reads the L1 through sdk readers over the tuple's portal
 * (`withdrawalRails` of the page's chain); front-core originates no contract call.
 */
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/aztec.js/tx"
import { bestEffortSync, isPasskeyRefusal, toFailure, type Failure } from "@obsidion/core/errors"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, Hex, PublicClient } from "viem"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  RAIL_REGISTERED,
  createWithdrawEventSource,
  fetchWithdrawalIds,
  nextOperationId,
  planSwapOnWithdraw,
  predictAccountAddress,
  stablecoinPayoutMinOut,
  type ObsidionAccount,
  type ObsidionWallet,
  type SwapEscrowOutput,
  type SwapOnWithdrawPlan,
  type SwapSimulation,
  type SwappedStablecoinPayout,
  type AlphaAuthProvider,
  type ClaimSponsorContext,
  type FpcRefuelTarget,
  type RegisteredTeeSigner,
  type TokenService,
  type WithdrawalExecutor,
  type WithdrawalOptions,
} from "@obsidion/sdk"
import {
  conflictingPendingTx,
  deriveBootstrapKey,
  deriveStablecoinPayoutRecoverySalt,
  deriveSwapEscrowRecoverySalt,
  newWithdrawalLocalId,
  plannedWithdrawalRecord,
  rebuildWithdrawals,
  refusedOnSend,
  resolveWithdrawalWiring,
  revivePendingWithdrawal,
  trackWithdrawalSubmission,
  type BurnChain,
  type BurnTx,
  withdrawalRecipients,
  withdrawalRecord,
  bestEffort,
  burnSeen,
  memoryStore,
  task,
  within,
  WalletError,
  accountKitOf,
  type AccountKit,
  type ExecutorReads,
  type Page,
  type Session,
  type SponsorParts,
  requireTupleField,
  tokenMetadata,
  noteSubscribed,
  withdrawalExecutorFee,
  type WithdrawalPayout,
} from "@obsidion/front-core/headless"
import type {
  ReadonlyStore,
  Task,
  WithdrawalDeployment,
  WithdrawalRescanDeps,
  WithdrawalBurnFields,
  AddressScreener,
  FieldLike,
  WithdrawalProvenance,
  WithdrawalRecord,
  Withdrawals,
  Service,
  OwedBurn,
} from "@obsidion/front-core/headless"
import { portalDomainOfToken } from "@obsidion/front-core/headless"
import { usdBalance } from "../../format"
import { runOperation, type OperationHandle } from "../../operations/operations"
import { flowCancelled } from "../../operations/flowCancelled"
import type { WithdrawalReceiveAsset } from "../../withdraw/withdrawAssets"
import { assertWithdrawalAllowed, type ReadVerifiedCeiling } from "./withdrawalGate"

const RESCAN_BACKOFF = { baseMs: 30_000, maxMs: 10 * 60_000 }

/** Progress stages the modal's proving view renders. */
export type WithdrawStage = "building" | "proving" | "submitting"

/** What a swap route commits to at confirm: the tip the escrow pays, and the estimate the record keeps. */
export type SwapCommit = Pick<SwapSimulation, "relayerTip" | "amountOut" | "decimals"> & {
  gasOut?: bigint
}

/** The live deployment's withdrawal coordinates and the executor a `payout` burn pays, stamped on its new record. */
export async function currentDeployment(
  tuple: OxideEnvTuple,
  payout: WithdrawalPayout,
): Promise<WithdrawalDeployment | undefined> {
  const wiring = resolveWithdrawalWiring(tuple)
  if (!wiring) return undefined
  const executor =
    payout === "stablecoin"
      ? (requireTupleField(tuple, "stablecoinWithdrawalExecutor") as Hex)
      : wiring.plainWithdrawalExecutor
  return { portal: wiring.portal, l2Token: wiring.l2Token, executor }
}

/** A burn pays the plain executor when it pays an escrow, and the stablecoin executor when it pays its recipient. */
export function burnPayout(legs: { swap?: unknown; escrow?: unknown }): WithdrawalPayout {
  return legs.swap || legs.escrow ? "plain" : "stablecoin"
}

/** A token whose recovery events the rescan rebuilds burns from. */
export interface RescanToken {
  tokenService: Pick<TokenService, "fetchTokenInformation" | "getTokenContract">
  /** The deployment the token belongs to, stamped on its rebuilt records; Main's live one when absent. */
  tuple?: OxideEnvTuple
  /** Reads the terms of an executor the token's burns name; as a plain executor's when absent. */
  readExecutor?: (executor: Address) => Promise<WithdrawalExecutor>
  /** What the console calls this scan; the token's own symbol when absent. */
  label?: string
  /** The scan may not read every executor: the pass runs, then fails, so a later call scans again. */
  partial?: boolean
}

/** What a session's rescans read and write beside the wallet and account each call names. */
export interface RescanDeps
  extends Pick<WithdrawalRescanDeps, "keep" | "chainName" | "now">,
    Pick<Parameters<typeof createWithdrawEventSource>[0], "onSighted"> {
  store: Withdrawals
  /** Main's deployment, for a token that names none. */
  deployment(): Promise<OxideEnvTuple>
  /** An L1 token's ERC-20 symbol. */
  l1Symbol(token: Address): Promise<string>
  /** Runs the tracker over the records a rescan rebuilt or gave their messages. */
  wake(): void
  /** Rejects a pass that skipped a burn whose executor it could not read, after rebuilding the rest. */
  strict?: boolean
  readExecutor: ExecutorReads["withdrawalExecutorAt"]
  chain: WithdrawChain
}

export interface RescanResult {
  /** The records created. */
  records: WithdrawalRecord[]
  /** No burn is left for a later call to read. */
  complete: boolean
  /** One of those burns has no record, though its events verified or a node did not answer for it. */
  unsaved: boolean
  /** What the node threw as those burns were read. */
  nodeError?: unknown
}

/** What one token's pass left. */
type TokenPass = Pick<RescanResult, "records" | "nodeError"> & { owed: readonly OwedBurn[] }

/**
 * Once per session and token: rebuild the records this browser lost from an account's own
 * recovery events on every token it holds, Savings' included, and wake the tracker for them.
 * Reading the events syncs PXE first, so a fresh device gets its whole history. Tokens run one at a
 * time; a token missing from an earlier call is scanned when a later call names it. A pass that left
 * burns owed is dropped, and a later call reads a few of those alone; one that failed before it knew
 * them runs again whole. A token that fails holds no other back: the call rejects once all ran.
 */
export function rescanWithdrawals(deps: RescanDeps, scan = rescanToken) {
  const passes = new Map<string, Promise<TokenPass>>()
  const owedBy = new Map<string, readonly OwedBurn[]>()
  const run = async (wallet: ObsidionWallet, owner: string, token: RescanToken, key: string) => {
    let skipped = false
    const skip = () => void (skipped = true)
    const pass = await scan(deps, wallet, owner, token, skip, owedBy.get(key))
    owedBy.set(key, pass.owed)
    if (token.partial || (deps.strict && skipped))
      throw new WalletError(
        "scan.incomplete",
        `rescan ${token.label ?? key} ran without every executor`,
      )
    return pass
  }
  return async (
    wallet: ObsidionWallet,
    /** The account whose burns are read. */
    owner: string,
    tokens: RescanToken[],
  ): Promise<RescanResult> => {
    const rescanned: RescanResult = { records: [], complete: true, unsaved: false }
    const failures: unknown[] = []
    for (const token of tokens) {
      const key = token.tuple?.l2Token ?? "main"
      let pass = passes.get(key)
      if (!pass) {
        const made = run(wallet, owner, token, key)
        const forget = () => {
          if (passes.get(key) === made) passes.delete(key)
        }
        passes.set(key, made)
        made.then(({ owed }) => owed.length && forget(), forget)
        pass = made
      }
      try {
        const { records, owed, nodeError } = await pass
        rescanned.records.push(...records)
        rescanned.unsaved ||= owed.some((burn) => burn.unsaved)
        if (!owed.length) continue
        rescanned.complete = false
        rescanned.nodeError ??= nodeError
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length) throw failures[0]
    return rescanned
  }
}

export interface WithdrawalRescan {
  task: Task
  /**
   * The last pass to read Main and each token `shares` named left no burn `unsaved`. One the node has
   * not indexed, or short of a piece of an event, does not count.
   */
  rescanned: ReadonlyStore<boolean>
}

/**
 * Rebuilds the withdrawals of Main and of each token `shares` names, once per session. A fresh
 * device gets a move out's burn from its share token, which the move's finalize by hand needs. A
 * pass that failed or left a burn owed retries, over only the tokens and burns it fell short on.
 */
export function withdrawalRescan(
  needs: {
    wallet: Service<ObsidionWallet>
    account: Service<ObsidionAccount>
    token: Service<TokenService>
  },
  rescan: ReturnType<typeof rescanWithdrawals>,
  shares: (account: ObsidionAccount) => Promise<RescanToken[]>,
): WithdrawalRescan {
  const rescanned = memoryStore(false)
  const rebuild = task("withdrawalRescan", {
    needs,
    after: { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } },
    every: "once",
    backoff: RESCAN_BACKOFF,
    async run({ wallet, account, token, signal }) {
      const owner = account.getAddress().toString()
      const tokens = [{ tokenService: token }, ...(await shares(account))]
      const scanned = rescan(wallet, owner, tokens)
      const { complete, unsaved, nodeError } = await within(scanned, "withdrawalRescan", { signal })
      if (!signal.aborted) rescanned.set(!unsaved)
      if (!complete)
        throw new WalletError("scan.incomplete", "a burn is still to be read", { cause: nodeError })
    },
  })
  return { task: rebuild, rescanned: rescanned.readonly }
}

async function rescanToken(
  deps: RescanDeps,
  wallet: ObsidionWallet,
  owner: string,
  {
    tokenService,
    tuple,
    label,
    readExecutor = (address) => deps.readExecutor(address, "plain").read(),
  }: RescanToken,
  skip: () => void,
  owed?: readonly OwedBurn[],
): Promise<TokenPass> {
  const token = await tokenService.fetchTokenInformation()
  const deployment = tuple ?? (await deps.deployment())
  const wiring = resolveWithdrawalWiring(deployment)
  if (!wiring) return { records: [], owed: [] }
  const asset = bridgeUnderlying(deployment) as Address
  // The L1 token the burned amounts count, not the L2 token's own symbol.
  const tokenSymbol = await deps.l1Symbol(asset)
  // Reading the token's events runs its sync, which needs its immutables stored in this PXE.
  await tokenService.getTokenContract()
  const l2Token = AztecAddress.fromStringUnsafe(wiring.l2Token)
  const pass = await rebuildWithdrawals({
    source: createWithdrawEventSource({
      wallet,
      portal: await portalDomainOfToken(deps.chain, deployment.l2Token),
      accountAddress: owner,
      // Every executor the account's burns name, not only the one the bridge lists today.
      readExecutor: (address) =>
        readExecutor(address).catch((err: unknown) => {
          skip()
          throw err
        }),
      onSighted: deps.onSighted,
    }),
    owed,
    attestedIds: async (l2TxHash) => {
      const txHash = TxHash.fromString(l2TxHash)
      const effect = await wallet.node.getTxEffect(txHash)
      if (!effect) return undefined
      const ids = await fetchWithdrawalIds({ getTxEffect: async () => effect }, txHash, l2Token)
      return ids.map(({ withdrawalId }) => withdrawalId.toString())
    },
    store: deps.store,
    ownToken: !tuple,
    keep: deps.keep,
    chainName: deps.chainName,
    now: deps.now,
    tokenSymbol,
    tokenDecimals: token.decimals,
    networkId: wallet.networkId,
    deployment: { portal: wiring.portal, l2Token: wiring.l2Token },
    report: ({ tokenSymbol, burns, unknown, created, savingsMoves }) =>
      console.info(
        `[withdrawGateway] rescan ${
          label ?? tokenSymbol
        }: ${burns} withdrawals, ${unknown} unknown, ${
          created.length
        } rebuilt (${savingsMoves} Savings moves)`,
      ),
  })
  // Most rebuilt burns settled long ago; until a pass reads that, their rows show in progress.
  if (pass.created.length + pass.reconciled.length > 0) deps.wake()
  return { records: pass.created, owed: pass.owed, nodeError: pass.nodeError }
}

/** The chain reads a withdrawal takes: the page's chain core, and its executor and co-signer reads. */
export type WithdrawChain = Page["chain"] &
  ExecutorReads & {
    /** The co-signer of `token`'s deployment. */
    teeSignerOfToken(token: string): Promise<RegisteredTeeSigner>
  }

/** The unlocked passkey a withdrawal's escrow recovery derives from and signs with. */
export interface WithdrawAuth {
  /** Undefined while the wallet is locked. */
  getSecretKey(): Promise<Fr | undefined>
  /** The secret and the passkey provider that signs with it; undefined while the wallet is locked. */
  sessionKeys(): Promise<{ secretKey: Fr; authProvider: AlphaAuthProvider } | undefined>
}

/** The session a withdrawal runs in: its sponsorship parts, its page's prover and chain reads, and its passkey. */
export type WithdrawSession = Session &
  SponsorParts & {
    page: Pick<Page, "platform" | "prover" | "config"> & { chain: WithdrawChain }
    auth: WithdrawAuth
    oweFpcRefuel: (fpc: FpcRefuelTarget) => void
  }

export interface WithdrawDeps {
  screener: AddressScreener
  session: WithdrawSession
  /** The account's verified limit; without it the published one applies. */
  verifiedCeiling?: ReadVerifiedCeiling
}
export type WithdrawKit = WithdrawDeps & AccountKit

/** What a swap lands as. DAI needs none, so `submitDirectWithdrawal` sends it. */
type SwappedAsset = Exclude<WithdrawalReceiveAsset, "DAI">

/** What the bell calls a withdrawal of `amountAtomic` DAI base units. */
export function withdrawalSummary(amountAtomic: bigint, recipientAlias?: string): string {
  const amount = usdBalance(formatUnits(amountAtomic, DEFAULT_DECIMALS))
  return `${amount} to ${recipientAlias?.trim() || "Ethereum"}`
}

/**
 * Run a sponsored withdrawal that a swap pays end to end: refuse an amount over the published limit,
 * screen the recipient, then {@link runBurn} through the ClaimFPC batch. The record is the source of
 * truth from there: oxide's relayer finalizes on L1 and the tracker walks the phases to `done`.
 */
export function submitSponsoredWithdrawal(
  deps: WithdrawDeps,
  recipient: Address,
  /** The burn, in DAI base units. */
  amountAtomic: bigint,
  onStage: (stage: WithdrawStage) => void,
  recipientAlias: string | undefined,
  receiveAsset: SwappedAsset,
  swap?: SwapCommit,
  proverTip = 0n,
  /** Where the recipient came from; an address the user entered when unset. */
  recipientProvenance?: WithdrawalProvenance,
): Promise<WithdrawalRecord> {
  const summary = withdrawalSummary(amountAtomic, recipientAlias)
  return runOperation(
    deps.session,
    flowCancelled(deps.session.page.platform),
    { operationId: nextOperationId("withdraw"), flow: "withdraw", summary },
    (op) =>
      submitSponsoredWithdrawalFlow(
        op,
        deps,
        recipient,
        amountAtomic,
        onStage,
        recipientAlias,
        receiveAsset,
        swap,
        proverTip,
        recipientProvenance,
      ),
  )
}

/** Where a flow of `session` whose send failed asks whether its burn went out. */
export const burnChain = (
  { db, page }: Pick<BurnSession, "db" | "page">,
  node: BurnChain["node"],
): BurnChain => ({ node, db, rails: () => page.chain.withdrawalRails().ready() })

/** A mined burn: what `markMined` stores. */
export interface BurnResult {
  txHash: string
  blockNumber: number
}

/** What a burn writes in the session it runs in. */
export type BurnSession = Pick<
  WithdrawSession,
  "withdrawals" | "operations" | "db" | "wake" | "withdrawalTracker" | "wallet" | "page"
>

/** The record a burn seeds, and the session and Operation it runs in. */
export interface BurnSeed {
  op: OperationHandle
  session: BurnSession
  record: Omit<WithdrawalBurnFields, "localId" | "operationId">
  /** What each message takes, where the burn is planned as several; the whole amount otherwise. */
  amounts?: readonly bigint[]
  /** The row key a caller chose ahead of the seed, one no row holds yet; a fresh one otherwise. */
  localId?: string
}

/** The sdk's `onTxHash`, which it awaits before the node takes the burn. */
type StampBurn = (txHash: string, tx?: BurnTx) => Promise<void>

export interface BurnInput<R extends BurnResult> extends BurnSeed {
  /** Runs once the record is seeded, before the burn: records of the caller's own ride the seed. */
  onSeeded?: (record: WithdrawalRecord) => Promise<void>
  /**
   * Signs, proves and sends the burn off the persisted record; resolves on the L2 receipt. Hands
   * `onTxHash` to the sdk, which awaits it before the node takes the burn.
   */
  burn: (record: WithdrawalRecord, onTxHash: StampBurn) => Promise<R>
  /** The mined amount and tip; the seeded record's figures stand in when absent or rejected. */
  minedFigures?: (result: R) => Promise<{ amount: string; relayerTip: string } | undefined>
}

/**
 * What a withdrawal that never went out keeps. A passkey refusal keeps `withdrawal.failed`, with
 * its own code as the detail: a stored failure has no data, so it couldn't pick the refusal's words.
 */
export function withdrawalFailure(err: unknown): Failure {
  return err instanceof WalletError && isPasskeyRefusal(err.code)
    ? { code: "withdrawal.failed", detail: err.code }
    : toFailure(err, "withdrawal.failed")
}

/** What a burn's send writes of its record. */
interface BurnWrites {
  /** Creates the record. A failure after it is the record's; one before it leaves none. */
  seed(): Promise<WithdrawalRecord>
  /** Saves the hash and the messages' identities on the seeded record. */
  stamp: StampBurn
}

/** The record {@link BurnSeed} describes, saved, and the watch on its submission. */
async function seedBurn(input: BurnSeed, networkId: string) {
  const { op, session, amounts } = input
  const { withdrawals: store, operations, db } = session
  const localId = input.localId ?? newWithdrawalLocalId(session.page.now())
  const burn = { ...input.record, localId, operationId: op.operationId, networkId }
  const record = await store.create(
    amounts ? plannedWithdrawalRecord(burn, amounts) : withdrawalRecord(burn),
  )
  const { progress } = session.page.prover
  const own = { db, operations }
  const submission = trackWithdrawalSubmission(progress, store, localId, op.operationId, own)
  return { localId, record, submission }
}

/**
 * The one burn sequence behind every L2→L1 exit. `send` seeds the withdrawal record and runs the
 * burn, which saves its hash on the record before the node takes it. A burn that may still land is
 * returned unmined, left to the chain and the tracker (`result` absent). One a node refused because
 * a burn it holds spends the same notes drops its seed and puts that earlier withdrawal back to
 * pending. One that never went out drops its seed on a cancel and is marked `failed` otherwise,
 * then rethrows; one that fails before its seed only rethrows. A mined burn is marked mined and
 * wakes the tracker; nothing after the mine fails the record, so callers keep their own bookkeeping
 * off it too.
 */
export async function sendBurn<R extends BurnResult>(
  input: BurnSeed & Pick<BurnInput<R>, "minedFigures">,
  send: (writes: BurnWrites) => Promise<R>,
): Promise<{ record: WithdrawalRecord; result?: R }> {
  const { op, session } = input
  const wallet = await session.wallet.ready()
  const { withdrawals: store } = session
  await store.ready
  const held: { burn?: Awaited<ReturnType<typeof seedBurn>> } = {}
  const seeded = () => {
    if (!held.burn) throw new WalletError("invariant", "withdrawal: its burn has no record")
    return held.burn
  }
  let result: R
  try {
    result = await send({
      seed: async () => (held.burn = await seedBurn(input, wallet.networkId)).record,
      stamp: async (txHash, tx) => seeded().submission.stamp(txHash, tx),
    })
  } catch (err) {
    if (!held.burn) throw err
    const { localId, record, submission } = held.burn
    // The node refused this burn because one it holds spends the same notes, so this one never
    // went out. When that one is an earlier withdrawal, it is pending again, whatever it read.
    const conflict = conflictingPendingTx(err)
    if (conflict) {
      await bestEffort("unknown", store.remove(localId))
      const earlier = await bestEffort("unknown", revivePendingWithdrawal(store, conflict))
      if (earlier) void session.wake(session.withdrawalTracker)
      throw new WalletError(earlier ? "withdraw.earlierPending" : "withdraw.notesHeld", undefined, {
        cause: err,
        data: { txHash: conflict },
      })
    }
    const seen = (await bestEffort("unknown", submission.seen())) ?? burnSeen(record)
    const pending = refusedOnSend(err)
      ? null
      : await submission.recover(burnChain(session, wallet.node), session.page.now())
    if (pending) {
      op.leaveToChain(pending.l2TxHash ?? submission.txHash)
      void session.wake(session.withdrawalTracker)
      return { record: pending }
    }
    // A cancel thrown from a stage callback lands before the burn: drop the seed, not fail it.
    if (flowCancelled(session.page.platform)(err)) {
      await bestEffort("unknown", store.remove(localId))
    } else {
      const failure = withdrawalFailure(err)
      const failed = { type: "submissionFailed", failure, ...seen } as const
      await bestEffort("unknown", store.apply(localId, failed))
    }
    throw err
  } finally {
    held.burn?.submission.stop()
  }
  const { localId, record, submission } = seeded()
  const seen = await bestEffort("unknown", submission.seen())
  const figures = input.minedFigures && (await bestEffort("unknown", input.minedFigures(result)))
  const mined = await bestEffort(
    "storage.unavailable",
    (async () => {
      const marked = await store.apply(localId, {
        type: "mined",
        l2TxHash: result.txHash,
        blockNumber: result.blockNumber,
        reorgEpoch: seen?.reorgEpoch,
        rawAmount: figures?.amount ?? record.rawAmount ?? "0",
        relayerTip: figures?.relayerTip ?? record.relayerTip,
      })
      // A record that moved past this burn's mining already stands as it is.
      const stands = marked ?? (await store.get(localId))
      if (!stands) throw new WalletError("withdraw.recordMissing", localId)
      return stands
    })(),
  )
  if (!mined) {
    // Mined but not recorded as such: the tracker picks it up from the stamped hash.
    op.leaveToChain(result.txHash)
    return { record: (await store.get(localId)) ?? record }
  }
  void session.wake(session.withdrawalTracker)
  return { record: mined, result }
}

/** {@link sendBurn} for a burn whose record is seeded first, so a reload mid-prove finds it. */
export const runBurn = <R extends BurnResult>(
  input: BurnInput<R>,
): Promise<{ record: WithdrawalRecord; result?: R }> =>
  sendBurn(input, async ({ seed, stamp }) => {
    const record = await seed()
    await input.onSeeded?.(record)
    return input.burn(record, stamp)
  })

/** The swap leg, fully built during planning: the plan the record persists and the burn pays. */
export interface SwapLeg {
  source: { portal: string; l2Token: string }
  output: SwapEscrowOutput
  plan: SwapOnWithdrawPlan
  /** The factory the escrow address was derived from; stored so a later exit targets the same one. */
  factory: Address
}

/**
 * Who may recover a swap escrow the route cannot deliver, and the secret its recovery salt derives
 * from.
 */
export interface SwapRecoverer {
  account: Address
  secret: FieldLike
}

/**
 * Plan the swap leg of a burn that pays an ETH swap escrow. It
 * burns to oxide's counterfactual SwapEscrow instead of the recipient, and the sdk pairs the
 * escrow's swap with the release in the Broadcaster call riding the burn tx, so a mined burn implies
 * a mined broadcast. Call it before the record exists, so a bad manifest aborts with nothing
 * persisted and the escrow args land on the record before the burn is sent. Undefined for DAI.
 */
export async function planSwapLeg(
  reads: Pick<WithdrawChain, "oxideTuple" | "withdrawalExecutorAt">,
  /** Who can take the escrow back on the deployment the leg uses. */
  recoverer: (tuple: OxideEnvTuple) => Promise<SwapRecoverer>,
  receiveAsset: WithdrawalReceiveAsset,
  recipient: Address,
  amount: bigint,
  commit?: SwapCommit,
  source?: OxideEnvTuple,
  /** Must match the burn's, which the escrow's funding is net of. */
  proverTip = 0n,
): Promise<SwapLeg | undefined> {
  if (receiveAsset === "DAI") return undefined
  if (!commit) throw new WalletError("withdraw.swapFeeUnavailable", receiveAsset)
  const tuple = source ?? (await reads.oxideTuple.read())
  requireTupleField(tuple, "l2Broadcaster")
  const swapEscrowFactoryV2 = requireTupleField(tuple, "swapEscrowFactoryV2") as Address
  const nonce = Fr.random().toString() as Hex
  const [{ account, secret }, withdrawalFee] = await Promise.all([
    recoverer(tuple),
    withdrawalExecutorFee(reads, tuple, "plain"),
  ])
  const plan = planSwapOnWithdraw({
    swapEscrowFactoryV2,
    output: receiveAsset,
    l1Recipient: recipient,
    amount,
    withdrawalFee,
    withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    proverTip,
    relayerTip: commit.relayerTip,
    recovery: { account, salt: deriveSwapEscrowRecoverySalt(secret, nonce) },
    nonce,
  })

  return {
    output: receiveAsset,
    source: { portal: tuple.portal, l2Token: tuple.l2Token },
    plan,
    factory: swapEscrowFactoryV2,
  }
}

/** How a burn from `tuple` settles over the page chain's `l1` client: the deployment, and the swap leg the burn pays. */
export function withdrawalOptions(
  l1: PublicClient,
  tuple: OxideEnvTuple,
  swap?: SwapLeg,
): WithdrawalOptions {
  return { tuple, l1, ...(swap ? { swap: swap.plan } : {}) }
}

/**
 * How a burn to its recipient settles: through the stablecoin withdrawal executor in DAI, or through a swap leg's
 * escrow, which the plain executor pays.
 */
export function payoutOptions(
  l1: PublicClient,
  tuple: OxideEnvTuple,
  swap?: SwapLeg,
  stablecoin?: StablecoinLeg,
): WithdrawalOptions {
  return swap
    ? withdrawalOptions(l1, tuple, swap)
    : { ...withdrawalOptions(l1, tuple), stablecoin: stablecoin?.payout ?? { route: "DAI" } }
}

/** A swapped payout's terms, fixed before the burn signs: the record takes them as planned. */
export interface StablecoinLeg {
  payout: SwappedStablecoinPayout
  /** What the confirmed quote expected the recipient to get, in the output's units. */
  estimatedOut: bigint
  /** The ETH the confirmed quote expected for gas, wei. */
  estimatedGasOut?: bigint
}

/**
 * Plan a swapped payout off the quote the user confirmed: a USDC or USDT one's `minOut` sits a buffer under the quote's
 * output, and its recovery opens to `recoverer`'s account under a salt from a fresh nonce the burn's memo carries.
 */
export async function planStablecoinLeg(
  recoverer: (tuple: OxideEnvTuple) => Promise<SwapRecoverer>,
  output: "DAI" | "USDC" | "USDT",
  commit: SwapCommit | undefined,
  tuple: OxideEnvTuple,
  /** DAI the executor swaps to ETH for the recipient first. */
  daiForGas = 0n,
): Promise<StablecoinLeg> {
  if (!commit) throw new WalletError("withdraw.swapFeeUnavailable", output)
  const nonce = Fr.random().toString() as Hex
  const { account, secret } = await recoverer(tuple)
  return {
    payout: {
      route: output,
      minOut: output === "DAI" ? 0n : stablecoinPayoutMinOut(commit.amountOut),
      ...(daiForGas > 0n ? { daiForGas } : {}),
      recovery: { account, salt: deriveStablecoinPayoutRecoverySalt(secret, nonce) },
      nonce,
    },
    estimatedOut: commit.amountOut,
    ...(daiForGas > 0n && commit.gasOut !== undefined ? { estimatedGasOut: commit.gasOut } : {}),
  }
}

/** A burn's leg, planned before the record exists: a swap escrow's, or a swapped payout's. */
export type PlannedLeg = SwapLeg | StablecoinLeg

export const isStablecoinLeg = (leg: PlannedLeg): leg is StablecoinLeg => "payout" in leg

/**
 * Plan a burn's leg: a swap escrow for ETH, a swapped payout through the stablecoin withdrawal executor for USDC, USDT
 * or a gas share, and nothing for DAI. Call it before the record exists, as {@link planSwapLeg}.
 */
export async function planPayoutLeg(
  reads: Pick<WithdrawChain, "oxideTuple" | "withdrawalExecutorAt">,
  recoverer: (tuple: OxideEnvTuple) => Promise<SwapRecoverer>,
  receiveAsset: WithdrawalReceiveAsset,
  recipient: Address,
  amount: bigint,
  commit?: SwapCommit,
  source?: OxideEnvTuple,
  proverTip = 0n,
  daiForGas = 0n,
): Promise<PlannedLeg | undefined> {
  if (receiveAsset === "ETH") {
    return planSwapLeg(reads, recoverer, "ETH", recipient, amount, commit, source, proverTip)
  }
  if (receiveAsset === "DAI" && daiForGas === 0n) return undefined
  return planStablecoinLeg(
    recoverer,
    receiveAsset,
    commit,
    source ?? (await reads.oxideTuple.read()),
    daiForGas,
  )
}

/** A planned leg as the burn's settlement and record take it. */
export function splitLeg(leg: PlannedLeg | undefined): {
  swap?: SwapLeg
  stablecoin?: StablecoinLeg
} {
  if (!leg) return {}
  return isStablecoinLeg(leg) ? { stablecoin: leg } : { swap: leg }
}

/** What a stablecoin leg writes on the record before its burn is sent. */
export function stablecoinRecordFields(
  leg: StablecoinLeg | undefined,
): Partial<WithdrawalBurnFields> {
  if (!leg) return {}
  const { route, minOut, daiForGas, nonce } = leg.payout
  return {
    stablecoinPayout: {
      output: route,
      minOut: minOut.toString(),
      ...(daiForGas ? { daiForGas: daiForGas.toString() } : {}),
      nonce,
      estimatedOut: leg.estimatedOut.toString(),
      ...(leg.estimatedGasOut !== undefined
        ? { estimatedGasOut: leg.estimatedGasOut.toString() }
        : {}),
    },
  }
}

/** What a swap leg writes on the record before its burn is sent, plus the confirm-time quote for the detail sheet. */
export function swapRecordFields(
  swap: SwapLeg | undefined,
  quote?: SwapCommit,
): Partial<WithdrawalBurnFields> {
  if (!swap) return {}
  return {
    swapOutput: swap.output,
    swapEscrow: swap.plan.escrow,
    swapEscrowFactory: swap.factory,
    swapEscrowLayout: "v2",
    swapRecoveryCommitment: swap.plan.escrowArgs.recoveryCommitment,
    swapNonce: swap.plan.escrowArgs.nonce,
    swapRelayerTip: swap.plan.escrowArgs.relayerTip.toString(),
    swapEstimatedOut: quote?.amountOut.toString(),
    swapOutputDecimals: quote?.decimals,
  }
}

async function submitSponsoredWithdrawalFlow(
  op: OperationHandle,
  deps: WithdrawDeps,
  recipient: Address,
  amount: bigint,
  onStage: (stage: WithdrawStage) => void,
  /** User label for the recipient; shown by the sheet and the activity row. */
  recipientAlias: string | undefined,
  receiveAsset: SwappedAsset,
  /**
   * The simulation the user confirmed: the escrow commits to its tip, and the record keeps its estimate
   * for the detail sheet. Required for a swap route — without a simulated tip there is nothing to offer
   * the relayer.
   */
  swapCommit?: SwapCommit,
  /** Paid to the first prover of the burn's checkpoint, out of the burn. */
  proverTip = 0n,
  recipientProvenance?: WithdrawalProvenance,
): Promise<WithdrawalRecord> {
  onStage("building")
  const kit = { ...deps, ...(await accountKitOf(deps.session)) }
  await assertWithdrawalAllowed(deps, amount, false)
  const ctx = await burnContext(kit, recipient)
  const leg = await planPayoutLeg(
    deps.session.page.chain,
    (tuple) => sessionSwapRecoverer(deps.session, tuple),
    receiveAsset,
    recipient,
    amount,
    swapCommit,
    ctx.tuple,
    proverTip,
  )
  const burn = {
    recipient,
    recipientAlias,
    recipientProvenance,
    amount,
    ...splitLeg(leg),
    swapCommit,
    proverTip,
  }
  return (await runSponsoredBurn(op, kit, ctx, burn, onStage)).record
}

/**
 * Refuses a recipient the screening does not clear, on `chainId` where a bridge-out names one.
 * Oxide's relayer enforces the same policy at batching time, where a blocked recipient means a
 * burned-but-never-finalized withdrawal, so it runs at the commit point, before any record or burn
 * exists. A screener throw (verdict unknown) also aborts: fail closed. A swap withdrawal's burn
 * recipient is a fresh counterfactual escrow, so this screen on the swap-output recipient is the
 * only meaningful one.
 */
export async function screenRecipient(
  { screener }: Pick<WithdrawDeps, "screener">,
  recipient: Address,
  chainId?: number,
): Promise<void> {
  const verdict = await screener.screen(recipient, chainId)
  if (verdict.compliant) return
  const reason = verdict.reason?.message
  throw reason
    ? new WalletError("withdraw.addressRefused", reason, { data: { reason } })
    : new WalletError("withdraw.addressBlocked")
}

/** The token, the sponsor and the deployment a sponsored burn settles against. */
export async function sponsoredContext(deps: WithdrawKit) {
  const token = await deps.tokenService.fetchTokenInformation()
  const sponsor = await deps.session.page.sponsors.context(deps, RAIL_REGISTERED)

  const { chain } = deps.session.page
  const tuple = await chain.oxideTuple.read()
  const unit = await tokenMetadata({ chain }, bridgeUnderlying(tuple) as Address)
  return { tokenSymbol: unit.symbol, tokenDecimals: token.decimals, sponsor, tuple }
}

export type BurnContext = Awaited<ReturnType<typeof sponsoredContext>>

/**
 * What a sponsored burn to `recipient` settles against, read before any record exists. A
 * bridge-out names `chainId`, the chain its recipient is screened on.
 */
export async function burnContext(
  deps: WithdrawKit,
  recipient: Address,
  chainId?: number,
): Promise<BurnContext> {
  await screenRecipient(deps, recipient, chainId)
  return sponsoredContext(deps)
}

/** Whom a withdrawal pays, as its record keeps it. */
export interface WithdrawRecipient {
  recipient: Address
  recipientAlias?: string
  /** Where the recipient came from; an address the user entered when unset. */
  recipientProvenance?: WithdrawalProvenance
}

/** What every sponsored burn's record is seeded with. The fee and the tips are the whole burn's. */
export function sponsoredRecord(
  { session }: Pick<WithdrawDeps, "session">,
  { tokenSymbol, tokenDecimals }: Pick<BurnContext, "tokenSymbol" | "tokenDecimals">,
  { recipient, recipientAlias, recipientProvenance }: WithdrawRecipient,
  amount: bigint,
  paid: { withdrawalFee: bigint; relayerTip: bigint; proverTip?: bigint },
): BurnSeed["record"] {
  return {
    recipient,
    recipientProvenance: recipientProvenance ?? "saved-recipient",
    recipientAlias: recipientAlias?.trim() || undefined,
    amount: formatUnits(amount, tokenDecimals),
    rawAmount: amount.toString(),
    relayerTip: paid.relayerTip.toString(),
    ...(paid.withdrawalFee ? { withdrawalFee: paid.withdrawalFee.toString() } : {}),
    ...(paid.proverTip ? { proverTip: paid.proverTip.toString() } : {}),
    tokenSymbol,
    tokenDecimals,
    phase: "submitting",
    startTime: session.page.now(),
  }
}

export interface SponsoredBurnInput extends WithdrawRecipient {
  /** Atomic units of the wallet asset the burn removes. */
  amount: bigint
  /** The planned swap leg and the quote it was confirmed on; both absent for a direct DAI burn. */
  swap?: SwapLeg
  swapCommit?: SwapCommit
  /** A USDC or USDT payout through the stablecoin withdrawal executor, in place of a swap leg. */
  stablecoin?: StablecoinLeg
  /** Laid over the record and the sdk options every sponsored burn shares. */
  record?: Partial<WithdrawalBurnFields>
  options?: Partial<WithdrawalOptions>
  /** Paid to the first prover of the burn's checkpoint, out of the burn. */
  proverTip?: bigint
}

/** What a sponsored burn hands the sdk, off the fields its record is seeded with. */
async function sponsoredExit(l1: PublicClient, tuple: OxideEnvTuple, input: SponsoredBurnInput) {
  const { recipient, amount, swap } = input
  const seed = { recipient, ...swapRecordFields(swap), ...input.record }
  const settles = input.options?.escrow
    ? withdrawalOptions(l1, tuple)
    : payoutOptions(l1, tuple, swap, input.stablecoin)
  return {
    l1Recipient: EthAddress.fromString(withdrawalRecipients(seed).release),
    amount: seed.rawAmount ?? amount.toString(),
    withdrawal: { ...settles, ...input.options },
    proverTip: input.proverTip,
  }
}

/**
 * One sponsored burn through {@link runBurn}, then the sponsor bookkeeping once mined. `mined` is
 * false for a burn left to the chain.
 */
export async function runSponsoredBurn(
  op: OperationHandle,
  deps: WithdrawKit,
  ctx: BurnContext,
  input: SponsoredBurnInput,
  onStage: (stage: WithdrawStage) => void,
): Promise<{ record: WithdrawalRecord; mined: boolean }> {
  const { sponsor, tuple } = ctx
  const { amount, swap, swapCommit } = input
  const payout = burnPayout({ swap, escrow: input.options?.escrow })
  const [exit, withdrawalFee, deployment] = await Promise.all([
    sponsoredExit(deps.session.page.chain.l1Client(), tuple, input),
    withdrawalExecutorFee(deps.session.page.chain, tuple, payout),
    currentDeployment(tuple, payout),
  ])

  const { record, result } = await runBurn({
    op,
    session: deps.session,
    record: {
      ...sponsoredRecord(deps, ctx, input, amount, {
        withdrawalFee,
        relayerTip: WITHDRAW_RELAYER_TIP,
        proverTip: exit.proverTip,
      }),
      deployment,
      ...swapRecordFields(swap, swapCommit),
      ...stablecoinRecordFields(input.stablecoin),
      ...input.record,
    },
    burn: (_record, onTxHash) => {
      onStage("proving")
      return deps.tokenService.exitToL1PrivateSponsored(exit.l1Recipient, exit.amount, sponsor, {
        operationId: op.operationId,
        onTxHash,
        userAccount: deps.account,
        useRawAmount: true,
        withdrawal: exit.withdrawal,
        proverTip: exit.proverTip,
      })
    },
    minedFigures: async (burned) => ({
      amount: burned.amount.toString(),
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
    }),
  })
  if (!result) return { record, mined: false }
  onStage("submitting")
  noteSponsoredMine(deps, sponsor)
  return { record, mined: true }
}

/** A sponsored burn mined: the subscription and the FPC's fuel are noted; nothing after the mine fails the burn. */
export function noteSponsoredMine(
  deps: Parameters<typeof noteSubscribed>[0] &
    Pick<AccountKit, "wallet" | "contractService"> & {
      session: Pick<WithdrawSession, "oweFpcRefuel">
    },
  sponsor: ClaimSponsorContext,
): void {
  bestEffortSync(
    "sponsorship.unnoted",
    () => {
      if (sponsor.subscribe) noteSubscribed(deps, sponsor.fpcAddress, sponsor.railId)
      deps.session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
    },
    undefined,
  )
}

/** This wallet's Oxide account and its secret: the one handed in, else the unlocked passkey secret. */
export async function sessionSwapRecoverer(
  session: {
    auth: Pick<WithdrawAuth, "getSecretKey">
    page: { chain: Pick<WithdrawChain, "l1Client"> }
  },
  tuple: OxideEnvTuple,
  secret?: Fr,
): Promise<SwapRecoverer> {
  const msk = secret ?? (await session.auth.getSecretKey())
  if (!msk) throw new WalletError("account.unlockWithPasskey")
  const account = await predictAccountAddress(
    session.page.chain.l1Client(),
    requireTupleField(tuple, "accountFactory") as Address,
    deriveBootstrapKey(msk).address,
  )
  return { account, secret: msk }
}
