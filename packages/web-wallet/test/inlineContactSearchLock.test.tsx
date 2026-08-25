import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const saveResolvedTag = vi.fn(async () => ({ tag: "bob", address: "0xbob" }))
// Spread the real module — other web-wallet code pulls constants off it at import time.
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useInlineAddContact: () => ({
    lastResolved: { tag: "bob", status: "found", address: "0xbob" },
    isSaving: false,
    saveError: "",
    resolveTag: vi.fn(),
    saveResolvedTag,
  }),
}))

let releaseCommitResolution!: () => void
const resolveTagForCommit = vi.fn(
  () => new Promise((r) => (releaseCommitResolution = () => r({ status: "resolved" }))),
)
vi.mock("../src/features/contacts/registryResolution", () => ({
  resolveTagForCommit: () => resolveTagForCommit(),
  resolveTagViaRegistry: vi.fn(),
}))
vi.mock("../src/identity/walletIdentity", () => ({ loadWalletIdentity: () => null }))
vi.mock("../src/features/contacts/contactsView", () => ({
  freshResolutionConfirms: () => true,
  inlinePanelState: () => ({ kind: "none" }),
  shouldResolveInline: () => false,
}))

const { useInlineContactSearch } = await import("../src/features/contacts/useInlineContactSearch")

let save!: (tag: string) => Promise<unknown>
function Probe() {
  save = useInlineContactSearch([], "bob", async () => {}).save
  return null
}

describe("useInlineContactSearch.save", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root.render(<Probe />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  // The CTA stays enabled through the commit resolution — `isSaving` only flips downstream of it.
  it("drops a second save while the commit resolution is in flight", async () => {
    let first!: Promise<unknown>
    let second: unknown
    await act(async () => {
      first = save("bob")
      second = await save("bob")
    })

    expect(second).toBeNull()
    expect(resolveTagForCommit).toHaveBeenCalledTimes(1)

    await act(async () => {
      releaseCommitResolution()
      await first
    })
    expect(saveResolvedTag).toHaveBeenCalledTimes(1)
  })
})
