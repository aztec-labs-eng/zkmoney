import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { deriveMoveSalts, type SourceChain } from "@obsidion/front-core/headless"
import { computeStealthRecipientHash, type VaultMoveBurn } from "@obsidion/sdk"
import type { Address, Hex, PublicClient } from "viem"
import { describe, expect, it } from "vitest"
import {
  sourceSavingsDeposits,
  type ReadMoveBurns,
} from "../../../src/flows/migration/sourceSavingsDeposits"

const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const EXECUTOR = address("e1")
const ESCROW = address("e5")
const OWNER = AztecAddress.fromNumberUnsafe(1)
const SECRET = new Fr(5n)
const HEAD = 2000n

const bridge = (byte: string, rollupVersion = "6") =>
  ({
    portal: address(byte),
    l2Token: `0x${byte.repeat(32)}`,
    rollupVersion,
    deployedAtBlock: "100",
    features: [
      { id: "multistep", project: "multistep", contracts: { multiStepExecutor: EXECUTOR } },
    ],
  } as unknown as OxideEnvTuple)
const MAIN = bridge("a1")
const SAVINGS = bridge("b1")

type Kind = "executor" | "Sky escrow"

/** The burn of a move of `kind` that `secret`'s account made into `into`. */
async function moveBurn(kind: Kind, into: OxideEnvTuple, secret = SECRET) {
  const nonce = `0x${"44".repeat(32)}` as Hex
  const route =
    kind === "executor" ? { destination: into.portal as Address } : { skyEscrow: ESCROW }
  const salt = deriveMoveSalts(secret, { nonce, ...route }).recipient
  const recipientCommitment = (await computeStealthRecipientHash(salt, OWNER)).toString() as Hex
  const burn = { amount: 7n, nonce, recipientCommitment, ...route } as VaultMoveBurn
  return { burn, salt }
}

/**
 * An upgrade from `tuple` on a rollup listing `bridges`, where `burns` are what each token's burns
 * say, by portal, and `deposit` is the one a portal took.
 */
function upgrade(o: {
  tuple: OxideEnvTuple
  bridges?: OxideEnvTuple[]
  burns: Record<string, VaultMoveBurn[]>
  unread?: string[]
  deposit?: { portal: string; recipientCommitment: Hex }
}) {
  const read: { l2Token: string; executors: readonly Address[] }[] = []
  const moveBurns: ReadMoveBurns = async (_chain, { l2Token, portal, executors }) => {
    read.push({ l2Token, executors })
    return { burns: o.burns[String(portal)] ?? [], unread: o.unread ?? [] }
  }
  const publicClient = {
    getContractEvents: async (request: {
      address: string
      args: { recipientCommitment: string }
    }) =>
      request.address === o.deposit?.portal &&
      request.args.recipientCommitment === o.deposit.recipientCommitment
        ? [{ args: { key: "0x1234", index: 9n, amount: 40n }, blockNumber: 1928n, removed: false }]
        : [],
  } as unknown as PublicClient
  const unverified: string[] = []
  const deposits = sourceSavingsDeposits({
    page: {
      chain: {
        manifestBridges: { read: async () => o.bridges ?? [MAIN, SAVINGS] },
        portalDomain: (portal: Address) => ({ read: async () => portal }),
      },
    } as never,
    chain: {
      kind: "pxe",
      account: { getAddress: () => OWNER },
    } as unknown as SourceChain,
    tuple: o.tuple,
    sourceTuples: [o.tuple],
    publicClient,
    masterSecret: SECRET,
    scanHead: HEAD,
    onUnverified: (move) => unverified.push(move.nonce),
    moveBurns,
  })
  return { deposits, unverified, read }
}

describe("source Savings deposit recovery", () => {
  it.each([
    ["in", "executor", MAIN, SAVINGS],
    ["out", "executor", SAVINGS, MAIN],
    ["in", "Sky escrow", MAIN, SAVINGS],
    ["out", "Sky escrow", SAVINGS, MAIN],
  ] as const)(
    "finds the unspent deposit of a move %s through the %s, from the burn of the other token",
    async (_direction, kind, from, into) => {
      const { burn, salt } = await moveBurn(kind, into)
      const { deposits, unverified } = upgrade({
        tuple: into,
        burns: { [from.portal]: [burn] },
        deposit: { portal: into.portal, recipientCommitment: burn.recipientCommitment },
      })
      expect(await deposits).toEqual([
        {
          messageKey: "0x1234",
          messageLeafIndex: "9",
          l1BlockNumber: "1928",
          sharedSecretSalt: salt.toString(),
          amount: "40",
        },
      ])
      expect(unverified).toEqual([])
    },
  )

  it.each(["executor", "Sky escrow"] as const)(
    "leaves a deposit the %s made into another portal to that portal's upgrade",
    async (kind) => {
      const { burn } = await moveBurn(kind, SAVINGS)
      const { deposits, unverified } = upgrade({
        tuple: MAIN,
        burns: { [MAIN.portal]: [burn] },
        deposit: { portal: SAVINGS.portal, recipientCommitment: burn.recipientCommitment },
      })
      expect(await deposits).toEqual([])
      expect(unverified).toEqual([])
    },
  )

  it("skips and reports a move whose commitment the account does not reproduce", async () => {
    const { burn } = await moveBurn("executor", SAVINGS, new Fr(6n))
    const { deposits, unverified } = upgrade({
      tuple: SAVINGS,
      burns: { [MAIN.portal]: [burn] },
      deposit: { portal: SAVINGS.portal, recipientCommitment: burn.recipientCommitment },
    })
    expect(await deposits).toEqual([])
    expect(unverified).toEqual([burn.nonce])
  })

  it("reads every token of the source's rollup, for burns through its executor, and no other's", async () => {
    const { deposits, read } = upgrade({
      tuple: SAVINGS,
      bridges: [MAIN, SAVINGS, bridge("c1", "5")],
      burns: {},
    })
    expect(await deposits).toEqual([])
    const executors = [EXECUTOR]
    expect(read).toEqual([
      { l2Token: MAIN.l2Token, executors },
      { l2Token: SAVINGS.l2Token, executors },
    ])
  })

  it("fails the scan while the node has not indexed a burn", async () => {
    const { deposits } = upgrade({ tuple: SAVINGS, burns: {}, unread: ["0x07"] })
    await expect(deposits).rejects.toMatchObject({ code: "scan.incomplete" })
  })

  it("propagates source-event failures instead of reporting an empty deposit list", async () => {
    const unavailable = new Error("source unavailable")
    const savingsMoves = async () => {
      throw unavailable
    }
    await expect(
      sourceSavingsDeposits({
        page: {} as never,
        chain: { kind: "generation", session: { address: "account", savingsMoves } } as never,
        tuple: SAVINGS,
        sourceTuples: [SAVINGS],
        publicClient: {} as never,
        masterSecret: {} as never,
        scanHead: HEAD,
      }),
    ).rejects.toBe(unavailable)
  })
})
