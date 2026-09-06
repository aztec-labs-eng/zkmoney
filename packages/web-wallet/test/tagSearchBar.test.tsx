import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  save: vi.fn(),
  addOffer: false,
}))
vi.mock("react-router-dom", () => ({ useNavigate: () => state.navigate }))
vi.mock("@obsidion/front-core", () => ({
  useContactsDirectory: () => ({
    contacts: [{ id: "ada", tag: "ada", name: "Ada", addressKind: "aztec-l2" }],
    refresh: vi.fn(),
  }),
}))
vi.mock("@obsidion/web-ds", () => ({
  ContactRow: ({ tag, onClick }: { tag: string; onClick: () => void }) => (
    <button onClick={onClick}>{tag}</button>
  ),
  ListRow: ({ title, trailing }: { title: string; trailing?: ReactNode }) => (
    <span>{title}{trailing}</span>
  ),
  GradientSpinner: () => null,
  Icon: () => null,
  IconCircle: () => null,
  RowChevron: () => null,
  avatarColors: () => [],
}))
vi.mock("../src/features/contacts/useInlineContactSearch", () => ({
  useInlineContactSearch: () => ({
    panel: state.addOffer ? { kind: "add-offer", tag: "grace" } : { kind: "none" },
    save: state.save,
  }),
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
import { TagSearchBar } from "../src/features/contacts/TagSearchBar"

let host: HTMLDivElement
let root: Root
const results = () => host.querySelector(".ww-search__results")
const input = () => host.querySelector("input")!
const fill = (value: string) => act(() => {
  input().focus()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value)
  input().dispatchEvent(new Event("input", { bubbles: true }))
})

beforeEach(() => {
  vi.clearAllMocks()
  state.addOffer = false
  state.save.mockResolvedValue({ tag: "grace" })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root.render(<><TagSearchBar /><button id="outside">Outside</button></>))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("search result focus", () => {
  it("keeps a result available through a null-target blur before its click", () => {
    fill("ada")
    expect(results()).not.toBeNull()
    act(() => input().blur())
    expect(results()).not.toBeNull()
    act(() => results()!.querySelector("button")!.click())
    expect(state.navigate).toHaveBeenCalledWith("/contacts/ada")
  })
  it("keeps the add action available through a null-target blur", async () => {
    state.addOffer = true
    fill("grace")
    act(() => input().blur())
    expect(results()).not.toBeNull()
    await act(async () => results()!.querySelector("button")!.click())
    expect(state.save).toHaveBeenCalledWith("grace")
    expect(state.navigate).toHaveBeenCalledWith("/contacts/grace")
  })
  it("dismisses results when keyboard focus moves outside", () => {
    fill("ada")
    act(() => host.querySelector<HTMLButtonElement>("#outside")!.focus())
    expect(results()).toBeNull()
  })
  it("dismisses results on an outside pointer interaction", () => {
    fill("ada")
    act(() => host.querySelector("#outside")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })))
    expect(results()).toBeNull()
  })
})
