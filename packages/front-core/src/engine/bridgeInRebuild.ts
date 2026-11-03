import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { Address, Hex } from "viem"
import type { AcrossFill } from "../core/services/crossChain/acrossFill"
import type { BridgeInDepositLookup, BridgeInRecord } from "../core/services/crossChain/types"
import { logger } from "../utils/logger"
import { bridgeInPaying, mayBeBridgedIn, type BridgeIns } from "./bridgeIns"
import type { OriginChain } from "./bridgeInTracker"
import { task, within, type Task } from "./runtime"
import type { SipaDeposit, SipaDeposits } from "./sipaDeposits"

/** Reads a deposit's funding transaction on L1. Throws when the read fails. */
export interface FillReader {
  /** The bridge fill in `txHash` that paid `recipient`; undefined when none did. */
  fill(txHash: Hex, recipient: Address): Promise<AcrossFill | undefined>
}

export interface BridgeInRebuildDeps {
  /** The deposits read, and where each one's `funding` is stamped. */
  deposits: Pick<SipaDeposits, "view" | "apply">
  bridgeIns: BridgeIns
  fills: FillReader
  /** The profile's bridge provider; undefined where this build has none. */
  provider(): BridgeInDepositLookup | undefined
  /** Reads a token the provider does not list. */
  origin: Pick<OriginChain, "token">
  /** The symbol the profile lists for `token` on a bridge chain. */
  listedSymbol(chainId: number, token: Address): string | undefined
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** `amount` at `from` decimals, at `to` decimals. */
function rescale(amount: bigint, from: number, to: number): bigint {
  return to >= from ? amount * 10n ** BigInt(to - from) : amount / 10n ** BigInt(from - to)
}

/**
 * Reads whether a replayed deposit's funding was a bridge fill, stamps the answer once, and
 * rebuilds the bridge-in a fill finished from the fill and the provider's record. It reads the
 * origin chain only for a token the provider does not list, so the record starts and ends at the
 * fill's time. Nothing is saved while a read fails.
 */
export async function rebuildBridgeIn(
  deposit: SipaDeposit,
  deps: BridgeInRebuildDeps,
): Promise<BridgeInRecord | undefined> {
  const { sipaAddress: address, fundingTxHash: hash } = deposit
  if (!hash || deposit.funding === "transfer") return undefined
  const fill = await deps.fills.fill(hash, address)
  if (!deposit.funding)
    await deps.deposits.apply(address, {
      type: "fundingRead",
      funding: fill ? "bridge" : "transfer",
    })
  if (!fill) return undefined
  const { originChainId: chainId, depositId } = fill
  const provider = deps.provider()
  if (!provider) return undefined
  const found = await provider.statusById(chainId, depositId)
  if (found?.status.status !== "filled" || !same(found.status.fillTxHash, hash)) return undefined
  const token =
    (await provider.token(chainId, fill.inputToken)) ??
    (await deps.origin.token(chainId, fill.inputToken))
  const outputDecimals = deposit.tokenDecimals ?? DEFAULT_DECIMALS
  const fee = fill.inputAmount - rescale(fill.value, outputDecimals, token.decimals)
  return deps.bridgeIns.create({
    originTxHash: found.originTxHash,
    originChainId: chainId,
    depositor: fill.depositor,
    recipient: address,
    symbol: deps.listedSymbol(chainId, fill.inputToken) ?? token.symbol,
    inputAmount: fill.inputAmount.toString(),
    outputAmount: fill.value.toString(),
    fee: (fee > 0n ? fee : 0n).toString(),
    inputDecimals: token.decimals,
    outputSymbol: deposit.fundingTokenSymbol ?? deposit.tokenSymbol,
    outputDecimals,
    status: "filled",
    fillTxHash: hash,
    startTime: deposit.startTime,
    endTime: deposit.startTime,
    replayed: true,
  })
}

/**
 * Every 30 s while shown, reads each replayed deposit another device may have bridged in, until its
 * funding is known a plain transfer or its bridge-in is rebuilt. A pass where every lookup failed backs off.
 */
export function bridgeInRebuild(deps: BridgeInRebuildDeps): Task {
  return task("bridgeInRebuild", {
    needs: {},
    every: 30_000,
    backoff: { baseMs: 30_000, maxMs: 600_000 },
    async run({ signal }) {
      const { records, loaded } = deps.deposits.view.get()
      if (!loaded) return
      const bridged = await within(deps.bridgeIns.all(), "bridge-ins", { signal })
      const due = records.filter(
        (d) =>
          mayBeBridgedIn(d) &&
          d.fundingTxHash &&
          d.funding !== "transfer" &&
          !bridgeInPaying(bridged, d.sipaAddress),
      )
      if (!due.length) return
      // One at a time: a public RPC rate-limits a burst of receipt reads.
      const failed: unknown[] = []
      for (const deposit of due) {
        if (signal.aborted) return
        try {
          await within(rebuildBridgeIn(deposit, deps), "bridge-in rebuild", { signal })
        } catch (reason) {
          logger.warn("[bridgeInRebuild] lookup failed:", reason)
          failed.push(reason)
        }
      }
      if (failed.length === due.length) throw failed[0]
    },
  })
}
