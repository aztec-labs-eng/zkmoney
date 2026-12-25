/** What the withdraw screen's amount step shows of the messages its amount leaves in. */
import { act } from "react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { formatUnits, type Address } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { ScreeningProvider } from "@obsidion/front-core/react"
import { CENT } from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import { DEMO_PORTAL, DEMO_TX_AMOUNT_CAP, DEMO_WITHDRAWAL_FEE } from "../../../src/dev/fakeL1Rpc"
import { WithdrawFlow } from "../../../src/ui/withdraw/WithdrawFlow/WithdrawFlow"
import { balancesOf } from "../../support/balances"
import { fakeExecutors } from "../../support/fakeReads"
import { closeTestSession, defaultConfig, pageRoot, testScreenings } from "../../support/page"
import { answered, testQuery } from "../../support/query"
import { openTestSession } from "../../support/session"

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const RECIPIENT = `0x${"dd".repeat(20)}` as Address
/** One cent over what one message to Ethereum may carry. */
const OVER_ONE = DEMO_TX_AMOUNT_CAP + CENT
const MESSAGE_FEE = DEMO_WITHDRAWAL_FEE + WITHDRAW_RELAYER_TIP
/** How many messages the sponsor carries, a test input. */
const CAPACITY = 4

let container: HTMLDivElement
let root: ReturnType<typeof pageRoot>
beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = pageRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  closeTestSession()
})

const field = (testId: string) =>
  document.querySelector<HTMLInputElement & HTMLButtonElement>(`[data-testid="${testId}"]`)!
const received = () => Number(field("withdraw-receive").value.replaceAll(",", ""))
const dai = (atomic: bigint) => Number(formatUnits(atomic, DEFAULT_DECIMALS))

it("takes a second message's fee while it knows the sponsor carries one", async () => {
  let answer = (_capacity: number) => {}
  let read = () => new Promise<number>((resolve) => (answer = resolve))
  const withdrawalCapacity = testQuery()<[], number>("withdrawalCapacity", {
    load: () => read(),
  })()
  const session = openTestSession({
    balances: balancesOf({ main: 2n * OVER_ONE, readThisSession: true, known: true }),
    withdrawalCapacity,
  })
  const { withdrawalExecutorAt } = fakeExecutors(DEMO_PORTAL, DEMO_WITHDRAWAL_FEE)
  const activeExecutorTerms = answered(withdrawalExecutorAt(RECIPIENT))
  const currentTxAmountCap = answered(DEMO_TX_AMOUNT_CAP)
  Object.assign(session.page, { activeExecutorTerms })
  Object.assign(session.page.chain, { currentTxAmountCap })
  await Promise.all([activeExecutorTerms.read(), currentTxAmountCap.read()])
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ScreeningProvider screenings={testScreenings()}>
          <WithdrawFlow
            entry={{}}
            routes={[]}
            l1ChainId={defaultConfig.l1ChainId}
            onClose={() => {}}
            start={{
              entry: {},
              history: ["address", "amount"],
              chosen: { recipient: RECIPIENT },
              amount: formatUnits(OVER_ONE, DEFAULT_DECIMALS),
              speed: "standard",
            }}
          />
        </ScreeningProvider>
      </MemoryRouter>,
    ),
  )
  await vi.waitFor(() => expect(received()).toBeCloseTo(dai(OVER_ONE - MESSAGE_FEE), 2))

  await act(async () => {
    const read = withdrawalCapacity.read()
    answer(CAPACITY)
    await read
  })
  await vi.waitFor(() => expect(received()).toBeCloseTo(dai(OVER_ONE - 2n * MESSAGE_FEE), 2))
  expect(field("withdraw-amount-continue").disabled).toBe(true)

  read = async () => {
    throw new Error("node down")
  }
  await act(async () => withdrawalCapacity.refresh())
  await vi.waitFor(() => expect(received()).toBeCloseTo(dai(OVER_ONE - MESSAGE_FEE), 2))
})
