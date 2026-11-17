// The claim of a paylink over front-core's LinkClaimer, with stores in memory and an sdk that exists
// only in this file.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { DEFAULT_CONTRACTS, Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  createOperations,
  createPaylinks,
  linkIdFor,
  memoryBackend,
  memoryStore,
  openDatabase,
  type ClaimOperation,
  type PaylinkRecord,
  type ProvingProgress,
} from "@obsidion/front-core"
import {
  encodePaylinkInline,
  type ClaimSponsorContext,
  type PaylinkParams,
  type TxHashCallback,
} from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { claimRefusal, openLinkClaims, type LinkClaimDeps } from "../src/app/linkClaim"

const ME = `0x${"11".repeat(32)}`
const CLAIM = `0x${"c1".repeat(32)}`
const OP = "paylink-claim-1"
const AMOUNT = 25_000_000n
const NOW = 1_800_000_000_000
const REGISTERED = { fpcAddress: "0xfpc", railId: 1 } as unknown as ClaimSponsorContext
const VOUCHER = { fpcAddress: "0xfpc", railId: 2 } as unknown as ClaimSponsorContext

const params: PaylinkParams = {
  secret: new Fr(7n),
  paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
  classId: new Fr(2n),
  chainId: 31337,
  fallbackKeyHash: new Fr(3n),
  rollupVersion: 1,
  escrowTagSecret: Grumpkin.generator,
}
const fragment = encodePaylinkInline(params)

/** The link this account made: the creator claims it too. */
const ownLink = {
  id: linkIdFor(params),
  timestamp: 1,
  txHash: "0xfund",
  amountAtomic: AMOUNT,
  token: {
    symbol: "DAI",
    name: "Dai",
    address: "0xtoken",
    logo: "",
    amount: 25,
    decimals: 6,
    price: 1,
  },
  flavor: "direct",
  payToEmailSecret: params.secret.toString(),
  obsidionAccountAddress: ME,
} as PaylinkRecord

/** The sdk's proof and send: it hands the node the claim, then waits for `included`. */
type Proof = (onTxHash: TxHashCallback) => Promise<string>
const sends =
  (included: Promise<void> = Promise.resolve()): Proof =>
  async (onTxHash) => {
    await onTxHash(CLAIM, { expiresAtMs: 0 })
    await included
    return CLAIM
  }
const reverts =
  (message: string): Proof =>
  async () => {
    throw new Error(message)
  }
const open = () => Promise.resolve()

type Device = Awaited<ReturnType<typeof device>>

/** A device's stores over `entries`: the same entries are the same device after a restart. */
async function device(entries = new Map<string, string>()) {
  const db = openDatabase(memoryBackend(entries)).scoped("ns.")
  const paylinks = createPaylinks({ db, transfers: { ready: Promise.resolve() } })
  const operations = createOperations({ db, now: () => NOW })
  await Promise.all([paylinks.ready, operations.ready])
  return { db, paylinks, operations }
}

/** The operation `runOperation` begins before it runs the claim. */
async function begun({ operations }: Device, operationId = OP): Promise<ClaimOperation> {
  await operations.begin({ operationId, flow: "paylink-claim", summary: "Paylink" })
  return {
    operationId,
    describe: () => {},
    transfer: async (transfer) => {
      await operations.apply(operationId, { type: "transfer", transfer })
    },
  }
}

function claims(stores: Device, over: Partial<LinkClaimDeps> & { proof?: Proof } = {}) {
  const { proof = sends(), ...deps } = over
  const claimSponsoredPaylink = vi.fn(
    (_: PaylinkParams, __: ClaimSponsorContext, opts?: { onTxHash?: TxHashCallback }) =>
      proof(opts!.onTxHash!),
  )
  const sponsor = vi.fn(() => Promise.resolve(REGISTERED))
  const sponsorMined = vi.fn()
  const made = openLinkClaims({
    wallet: { networkId: "0xNET", node: { getTxReceipt: () => Promise.resolve(undefined) } },
    account: { getAddress: () => ({ toString: () => ME }) },
    tokenService: {
      fetchTokenInformation: () =>
        Promise.resolve({ address: "0xtoken", name: "Dai", symbol: "DAI", decimals: 6 }),
    },
    contractService: {},
    paylinks: () =>
      Promise.resolve({
        sync_note: () => Promise.resolve({ amount: AMOUNT }),
        claimSponsoredPaylink,
      }),
    sponsor,
    sponsorMined,
    voucher: () => Promise.resolve(undefined),
    links: stores,
    progress: memoryStore<ProvingProgress>({
      stages: {},
      waitingForLastSend: false,
      signing: { started: 0, ended: 0, failed: false },
    }).readonly,
    network: Network.SANDBOX,
    now: () => NOW,
    ...deps,
  } as unknown as LinkClaimDeps)
  return { made, claimSponsoredPaylink, sponsor, sponsorMined }
}

describe("claimLink", () => {
  it("answers once the claim's record holds its hash, and marks the creator's own link claimed once it lands", async () => {
    const stores = await device()
    await stores.paylinks.put(ownLink)
    let include!: () => void
    const included = new Promise<void>((resolve) => (include = resolve))
    const subscribing = { ...REGISTERED, subscribe: {} } as ClaimSponsorContext
    const run = claims(stores, {
      proof: sends(included),
      sponsor: () => Promise.resolve(subscribing),
    })

    const sent = await run.made.claimLink(fragment, await begun(stores), open)

    expect(sent.txHash).toBe(CLAIM)
    expect(await stores.operations.get(OP)).toMatchObject({
      state: "sent",
      txHash: CLAIM,
      kind: "paylink-claim",
      payload: { amountAtomic: String(AMOUNT), linkId: ownLink.id },
    })
    expect(await stores.paylinks.get(ownLink.id)).not.toHaveProperty("isClaimed")
    expect(run.sponsorMined).not.toHaveBeenCalled()
    include()
    await sent.landed
    expect(await stores.paylinks.get(ownLink.id)).toMatchObject({
      isClaimed: true,
      claimedBy: "self",
      claimedAt: NOW,
    })
    expect(run.sponsorMined).toHaveBeenCalledWith(subscribing)
  })

  it("notes a landed claim that carried no subscribe too, so its ClaimFPC is owed a refuel check", async () => {
    const stores = await device()
    await stores.paylinks.put(ownLink)
    const run = claims(stores)

    const sent = await run.made.claimLink(fragment, await begun(stores), open)
    await sent.landed

    expect(run.sponsorMined).toHaveBeenCalledWith(REGISTERED)
  })

  it.each([
    ["Transaction reverted: Existing nullifier", "paylink.claimed"],
    ["Invalid expiration timestamp", "paylink.windowClosed"],
    ["Assertion failed: window not open", "paylink.notClaimableYet"],
  ])("refuses as the link did when the claim fails with %s", async (message, refusal) => {
    const stores = await device()
    await stores.paylinks.put(ownLink)
    const run = claims(stores, { proof: reverts(message) })

    const error = await run.made
      .claimLink(fragment, await begun(stores), open)
      .catch((e: unknown) => e)

    expect(claimRefusal(error)).toBe(refusal)
    expect(await stores.operations.get(OP)).not.toHaveProperty("txHash")
    expect(await stores.paylinks.get(ownLink.id)).not.toHaveProperty("isClaimed")
  })

  it("names no refusal for a failure that is not the link's", () => {
    expect(claimRefusal(new Error("fee payer out of funds"))).toBeUndefined()
  })

  it("leaves the link claimable when the app dies mid-proof, and the next launch claims it", async () => {
    const entries = new Map<string, string>()
    const before = await device(entries)
    await before.paylinks.put(ownLink)
    let proved!: () => void
    const proving = new Promise<void>((resolve) => (proved = resolve))
    const dying = claims(before, {
      proof: () => {
        proved()
        return new Promise<string>(() => {})
      },
    })
    void dying.made.claimLink(fragment, await begun(before), open)
    await proving

    expect(await before.operations.get(OP)).not.toHaveProperty("txHash")
    expect(await before.paylinks.get(ownLink.id)).not.toHaveProperty("isClaimed")

    const after = await device(entries)
    const retry = claims(after)
    const sent = await retry.made.claimLink(fragment, await begun(after, "paylink-claim-2"), open)
    await sent.landed

    expect(sent.txHash).toBe(CLAIM)
    expect(await after.paylinks.get(ownLink.id)).toMatchObject({
      isClaimed: true,
      claimedBy: "self",
    })
  })

  it("pays with the link's own voucher when the account cannot ride the registered rail", async () => {
    const stores = await device()
    const run = claims(stores, {
      sponsor: () => Promise.reject(new WalletError("sponsorship.unconfirmed")),
      voucher: () => Promise.resolve(VOUCHER),
    })

    await (
      await run.made.claimLink(fragment, await begun(stores), open)
    ).landed

    expect(run.claimSponsoredPaylink).toHaveBeenCalledWith(
      params,
      VOUCHER,
      expect.objectContaining({ voucher: { railId: 2 } }),
    )
  })

  it("fails as the ClaimFPC refused the registered rail when the link holds no voucher", async () => {
    const stores = await device()
    const run = claims(stores, {
      sponsor: () => Promise.reject(new Error("insufficient fee payer balance")),
    })

    await expect(run.made.claimLink(fragment, await begun(stores), open)).rejects.toMatchObject({
      code: "sponsorship.paused",
    })
    expect(run.claimSponsoredPaylink).not.toHaveBeenCalled()
  })

  it("reads, signs and proves nothing when the gate refuses", async () => {
    const stores = await device()
    const run = claims(stores)
    const refusal = new WalletError("invariant")

    const claimed = run.made.claimLink(fragment, await begun(stores), () => Promise.reject(refusal))

    await expect(claimed).rejects.toBe(refusal)
    expect(run.sponsor).not.toHaveBeenCalled()
    expect(run.claimSponsoredPaylink).not.toHaveBeenCalled()
  })
})
