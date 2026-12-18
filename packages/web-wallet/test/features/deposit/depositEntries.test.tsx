/**
 * Every way into the deposit, over an unfunded registration that needs no check, lands on Home with
 * its deposit sheet asked for: none of them opens the deposit page.
 */
import { act, type ReactNode } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import contactCopy from "@obsidion/wallet-features/activity/ContactDetailScreen/ContactDetailScreen.copy"
import nameCopy from "@obsidion/wallet-features/deposit/ChooseNameSheet/ChooseNameSheet.copy"
import sendCopy from "@obsidion/wallet-features/deposit/sendFromWallet.copy"
import { fmt } from "@obsidion/wallet-features/fmt"
import { closeTestSession, pageRoot } from "../../support/page"
import { setIdentity } from "../../support/identity"
import { pendingRecord, seedRegistration } from "../../support/registrationFixtures"
import { checkUpgradeLock } from "@obsidion/wallet-features/flows/migration/upgradeLock"

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const { openTestSession } = await import("../../support/session")
const { ReceiveScreen } = await import("../../../src/ui/receive/ReceiveScreen/ReceiveScreen")
const { ShellActionsContext } = await import("../../../src/ui/shell/AppShell/AppShell")
const { ContactDetailScreen } = await import(
  "../../../src/ui/activity/ContactDetailScreen/ContactDetailScreen"
)
const { BridgeInDetailModal } = await import(
  "../../../src/ui/deposit/BridgeInDetailModal/BridgeInDetailModal"
)
const { ChooseNameSheet } = await import("../../../src/ui/deposit/ChooseNameSheet/ChooseNameSheet")
const { testContacts } = await import("../../support/contacts")
const { writeDeviceKeys } = await import("../../../src/platform/storage/deviceKeys")
const { testPage } = await import("../../support/page")

const L1_CONTACT = "0x00000000000000000000000000000000000000e1"
const record = pendingRecord({ terms: { deadline: 9_999_999_999, proverTip: "0" } })

let session: ReturnType<typeof openTestSession>
let root: Root
let container: HTMLDivElement
beforeEach(async () => {
  // An account's session: a visitor's files no registration and holds no contacts.
  await writeDeviceKeys(testPage().database, { storageId: "a1" })
  session = openTestSession({ contacts: testContacts() })
  await session.registrations.ready
  await setIdentity({
    handle: record.tag,
    address: record.l2Address,
    claimedAt: 1,
    pending: true,
  })
  await seedRegistration(record)
  await checkUpgradeLock(session.page, record.l2Address)
  await act(() => session.withdrawals.all())
  await vi.waitFor(() => expect(session.owedRegistration.get()?.needsCheck).toBe(false))
  container = document.createElement("div")
  document.body.append(container)
  root = pageRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  closeTestSession()
})

const byId = (id: string) => container.querySelector(`[data-testid='${id}']`)
const button = (text: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === text)

/** `element` at `path`, with Home, the deposit page and the pending step a route away. */
const render = (path: string, pattern: string, element: ReactNode) =>
  act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={pattern} element={element} />
          <Route path="/" element={<i data-testid="home" />} />
          <Route path="/deposit" element={<i data-testid="deposit-page" />} />
          <Route path="/claim/:tag" element={<i data-testid="pending-step" />} />
        </Routes>
      </MemoryRouter>,
    )
  })

/** Presses the entry's deposit control, then expects Home with its deposit sheet asked for. */
async function opensHomeSheet(press: () => HTMLElement | null | undefined) {
  await vi.waitFor(() => expect(press()).toBeTruthy())
  await act(async () => press()!.click())
  await vi.waitFor(() => expect(byId("home")).not.toBeNull())
  expect(byId("deposit-page")).toBeNull()
  expect(session.page.depositSheet.get()).toBe(true)
}

describe("the ways into the deposit, over an unfunded registration", () => {
  it("Receive's not-yet-active code opens Home's deposit sheet", async () => {
    await render(
      "/receive",
      "/receive",
      // Receive reads the shell's Scan entry point; the shell itself is mobileShell's.
      <ShellActionsContext.Provider
        value={{
          openReceive: () => {},
          openScanner: () => {},
          scannerAvailable: false,
          logOut: () => {},
        }}
      >
        <ReceiveScreen />
      </ShellActionsContext.Provider>,
    )
    await opensHomeSheet(() => container.querySelector<HTMLElement>(".ww-receive__qr--empty"))
  })

  it("an Ethereum contact's Receive opens Home's deposit sheet", async () => {
    await session.contacts!.addEntry({
      name: "Cold wallet",
      address: L1_CONTACT,
      addressKind: "ethereum-l1",
    })
    await render(`/contacts/${L1_CONTACT}`, "/contacts/:idOrTag", <ContactDetailScreen />)
    // The secondary button is a glass panel with the button role.
    await opensHomeSheet(() =>
      [...container.querySelectorAll<HTMLElement>("[role='button'], button")].find(
        (b) => b.textContent === contactCopy.actions.deposit,
      ),
    )
  })

  it("a failed bridge-in's Try again opens Home's deposit sheet", async () => {
    const started = await session.bridgeIns.start({
      originChainId: 8453,
      depositor: L1_CONTACT as Address,
      recipient: `0x${"5a".repeat(20)}` as Address,
      symbol: "USDC",
      inputDecimals: 6,
      outputSymbol: "USDC",
      outputDecimals: 6,
      outputToken: `0x${"5c".repeat(20)}` as Address,
      quote: {
        txs: [{ to: L1_CONTACT as Address, data: "0x" as Hex, value: 0n }],
        inputAmount: 1n,
        maxInputAmount: 1n,
        outputAmount: 1n,
        expectedOutputAmount: 1n,
        fee: 0n,
        fillSeconds: 1,
      } as never,
      nonceHint: 0,
      startTime: Date.now(),
    })
    await session.bridgeIns.apply(started.id, [{ type: "dropped", at: Date.now() }])
    await render(
      "/activity",
      "/activity",
      <BridgeInDetailModal id={started.id} onClose={() => {}} />,
    )
    await opensHomeSheet(() => button(sendCopy.failed.retry))
  })

  it("the name sheet's deposit opens Home's deposit sheet", async () => {
    await render(
      "/settings",
      "/settings",
      <ChooseNameSheet tag={record.tag} claim={(() => ({})) as never} onClose={() => {}} />,
    )
    const invite = () => container.querySelector<HTMLElement>("[role='radio']")
    await vi.waitFor(() => expect(invite()).not.toBeNull())
    await act(async () => invite()!.click())
    await opensHomeSheet(() => button(fmt(nameCopy.depositAs, { tag: record.tag })))
  })
})
