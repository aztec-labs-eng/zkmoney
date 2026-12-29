/** The split page's screen state: its sheets, a command in flight, and the shares sent again. */
import { expect, it } from "vitest"
import {
  openSplitPageFlow,
  splitPageTransition,
  type SplitPageState,
} from "../../../src/flows/splits/splitPageFlow"
import type { SplitSession } from "../../../src/flows/splits/splits"

const idle: SplitPageState = { unsent: [1, 3], busy: false }

it("keeps the open sheet while its command runs, and closes it once the command lands", () => {
  const open = splitPageTransition(idle, { type: "open", sheet: { kind: "confirm", share: 2 } })
  const busy = splitPageTransition(open, { type: "busy" })
  expect(splitPageTransition(busy, { type: "close" })).toBe(busy)
  expect(splitPageTransition(busy, { type: "open", sheet: { kind: "cancel" } })).toBe(busy)
  expect(splitPageTransition(busy, { type: "done" })).toEqual({ ...idle, sheet: undefined })
})

it("keeps the sheet open on a failure, so the user can try again or close it", () => {
  const open = splitPageTransition(idle, { type: "open", sheet: { kind: "cancel" } })
  const failed = splitPageTransition(splitPageTransition(open, { type: "busy" }), {
    type: "failed",
    failed: { kind: "cancel" },
  })
  expect(failed).toMatchObject({
    busy: false,
    failed: { kind: "cancel" },
    sheet: { kind: "cancel" },
  })
  expect(splitPageTransition(failed, { type: "close" })).toEqual(idle)
})

it("holds the failure's code when a confirm fails, so the sheet can say why", async () => {
  const session = {
    auth: { getSecretKey: async () => undefined },
    wallet: { ready: async () => ({ networkId: "0x" + "e1".repeat(20) }) },
  } as unknown as SplitSession
  const flow = openSplitPageFlow({ session, index: 0, unsent: [] }, () => ({ cancelled() {} }))
  flow.openConfirm(1)
  await flow.confirm()
  expect(flow.state.get()).toMatchObject({
    busy: false,
    sheet: { kind: "confirm", share: 1 },
    failed: { kind: "confirm", code: "wallet.notReady" },
  })
})

it("drops a share from the unsent ones once its request reaches the payer", () => {
  const busy = splitPageTransition(idle, { type: "busy" })
  expect(splitPageTransition(busy, { type: "sent", share: 3 })).toEqual({
    unsent: [1],
    busy: false,
  })
})
