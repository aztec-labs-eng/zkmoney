/**
 * A pot's public numbers, read from its link alone: no wallet, no key prompt. Every add to a pot that
 * saves is a portal deposit on L1 under an arrival commitment the link derives, so what it raised is
 * the sum of those deposits at the vault's share price. A DAI pot's adds are notes, which a PXE of the
 * card's own reads with the link's keys.
 */
import { useEffect, useState } from "react"
import type { AztecNode } from "@aztec/aztec.js/node"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { PaylinkService, type PaylinkParams } from "@obsidion/sdk"
import {
  readSavingsPrice,
  readSavingsVault,
  savingsValue,
  scanPotArrivals,
} from "@obsidion/front-core"
import type { Address } from "viem"
import { getConfig } from "../../config/env"
import { getAssetTuple, l1PublicClient } from "../../config/oxideTuple"

/** How often an open card reads again. */
export const POT_CARD_REFRESH_MS = 10_000
/** Scan calls one read makes at most, so a cold start catches up to the head in one read. */
const SCAN_CALLS_PER_READ = 20

export interface PotCardNumbers {
  /** Everything ever added, in DAI base units at today's share price. */
  raised: bigint
  contributions?: number
  apy?: number
}

interface ScanState {
  commitments: `0x${string}`[]
  scanFrom: bigint
  /** Shares per inbox index: blocks past the last final one are scanned again. */
  seen: Map<bigint, bigint>
}

/** Reads a pot's numbers, keeping its scan cursor so each later read asks only for new blocks. */
export function createPotCardReader(params: PaylinkParams) {
  let state: ScanState | undefined
  return async function read(): Promise<PotCardNumbers> {
    const config = getConfig()
    const client = l1PublicClient(config)
    const portal = params.potArrivalPortal!.toString() as Address
    if (!state) {
      const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkSplit)
      const view = await PaylinkService.splitArrivalView(params, artifact)
      const tuple = await getAssetTuple(config, "sUSDS")?.catch(() => undefined)
      state = {
        commitments: view.commitments.map((c) => c.toString() as `0x${string}`),
        scanFrom: BigInt(tuple?.deployedAtBlock ?? 0),
        seen: new Map(),
      }
    }
    const scanned = state
    const price = readSavingsVault(client, portal).then((vault) =>
      readSavingsPrice(client, vault, { l1ChainId: config.l1ChainId }),
    )
    for (let call = 0; call < SCAN_CALLS_PER_READ; call++) {
      const from = scanned.scanFrom
      const scan = await scanPotArrivals(client, {
        portal,
        commitments: scanned.commitments,
        fromBlock: from,
      })
      for (const a of scan.arrivals) scanned.seen.set(a.leafIndex, a.amount)
      scanned.scanFrom = scan.scanFrom
      if (scan.scanFrom === from) break
    }
    const shares = [...scanned.seen.values()].reduce((a, b) => a + b, 0n)
    const { sharePrice, apy } = await price
    return { raised: savingsValue(shares, sharePrice), contributions: scanned.seen.size, apy }
  }
}

function createReader(params: PaylinkParams, node?: AztecNode): () => Promise<PotCardNumbers> {
  if (params.potArrivalPortal) return createPotCardReader(params)
  const opened = import("./potLedgerReader").then((m) => m.openPotLedgerReader(params, node))
  opened.catch(() => {})
  return async () => (await opened)()
}

/** A pot's numbers, read now and every {@link POT_CARD_REFRESH_MS} while mounted; `node`: the wallet's, if any. */
export function usePotCard(
  params: PaylinkParams | undefined,
  node?: AztecNode,
): {
  numbers?: PotCardNumbers
  error?: string
} {
  const [numbers, setNumbers] = useState<PotCardNumbers>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!params) return
    const read = createReader(params, node)
    let live = true
    let running = false
    const tick = () => {
      if (running) return
      running = true
      read()
        .then((next) => {
          if (!live) return
          setNumbers(next)
          setError(undefined)
        })
        .catch((e: unknown) => {
          console.warn("[pot-card] read failed", e)
          if (live) setError(e instanceof Error ? e.message : String(e))
        })
        .finally(() => {
          running = false
        })
    }
    tick()
    const timer = setInterval(tick, POT_CARD_REFRESH_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [params, node])
  return { numbers, ...(error && { error }) }
}
