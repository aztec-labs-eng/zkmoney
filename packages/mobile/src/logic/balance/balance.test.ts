import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineBalance } from "@obsidion/mobile-engine/protocol"
import { heroBalance } from "./balance.ts"

const FIGURE: EngineBalance = {
  atomic: "25750000000000000000",
  decimals: 18,
  symbol: "DAI",
  complete: true,
  syncing: false,
  progress: null,
  updating: false,
}
const SETTLED = {
  figure: "$25.75",
  incomplete: false,
  syncing: false,
  percent: null,
  updating: false,
}

test("the hero shows what the page says of its figure", () => {
  const cases: [what: string, EngineBalance | undefined, ReturnType<typeof heroBalance>][] = [
    [
      "no figure yet",
      undefined,
      { incomplete: false, syncing: false, percent: null, updating: false },
    ],
    ["a figure read at this launch", FIGURE, SETTLED],
    ["an earlier launch's figure", { ...FIGURE, updating: true }, { ...SETTLED, updating: true }],
    [
      "a figure that may lack a deposit",
      { ...FIGURE, complete: false },
      { ...SETTLED, incomplete: true },
    ],
    [
      "the boot sync, before its total is known",
      { ...FIGURE, syncing: true },
      { ...SETTLED, syncing: true },
    ],
    [
      "the boot sync's share done",
      { ...FIGURE, syncing: true, progress: 0.426 },
      { ...SETTLED, syncing: true, percent: 43 },
    ],
    [
      "funds on their way",
      { ...FIGURE, arriving: { atomic: "12000000000000000000", decimals: 18 } },
      { ...SETTLED, arriving: "$12.00" },
    ],
  ]
  for (const [what, balance, hero] of cases) assert.deepEqual(heroBalance(balance), hero, what)
})
