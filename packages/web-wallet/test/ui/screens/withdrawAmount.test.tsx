/** What the withdraw screen's amount step takes from the account's sponsor and its credential. */
import { act } from "react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { formatUnits, parseUnits, type Address } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { ScreeningProvider } from "@obsidion/front-core/react"
import type { HeldCredential } from "@obsidion/sdk"
import { CENT } from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import { DEMO_PORTAL, DEMO_TX_AMOUNT_CAP, DEMO_WITHDRAWAL_FEE } from "../../../src/dev/fakeL1Rpc"
import { WithdrawFlow } from "../../../src/ui/withdraw/WithdrawFlow/WithdrawFlow"
import { balancesOf } from "../../support/balances"
import { singleToken } from "../../support/depositTokens"
import { assignReads, fakeExecutors, type fakeReads } from "../../support/fakeReads"
import { closeTestSession, defaultConfig, pageRoot, testScreenings } from "../../support/page"
import { LIMIT } from "../../support/publicLimit"
import { answered, testQuery } from "../../support/query"
import { openTestSession } from "../../support/session"
import {
  VERIFIED_DEPLOYMENT,
  VERIFIED_PROFILE,
  VERIFIED_ROUTES,
  VERIFIED_TOKEN,
} from "../../support/verifiedDeployment"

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
const PUBLISHED = parseUnits(String(LIMIT), DEFAULT_DECIMALS)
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

/** The amount step with `amount` typed in `side`, for an account of `values` on a page of `reads`. */
async function open(
  amount: bigint,
  values: Parameters<typeof openTestSession>[0],
  reads: Parameters<typeof fakeReads>[0] = {},
  side: "from" | "to" = "from",
) {
  const session = openTestSession({
    balances: balancesOf({ main: 2n * amount, readThisSession: true, known: true }),
    ...values,
  })
  const { withdrawalExecutorAt } = fakeExecutors(DEMO_PORTAL, DEMO_WITHDRAWAL_FEE)
  const activeExecutorTerms = answered(withdrawalExecutorAt(RECIPIENT))
  const depositTokens = answered(singleToken(VERIFIED_TOKEN))
  Object.assign(session.page, { activeExecutorTerms, depositTokens: () => depositTokens })
  const { chain } = session.page
  assignReads(chain, { currentTxAmountCap: () => DEMO_TX_AMOUNT_CAP, ...reads })
  await Promise.all([activeExecutorTerms.read(), chain.currentTxAmountCap.read()])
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
              amount: formatUnits(amount, DEFAULT_DECIMALS),
              side,
              speed: "standard",
            }}
          />
        </ScreeningProvider>
      </MemoryRouter>,
    ),
  )
}

it("takes a second message's fee while it knows the sponsor carries one", async () => {
  let answer = (_capacity: number) => {}
  let read = () => new Promise<number>((resolve) => (answer = resolve))
  const withdrawalCapacity = testQuery()<[], number>("withdrawalCapacity", {
    load: () => read(),
  })()
  await open(OVER_ONE, { withdrawalCapacity })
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

/**
 * The amount step of an account that may verify, with `amount` typed in `side`: the scan that gives
 * it the credential, and the sponsor that comes to carry another number of messages.
 */
async function openVerifiable(
  amount: bigint,
  side: "from" | "to",
  networkMax = DEMO_TX_AMOUNT_CAP,
) {
  let held: HeldCredential | null = null
  let carried = CAPACITY
  const query = testQuery()
  const credential = query<[], HeldCredential | null>("credential", { load: async () => held })()
  const withdrawalCapacity = query<[], number>("capacity", { load: async () => carried })()
  await Promise.all([credential.read(), withdrawalCapacity.read()])
  const { portal, l2Token } = VERIFIED_ROUTES.bridge
  await open(
    amount,
    {
      config: {
        ...defaultConfig,
        features: { ...defaultConfig.features, verifiedDeposits: VERIFIED_PROFILE },
      },
      accountRecord: {},
      railPending: answered(false),
      credential,
      withdrawalCapacity,
    },
    {
      currentTxAmountCap: () => networkMax,
      oxideDeployment: () => VERIFIED_DEPLOYMENT,
      oxideTuple: () => ({ portal, l2Token, token: VERIFIED_TOKEN }),
    },
    side,
  )
  await vi.waitFor(() => expect(field("increase-limit")).not.toBeNull())
  return {
    verified: () => {
      held = { validUntil: Math.floor(Date.now() / 1000) + 86_400 }
      return act(async () => credential.refresh())
    },
    carries: (messages: number) => {
      carried = messages
      return act(async () => withdrawalCapacity.refresh())
    },
  }
}

it.each([
  ["From over one message", "from", OVER_ONE],
  ["To whose fee is over the published limit", "to", PUBLISHED],
] as const)(
  "offers to raise the limit, and lets %s through once the credential arrives",
  async (_typed, side, amount) => {
    const { verified } = await openVerifiable(amount, side)
    expect(field("limit-notice")).not.toBeNull()
    expect(field("withdraw-amount-continue").disabled).toBe(true)

    await verified()
    await vi.waitFor(() => expect(field("withdraw-amount-continue").disabled).toBe(false))
    expect(field("increase-limit")).toBeNull()
  },
)

it("keeps an open verify sheet when what it was offered on changes", async () => {
  // One message then carries no more than the published limit.
  const { verified, carries } = await openVerifiable(PUBLISHED + CENT, "from", PUBLISHED)
  await act(async () => field("increase-limit").click())
  const sheet = field("verify-sheet")
  expect(sheet).not.toBeNull()

  await carries(1)
  await vi.waitFor(() => expect(field("increase-limit")).toBeNull())
  expect(field("verify-sheet")).toBe(sheet)
  await carries(CAPACITY)
  await vi.waitFor(() => expect(field("increase-limit")).not.toBeNull())

  await verified()
  await vi.waitFor(() => expect(field("withdraw-amount-continue").disabled).toBe(false))
  expect(field("increase-limit")).toBeNull()
  expect(field("verify-sheet")).toBe(sheet)
})
