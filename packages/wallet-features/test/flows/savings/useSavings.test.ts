// @vitest-environment jsdom
import {
  createCatchUp,
  createMilestones,
  memoryStore,
  type SavingsLine,
  type SavingsLineFigures,
  type Session,
} from "@obsidion/front-core/headless"
import { SessionSource } from "@obsidion/front-core/react"
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import { useSavings } from "../../../src/flows/savings/useSavings"
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const FIGURES = { position: null } as unknown as SavingsLineFigures

let root: Root | undefined
afterEach(() => act(() => root?.unmount()))

/** `useSavings` in a session holding `lines`, read through the session holder a front mounts. */
async function render(lines: readonly SavingsLineFigures[]) {
  const milestones = createMilestones({ catchUp: createCatchUp(), sinceLoad: () => 0 })
  const savingsLine = memoryStore<SavingsLine>({ lines, hydrated: true, sharesReadAt: new Map() })
  const session = { milestones, savingsLine: savingsLine.readonly } as unknown as Session
  const seen: { savings?: ReturnType<typeof useSavings> } = {}
  function Probe() {
    seen.savings = useSavings()
    return null
  }
  root = createRoot(document.createElement("div"))
  const holder = memoryStore<Session | null>(session).readonly
  await act(async () =>
    root!.render(createElement(SessionSource, { value: holder }, createElement(Probe))),
  )
  return { milestones, seen }
}

describe("useSavings", () => {
  it.each([
    ["a line", [FIGURES], true],
    ["no line", [], false],
  ])(
    "waits for the first balance, then shows Savings to an account with %s: %s",
    async (_, lines, shown) => {
      const { milestones, seen } = await render(lines)
      expect(seen.savings?.available).toBe(false)

      await act(async () => milestones.mark("firstBalance"))

      expect(seen.savings?.available).toBe(shown)
      expect(seen.savings?.lines).toEqual(lines)
    },
  )
})
