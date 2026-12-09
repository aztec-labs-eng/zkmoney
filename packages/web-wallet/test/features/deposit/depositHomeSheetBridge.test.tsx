/** Home's deposit sheet over a bridge-in: closing what the bridge opened never leaves it empty. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { passThroughScreener } from "@obsidion/front-core"
import { ScreeningProvider, useStore } from "@obsidion/front-core/react"
import type { Hex } from "viem"
import { closeTestSession, defaultConfig, pageRoot, testScreenings } from "../../support/page"

const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const MANIFEST_TOKEN = vi.hoisted(() => "0x00000000000000000000000000000000000000bb" as Hex)
const capacity = vi.hoisted(() => ({ availableAtomic: 40_000n * 10n ** 18n }))
const capacityFake = (await import("../../support/fakeCapacity")).fakeCapacityStore(capacity)
vi.mock("../../../../front-core/src/engine/deposits/depositTokens", async (importOriginal) => {
  const { mockLoadDepositFacts, singleToken } = await import("../../support/depositTokens")
  const own = singleToken(MANIFEST_TOKEN, "TEST")
  return mockLoadDepositFacts(
    importOriginal,
    () => own,
    async () => ({
      fee: "0.25",
      token: MANIFEST_TOKEN,
      sweepFeeAtomic: 250_000_000_000_000_000n,
      txAmountCap: 5166n * 10n ** 18n,
    }),
  )
})

const { DepositScreen } = await import("../../../src/ui/deposit/DepositScreen/DepositScreen")
const { ModalHost, ModalSteps } = await import("../../../src/ui/parts/Modal")
const { useSession } = await import("../../../src/session/session")
const { openTestSession } = await import("../../support/session")
const { writeDeviceKeys } = await import("../../../src/platform/storage/deviceKeys")
const { testPage } = await import("../../support/page")
const { setIdentity } = await import("../../support/identity")
const { provideFakeDepositRail } = await import("../../support/fakeDepositRail")
const { fakeL1Wallet, withL1Wallet } = await import("../../support/fakeL1Wallet")

/** A profile whose Across bridge lands TEST from Base. */
const config = {
  ...defaultConfig,
  features: {
    ...defaultConfig.features,
    across: {
      apiUrl: "https://across.example/api",
      chains: [
        {
          chainId: 8453,
          name: "Base",
          etaMinutes: 2,
          rpcUrl: "https://base.example",
          in: [{ symbol: "TEST", address: `0x${"0b".repeat(20)}` }],
          out: [],
        },
      ],
      oxide: {},
    },
  },
} as typeof defaultConfig

/** Home's deposit sheet as ActivationHome hosts it: on the page's overlay while it is asked for. */
function HomeSheet() {
  const { page } = useSession()
  const asked = useStore(page.depositSheet)
  return (
    <ModalHost label="Home">
      {asked && (
        <ModalSteps hosted label="Deposit">
          <DepositScreen onClose={() => page.depositSheet.set(false)} />
        </ModalSteps>
      )}
    </ModalHost>
  )
}

const overlays = () => [...document.querySelectorAll("dialog.ww-modal-overlay")]
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text)

describe("Home's deposit sheet over a bridge-in", () => {
  let container: HTMLDivElement
  let root: Root
  let wallet: ReturnType<typeof fakeL1Wallet>

  beforeEach(async () => {
    await writeDeviceKeys(testPage().database, { storageId: "a1" })
    const session = openTestSession({
      config,
      capacity: capacityFake,
      wallet: {},
      contractService: {},
      primed: { tuple: { token: MANIFEST_TOKEN } as never },
    })
    wallet = fakeL1Wallet()
    withL1Wallet(session, wallet.wallet)
    provideFakeDepositRail({
      addresses: () => ["0xdeadbeef"],
      held: async () => 0n,
      token: () => MANIFEST_TOKEN,
    })
    await session.registrations.ready
    await setIdentity({ handle: "alice", address: `0x${"cd".repeat(32)}`, claimedAt: 1 })
    session.page.depositSheet.set(true)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = pageRoot(container)
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ScreeningProvider screenings={testScreenings(passThroughScreener)}>
            <HomeSheet />
          </ScreeningProvider>
        </MemoryRouter>,
      ),
    )
    // The privacy step comes first, then the coin step offers the bridge.
    await vi.waitFor(() => expect(button("Continue")).toBeTruthy())
    await act(async () => button("Continue")!.click())
    await vi.waitFor(() => expect(byId("deposit-bridge-link")).not.toBeNull())
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    closeTestSession()
  })

  it("closes the sheet when the bridge-in is closed", async () => {
    await act(async () => wallet.connect(ACCOUNT))
    await act(async () => byId("deposit-bridge-link")!.click())
    const close = () => overlays()[0]?.querySelector<HTMLElement>("[aria-label='Close']")
    await vi.waitFor(() => expect(close()).toBeTruthy())

    await act(async () => close()!.click())

    expect(overlays()).toHaveLength(0)
  })

  it("keeps the coin step when the wallet prompt closes with no wallet", async () => {
    await act(async () => byId("deposit-bridge-link")!.click())
    await act(async () => wallet.set({ connecting: true }))

    await act(async () => wallet.set({ connecting: false }))

    expect(byId("deposit-bridge-link")).not.toBeNull()
  })
})
