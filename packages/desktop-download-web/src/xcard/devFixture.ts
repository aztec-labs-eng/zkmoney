/**
 * Development states for the card on `vite`: /xcard/donate/?fixture=<state> with loading, ready,
 * missing, unavailable, lookup-unavailable or slow-link, and ?demo=1 for a total that loads at $12,430, then gains $50,
 * $100 and $500, the last passing $13,000, one read every 3 s (main.ts). On `vite` and PR previews only.
 */
import type { CardSource, Donation } from "./cardSource"

const DONATION: Donation = {
  link: {
    recipient: "0x000000000000000000000000000000000000dEaD",
    title: "SEAL",
    terms:
      "https://initiatives.thedao.fund/initiative/seal-intel-scaling-blockchain-threat-intelligence-enhancing",
  },
  decimals: 18,
}

const dollars = (n: number) => BigInt(n) * 10n ** 18n

export function fixtureSource(state: string | null): CardSource {
  const never = new Promise<never>(() => undefined)
  const demo = [
    { total: dollars(12_430), count: 213 },
    { total: dollars(12_480), count: 214 },
    { total: dollars(12_580), count: 215 },
    { total: dollars(13_080), count: 216 },
  ]
  let reads = 0
  return {
    donation: async () => {
      if (state === "slow-link") return never
      if (state === "lookup-unavailable") throw new Error("fixture: the Aztec node is down")
      return state === "missing" ? undefined : DONATION
    },
    total: async () => {
      if (state === "loading") return never
      if (state === "unavailable") throw new Error("fixture: the L1 RPC is down")
      if (state === "demo") return demo[Math.min(reads++, demo.length - 1)]!
      return { total: dollars(12_480), count: 214 }
    },
  }
}
