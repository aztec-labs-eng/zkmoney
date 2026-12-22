import type { Address, Hex } from "viem"
import type {
  BridgeFill,
  BridgeInDepositLookup,
  BridgeInProviderId,
  BridgeInRecord,
} from "../../core/services/crossChain/types"
import { bridgeInPaying, type BridgeIns } from "./bridgeIns"
import { mayBeBridgedIn } from "./depositFunding"
import type { OriginChain } from "./bridgeInTracker"
import type { Database } from "../store/database"
import { bestEffort, WalletError } from "../errors"
import { task, within, type Task } from "../runtime/runtime"
import type { SipaDeposit, SipaDeposits } from "./sipaDeposits"
import { derived } from "../store/store"
import { rescale } from "../../utils/rescale"

export interface FillReader {
  fill(txHash: Hex, recipient: Address): Promise<BridgeFill | undefined>
}

export interface BridgeInRebuildDeps {
  db: Pick<Database, "write">
  deposits: Pick<SipaDeposits, "view" | "apply">
  bridgeIns: BridgeIns
  fills: FillReader | undefined
  provider(bridge: BridgeInProviderId): BridgeInDepositLookup | undefined
  origin: Pick<OriginChain, "token">
  listsChain(chainId: number): boolean
  listedSymbol(chainId: number, token: Address): string | undefined
  landingDecimals(token: Address): Promise<number>
  now: () => number
}

export const FILL_LOOKUP_GRACE_MS = 60 * 60_000

export const FILL_LOOKUP_WAIT_MS = 120_000

export const FUNDING_READS_PER_PASS = 10

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

async function bridgeInOf(
  deposit: SipaDeposit,
  fill: BridgeFill,
  deps: BridgeInRebuildDeps,
): Promise<Omit<BridgeInRecord, "id">> {
  const { originChainId: chainId } = fill
  const outputDecimals = await deps.landingDecimals(fill.token)
  const outputSymbol = deposit.fundingTokenSymbol ?? deposit.tokenSymbol
  const token = deps.listsChain(chainId)
    ? await deps.origin.token(chainId, fill.inputToken)
    : undefined
  const fee = token ? fill.inputAmount - rescale(fill.value, outputDecimals, token.decimals) : 0n
  return {
    originChainId: chainId,
    depositor: fill.depositor,
    recipient: deposit.sipaAddress,
    symbol: token ? deps.listedSymbol(chainId, fill.inputToken) ?? token.symbol : outputSymbol,
    inputAmount: (token ? fill.inputAmount : fill.value).toString(),
    outputAmount: fill.value.toString(),
    fee: (fee > 0n ? fee : 0n).toString(),
    inputDecimals: token?.decimals ?? outputDecimals,
    outputSymbol,
    outputDecimals,
    outputToken: fill.token,
    status: "filled",
    fillTxHash: deposit.fundingTxHash,
    startTime: deposit.startTime,
    endTime: deposit.startTime,
    replayed: true,
  }
}

export async function readFunding(
  deposit: SipaDeposit,
  deps: BridgeInRebuildDeps,
): Promise<"waiting" | undefined> {
  const { sipaAddress: address, fundingTxHash: hash } = deposit
  if (!deps.fills || !hash || deposit.funding === "plain") return undefined
  const fill = await deps.fills.fill(hash, address)
  const provider = fill && deps.provider(fill.provider)
  if (!deposit.funding) {
    if (!fill) {
      await deps.deposits.apply(address, { type: "fundingRead", funding: "plain" })
      return undefined
    }
    const rebuilt = await bridgeInOf(deposit, fill, deps)
    const lookupUntil = provider && (fill.deadline ?? deps.now()) + FILL_LOOKUP_GRACE_MS
    await deps.bridgeIns.ready
    await deps.db.write(async (w) => {
      await deps.bridgeIns.rebuild(rebuilt, w)
      const stamp = { type: "fundingRead", funding: "bridge" } as const
      await deps.deposits.apply(address, { ...stamp, ...(lookupUntil && { lookupUntil }) }, w)
    })
  }
  const rebuilt = bridgeInPaying(await deps.bridgeIns.all(), address)
  const asks = fill && provider && rebuilt && !rebuilt.originTxHash
  const found = asks ? await provider.statusById(fill.originChainId, fill.depositId) : undefined
  if (asks && (!found || found.status.status === "pending")) return "waiting"
  const origin =
    found?.status.status === "filled" && same(found.status.fillTxHash, hash)
      ? found.originTxHash
      : undefined
  await deps.db.write(async (w) => {
    if (rebuilt && origin)
      await deps.bridgeIns.apply(rebuilt.id, [{ type: "originRead", originTxHash: origin }], w)
    await deps.deposits.apply(address, { type: "fundingLookupEnded" }, w)
  })
  return undefined
}

function filledBy(bridged: readonly BridgeInRecord[], deposit: SipaDeposit) {
  const record = bridgeInPaying(bridged, deposit.sipaAddress)
  const { fundingTxHash: hash } = deposit
  return record?.fillTxHash && hash && same(record.fillTxHash, hash) ? record : undefined
}

function dueDeposits(
  deposits: readonly SipaDeposit[],
  bridged: readonly BridgeInRecord[],
  readsFills: boolean,
): SipaDeposit[] {
  return deposits.filter((d) => {
    if (!mayBeBridgedIn(d) || !d.fundingTxHash || d.funding === "plain") return false
    if (d.fundingLookupUntil !== undefined) return readsFills
    if (d.funding) return false
    return bridgeInPaying(bridged, d.sipaAddress) ? !!filledBy(bridged, d) : readsFills
  })
}

export function bridgeInRebuild(deps: BridgeInRebuildDeps): Task {
  const readOn = new Map<string, number>()
  let turn = 0
  const lastRead = (d: SipaDeposit) => readOn.get(d.sipaAddress) ?? 0
  const due = derived(
    [deps.deposits.view, deps.bridgeIns.list],
    (deposits, bridged) =>
      deposits.loaded &&
      bridged.hydrated &&
      dueDeposits(deposits.records, bridged.records, !!deps.fills).length > 0,
  )
  return task("bridgeInRebuild", {
    needs: {},
    when: due,
    every: 30_000,
    backoff: { baseMs: 30_000, maxMs: 600_000 },
    async run({ signal }) {
      const { records, loaded } = deps.deposits.view.get()
      if (!loaded) return
      const bridged = await within(deps.bridgeIns.all(), "bridge-ins", { signal })
      const pending = dueDeposits(records, bridged, !!deps.fills).sort(
        (a, b) => lastRead(a) - lastRead(b) || b.startTime - a.startTime,
      )
      let answered = 0
      let waiting = 0
      let reads = 0
      for (const deposit of pending) {
        if (signal.aborted) return
        const { sipaAddress: address } = deposit
        const expired = (deposit.fundingLookupUntil ?? Infinity) <= deps.now()
        const stamped = !deposit.funding && filledBy(bridged, deposit)
        const reading = !stamped && !expired
        if (reading && reads++ >= FUNDING_READS_PER_PASS) continue
        if (reading) readOn.set(address, ++turn)
        const work: Promise<unknown> = stamped
          ? deps.deposits.apply(address, { type: "fundingRead", funding: "bridge" })
          : expired
          ? deps.deposits.apply(address, { type: "fundingLookupEnded" })
          : readFunding(deposit, deps)
        const outcome = await bestEffort(
          "unknown",
          within(work, "bridge-in rebuild", { signal }).then((result) => ({ result })),
        )
        if (outcome?.result === "waiting") waiting++
        else if (outcome) answered++
      }
      if (answered || !pending.length) return undefined
      if (waiting) return { nextMs: FILL_LOOKUP_WAIT_MS }
      throw new WalletError("unknown", "every bridge-in rebuild read failed")
    },
  })
}
