/** Home's deposit sheet over a bridge-in: closing what the bridge opened never leaves it empty. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { passThroughScreener } from "@obsidion/front-core"
import { ScreeningProvider, useStore } from "@obsidion/front-core/react"
import { depositTokenReads } from "@obsidion/wallet-features/flows/pageChain"
import { writeDeviceKeys } from "../../../src/platform/storage/deviceKeys"
import { useSession } from "../../../src/session/session"
import { DepositScreen } from "../../../src/ui/deposit/DepositScreen/DepositScreen"
import { ModalHost, ModalSteps } from "../../../src/ui/parts/Modal"
import { singleToken } from "../../support/depositTokens"
import { fakeCapacityStore } from "../../support/fakeCapacity"
import { provideFakeDepositRail } from "../../support/fakeDepositRail"
import { fakeL1Wallet, withL1Wallet } from "../../support/fakeL1Wallet"
import { setIdentity } from "../../support/identity"
import {
  closeTestSession,
  defaultConfig,
  pageRoot,
  testPage,
  testScreenings,
} from "../../support/page"
import { testQuery } from "../../support/query"
import { openTestSession } from "../../support/session"

const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const MANIFEST_TOKEN: Hex = "0x00000000000000000000000000000000000000bb"
const capacityFake = fakeCapacityStore({ availableAtomic: 40_000n * 10n ** 18n })
const TOKENS = singleToken(MANIFEST_TOKEN, "TEST")
const FACTS = {
  fee: "0.25",
  token: MANIFEST_TOKEN,
  sweepFeeAtomic: 250_000_000_000_000_000n,
  txAmountCap: 5166n * 10n ** 18n,
}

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
    // The page reads its accepted coin and its quote from these instead of the deployment.
    const query = testQuery()
    Object.assign(session.page, {
      depositTokens: depositTokenReads(query, session.page, async () => TOKENS),
      depositQuote: query<[string, string], typeof FACTS>("depositQuote", {
        load: async () => FACTS,
      }),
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
