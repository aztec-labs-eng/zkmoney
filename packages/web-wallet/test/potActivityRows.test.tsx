/**
 * Pot money in Activity: an add from Ethereum shows only on the member who sent it, under the pot's
 * name and never as money reaching Main; what a pot paid in, and an add to a pot that saves, show
 * from the pot activity this wallet recorded.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  PotActivityStore,
  SIPADepositStore,
  potEthAddId,
  potPayoutId,
  type SIPADepositRecord,
} from "@obsidion/front-core"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({}),
  useAssetContext: () => ({}),
  useContactsDirectory: () => ({ contacts: [] }),
  useSyncCatchingUp: () => false,
  RequestStorage: { get: () => ({ list: async () => [], subscribe: () => () => {} }) },
}))
vi.mock("@obsidion/web-ds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/web-ds")>()),
  // The row's line, without its time.
  ActivityListRow: (p: {
    counterparty: string
    timestamp: string
    amount: string
    statusLabel?: string
  }) => (
    <p data-testid="row">
      {[p.counterparty, p.timestamp.split(" · ")[0], p.amount, p.statusLabel]
        .filter(Boolean)
        .join(" | ")}
    </p>
  ),
}))
const ME = "0x" + "0b".repeat(32)
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => ({ account: { getAddress: () => ME }, wallet: {} }),
}))
vi.mock("../src/features/paylink/chainTime", () => ({ usePolledChainSeconds: () => undefined }))
vi.mock("../src/features/paylink/potRoster", () => ({ knownPotContexts: async () => [] }))
vi.mock("../src/features/paylink/splitLink", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/paylink/splitLink")>()),
  decodeSplitFragment: () => ({ name: "Ski trip", members: ["0x" + "0a".repeat(32), ME] }),
  splitMemberIndex: (params: { members: string[] }, account: { toString(): string }) =>
    params.members.indexOf(account.toString()),
}))
vi.mock("../src/features/onboarding/useRegistrationDepositEntry", () => ({
  registrationTagForSipa: () => undefined,
  registrationTagForDeposit: () => undefined,
  useRegistrationDepositEntry: () => null,
}))
vi.mock("../src/features/withdraw/withdrawFunnel", () => ({ reportWithdrawFunnel: () => {} }))

const { useActivityEntries } = await import("../src/ui/screens/useActivityEntries")
const { webStorage } = await import("../src/platform/storage/WebStorageAdapter")
const { accountLocalStorage } = await import("../src/platform/storage/accountLocalStorage")
const { LINK_RECORDS_KEY, rememberLink } = await import("../src/features/paylink/linkRecords")

const E18 = 10n ** 18n
const deposits = SIPADepositStore.get(webStorage)
const activity = PotActivityStore.get(webStorage)

const potDeposit = (sipa: string, potMember: number, patch: Partial<SIPADepositRecord> = {}) =>
  deposits.upsert(
    sipa as `0x${string}`,
    { phase: "claimed", ...patch },
    {
      recipientL2Address: `0x${"07".repeat(32)}`,
      messageSecret: "0x01",
      recipientHash: "0x02",
      recoveryAddress: `0x${"03".repeat(20)}`,
      l1ChainId: 31337,
      amount: "40",
      tokenSymbol: "DAI",
      startTime: 2_000,
      intent: "pot",
      potFragment: "frag",
      potMember,
    },
  )

function Feed() {
  const { entries, arriving } = useActivityEntries()
  return (
    <>
      <p data-testid="arriving">{arriving.main.toString()}</p>
      {entries.map((e) => (
        <React.Fragment key={e.id}>{e.node}</React.Fragment>
      ))}
    </>
  )
}

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  await deposits.clearAll()
  await activity.clearAll()
  accountLocalStorage.removeItem(LINK_RECORDS_KEY)
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

async function render() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <Feed />
      </MemoryRouter>,
    )
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
  return {
    rows: [...container.querySelectorAll('[data-testid="row"]')].map((r) => r.textContent ?? ""),
    arriving: container.querySelector('[data-testid="arriving"]')?.textContent,
  }
}

describe("pot activity rows", () => {
  it("lists this member's own Ethereum add under the pot's name, and no one else's", async () => {
    await potDeposit(`0x${"5a".repeat(20)}`, 1)
    await potDeposit(`0x${"5b".repeat(20)}`, 0)
    expect((await render()).rows).toEqual(["Ski trip | Added from Ethereum | $40"])
  })

  it("never counts a pot deposit as money reaching Main", async () => {
    await potDeposit(`0x${"5a".repeat(20)}`, 1, {
      phase: "pendingClaim",
      netAmount: (39n * E18).toString(),
    })
    expect((await render()).arriving).toBe("0")
  })

  it("shows what a pot paid in, and an add to a pot that saves", async () => {
    await activity.add({
      kind: "payout",
      id: potPayoutId("0xdd", 4n),
      at: 3_000,
      potName: "Ski trip",
      fragment: "frag",
      amount: ((125n * E18) / 10n).toString(),
      reason: "payout",
    })
    await activity.add({
      kind: "ethAdd",
      id: potEthAddId("0xpot", 2n),
      at: 2_500,
      potName: "Rent",
      fragment: "frag2",
      escrow: "0xee",
      amount: (20n * E18).toString(),
    })
    await activity.add({ kind: "run", id: "run:0x1", at: 4_000, txHash: "0x1", reason: "pay" })
    expect((await render()).rows).toEqual([
      "Ski trip | Pot payout | +$12.50",
      "Rent | Added from Ethereum | $20",
    ])
  })

  it("lists a pot this wallet started, with no amount, and not one it was added to", async () => {
    const pot = { flavor: "split" as const, detail: "3 members" }
    rememberLink(
      accountLocalStorage,
      { ...pot, fragment: "f1", role: "created", name: "Flat" },
      5_000,
    )
    rememberLink(
      accountLocalStorage,
      { ...pot, fragment: "f2", role: "opened", name: "Bills" },
      6_000,
    )
    rememberLink(
      accountLocalStorage,
      { fragment: "f3", flavor: "direct", role: "created", detail: "$5" },
      7_000,
    )
    expect((await render()).rows).toEqual(["Flat | Started"])
  })
})
