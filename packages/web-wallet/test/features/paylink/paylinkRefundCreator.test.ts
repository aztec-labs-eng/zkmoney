/**
 * A link's refund starts only as the account that made it: the escrow pays its creator alone, so
 * another account's refund is refused before anything is proven or recorded. A refund the escrow
 * refuses fails as its code, read at the send.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { testPage, testCore, closeTestSession } from "../../support/page"
import { openTestSession } from "../../support/session"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { PaylinkTransaction } from "@obsidion/front-core"
import type { TxHashCallback } from "@obsidion/sdk"

const ONE_KEY = `0x${"11".repeat(32)}`
const TWO_KEY = `0x${"22".repeat(32)}`
const SECRET = `0x${"44".repeat(32)}`
const NOW = 1_800_000_000

const refund = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => `0x${"77".repeat(32)}`))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  PaylinkService: class {
    refundSponsoredPaylink = refund
    on() {}
    off() {}
  },
  decodePaylinkInline: () => ({
    paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
    secret: { toString: () => SECRET },
  }),
}))

const { recoverSponsoredLink } = await import(
  "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
)
const { activeNamespace, switchSession } = await import("../../../src/session/session")
const { pageSessionDeps } = await import("../../../src/app/sessionDeps")

const link: PaylinkTransaction = {
  action: "Pay To Email",
  emailPaymentAction: "Pay To Email",
  flavor: "direct",
  status: "success",
  timestamp: (NOW - 600) * 1000,
  txHash: `0x${"ab".repeat(32)}`,
  paylink: "https://wallet.example/link#frag",
  payToEmailSecret: SECRET,
  fallbackSecret: `0x${"55".repeat(32)}`,
  obsidionAccountAddress: ONE_KEY,
  fromClaimable: 0,
  untilClaimable: NOW + 86_400,
  refundableUntil: NOW + 3_600,
} as PaylinkTransaction

const deps = (account: string) =>
  ({
    session: openTestSession({
      sponsors: { context: async () => ({ fpcAddress: {}, policy: {} } as never) },
      wallet: {
        networkId: "0xnet",
        node: {
          getBlockData: async () => ({ header: { globalVariables: { timestamp: BigInt(NOW) } } }),
        },
      },
      account: { getAddress: () => ({ toString: () => account }) },
      contractService: {},
      teeSigner: {},
      token: {
        tokenAddressOrNull: undefined,
        fetchTokenInformation: async () => ({
          address: "0xdai",
          name: "DAI",
          symbol: "DAI",
          decimals: 18,
        }),
      },
    }),
  } as unknown as Parameters<typeof recoverSponsoredLink>[0])

beforeEach(async () => {
  refund.mockClear()
  await switchSession(
    activeNamespace(testCore().device),
    pageSessionDeps(testPage()),
  ).transfers.importHistoricRows([link])
})
afterEach(closeTestSession)

describe("recoverSponsoredLink", () => {
  it("refuses a refund by an account that did not make the link, before proving or recording", async () => {
    await expect(recoverSponsoredLink(deps(TWO_KEY), "frag")).rejects.toMatchObject({
      code: "paylink.notCreator",
    })
    expect(refund).not.toHaveBeenCalled()
    expect(await openTestSession().transfers.all()).toHaveLength(1)
  })

  /** A refund whose hash goes out before it returns, each step noted in `steps`. */
  const hashing = (steps: string[]) => {
    const hash = `0x${"77".repeat(32)}`
    refund.mockImplementationOnce(async (...args: unknown[]) => {
      steps.push("proved")
      await (args[2] as { onTxHash: TxHashCallback }).onTxHash(hash, { expiresAtMs: NOW * 1000 })
      return hash
    })
    return hash
  }

  it("leaves a refund another flow runs to the chain, its Operation begun first and holding the hash", async () => {
    const steps: string[] = []
    const hash = hashing(steps)
    const operations = openTestSession().operations
    const onTxHash = vi.fn(async () => {
      steps.push(`hash ${(await operations.get("op-move"))?.state}`)
    })
    const run = {
      operationId: "op-move",
      background: true,
      begun: async () => void steps.push("begun"),
    }
    await expect(
      recoverSponsoredLink(deps(ONE_KEY), "frag", undefined, onTxHash, undefined, run),
    ).resolves.toBe(hash)
    expect(steps).toEqual(["begun", "proved", "hash sent"])
    expect(await operations.get("op-move")).toMatchObject({
      state: "sent",
      txHash: hash,
      background: true,
    })
  })

  it.each([
    ["Assertion failed: nullifier already exists", "paylink.alreadySpent"],
    ["Invalid expiration timestamp", "paylink.windowClosed"],
  ] as const)("fails a refund the escrow refuses with %j as %s", async (text, code) => {
    refund.mockRejectedValueOnce(new Error(text))
    await expect(recoverSponsoredLink(deps(ONE_KEY), "frag")).rejects.toMatchObject({
      code,
      cause: { message: text },
    })
    const [record] = openTestSession().operations.view.get().records
    expect(record).toMatchObject({ state: "failed", failure: { code } })
  })

  it("settles the creator's own refund once it returns", async () => {
    const hash = hashing([])
    await expect(recoverSponsoredLink(deps(ONE_KEY), "frag")).resolves.toBe(hash)
    const [record] = openTestSession().operations.view.get().records
    expect(record).toMatchObject({ state: "settled", txHash: hash })
  })
})
