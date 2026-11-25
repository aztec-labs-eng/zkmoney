/**
 * Development states for the card, on `vite` and PR previews only (main.ts):
 * /xcard/donate/?fixture=loading|missing|unavailable|lookup-unavailable, any other value for a
 * ready total, and ?demo=1 for a total that gains $50, $100 and $500, the last passing $13,000.
 */
import type { CardSource } from "./cardSource"

const DEMO = [12_430, 12_480, 12_580, 13_080]

export function fixtureSource(state: string): CardSource {
  let reads = 0
  return {
    donation: async () => {
      if (state === "loading") return new Promise<never>(() => undefined)
      if (state === "lookup-unavailable") throw new Error("fixture: the config profile is down")
      if (state === "missing") return undefined
      return {
        link: {
          recipient: "0x000000000000000000000000000000000000dEaD",
          title: "SEAL",
          terms:
            "https://initiatives.thedao.fund/initiative/seal-intel-scaling-blockchain-threat-intelligence-enhancing",
        },
        decimals: 18,
      }
    },
    total: async () => {
      if (state === "unavailable") throw new Error("fixture: the L1 RPC is down")
      const read = state === "demo" ? Math.min(reads++, DEMO.length - 1) : 1
      return { total: BigInt(DEMO[read]!) * 10n ** 18n, count: 213 + read }
    },
  }
}
