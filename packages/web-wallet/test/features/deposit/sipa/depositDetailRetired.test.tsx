/** The deposit detail follows the registrations: an address retired while it is open drops the top-up advice. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  memoryStore,
  type PendingRegistrationRecord,
  type RecordSet,
  type SipaDeposit,
} from "@obsidion/front-core"
import { RETIRED_CAUSE } from "@obsidion/wallet-features/deposit/unsweepableCopy"
import { pageRoot } from "../../../support/page"

vi.mock("@obsidion/wallet-features/flows/sipa/useDepositTokens", () => ({
  useDepositTokens: () => undefined,
}))
vi.mock("@obsidion/wallet-features/flows/token/useTxAmountCap", () => ({
  useRowTxAmountCap: () => undefined,
}))
vi.mock("@obsidion/wallet-features/flows/deposit/useSipaProcessing", () => ({
  useSipaProcessing: () => ({ shown: undefined, capacityKey: undefined }),
}))
vi.mock("../../../../src/ui/parts/L1AddressLabel", () => ({ L1AddressLabel: () => null }))
vi.mock("../../../../src/ui/parts/detailRows", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useL1Links: () => ({ l1TxUrl: () => undefined, l1AddressUrl: () => undefined }),
}))

const { DepositDetailModal } = await import(
  "../../../../src/ui/parts/DepositDetailModal/DepositDetailModal"
)

const SIPA = "0x00000000000000000000000000000000000000c3"
const deposit = {
  sipaAddress: SIPA,
  phase: "recoverable",
  tokenAddress: "0x00000000000000000000000000000000000000da",
  tokenSymbol: "DAI",
  amount: "1",
  feeAmount: "2",
  messageSecret: "0x01",
  startTime: 1,
} as unknown as SipaDeposit
const registration = { sipaAddress: SIPA, tag: "alice" } as PendingRegistrationRecord

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = pageRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it("drops the top-up advice once the address is retired, without reopening", async () => {
  const registrations = memoryStore<RecordSet<PendingRegistrationRecord>>({
    records: [registration],
    loaded: true,
    failed: false,
  })
  const session = { registrations: { view: registrations.readonly } } as never
  act(() =>
    root.render(
      <DepositDetailModal
        session={session}
        record={deposit}
        readsFills={false}
        onClose={() => {}}
      />,
    ),
  )
  const note = () => document.querySelector(".ww-sheet__note")?.textContent ?? ""
  expect(note()).not.toBe("")
  expect(note()).not.toContain(RETIRED_CAUSE)

  await act(async () => {
    registrations.update((view) => ({
      ...view,
      records: [{ ...registration, retiredAt: 2 }],
    }))
  })
  expect(note()).toContain(RETIRED_CAUSE)
})
