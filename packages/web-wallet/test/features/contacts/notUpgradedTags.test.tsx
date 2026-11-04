import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({ resolve: vi.fn() }))
vi.mock("../../../src/features/contacts/registryResolution", () => ({ resolveTagViaRegistry: m.resolve }))

import type { Contacts } from "@obsidion/front-core"
import { useNotUpgradedTags } from "../../../src/features/contacts/useNotUpgradedTags"
import { closeSession } from "../../../src/session/session"
import { testContacts } from "../../support/contacts"
import { openTestSession } from "../../support/session"

let seen: ReadonlySet<string> = new Set()
function Probe({ tags }: { tags: string[] }) {
  seen = useNotUpgradedTags(tags)
  return null
}

describe("useNotUpgradedTags", () => {
  let root: Root
  let contacts: Contacts
  beforeEach(() => {
    m.resolve.mockReset()
    contacts = testContacts()
    openTestSession({ contacts })
    root = createRoot(document.createElement("div"))
  })
  afterEach(() => {
    act(() => root.unmount())
    closeSession()
  })

  it("flags tags still on a retired rollup and points upgraded contacts at their new address", async () => {
    m.resolve.mockImplementation(async (tag: string) => {
      if (tag === "old") return { status: "staleRollup" }
      if (tag === "new") return { status: "resolved", l2Address: "0xnew" }
      throw new Error("rpc down")
    })
    for (const tag of ["old", "new", "down"])
      await contacts.addEntry({ name: tag, tag, address: `0x${tag}0` })
    await act(async () => root.render(<Probe tags={["Old", "new", "down"]} />))
    expect([...seen]).toEqual(["old"])
    expect((await contacts.all()).map((c) => [c.tag, c.address, c.retiredAddresses])).toEqual([
      ["old", "0xold0", undefined],
      ["new", "0xnew", ["0xnew0"]],
      ["down", "0xdown0", undefined],
    ])
  })

  it("reads again on the next visit", async () => {
    m.resolve.mockResolvedValueOnce({ status: "staleRollup" })
    await act(async () => root.render(<Probe tags={["late"]} />))
    expect([...seen]).toEqual(["late"])
    await act(async () => root.unmount())
    root = createRoot(document.createElement("div"))
    m.resolve.mockResolvedValueOnce({ status: "resolved", l2Address: "0xlate" })
    await act(async () => root.render(<Probe tags={["late"]} />))
    expect([...seen]).toEqual([])
  })
})
