/** Requests from people outside the contact book stay out of the Activity feed (and so Home). */
import { act, type ComponentProps } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, expect, it, vi } from "vitest"
import type { ContactRow, PaymentRequest } from "@obsidion/front-core"

const ada: ContactRow = {
  id: "ada",
  name: "Ada",
  tag: "ada",
  address: `0x${"0a".repeat(32)}`,
  addressKind: "aztec-l2",
}
// Added from an incoming transfer, not by the user.
const jo: ContactRow = {
  id: "jo",
  name: "Jo",
  tag: "jo",
  address: `0x${"0b".repeat(32)}`,
  addressKind: "aztec-l2",
  autoAdded: true,
}
const request = (id: string, contactTag: string): PaymentRequest => ({
  id,
  contactTag,
  amount: 12,
  asset: "DAI",
  direction: "incoming",
  status: "pending",
  createdAt: Date.now() - 60_000,
  kind: "contact",
})

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 11155111, network: "testnet", nodeUrl: "http://node.invalid" }),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({}),
  useAssetContext: () => ({}),
  useContactsDirectory: () => ({
    contacts: [ada, jo],
    lookup: (tag: string) => [ada, jo].find((c) => c.tag === tag),
  }),
  useSyncCatchingUp: () => false,
  RequestStorage: {
    get: () => ({
      list: async () => [
        request("from-contact", "ada"),
        request("from-stranger", "mina"),
        request("from-auto-added", "jo"),
      ],
      subscribe: () => () => {},
    }),
  },
}))
vi.mock("@obsidion/web-ds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/web-ds")>()),
  ActivityListRow: (p: ComponentProps<typeof import("@obsidion/web-ds").ActivityListRow>) => (
    <p data-testid="row">{p.counterparty}</p>
  ),
  TopNavIconButton: () => null,
}))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({ usePaylinkDeps: () => undefined }))
vi.mock("../src/features/paylink/chainTime", () => ({ usePolledChainSeconds: () => undefined }))
vi.mock("../src/features/onboarding/useRegistrationDepositEntry", () => ({
  registrationTagForSipa: () => undefined,
  registrationTagForDeposit: () => undefined,
  useRegistrationDepositEntry: () => null,
}))

const { useActivityEntries } = await import("../src/ui/screens/useActivityEntries")

function Feed() {
  const { entries } = useActivityEntries()
  return (
    <>
      {entries.map((e) => (
        <div key={e.id}>{e.node}</div>
      ))}
    </>
  )
}

let container: HTMLDivElement
let root: Root

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

it("lists a contact's request and leaves a non-contact's, or an auto-added sender's, to its inbox", async () => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () =>
    root.render(
      <MemoryRouter>
        <Feed />
      </MemoryRouter>,
    ),
  )
  const rows = [...container.querySelectorAll('[data-testid="row"]')].map((e) => e.textContent)
  expect(rows).toEqual(["Ada"])
})
