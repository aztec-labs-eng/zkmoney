/** Starting a pot in a group: a member who never joined is seated from the pot key published beside
 *  their name, so only members with neither a join nor a published key hold the pot up. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const KEY = (n: string) => `0x${n.repeat(128)}`
const ADDR = (n: string) => `0x${n.repeat(64)}`

const s = vi.hoisted(() => ({
  members: [] as { tag: string; address?: string; signerPubkey?: string }[],
  published: {} as Record<string, { l2Address: string; pubkey: string }>,
  lookup: null as null | Promise<void>,
}))
const createSplitLink = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => ({ fragment: "frag", url: "https://w/link#frag" })),
)
const publishedPotKeys = vi.hoisted(() =>
  vi.fn(async (tags: string[]) => {
    if (s.lookup) await s.lookup
    return Object.fromEntries(tags.filter((t) => s.published[t]).map((t) => [t, s.published[t]!]))
  }),
)
const announceGroupPot = vi.hoisted(() => vi.fn(async () => {}))

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}))
vi.mock("@aztec-labs/stdlib/aztec-address", () => ({
  AztecAddress: { fromStringUnsafe: (v: string) => ({ address: v }) },
}))
vi.mock("@obsidion/front-core", () => ({
  sanitizePotName: (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined),
}))
vi.mock("@obsidion/sdk", () => ({ decodePotPubkey: (v: string) => ({ key: v }) }))
vi.mock("../../../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../../../src/ui/hooks", () => ({ useBack: () => () => {} }))
vi.mock("../../../src/features/contacts/requestActions", () => ({
  ownPotSigningPubkey: async () => KEY("a"),
}))
vi.mock("../../../src/features/contacts/registryResolution", () => ({ publishedPotKeys }))
vi.mock("../../../src/features/paylink/linkRecords", () => ({ rememberLink: vi.fn() }))
vi.mock("../../../src/features/paylink/splitLink", () => ({ createSplitLink }))
vi.mock("../../../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => ({ account: { getAddress: () => ({ address: ADDR("a") }) } }),
}))
vi.mock("../../../src/features/paylink/NewPotForm", () => ({
  NewPotForm: ({
    children,
    disabled,
    onSubmit,
  }: {
    children?: React.ReactNode
    disabled?: boolean
    onSubmit: (name: string | undefined, settings: Record<string, unknown>) => void
  }) => (
    <div>
      {children}
      <button
        disabled={disabled}
        onClick={() => onSubmit("Flights", { mode: "multisig", threshold: 2 })}
      >
        Start pot
      </button>
    </div>
  ),
}))
vi.mock("../../../src/features/group/balanceRows", () => ({
  plural: (n: number, w: string) => `${n} ${w}s`,
}))
vi.mock("../../../src/features/group/groupActions", () => ({ announceGroupPot }))
vi.mock("../../../src/features/group/groupManifest", () => ({ groupRoute: () => "/groups/g" }))
vi.mock("../../../src/features/group/GroupScreen", () => ({
  GroupShell: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock("../../../src/features/group/useGroup", () => ({
  useGroup: () => ({
    group: { groupId: "g", name: "Trip", members: s.members },
    groupId: "g",
    myTag: "alice",
    decimals: 6,
    label: (tag: string) => tag[0]!.toUpperCase() + tag.slice(1),
  }),
}))

const { GroupPotNewScreen } = await import("../../../src/features/group/GroupPotNewScreen")

describe("GroupPotNewScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <GroupPotNewScreen />
        </MemoryRouter>,
      )
    })
  }
  const start = () =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === "Start pot")!

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    s.published = {}
    s.lookup = null
    createSplitLink.mockClear()
    publishedPotKeys.mockClear()
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  const alice = { tag: "alice", address: ADDR("a"), signerPubkey: KEY("a") }
  const bob = { tag: "bob", address: ADDR("b"), signerPubkey: KEY("b") }

  it("asks for nobody's key when everyone has joined", async () => {
    s.members = [alice, bob]
    await render()
    expect(publishedPotKeys).not.toHaveBeenCalled()
    expect(start().disabled).toBe(false)
  })

  it("seats a member who never joined from their published key", async () => {
    s.members = [alice, bob, { tag: "carol" }]
    s.published = { carol: { l2Address: ADDR("c"), pubkey: KEY("c") } }
    await render()
    expect(publishedPotKeys).toHaveBeenCalledWith(["carol"])
    expect(container.textContent).not.toContain("Waiting on")
    expect(start().disabled).toBe(false)

    await act(async () => start().click())
    expect(createSplitLink).toHaveBeenCalledOnce()
    const roster = createSplitLink.mock.calls[0]![1] as {
      members: { address: string }[]
      signerPubkeys: { key: string }[]
      memberTags: string[]
    }
    expect(roster.memberTags).toEqual(["alice", "bob", "carol"])
    expect(roster.members.map((m) => m.address)).toEqual([ADDR("a"), ADDR("b"), ADDR("c")])
    expect(roster.signerPubkeys.map((k) => k.key)).toEqual([KEY("a"), KEY("b"), KEY("c")])
  })

  it("waits only on members with neither a join nor a published key", async () => {
    s.members = [alice, bob, { tag: "carol" }, { tag: "dave" }]
    s.published = { carol: { l2Address: ADDR("c"), pubkey: KEY("c") } }
    await render()
    expect(container.textContent).toContain("Waiting on Dave to join the group.")
    expect(start().disabled).toBe(true)
  })

  it("holds the start and names nobody while the lookup runs", async () => {
    let finish!: () => void
    s.lookup = new Promise((resolve) => (finish = resolve))
    s.members = [alice, bob, { tag: "dave" }]
    await render()
    expect(start().disabled).toBe(true)
    expect(container.textContent).not.toContain("Waiting on")
    await act(async () => finish())
    expect(container.textContent).toContain("Waiting on Dave to join the group.")
  })
})
