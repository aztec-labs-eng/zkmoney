import assert from "node:assert/strict"
import { test } from "node:test"
import type { LinkSplit } from "@obsidion/mobile-engine/protocol"
import {
  splitStep,
  type SplitShareOffer,
  type SplitStep,
} from "../../../src/logic/links/splitSheet.ts"

const share = (name: string | undefined, n: number, paid = false) => ({
  ...(name !== undefined && { name }),
  shown: "$20.00",
  amount: "20",
  paid,
  requestId: `0x0${n}`,
})

/** Alice's dinner as the page reads it for Dave, who isn't on its list: Bob owes, Cara paid, one open place. */
const DINNER: LinkSplit = {
  id: "s1",
  reading: false,
  tag: "alice",
  note: "Dinner",
  total: "$80.00",
  people: 4,
  shares: [share("bob", 0), share("Cara", 1, true), share(undefined, 2)],
  choices: [0],
  paid: [{ name: "alice.zk.money" }, { name: "Cara" }],
  open: 2,
  requesterPin: "0x0a",
  signedIn: true,
}

/** The dinner once nobody can take an open place. */
const { open: __, ...withoutOpen } = DINNER

/** Share `n` of the dinner as the sheet offers it. */
const offer = (name: string | undefined, n: number, paid = false): SplitShareOffer => ({
  ...(name !== undefined && { name }),
  shown: "$20.00",
  paid,
  request: { id: `0x0${n}`, amount: "20", note: "Dinner", requesterPin: "0x0a", splitShare: true },
})

test("places the split link the page shows at its sheet's step", () => {
  const pick: SplitStep = {
    kind: "pick",
    choices: [offer("bob", 0)],
    paid: DINNER.paid!,
    open: offer(undefined, 2),
    ask: false,
    checking: false,
  }
  const { open: _, ...listed } = pick
  const cases: [LinkSplit | undefined, boolean, SplitStep][] = [
    [undefined, true, { kind: "reading" }],
    [{ id: "s1", reading: true, signedIn: true }, true, { kind: "reading" }],
    [
      { id: "s1", reading: false, refused: "unreadable", signedIn: true },
      true,
      { kind: "refused" },
    ],
    [{ id: "s1", reading: false, failed: true, signedIn: true }, true, { kind: "failed" }],
    [{ id: "s1", reading: false, missing: true, signedIn: true }, true, { kind: "missing" }],
    [DINNER, true, pick],
    // Until the page knows whether Dave paid a share, no share opens the pay sheet.
    [{ ...DINNER, checking: true }, true, { ...pick, checking: true }],
    [{ ...DINNER, sent: 2 }, true, { kind: "sent", share: offer(undefined, 2) }],
    // Bob's own share, which the list offers him alone.
    [
      { ...withoutOpen, own: true, paid: [], taken: 0 },
      true,
      { kind: "pay", share: offer("bob", 0) },
    ],
    // Open places that ask different amounts list each one, a paid one included.
    [
      { ...DINNER, places: [2, 1] },
      true,
      { ...listed, places: [offer(undefined, 2), offer("Cara", 1, true)] },
    ],
    // With no open place, someone not on the list asks the requester to add them.
    [withoutOpen, true, { ...listed, ask: true }],
    [{ ...DINNER, mine: true }, true, { kind: "mine" }],
    [{ ...DINNER, cancelled: true, choices: [], paid: [] }, true, { kind: "cancelled" }],
    [{ ...DINNER, settled: true, choices: [] }, true, { kind: "settled" }],
    // A phone signed out logs in as the account it remembers, else hands the link to the browser.
    [{ ...DINNER, signedIn: false }, true, { kind: "logIn" }],
    [{ ...DINNER, signedIn: false }, false, { kind: "noAccount" }],
    // Whether the split is paid or cancelled needs no account, so it shows before any sign-in.
    [{ ...DINNER, signedIn: false, settled: true }, false, { kind: "settled" }],
  ]
  for (const [view, remembered, step] of cases)
    assert.deepEqual(splitStep(view, { remembered }), step, JSON.stringify(view))
})

test("a split with no note pays its share with no message", () => {
  const { note: _, ...untitled } = DINNER
  const step = splitStep({ ...untitled, taken: 2 }, { remembered: true })
  assert.deepEqual(step, {
    kind: "pay",
    share: {
      shown: "$20.00",
      paid: false,
      request: { id: "0x02", amount: "20", requesterPin: "0x0a", splitShare: true },
    },
  })
})
