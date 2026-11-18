/**
 * Split bill: people added by @tag or by name split the total with the requester, equally or by
 * custom amounts, and Create request hands the split over in cents with the ways a name's link shows.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createPayDetails,
  memoryBackend,
  openDatabase,
  type PayDetailsStore,
} from "@obsidion/front-core"
import { SplitBill } from "../../../src/features/requests/splits/SplitBill/SplitBill"
import copy from "../../../src/features/requests/splits/SplitBill/SplitBill.copy"
import type { NewSplit } from "../../../src/features/requests/splits/splitSave"
import { closeSession } from "../../../src/session/session"
import { openTestSession } from "../../support/session"

const PRIYA = "priya"
const ALEX = "Alex Smith"

/** React's value tracker swallows a plain `input.value = x`; go through the native setter. */
function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

let root: Root
let container: HTMLDivElement
let store: PayDetailsStore
const create = vi.fn(async (_split: NewSplit) => ({ index: 0, unsent: [] }))
const onCreated = vi.fn()

async function render(total: number | null = 60) {
  await act(async () =>
    root.render(
      <SplitBill
        total={total}
        note="Dinner"
        payDetails={store}
        ways={undefined}
        onChooseWays={() => {}}
        onNeedAmount={() => {}}
        create={create}
        onCreated={onCreated}
      />,
    ),
  )
}

const addField = () =>
  container.querySelector<HTMLInputElement>(`[placeholder="${copy.addPlaceholder}"]`)!

function button(text: string) {
  const found = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === text)
  if (!found) throw new Error(`no button ${text}`)
  return found
}

async function add(value: string) {
  await act(async () => typeInto(addField(), value))
  await act(async () => button(copy.add).click())
}

/** Who pays and what, as the equal split lists them. */
const amounts = () =>
  Array.from(container.querySelectorAll(".zkm-settings-row"))
    .map((row) => [
      row.querySelector(".zkm-settings-row__label")?.textContent,
      row.querySelector("[class*=amount]")?.textContent,
    ])
    .filter(([, amount]) => amount !== undefined)

describe("SplitBill", () => {
  beforeEach(async () => {
    localStorage.clear()
    create.mockClear()
    onCreated.mockClear()
    store = createPayDetails({ db: openDatabase(memoryBackend()) })
    await store.apply({
      type: "found",
      version: 1,
      lastId: 2,
      methods: [
        { id: 1, kind: "revolut", handle: "@joe" },
        { id: 2, kind: "venmo", handle: "@joe" },
      ],
    })
    openTestSession({ payDetails: store })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await render()
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    closeSession()
  })

  it("splits the bill equally with a tag and a name, and creates it in cents", async () => {
    await add(`@${PRIYA}`)
    await add(ALEX)
    expect(amounts()).toEqual([
      [copy.you, "$20.00"],
      [`@${PRIYA}`, "$20.00"],
      [ALEX, "$20.00"],
    ])
    expect(container.textContent).toContain(copy.inZkMoney)
    expect(container.textContent).toContain(copy.ownLink)
    await act(async () => button(copy.create).click())
    expect(create).toHaveBeenCalledWith({
      note: "Dinner",
      mineCents: 2000,
      shares: [
        { payer: { tag: PRIYA }, cents: 2000 },
        { payer: { name: ALEX }, cents: 2000 },
      ],
      ways: [1, 2],
    })
    expect(onCreated).toHaveBeenCalledWith({ index: 0, unsent: [] })
  })

  it("refuses custom amounts that add up to more than the bill", async () => {
    await add(ALEX)
    await act(async () => button(copy.custom).click())
    const input = container.querySelector<HTMLInputElement>("input[inputmode=decimal]")!
    await act(async () => typeInto(input, "75"))
    expect(container.textContent).toContain(copy.errors.tooMuch)
    expect(button(copy.create).disabled).toBe(true)
  })

  it("keeps someone from being added twice", async () => {
    await add(ALEX)
    await add(ALEX)
    expect(container.textContent).toContain(copy.refusals.already)
    expect(amounts()).toHaveLength(2)
  })
})
