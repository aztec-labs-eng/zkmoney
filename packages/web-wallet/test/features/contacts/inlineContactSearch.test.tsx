// Guards: no save of a changed or cancelled verification; a stale lookup never wins.
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import { setIdentity } from "../../support/identity"
import { assignReads } from "../../support/fakeReads"
import type { RegistryTagResolution } from "@obsidion/front-core"

import { useSession } from "../../../src/session/session"
import { useScreenFlow } from "../../../src/ui/parts/useScreenFlow"
import { useInlineContactSearch } from "@obsidion/wallet-features/flows/contacts/useInlineContactSearch"
import {
  contactSearchFlowDeps,
  openContactSearchFlow,
} from "@obsidion/wallet-features/flows/contacts/contactSearchFlow"
import { closeTestSession, pageRoot } from "../../support/page"

const mocks = { resolve: vi.fn(), fresh: vi.fn() }

const hit = (address = "0xalice"): RegistryTagResolution => ({
  status: "resolved",
  account: "0x00000000000000000000000000000000000000aa",
  l2Address: address,
  rollupId: "r1",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  bootstrapOwner: "0x00000000000000000000000000000000000000b0",
})
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
let current: ReturnType<typeof useInlineContactSearch>
let seen: string[] = []
const rows: [] = []
function Probe({ query }: { query: string }) {
  const session = useSession()
  const search = useScreenFlow({ query }, (latest) =>
    openContactSearchFlow(contactSearchFlowDeps(session), latest),
  )
  current = useInlineContactSearch(session, search, rows, query)
  seen.push(`${query}:${current.panel.kind}`)
  return (
    <p>
      {current.panel.kind} {current.isSaving ? "busy" : "ready"} {current.saveError}
    </p>
  )
}

const { openTestSession } = await import("../../support/session")
const { testContacts } = await import("../../support/contacts")
let add: MockInstance
beforeEach(async () => {
  const contacts = testContacts()
  add = vi.spyOn(contacts, "addEntry")
  assignReads(openTestSession({ contacts }).page.chain, {
    resolveTag: (tag: string, { fresh }: { fresh: boolean }) =>
      (fresh ? mocks.fresh : mocks.resolve)(tag),
  })
  await setIdentity({ handle: "me" })
})
afterEach(closeTestSession)

describe("shared inline contact verification", () => {
  let root: Root
  let container: HTMLDivElement
  const render = async (query: string) => {
    await act(async () => root.render(<Probe query={query} />))
  }
  const resolveQuery = async (query = "alice") => {
    await render(query)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
  }
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    seen = []
    mocks.resolve.mockResolvedValue(hit())
    mocks.fresh.mockResolvedValue(hit())
    add.mockResolvedValue(undefined)
    container = document.createElement("div")
    document.body.append(container)
    root = pageRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  it("never saves a cached address that fresh verification changed", async () => {
    await resolveQuery()
    mocks.fresh.mockResolvedValue(hit("0xrotated"))
    await act(async () => {
      await current.save("alice")
    })
    expect(add).not.toHaveBeenCalled()
    expect(current.saveError).toContain("Contact details changed")
    expect(mocks.resolve).toHaveBeenCalledTimes(2)
  })

  it.each(["edit", "dismiss", "unmount"])(
    "does not persist when %s cancels pending verification",
    async (operation) => {
      await resolveQuery()
      const fresh = deferred<RegistryTagResolution>()
      mocks.fresh.mockReturnValue(fresh.promise)
      let saving!: Promise<unknown>
      act(() => {
        saving = current.save("alice")
      })
      if (operation === "edit") await render("bob")
      if (operation === "dismiss") current.cancel()
      if (operation === "unmount") await act(async () => root.render(null))
      await act(async () => {
        fresh.resolve(hit())
        await saving
      })
      expect(add).not.toHaveBeenCalled()
    },
  )

  it("keeps showing a typed-back tag's answer while it is read again", async () => {
    await resolveQuery("alice")
    const reread = deferred<RegistryTagResolution>()
    mocks.resolve.mockReturnValue(reread.promise)
    await resolveQuery("alicex")
    seen = []
    await resolveQuery("alice")
    expect(mocks.resolve.mock.calls.map(([tag]) => tag)).toEqual(["alice", "alicex", "alice"])
    await act(async () => reread.resolve(hit()))
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.filter((s) => s !== "alice:add-offer")).toEqual([])
  })

  it("keeps the latest result across repeated edits with an earlier lookup in flight", async () => {
    const earlier = deferred<RegistryTagResolution>()
    mocks.resolve.mockReturnValueOnce(earlier.promise).mockResolvedValueOnce(hit("0xbob"))
    await resolveQuery("alice")
    expect(current.panel).toEqual({ kind: "looking-up", tag: "alice" })
    await resolveQuery("bob")
    await act(async () => earlier.resolve(hit()))
    expect(current.panel).toEqual({ kind: "add-offer", tag: "bob" })
  })
})
