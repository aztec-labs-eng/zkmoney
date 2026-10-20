/**
 * Unstake for the browser. The staking account signs a zero-fee UserOp; a private L2 broadcast hands it to oxide's
 * relayer, which runs it inside the stake escrow factory with the escrow that sells and deposits back. When nothing is
 * free, a burn of private DAI pays for the UserOp that joins the exit queue instead. Queued parts finish on their own;
 * this wallet also posts a finish when it sees one waiting.
 */
import { NO_FROM } from "@aztec/aztec.js/account"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  assetsToDai,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  encodeFinishRun,
  encodeUnstakeRun,
  immediateL1OperationCalls,
  nextOperationId,
  readExitDelays,
  readReleasableExits,
  readStakeEscrowSettings,
  registerBroadcaster,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import {
  UnstakeStorage,
  buildPaidCallBurn,
  deriveStakingBootstrapKey,
  loadArgs,
  prepareUnstake,
  readPaidFinishes,
  readTrancheStates,
  rescanUnstakes,
  settleUnstake,
  tupleField,
  unstakeRecordOf,
  type UnstakeDeps,
  type UnstakeQuote,
  type UnstakeRecord,
  type UnstakeTrancheState,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { formatUnits, erc4626Abi, type Address, type Hex } from "viem"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { fpcFundingCut } from "../fees/fpcFundingCut"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { claimSponsorContext, noteSubscribed } from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { runOperation, type OperationHandle } from "../operations/operations"
import { noteSponsoredMine, runBurn, withdrawalOptions } from "../withdraw/withdrawGateway"
import { usdAtomicFloor } from "../../ui/format"
import { unstakeWaitDays } from "./unstakeCopy"

/** A finish this wallet posts again only after this long, if the bot has not run it. */
const BACKUP_FINISH_EVERY_MS = 6 * 60 * 60_000
/** How far back a restored wallet looks for its unstakes. */
const RESCAN_BLOCKS = 600_000n

export type UnstakeStage = "building" | "proving" | "submitting"

/** The vault's price moved between the review and the confirm; the sheet shows the new figures. */
export class UnstakeQuoteChangedError extends Error {
  constructor(readonly quote: UnstakeQuote) {
    super("The unstake's price changed. Review the new figures and confirm again.")
  }
}

/** An unstake as the UI shows it. */
export interface UnstakeView {
  record: UnstakeRecord
  tranches: Map<Address, UnstakeTrancheState>
}

export interface UnstakeSourceDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  tokenService: TokenService
}

export interface UnstakeSource {
  /** The vault's figures that turn a dollar amount into shares. */
  context(): Promise<{ shares: bigint; assets: bigint; daiPerShare: bigint }>
  quote(shares: bigint): Promise<UnstakeQuote>
  unstake(
    shares: bigint,
    confirmed: UnstakeQuote,
    onStage: (stage: UnstakeStage) => void,
  ): Promise<UnstakeRecord>
  /** Sends a slow unstake again at the same UserOp nonce: at most one of the two runs. */
  retry(id: string): Promise<UnstakeRecord>
  /** Settles every open unstake and reads where its queued parts stand. */
  sync(): Promise<UnstakeView[]>
  /** The least days a queued part waits, from the vault's rollup and governance. */
  waitDays(): Promise<number | undefined>
}

let storage: UnstakeStorage | undefined
const unstakeStore = () => (storage ??= new UnstakeStorage(webStorage))

export function createUnstakeSource(
  deps: UnstakeSourceDeps,
  tuple: OxideEnvTuple,
  stakingAccount: () => Promise<Address>,
): UnstakeSource {
  const config = getConfig()
  const client = l1PublicClient(config)
  const factory = tupleField(tuple, "stakeEscrowFactory")
  const vault = tupleField(tuple, "stakeVault")
  const lastBackup = new Map<string, number>()
  let rescanned = false

  const secret = async () => {
    const msk = await getAuthService().getSecretKey()
    if (!msk) throw new Error("Unlock your wallet with your passkey and try again.")
    return msk
  }

  const unstakeDeps = async (): Promise<UnstakeDeps> => {
    const msk = await secret()
    const bootstrap = deriveStakingBootstrapKey(msk)
    return {
      client,
      tuple,
      stakingAccount: await stakingAccount(),
      bootstrap,
      masterSecret: msk,
      recipient: deps.account.getAddress(),
      recoveryAccount: bootstrap.address,
      cutOf: (portal) => fpcFundingCut(client, portal),
    }
  }

  const context: UnstakeSource["context"] = async () => {
    const ONE = 10n ** 18n
    const [shares, perShare, settings] = await Promise.all([
      stakingAccount().then((account) =>
        client.readContract({
          address: vault,
          abi: erc4626Abi,
          functionName: "balanceOf",
          args: [account],
        }),
      ),
      client.readContract({
        address: vault,
        abi: erc4626Abi,
        functionName: "previewRedeem",
        args: [ONE],
      }),
      readStakeEscrowSettings(client, factory),
    ])
    const daiPerShare = await assetsToDai(client, settings.priceOracle, perShare)
    return { shares, assets: (shares * perShare) / ONE, daiPerShare }
  }

  const quote: UnstakeSource["quote"] = async (shares) =>
    (await prepareUnstake(await unstakeDeps(), shares)).quote

  /** The private broadcast that hands the UserOp's run to oxide's relayer, sponsored as a stake's burn is. */
  const broadcast = async (calldata: Hex, target: Address, operationId: string) => {
    const broadcaster = await registerBroadcaster(
      deps.wallet,
      deps.contractService,
      tupleField(tuple, "l2Broadcaster"),
    )
    const innerCalls = await immediateL1OperationCalls(broadcaster, {
      target,
      calldata,
      payoutToken: tupleField(tuple, "token"),
    })
    const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
    const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor
    const user = deps.account.getAddress()
    const common = { fpcAddress, fpcArtifact, railId, policy, user, innerCalls, classWitnesses: [] }
    const payload = subscribe
      ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
      : await buildClaimSponsorPayload(common)
    const { receipt } = await deps.wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [user],
      fee: claimFpcSponsoredFee(policy, innerCalls),
      operationId,
    })
    if (subscribe) noteSubscribed(deps.account, fpcAddress, railId)
    maybeRefuelFpc({
      wallet: deps.wallet,
      contractService: deps.contractService,
      fpc: { address: fpcAddress, artifact: fpcArtifact },
    })
    return receipt.txHash.toString()
  }

  const send = async (
    op: OperationHandle,
    shares: bigint,
    onStage: (stage: UnstakeStage) => void,
    confirmed?: UnstakeQuote,
    retryOf?: UnstakeRecord,
  ): Promise<UnstakeRecord> => {
    onStage("building")
    const unstake = await unstakeDeps()
    const prepared = await prepareUnstake(unstake, shares)
    if (confirmed && prepared.quote.nowDai < confirmed.minNowDai)
      throw new UnstakeQuoteChangedError(prepared.quote)
    if (retryOf && prepared.op.nonce.toString() !== retryOf.userOp.nonce) {
      throw new Error("This unstake already went through or was replaced.")
    }
    const store = unstakeStore()
    await store.load()
    const scanFrom = await client.getBlockNumber()
    let record = unstakeRecordOf(prepared, {
      id: op.operationId,
      stakingAccount: unstake.stakingAccount,
      factory,
      scanFrom,
    })
    await store.put(record)

    if (!prepared.quote.paid) {
      onStage("proving")
      const l2TxHash = await broadcast(
        encodeUnstakeRun(prepared.op, prepared.leg.args),
        factory,
        op.operationId,
      )
      record = await store.put({ ...record, phase: "sent", l2TxHash })
      onStage("submitting")
      return record
    }

    const paid = prepared.quote.paid
    const burnTo = buildPaidCallBurn(
      {
        broadcaster: await registerBroadcaster(
          deps.wallet,
          deps.contractService,
          tupleField(tuple, "l2Broadcaster"),
        ),
        tuple,
        masterSecret: unstake.masterSecret,
        from: deps.account.getAddress(),
        stakingAccount: unstake.stakingAccount,
        recoveryAccount: unstake.recoveryAccount,
      },
      prepared,
    )
    const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
    const options = await withdrawalOptions(tuple)
    const token = await deps.tokenService.fetchTokenInformation()
    const { record: burn } = await runBurn({
      op,
      wallet: deps.wallet,
      record: {
        recipient: prepared.leg.escrow,
        recipientProvenance: "saved-recipient",
        recipientAlias: "Unstaking",
        amount: formatUnits(paid.amount, DEFAULT_DECIMALS),
        rawAmount: paid.amount.toString(),
        relayerTip: paid.releaseTip.toString(),
        fpcFundingCut: paid.sourceCut.toString(),
        tokenSymbol: token.symbol,
        phase: "submitting",
        startTime: Date.now(),
        deployment: { portal: tuple.portal as Hex, l2Token: tuple.l2Token },
      } satisfies Omit<WithdrawalRecord, "localId" | "operationId">,
      burn: () => {
        onStage("proving")
        return deps.tokenService.exitToL1PrivateSponsored(
          burnTo.escrowOptions.escrow,
          paid.amount.toString(),
          sponsor,
          {
            operationId: op.operationId,
            userAccount: deps.account,
            useRawAmount: true,
            withdrawal: { ...options, escrow: burnTo.escrowOptions },
          },
        )
      },
    })
    noteSponsoredMine(deps, sponsor, "unstake")
    onStage("submitting")
    return store.put({ ...record, phase: "sent", withdrawalLocalId: burn.localId })
  }

  const unstake: UnstakeSource["unstake"] = (shares, confirmed, onStage) =>
    runOperation(
      {
        operationId: nextOperationId("withdraw"),
        flow: "unstake",
        summary: `Unstake ${usdAtomicFloor(confirmed.nowDai + confirmed.laterDaiToday)}`,
      },
      (op) => send(op, shares, onStage, confirmed),
    )

  const retry: UnstakeSource["retry"] = async (id) => {
    const store = unstakeStore()
    await store.load()
    const record = store.get(id)
    if (!record) throw new Error("This unstake is no longer on this device.")
    const shares = record.legs.reduce((sum, leg) => sum + BigInt(leg.shares), 0n)
    const next = await runOperation(
      { operationId: nextOperationId("withdraw"), flow: "unstake", summary: "Unstake again" },
      (op) => send(op, shares, () => {}, undefined, record),
    )
    await store.put({ ...record, phase: "failed", failure: "replaced" })
    return next
  }

  const sync: UnstakeSource["sync"] = async () => {
    const store = unstakeStore()
    await store.load()
    const msk = await getAuthService().getSecretKey()
    if (!msk) return store.list().map((record) => ({ record, tranches: new Map() }))
    const settleDeps = {
      client,
      portal: tupleField(tuple, "portal"),
      masterSecret: msk,
      recipient: deps.account.getAddress(),
      claimer: async () => deps.tokenService,
    }
    if (!rescanned) {
      rescanned = true
      const head = await client.getBlockNumber()
      const known = new Set(store.list().flatMap((r) => r.legs.map((l) => l.escrow.toLowerCase())))
      const found = await rescanUnstakes(
        {
          ...settleDeps,
          factory,
          stakingAccount: await stakingAccount(),
          fromBlock: head > RESCAN_BLOCKS ? head - RESCAN_BLOCKS : 0n,
        },
        known,
      ).catch((err) => {
        console.warn("[unstake] rescan failed:", err)
        return []
      })
      for (const record of found) await store.put(record)
    }
    for (const record of store.list()) {
      if (record.phase === "sending" || record.phase === "failed") continue
      if (record.legs.every((leg) => leg.settled)) continue
      const { record: next, claimError } = await settleUnstake(record, settleDeps).catch(
        (err: unknown) => ({
          record,
          claimError: err,
        }),
      )
      if (claimError) console.warn("[unstake] a deposit is not claimable yet:", claimError)
      if (JSON.stringify(next) !== JSON.stringify(record)) await store.put(next)
    }
    const records = store.list()
    const tranches = await readTrancheStates(
      client,
      tupleField(tuple, "stakeExitQueue"),
      records,
    ).catch(() => new Map<Address, UnstakeTrancheState>())
    await postBackupFinish(records).catch((err) =>
      console.warn("[unstake] backup finish failed:", err),
    )
    return records.map((record) => ({ record, tranches }))
  }

  /** Posts a finish for this wallet's paid parts the bot has not run: no prompt, at most every few hours. */
  const postBackupFinish = async (records: UnstakeRecord[]) => {
    const finisher = tuple.stakeQueueFinisher as Address | undefined
    const rules = tuple.stakeRuleAllocator as Address | undefined
    if (!finisher || !rules) return
    const asset = await client.readContract({
      address: vault,
      abi: erc4626Abi,
      functionName: "asset",
    })
    const paidOut = await readPaidFinishes(client, asset, records)
    const releases = await readReleasableExits(client, rules)
    const waiting = records.flatMap((r) =>
      r.legs.filter((l) => l.kind === "finish" && !l.settled).map((l) => loadArgs(l.args)),
    )
    const escrows = releases.length > 0 ? waiting : paidOut
    if (escrows.length === 0) return
    const key = escrows.map((e) => e.nonce).join(",")
    if (Date.now() - (lastBackup.get(key) ?? 0) < BACKUP_FINISH_EVERY_MS) return
    lastBackup.set(key, Date.now())
    await broadcast(encodeFinishRun(releases, escrows), finisher, nextOperationId("withdraw"))
  }

  let wait: Promise<number | undefined> | undefined
  const waitDays: UnstakeSource["waitDays"] = () => {
    const rules = tuple.stakeRuleAllocator as Address | undefined
    if (!rules) return Promise.resolve(undefined)
    wait ??= readExitDelays(client, rules).then(
      (delays) => unstakeWaitDays(delays.effective),
      () => {
        wait = undefined
        return undefined
      },
    )
    return wait
  }

  return { context, quote, unstake, retry, sync, waitDays }
}
