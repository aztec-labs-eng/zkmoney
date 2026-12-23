// @vitest-environment node
/**
 * A bridge call's hash comes from the wallet or, when the wallet broadcasts and never answers,
 * from the bridge-in tracker finding the call by its nonce. The first answer moves the sheet on,
 * once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { encodeFunctionData, erc20Abi, getAddress, type Hex } from "viem"
import { SENT_EXPIRY_GRACE_MS, type BridgeInQuoteRequest, type Runtime } from "@obsidion/front-core"
import { fakeChain } from "../../../../front-core/test/engine/fakeOriginChain"
import {
  ACCOUNT,
  APPROVE,
  BASE_USDC,
  bridgeInTracking,
  bridgeInWorld,
  DEPOSIT,
  FRESH,
  L1_USDC,
  SPOKE_POOL,
  NONCE,
  priced,
  request,
  reviewAndSend,
  type BridgeInFakes,
} from "../../support/bridgeIn"

const REFUSAL = { code: 4001, message: "User rejected the request." }
const OTHER = `0x${"03".repeat(32)}` as Hex
const runtimes: Runtime[] = []
let fakes: BridgeInFakes

beforeEach(() => {
  fakes = { provider: priced, sent: [], approval: "success", waited: [] }
})
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop()
  vi.restoreAllMocks()
})

/** The wallet's answer for the bridge call, given from the test. */
function walletAnswer() {
  const answer = {} as { settle(hash: Hex): void; refuse(error: unknown): void }
  fakes.answer = new Promise<Hex>((resolve, reject) => {
    answer.settle = resolve
    answer.refuse = reject
  })
  return answer
}

/** A sheet whose bridge call waits on the wallet, over an origin chain the tracker reads. */
async function signing(opts: Parameters<typeof bridgeInWorld>[1] = {}) {
  const chain = fakeChain()
  chain.history(NONCE)
  const w = bridgeInWorld(() => fakes, opts)
  const wake = bridgeInTracking(runtimes, w.store, chain.origin)
  const sending = reviewAndSend(w, request({ inputAmount: 20_000_000n }))
  await vi.waitFor(async () => expect((await w.saved())?.status).toBe("signing"))
  await wake()
  expect(w.flow.state.get()).toMatchObject({ sending: true, step: "progress" })
  /** Mines the bridge call at the depositor's nonce. */
  const mine = () => chain.mine([{ hash: DEPOSIT, nonce: NONCE, input: "0xb0" }])
  return { w, chain, wake, sending, mine }
}

describe("a bridge call whose wallet gives no hash", () => {
  it("moves the sheet on with the hash the tracker finds at the depositor's nonce", async () => {
    fakes.answer = new Promise<Hex>(() => {})
    const { w, wake, sending, mine } = await signing()
    mine()
    await wake()
    await sending
    const saved = (await w.saved())!
    expect(saved).toMatchObject({ status: "pending", originTxHash: DEPOSIT, nonce: NONCE })
    expect(saved.replacedHashes).toBeUndefined()
    expect(w.flow.state.get()).toMatchObject({ step: "status", sending: false, sent: saved.id })
    expect(w.onSent).toHaveBeenCalledExactlyOnceWith(DEPOSIT)
    expect(w.bridgeIns.markSent).toHaveBeenCalledExactlyOnceWith(saved.id, DEPOSIT)
    expect(w.track).toHaveBeenCalledOnce()
  })

  it.each([
    ["returns the hash", (a: ReturnType<typeof walletAnswer>) => a.settle(DEPOSIT)],
    ["returns another hash", (a: ReturnType<typeof walletAnswer>) => a.settle(OTHER)],
    ["refuses", (a: ReturnType<typeof walletAnswer>) => a.refuse(REFUSAL)],
  ])("keeps the tracker's hash when the wallet then %s", async (_, late) => {
    const answer = walletAnswer()
    const { w, wake, sending, mine } = await signing()
    mine()
    await wake()
    await sending
    late(answer)
    await new Promise((settled) => setTimeout(settled))
    const saved = (await w.saved())!
    expect(saved).toMatchObject({ status: "pending", originTxHash: DEPOSIT })
    expect(saved.replacedHashes).toBeUndefined()
    expect(w.flow.state.get()).toMatchObject({ step: "status" })
    expect(w.onSent).toHaveBeenCalledExactlyOnceWith(DEPOSIT)
    expect(w.bridgeIns.markSent).toHaveBeenCalledOnce()
    expect(w.report).not.toHaveBeenCalled()
  })

  it("stops quietly when the tracker drops the record", async () => {
    fakes.answer = new Promise<Hex>(() => {})
    const { w, chain, wake, sending } = await signing()
    chain.state.time = 60_001 + SENT_EXPIRY_GRACE_MS
    await wake()
    await sending
    expect(await w.saved()).toMatchObject({ status: "failed" })
    expect(w.flow.state.get()).toMatchObject({ sending: false, step: "progress", sent: undefined })
    expect(w.onSent).not.toHaveBeenCalled()
    expect(w.bridgeIns.markSent).not.toHaveBeenCalled()
    expect(w.report).not.toHaveBeenCalled()
  })

  it("leaves a closed sheet alone, and still saves the hash and wallet the wallet returns later", async () => {
    const answer = walletAnswer()
    const { w, wake, sending, mine } = await signing()
    w.sheet.abort()
    mine()
    await wake()
    expect(await w.saved()).toMatchObject({ status: "pending", originTxHash: DEPOSIT })
    expect(w.bridgeIns.markSent).not.toHaveBeenCalled()

    answer.settle(DEPOSIT)
    await sending
    expect(w.bridgeIns.markSent).toHaveBeenCalledExactlyOnceWith((await w.saved())!.id, DEPOSIT)
    expect(w.track).toHaveBeenCalledOnce()
    expect(w.onSent).not.toHaveBeenCalled()
    expect(w.flow.state.get().sent).toBeUndefined()
    await vi.waitFor(async () =>
      expect(await w.contacts.all()).toMatchObject([
        { address: ACCOUNT, l1Wallet: { provenance: "deposit-attested" } },
      ]),
    )
  })

  it("ends the signing record when the wallet refuses while the chain shows nothing", async () => {
    const answer = walletAnswer()
    const { w, sending } = await signing()
    answer.refuse(REFUSAL)
    await sending
    await vi.waitFor(async () => expect((await w.saved())?.status).toBe("failed"))
    expect(w.flow.state.get()).toMatchObject({
      sending: false,
      sentFrom: undefined,
      step: "progress",
      sent: undefined,
    })
    expect(w.onSent).not.toHaveBeenCalled()
    expect(w.bridgeIns.markSent).not.toHaveBeenCalled()
    expect(w.report).not.toHaveBeenCalled()
  })

  it("stops watching the saved bridge-ins once the wallet answers", async () => {
    const answer = walletAnswer()
    // The hash is never saved, so only the flow's own end can release the watch.
    const { w } = await signing({ markSent: () => new Promise(() => {}) })
    expect(w.listening()).toBeGreaterThan(0)
    answer.settle(DEPOSIT)
    await vi.waitFor(() => expect(w.flow.state.get().step).toBe("status"))
    expect(w.listening()).toBe(0)
  })

  it("waits on, when another bridge-in gains a hash, for its own", async () => {
    const answer = walletAnswer()
    const { w, wake, sending } = await signing()
    const own = (await w.saved())!
    const other = await w.store.start({
      originChainId: 8453,
      depositor: ACCOUNT,
      recipient: FRESH,
      symbol: "USDC",
      inputDecimals: 6,
      outputSymbol: "USDC",
      outputDecimals: 6,
      outputToken: L1_USDC,
      quote: await priced(request({ inputAmount: 5_000_000n })),
      nonceHint: 3,
      // Newer than the sheet's own record, so it lists first.
      startTime: 5_000,
    })
    await w.store.markSent(other.id, OTHER)
    await wake()
    expect(w.flow.state.get()).toMatchObject({ sending: true, step: "progress" })

    answer.settle(DEPOSIT)
    await sending
    expect(await w.store.get(own.id)).toMatchObject({ originTxHash: DEPOSIT })
    expect(await w.store.get(other.id)).toMatchObject({ originTxHash: OTHER })
    expect(w.onSent).toHaveBeenCalledExactlyOnceWith(DEPOSIT)
  })
})

describe("an approval whose wallet gives no hash", () => {
  const GRANT = 20_000_000n
  /** Across's quote, its approval an ERC-20 `approve` of the spoke pool. */
  const approving = async (asked: BridgeInQuoteRequest) => {
    const quote = await priced(asked)
    const data = encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [SPOKE_POOL, GRANT],
    })
    return { ...quote, txs: [{ ...quote.txs[0]!, data }, quote.txs[1]!] }
  }

  beforeEach(() => {
    fakes.provider = approving
  })
  /** Lets the send take every step it can. */
  const settle = () => new Promise((done) => setTimeout(done, 10))

  /** Sends a bridge-in whose approval waits on the wallet, and reads the allowance once. */
  async function approvingSend() {
    const w = bridgeInWorld(() => fakes)
    const sending = reviewAndSend(w, request({ inputAmount: 20_000_000n }))
    await settle()
    expect(w.readContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: BASE_USDC,
        functionName: "allowance",
        args: [ACCOUNT, getAddress(SPOKE_POOL)],
      }),
    )
    return { w, sending }
  }

  it("goes on to the bridge call once the origin chain shows the allowance", async () => {
    fakes.approvalAnswer = new Promise<Hex>(() => {})
    const { w, sending } = await approvingSend()
    expect(fakes.sent).toHaveLength(1)
    w.pace.wake()
    await settle()
    expect(fakes.sent).toHaveLength(1)

    fakes.allowance = GRANT
    w.pace.wake()
    await settle()
    await sending
    expect(fakes.sent).toHaveLength(2)
    expect(fakes.waited).toEqual([])
    expect(await w.saved()).toMatchObject({ status: "pending", originTxHash: DEPOSIT })
    expect(w.flow.state.get()).toMatchObject({ step: "status", sending: false })
  })

  it("waits for a new read, not an allowance a sent bridge-in already spent", async () => {
    fakes.approvalAnswer = new Promise<Hex>(() => {})
    const first = await approvingSend()
    fakes.allowance = GRANT
    first.w.pace.wake()
    await first.sending
    expect(fakes.sent).toHaveLength(2)

    // The bridge call spent the allowance; the page still holds the read that showed it.
    fakes.allowance = 0n
    fakes.sent = []
    const w = bridgeInWorld(() => fakes, { allowances: first.w.allowance })
    void reviewAndSend(w, request({ inputAmount: 20_000_000n }))
    await settle()
    first.w.pace.wake()
    await settle()
    expect(fakes.sent).toHaveLength(1)
    expect(w.flow.state.get()).toMatchObject({ sending: true, step: "progress" })
  })

  it("waits for a read that succeeds, not the spent allowance a failed read keeps", async () => {
    fakes.approvalAnswer = new Promise<Hex>(() => {})
    const first = await approvingSend()
    fakes.allowance = GRANT
    first.w.pace.wake()
    await first.sending

    // The bridge call spent the allowance, and the next read fails.
    fakes.allowance = 0n
    fakes.sent = []
    let refuse!: (e: unknown) => void
    fakes.approvalAnswer = new Promise<Hex>((_, reject) => (refuse = reject))
    first.w.readContract.mockRejectedValueOnce(new Error("429 Too Many Requests"))
    const w = bridgeInWorld(() => fakes, { allowances: first.w.allowance })
    const sending = reviewAndSend(w, request({ inputAmount: 20_000_000n }))
    await settle()
    expect(first.w.allowance(8453, BASE_USDC, ACCOUNT, SPOKE_POOL).get()).toMatchObject({
      status: "ready",
      value: GRANT,
      error: expect.any(Error),
    })
    expect(fakes.sent).toHaveLength(1)

    refuse(REFUSAL)
    await sending
    expect(fakes.sent).toHaveLength(1)
    expect(await w.saved()).toBeUndefined()
    expect(w.flow.state.get()).toMatchObject({ sending: false, step: "progress" })
  })

  it("stops, saving nothing, when the wallet refuses the approval", async () => {
    let refuse!: (e: unknown) => void
    fakes.approvalAnswer = new Promise<Hex>((_, reject) => (refuse = reject))
    const { w, sending } = await approvingSend()
    refuse(REFUSAL)
    await sending
    expect(fakes.sent).toHaveLength(1)
    expect(await w.saved()).toBeUndefined()
    expect(w.flow.state.get()).toMatchObject({ sending: false, step: "progress" })
    expect(w.report).not.toHaveBeenCalled()
  })

  it("takes the wallet's hash and its receipt, and reads the allowance no more", async () => {
    const { w, sending } = await approvingSend()
    await sending
    expect(fakes.waited).toEqual([APPROVE])
    expect(fakes.sent).toHaveLength(2)
    const reads = w.readContract.mock.calls.length
    for (let i = 0; i < 3; i++) {
      w.pace.wake()
      await settle()
    }
    expect(w.readContract).toHaveBeenCalledTimes(reads)
  })

  it("reads the allowance no more once the sheet closes", async () => {
    fakes.approvalAnswer = new Promise<Hex>(() => {})
    const { w } = await approvingSend()
    w.sheet.abort()
    await settle()
    const reads = w.readContract.mock.calls.length
    fakes.allowance = GRANT
    for (let i = 0; i < 3; i++) {
      w.pace.wake()
      await settle()
    }
    expect(w.readContract).toHaveBeenCalledTimes(reads)
    expect(fakes.sent).toHaveLength(1)
  })
})
