/**
 * How they can pay: the request shows every saved way until some are picked, a check drops or adds
 * one, and a saved or removed way publishes the account's whole record and updates the pick.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createPayDetails,
  memoryBackend,
  openDatabase,
  type PayDetails,
  type PayDetailsStore,
} from "@obsidion/front-core"

import { HowTheyCanPay } from "../../../src/features/requests/HowTheyCanPay/HowTheyCanPay"
import copy from "../../../src/features/requests/HowTheyCanPay/HowTheyCanPay.copy"
import formCopy from "../../../src/features/requests/PayMethodForm/PayMethodForm.copy"

const DETAILS: PayDetails = {
  lastId: 5,
  methods: [
    { id: 1, kind: "iban", name: "Ada Lovelace", iban: "DE89370400440532013000" },
    { id: 2, kind: "revolut", handle: "@ada" },
    {
      id: 5,
      kind: "crypto",
      network: "bitcoin",
      address: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",
    },
  ],
}

/** React's value tracker swallows a plain `input.value = x`; go through the native setter. */
function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

/** Every save, held as the account's Store would hold it. */
const saved: PayDetails[] = []
let version = 10
const save = async (details: PayDetails) => {
  saved.push(details)
  await store.apply({ type: "saved", version: ++version, operationId: "op", ...details })
}

let root: Root
let container: HTMLDivElement
let store: PayDetailsStore
let shown: readonly number[] | undefined
const onShow = vi.fn((ways: readonly number[]) => {
  shown = ways
})

async function render() {
  await act(async () =>
    root.render(
      <HowTheyCanPay store={store} shown={shown} save={save} onShow={onShow} onBack={() => {}} />,
    ),
  )
}

const checks = () =>
  Array.from(container.querySelectorAll<HTMLButtonElement>("[role=checkbox]")).map((c) => [
    c.getAttribute("aria-label"),
    c.getAttribute("aria-checked"),
  ])

const rows = () =>
  Array.from(container.querySelectorAll(".zkm-settings-row__label")).map((l) => l.textContent)

const fields = () =>
  Array.from(container.querySelectorAll(".zkm-field__label")).map((l) => l.textContent)

function button(text: string) {
  const found = Array.from(container.querySelectorAll("button")).find((b) =>
    b.textContent?.includes(text),
  )
  if (!found) throw new Error(`no button ${text}`)
  return found
}

async function click(el: HTMLElement) {
  await act(async () => el.click())
  await render()
}

describe("HowTheyCanPay", () => {
  beforeEach(async () => {
    saved.length = 0
    shown = undefined
    onShow.mockClear()
    store = createPayDetails({ db: openDatabase(memoryBackend()) })
    await store.apply({ type: "found", version: 3, ...DETAILS })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await render()
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("shows every saved way until some are picked, and a check drops or adds one", async () => {
    expect(checks()).toEqual([
      ["Show Bank transfer · IBAN", "true"],
      ["Show Revolut", "true"],
      ["Show Bitcoin", "true"],
    ])
    await click(container.querySelector<HTMLButtonElement>("[aria-label='Show Revolut']")!)
    expect(onShow).toHaveBeenLastCalledWith([1, 5])
    expect(checks()[1]).toEqual(["Show Revolut", "false"])
    await click(container.querySelector<HTMLButtonElement>("[aria-label='Show Revolut']")!)
    expect(onShow).toHaveBeenLastCalledWith([1, 2, 5])
  })

  it("offers the popular ways not yet saved, and saves nothing while a field is refused", async () => {
    expect(button("Venmo").textContent).toContain("Add")
    expect(button("PayPal").textContent).toContain("Add")
    await click(button("PayPal"))
    typeInto(container.querySelector("input")!, "alex smith")
    await click(button("Save"))
    expect(container.textContent).toContain(formCopy.invalid.handle)
    expect(saved).toEqual([])
  })

  it("saves a new way under the next id and shows it on the request", async () => {
    await click(button("Venmo"))
    await act(async () => typeInto(container.querySelector("input")!, "@alex-smith"))
    await click(button("Save"))
    expect(saved).toEqual([
      {
        lastId: 6,
        methods: [...DETAILS.methods, { id: 6, kind: "venmo", handle: "@alex-smith" }],
      },
    ])
    expect(onShow).toHaveBeenLastCalledWith([1, 2, 5, 6])
    expect(checks().at(-1)).toEqual(["Show Venmo", "true"])
  })

  it("offers every bank format as one Bank account, and asks for the format next", async () => {
    expect(rows()).not.toContain(copy.kinds.bankAccount)
    await click(button(copy.addAnother))
    expect(rows()).toEqual(Object.values(copy.kinds))
    await click(button(copy.kinds.bankAccount))
    expect(rows()).toEqual([copy.bankFormats.iban, copy.bankFormats.usBank, copy.bankFormats.bank])
    await click(button(copy.bankFormats.usBank))
    expect(fields()).toEqual([formCopy.name, formCopy.routing, formCopy.account])
    await click(container.querySelector<HTMLButtonElement>(`[aria-label='${copy.back}']`)!)
    expect(rows()).toContain(copy.bankFormats.usBank)
    await click(button(copy.bankFormats.usBank))
    const [name, routing, account] = Array.from(container.querySelectorAll("input"))
    await act(async () => {
      typeInto(name, "Alex Smith")
      typeInto(routing, "021000021")
      typeInto(account, "000123456789")
    })
    await click(button(formCopy.save))
    expect(saved.at(-1)?.methods.at(-1)).toEqual({
      id: 6,
      kind: "usBank",
      name: "Alex Smith",
      routing: "021000021",
      account: "000123456789",
    })
  })

  it("removes a saved way from the record and from the request, keeping its id spent", async () => {
    await click(button("Bank transfer · IBAN"))
    await click(button("Remove"))
    expect(saved).toEqual([{ lastId: 5, methods: DETAILS.methods.slice(1) }])
    expect(onShow).toHaveBeenLastCalledWith([2, 5])
    expect(checks().map(([label]) => label)).toEqual(["Show Revolut", "Show Bitcoin"])
  })
})
