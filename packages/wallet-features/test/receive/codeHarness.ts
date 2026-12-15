/** Receive's code over memory: a ready address per read, mints it records, and payments the test marks. */
import {
  createReceiveCodes,
  memoryBackend,
  openDatabase,
  type MintedRequestLink,
} from "@obsidion/front-core/headless"
import { parseUnits } from "viem"
import type { CodeDeps, ReadyAddress } from "../../src/receive/receiveCode"

export const addr = (n: number): ReadyAddress["address"] => `0x${n.toString(16).padStart(40, "0")}`

/** A code's amount, in base units of the 18-decimal token the harness mints in. */
export const codeAmount = (whole: number) => (BigInt(whole) * 10n ** 18n).toString()

let seq = 0
/** With `requester`, each code is minted for the account's address then. */
export function harness(ready: Array<ReadyAddress | null> = [], requester?: string) {
  ++seq
  const db = openDatabase(memoryBackend())
  const cancelled: string[] = []
  const listed: string[] = []
  const minted: Array<{ amountInput: string; sipaAddress?: ReadyAddress["address"] }> = []
  const paidIds = new Set<string>()
  const deps: CodeDeps = {
    codes: createReceiveCodes({ db, legacy: db }),
    id: "test.river",
    requester,
    readyAddress: async () => ready.shift() ?? null,
    mint: async (args) => {
      minted.push(args)
      const id = `0x${seq}${minted.length}`
      return {
        url: `https://wallet.test/pay/river#${id}`,
        row: {
          id,
          amountAtomic: parseUnits(args.amountInput || "0", 18).toString(),
          tokenDecimals: 18,
          expiresAt: args.now + args.durationMs,
          requesterAddress: deps.requester,
        },
        note: args.noteInput || undefined,
      } as MintedRequestLink
    },
    cancel: async (id: string) => cancelled.push(id),
    list: async (id: string) => listed.push(id),
    paid: async (code) => paidIds.has(code.requestId),
  }
  return { deps, cancelled, listed, paidIds, minted }
}
