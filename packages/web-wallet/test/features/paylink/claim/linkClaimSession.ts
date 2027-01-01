/**
 * The page and the session a sponsored link's flow runs in, for the suites that drive
 * `sponsoredPaylink` over `linkSdkFakes`: the deployment a claim settles on, the rails that pay for
 * it, and the flow's deps.
 */
import type { Address } from "viem"
import { vi } from "vitest"
import { fixed } from "@obsidion/front-core"
import type { claimLinkToL1 } from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import { pageSessionDeps } from "../../../../src/app/sessionDeps"
import { activeNamespace, switchSession } from "../../../../src/session/session"
import { testAnalytics } from "../../../support/analytics"
import { EXECUTOR, EXECUTOR_TUPLE } from "../../../support/executor"
import { assignReads } from "../../../support/fakeReads"
import { closeTestSession, testCore, testPage } from "../../../support/page"
import { l1Reads, relaySponsor } from "../../../support/relayBatches"
import {
  OXIDE_WITHDRAWER,
  portalDomain,
  releaseL1,
  releaseNode,
} from "../../../support/releaseReads"
import { openTestSession } from "../../../support/session"
import { TX_AMOUNT_CAP } from "../../../../../sdk/test/utils/constants"
import { allowance, L2_TOKEN } from "./linkSdkFakes"

export const RECIPIENT = `0x${"dd".repeat(20)}` as Address
// The claimer's Oxide account, as the stubbed account factory predicts it.
const ACCOUNT = `0x${"ac".repeat(20)}` as Address
export const PORTAL = `0x${"70".repeat(20)}`
export const SWAP_TUPLE = {
  ...EXECUTOR_TUPLE,
  l2Token: L2_TOKEN,
  accountFactory: `0x${"af".repeat(20)}`,
  portal: PORTAL,
  // Leading byte below the BN254 modulus — AztecAddress rejects anything at or above the field.
  l2Broadcaster: `0x${"1b".repeat(32)}`,
  oxideWithdrawer: OXIDE_WITHDRAWER,
}
/** The L1 a release request's quote reads; the account factory predicts the claimer's account. */
const L1 = releaseL1(ACCOUNT)
/** The claimer's rail, which takes a faster claim's latency tip. */
const REGISTERED = relaySponsor({ maxLatencyTip: 400n * 10n ** 18n })
/** The voucher rail a funding claim rides: it takes no latency tip. */
export const VOUCHER = relaySponsor({ railId: 2 })
/**
 * Where a faster burn lands: its checkpoint, and a standard proof 45 minutes after the node's
 * clock.
 */
const FASTER = { checkpointIndex: 3, standardAt: 2_000_000_000 + 2_700 }
/** The flow's own burn timing, apart from the session's. */
export const BURNS = { add: vi.fn(async (_seconds: number) => {}), samples: async () => [] }
export const screener = { screen: async () => ({ compliant: true }) } as never

const fakeAuth = () => ({
  getSecretKey: async () => ({ toString: () => `0x${"07".repeat(32)}` }),
})

/** Opens the session on a page that settles on `SWAP_TUPLE`, its rail's allowance whole. */
export function openLinkSession(): void {
  vi.spyOn(testAnalytics(), "enabled").mockReturnValue(true)
  vi.spyOn(testAnalytics(), "firePaylinkEvent").mockImplementation(() => {})
  const page = testPage(fakeAuth())
  assignReads(page.chain, {
    oxideTuple: async () => SWAP_TUPLE,
    txAmountCap: async () => TX_AMOUNT_CAP,
    multiStepExecutor: async () => EXECUTOR,
    portalDomain: async () => portalDomain(PORTAL),
    ...l1Reads(L1),
  })
  Object.assign(page.sponsors, { context: async () => REGISTERED })
  allowance.granted = REGISTERED.allowance
  allowance.spendable = REGISTERED.allowance
  void switchSession(activeNamespace(testCore().device), pageSessionDeps(page))
}

export async function closeLinkSession(): Promise<void> {
  vi.mocked(testAnalytics().enabled).mockRestore()
  vi.mocked(testAnalytics().firePaylinkEvent).mockRestore()
  await closeTestSession()
}

export const withdrawals = () => openTestSession().withdrawals
export const clearWithdrawals = () =>
  Promise.all(
    withdrawals()
      .list.get()
      .records.map((r) => withdrawals().remove(r.localId)),
  )

/** A link flow's deps over the open session; `node` is what the wallet's node answers. */
export const deps = (node: object = { getContract: async () => ({}) }) => {
  const stores = openTestSession()
  // A page clock a second on at each read, so a burn this flow sees mine has a time.
  let ms = Date.now()
  const page = Object.assign(Object.create(stores.page), {
    now: () => (ms += 1_000),
    speedupEstimator: fixed("speedupEstimator", { estimate: async () => FASTER }),
  })
  return {
    rollupAddress: {},
    // The session's stores, with the flow's own burn timing and its fakes.
    session: Object.assign(Object.create(stores), {
      page,
      burnDurations: BURNS,
      wallet: fixed("wallet", {
        networkId: "0xnet",
        node: releaseNode(node),
        pxe: {},
        advance: async () => {},
      }),
      account: fixed("account", { getAddress: () => ({ toString: (): string => "0xuser" }) }),
      contractService: fixed("contractService", {}),
      token: fixed("token", {
        fetchTokenInformation: async () => ({ symbol: "DAI", decimals: 18 }),
      }),
      teeSigner: fixed("teeSigner", {}),
    }),
  } as unknown as Parameters<typeof claimLinkToL1>[0]
}
