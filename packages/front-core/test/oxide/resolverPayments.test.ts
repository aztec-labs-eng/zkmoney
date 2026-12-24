// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import { keccak256, type Address, type Hex } from "viem"
import { secp256k1 } from "@noble/curves/secp256k1"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { encodeDepositIntentData } from "@obsidion/l1-contracts/intent.js"
import { computeIntentSIPAAddress } from "@obsidion/l1-contracts/intent_sipa.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { SipaDeposit } from "../../src/engine/deposits/sipaDeposits"

const mocks = vi.hoisted(() => ({ readAccountResolution: vi.fn() }))

// The derivation runs for real. Only the chain reads are stubbed: the resolver's records and each
// factory's deposit implementation.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1682
vi.mock("@obsidion/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@obsidion/sdk")>()
  return {
    ...actual,
    readAccountResolution: mocks.readAccountResolution,
    readDepositSIPAImplementation: vi.fn(
      async (_client: unknown, generation: { sipaFactory: string }) =>
        generation.sipaFactory.toLowerCase() === SUSDS_FACTORY
          ? SUSDS_IMPLEMENTATION
          : DAI_IMPLEMENTATION,
    ),
  }
})

import { computeStealthRecipientHash, deriveSharedSecret } from "@obsidion/sdk"
import { MAX_NONCE } from "@obsidion/core/constants"
import {
  createResolverLookback,
  createResolverPassReads,
  createResolverWindow,
  readResolverDeployments,
  RESOLVER_LOOKBACK_DAYS,
  RESOLVER_MAX_NONCES_PER_DAY,
  RESOLVER_READS_PER_PASS,
  RESOLVER_SEARCH_PASS,
  RESOLVER_SLOTS,
  resolverSearchSpan,
  searchResolverNonces,
  type ResolverCandidate,
  type ResolverDeployment,
  type ResolverDeploymentSource,
  type ResolverSearchSpan,
} from "../../src/oxide/resolverPayments"

const DAI = "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b"
const SUSDS = "0x5a1e0c2f3b4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f"
const DAI_PORTAL = "0xda10000000000000000000000000000000000001"
const SUSDS_PORTAL = "0x5005000000000000000000000000000000000002"
const DAI_TABLE = "0xda20000000000000000000000000000000000003"
const SUSDS_TABLE = "0x5006000000000000000000000000000000000004"
const DAI_FACTORY = "0x239474855dff1eb58dca3ee877d599e3c6bd0bd2"
const SUSDS_FACTORY = "0x4a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b"
const DAI_IMPLEMENTATION = "0x39dd57b9f2b16e5c9e9e35e18b73c8a2a5d1f7c4"
const SUSDS_IMPLEMENTATION = "0x6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d"
const ACCOUNT_FACTORY = "0x8b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c"
const REGISTRY = "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f"
const RECOVERY_ACCOUNT = "0x4444444444444444444444444444444444444444" as Address
const RECIPIENT = AztecAddress.fromStringUnsafe(
  "0x0aa1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f",
)
const ROLLUP_VERSION = 4127419662n

const point = (scalar: bigint) => {
  const p = secp256k1.ProjectivePoint.BASE.multiply(scalar).toAffine()
  return { x: p.x, y: p.y }
}
const STEALTH_SCALAR = 0x1f2e3d4c5b6a79881726354453627180918273645546372819a0b1c2d3e4f5a6n
const RESOLVER_SCALAR = 0x0a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20212223242526272829n
const STEALTH_PUBLIC = point(STEALTH_SCALAR)
const RESOLVER_PUBLIC = point(RESOLVER_SCALAR)
const KEYS = { stealthScalar: STEALTH_SCALAR, selfSipaKey: new Fr(9n), recipient: RECIPIENT }

const NOW = Date.UTC(2026, 0, 15, 12)
const TODAY = Math.floor(NOW / 1000 / 86_400)
const DAY_MS = 86_400_000

const DAI_TOKEN = { address: DAI as Address, symbol: "DAI", decimals: 18 }
const SUSDS_TOKEN = { address: SUSDS as Address, symbol: "sUSDS", decimals: 18 }

const deployment = (asset: "DAI" | "sUSDS"): ResolverDeployment =>
  asset === "DAI"
    ? {
        portal: DAI_PORTAL as Address,
        sipaFactory: DAI_FACTORY as Address,
        protocol: "account",
        forwardingTable: DAI_TABLE as Address,
        implementation: DAI_IMPLEMENTATION as Address,
        rollupVersion: ROLLUP_VERSION,
        resolverPublicKey: RESOLVER_PUBLIC,
        recoveryAccount: RECOVERY_ACCOUNT,
        accountFactory: ACCOUNT_FACTORY as Address,
        tokens: [DAI_TOKEN],
      }
    : {
        portal: SUSDS_PORTAL as Address,
        sipaFactory: SUSDS_FACTORY as Address,
        protocol: "account",
        forwardingTable: SUSDS_TABLE as Address,
        implementation: SUSDS_IMPLEMENTATION as Address,
        rollupVersion: ROLLUP_VERSION,
        resolverPublicKey: RESOLVER_PUBLIC,
        recoveryAccount: RECOVERY_ACCOUNT,
        accountFactory: ACCOUNT_FACTORY as Address,
        tokens: [SUSDS_TOKEN],
      }

/**
 * What the oxide gateway hands out at `(day, nonce)`, computed from the resolver's side of the
 * ECDH: its private key against the account's registered public key.
 */
async function resolverHandsOut(d: ResolverDeployment, day: number, nonce: number) {
  const salt = deriveSharedSecret(STEALTH_PUBLIC, RESOLVER_SCALAR, day, nonce)
  const recipientCommitment = (await computeStealthRecipientHash(salt, RECIPIENT)).toString() as Hex
  const intentHash = keccak256(encodeDepositIntentData(recipientCommitment))
  const address = computeIntentSIPAAddress(d.sipaFactory, {
    implementation: d.implementation,
    intentHash,
    recoveryCommitment: deriveRecoveryCommitment(
      salt,
      EthAddress.fromString(d.recoveryAccount),
    ).toString() as Hex,
    forwardingTable: d.forwardingTable,
    rollupVersion: d.rollupVersion,
    resweepable: true,
  })
  return { address: address.toLowerCase(), salt, recipientCommitment, intentHash }
}

async function handedOut(d: ResolverDeployment, day: number, nonces: number[]) {
  return Promise.all(nonces.map(async (n) => (await resolverHandsOut(d, day, n)).address))
}

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i)

/** The account's held record at `address` under `salt`. */
const held = (address: string, salt: { toString(): string }) =>
  ({
    sipaAddress: address,
    messageSecret: salt.toString(),
    recipientL2Address: RECIPIENT.toString(),
  } as SipaDeposit)

const addresses = (candidates: { sipaAddress: string }[]) =>
  candidates.map((c) => c.sipaAddress.toLowerCase())

beforeEach(() => {
  mocks.readAccountResolution.mockReset()
})

// Each case derives thousands of real addresses.
describe("createResolverWindow", { timeout: 60_000 }, () => {
  const PER_DAY = RESOLVER_MAX_NONCES_PER_DAY
  /** The window's days, today first. */
  const days = (today: number) => range(0, RESOLVER_LOOKBACK_DAYS).map((i) => today - i)
  /** Every day and nonce the window reads of one deployment, in its order. */
  const everySlot = (today: number) =>
    days(today).flatMap((day) => range(0, PER_DAY).map((n) => [day, n]))
  const slots = (candidates: ResolverCandidate[]) => candidates.map((c) => [c.day, c.nonce])
  const on = (candidates: ResolverCandidate[], day: number) =>
    candidates.filter((c) => c.day === day)

  it("reads every nonce up to the per-day bound of each deployment's look-back days, paid or not", async () => {
    const window = createResolverWindow(RESOLVER_SLOTS)
    const [dai, susds] = [deployment("DAI"), deployment("sUSDS")]

    const candidates = await window(KEYS, [dai, susds], [], NOW)

    expect(slots(candidates)).toEqual([...everySlot(TODAY), ...everySlot(TODAY)])
    expect(addresses(on(candidates, TODAY))).toEqual([
      ...(await handedOut(dai, TODAY, range(0, PER_DAY))),
      ...(await handedOut(susds, TODAY, range(0, PER_DAY))),
    ])
    const paid = await resolverHandsOut(dai, TODAY, 2)
    expect(candidates.find((c) => c.sipaAddress.toLowerCase() === paid.address)).toMatchObject({
      messageSecret: paid.salt.toString(),
      recipientHash: paid.recipientCommitment,
      origin: {
        protocol: "account",
        sipaFactory: DAI_FACTORY,
        implementation: DAI_IMPLEMENTATION,
        intentHash: paid.intentHash,
        resweepable: true,
        recoveryAccount: RECOVERY_ACCOUNT,
      },
    })
  })

  it("leaves the recorded address out and still reads the nonces around it", async () => {
    const dai = deployment("DAI")
    const used = await resolverHandsOut(dai, TODAY, 2)

    const candidates = await createResolverWindow(RESOLVER_SLOTS)(
      KEYS,
      [dai],
      [held(used.address, used.salt)],
      NOW,
    )

    expect(addresses(on(candidates, TODAY))).toEqual(
      await handedOut(dai, TODAY, [0, 1, ...range(3, PER_DAY)]),
    )
    expect(slots(on(candidates, TODAY - 1))).toEqual(range(0, PER_DAY).map((n) => [TODAY - 1, n]))
  })

  it("never derives past the per-day bound however far the used nonces reach", async () => {
    const dai = deployment("DAI")
    const records = await Promise.all(
      range(0, PER_DAY + 10).map(async (nonce) => {
        const { address, salt } = await resolverHandsOut(dai, TODAY, nonce)
        return held(address, salt)
      }),
    )

    const candidates = await createResolverWindow(RESOLVER_SLOTS)(KEYS, [dai], records, NOW)

    expect(on(candidates, TODAY)).toEqual([])
    expect(candidates).toHaveLength((RESOLVER_LOOKBACK_DAYS - 1) * PER_DAY)
  })

  it("moves to the next day with the time it is given, and drops the oldest", async () => {
    const dai = deployment("DAI")

    const candidates = await createResolverWindow(RESOLVER_SLOTS)(KEYS, [dai], [], NOW + DAY_MS)

    expect(slots(candidates)).toEqual(everySlot(TODAY + 1))
    expect(addresses(on(candidates, TODAY + 1))).toEqual(
      await handedOut(dai, TODAY + 1, range(0, PER_DAY)),
    )
  })

  it("derives new addresses when a refreshed deployment changes an input", async () => {
    const window = createResolverWindow(RESOLVER_SLOTS)
    const dai = deployment("DAI")
    await window(KEYS, [dai], [], NOW)
    const changed = { ...dai, implementation: SUSDS_IMPLEMENTATION as Address }

    const candidates = await window(KEYS, [changed], [], NOW)

    expect(addresses(on(candidates, TODAY))).toEqual(
      await handedOut(changed, TODAY, range(0, PER_DAY)),
    )
  })

  it("leaves out an address discovery already holds under the same salt", async () => {
    const dai = deployment("DAI")
    const paid = await resolverHandsOut(dai, TODAY, 0)

    const candidates = await createResolverWindow(RESOLVER_SLOTS)(
      KEYS,
      [dai],
      [held("0x1111111111111111111111111111111111111111", paid.salt)],
      NOW,
    )

    expect(addresses(candidates)).not.toContain(paid.address)
  })
})

describe("createResolverLookback", () => {
  const on = (day: number) => day * DAY_MS

  it("starts an account the day before its last read with no deployment, and no other account", () => {
    const lookback = createResolverLookback()
    for (const day of [TODAY - 1, TODAY]) lookback("a", false, on(day))
    expect(lookback("a", true, on(TODAY))).toBe(2)
    expect(lookback("a", true, on(TODAY + 3))).toBe(5)
    expect(lookback("a", true, on(TODAY + 90))).toBe(RESOLVER_LOOKBACK_DAYS)
    expect(lookback("b", true, on(TODAY + 3))).toBe(RESOLVER_LOOKBACK_DAYS)
  })

  it("keeps every day of an account a later read finds no deployment for", () => {
    const lookback = createResolverLookback()
    lookback("a", true, on(TODAY))
    lookback("a", false, on(TODAY))
    expect(lookback("a", true, on(TODAY))).toBe(RESOLVER_LOOKBACK_DAYS)
  })

  it("keeps every day where L1's clock was unknown at each read with no deployment", () => {
    const lookback = createResolverLookback()
    lookback("a", false, undefined)
    expect(lookback("a", true, on(TODAY))).toBe(RESOLVER_LOOKBACK_DAYS)
  })
})

describe("createResolverPassReads", () => {
  const candidate = (n: number) =>
    ({ sipaAddress: `0x${n.toString(16).padStart(40, "0")}` } as ResolverCandidate)
  const window = (from: number, to: number) => range(from, to).map(candidate)
  const numbers = (picked: ResolverCandidate[]) => picked.map((c) => Number(c.sipaAddress))

  it("reads a window over budget in turns, each address within ceil(size / budget) passes", () => {
    const reads = createResolverPassReads(4)
    const all = window(0, 10)

    const passes = [reads(all), reads(all), reads(all), reads(all)].map(numbers)

    expect(passes).toEqual([
      [0, 1, 2, 3],
      [4, 5, 6, 7],
      [0, 1, 8, 9],
      [2, 3, 4, 5],
    ])
  })

  it("reads an address new to the window on the next pass, ahead of those read before", () => {
    const reads = createResolverPassReads(4)
    reads(window(0, 6))

    const next = numbers(reads([candidate(100), ...window(0, 6)]))

    expect(next).toEqual([100, 0, 4, 5])
  })

  it("reads a window within budget whole on every pass", () => {
    const reads = createResolverPassReads()
    const all = window(0, RESOLVER_READS_PER_PASS)

    expect(numbers(reads(all))).toEqual(numbers(all))
    expect(numbers(reads(all))).toEqual(numbers(all))
  })
})

describe("readResolverDeployments", () => {
  const daiTuple = {
    portal: DAI_PORTAL,
    sipaFactory: DAI_FACTORY,
    forwardingTable: DAI_TABLE,
    accountFactory: ACCOUNT_FACTORY,
    accountMetadataRegistry: REGISTRY,
  } as unknown as OxideEnvTuple
  const susdsTuple = {
    ...daiTuple,
    portal: SUSDS_PORTAL,
    sipaFactory: SUSDS_FACTORY,
    forwardingTable: SUSDS_TABLE,
  }
  const sources: ResolverDeploymentSource[] = [
    { tuple: daiTuple, tokens: [DAI_TOKEN] },
    { tuple: susdsTuple, tokens: [SUSDS_TOKEN] },
  ]
  const resolution = (forwardingTable: string, publicKey = STEALTH_PUBLIC) => ({
    l2Address: RECIPIENT.toString(),
    rollupVersion: ROLLUP_VERSION,
    publicKey,
    operator: {
      owner: "0x0e00000000000000000000000000000000000003",
      l2Address: "0x01",
      url: "https://resolver.test/{sender}/{data}.json",
      forwardingTable,
      resolverPublicKey: RESOLVER_PUBLIC,
    },
  })
  const read = (s: ResolverDeploymentSource[]) =>
    readResolverDeployments({
      publicClient: {} as never,
      sources: s,
      recoveryAccount: RECOVERY_ACCOUNT,
      recipient: RECIPIENT,
      stealthPublicKey: STEALTH_PUBLIC,
    })

  it("serves only the deployment whose forwarding table the account's operator names, with its tokens", async () => {
    mocks.readAccountResolution.mockResolvedValue(resolution(DAI_TABLE))

    expect(await read(sources)).toEqual([deployment("DAI")])
    // One registry, read once.
    expect(mocks.readAccountResolution).toHaveBeenCalledOnce()
  })

  it("serves a second asset whose own registry names an operator on its forwarding table", async () => {
    const own = {
      ...susdsTuple,
      accountMetadataRegistry: "0x7777777777777777777777777777777777777777",
    }
    mocks.readAccountResolution.mockImplementation(async (_c: unknown, registry: string) =>
      resolution(registry === REGISTRY ? DAI_TABLE : SUSDS_TABLE),
    )

    expect(await read([sources[0]!, { tuple: own, tokens: [SUSDS_TOKEN] }])).toEqual([
      deployment("DAI"),
      deployment("sUSDS"),
    ])
  })

  it("skips an account with no record, or one recorded under another key", async () => {
    mocks.readAccountResolution.mockResolvedValueOnce(null)
    expect(await read(sources)).toEqual([])
    mocks.readAccountResolution.mockResolvedValueOnce(resolution(DAI_TABLE, RESOLVER_PUBLIC))
    expect(await read(sources)).toEqual([])
  })
})

describe("searchResolverNonces", () => {
  /**
   * Two resolver deployments, of 76 and 65 days of one key, the second holding the address at daily
   * nonce `nonce`, and a deployment with no resolver key, which nothing may search.
   */
  function world(nonce: number | undefined) {
    const asked: { slots: number; from: number; to: number }[] = []
    const span = (slots: number, holds: boolean): ResolverSearchSpan<"record"> => ({
      slots,
      async search(nonces) {
        if (!slots) throw new Error("searched a deployment with no resolver key")
        asked.push({ slots, ...nonces })
        const inBand = nonce !== undefined && nonces.from <= nonce && nonce < nonces.to
        return holds && inBand ? "record" : null
      },
    })
    return { asked, spans: [span(76, false), span(0, false), span(65, true)] }
  }

  it.each([
    ["nonce 128", 128],
    ["nonce 240", 240],
    ["the last nonce", MAX_NONCE - 1],
    ["no nonce", undefined],
  ])(
    "passes on from where it stopped until it finds %s, within its budget each pass",
    async (_, nonce) => {
      const { asked, spans } = world(nonce)
      let from = 0
      for (;;) {
        const before = asked.length
        const pass = await searchResolverNonces(spans, from)
        const bands = asked.slice(before)
        expect(bands.every((band) => band.from === from)).toBe(true)
        expect(bands.reduce((sum, b) => sum + b.slots * (b.to - b.from), 0)).toBeLessThanOrEqual(
          RESOLVER_SEARCH_PASS,
        )
        if (!pass || "record" in pass) {
          expect(pass).toEqual(nonce === undefined ? null : { record: "record" })
          break
        }
        expect(pass.next).toBe(bands.at(-1)!.to)
        from = pass.next
      }
      if (nonce === undefined) expect(asked.at(-1)!.to).toBe(MAX_NONCE)
    },
  )

  it("finds an address at daily nonce 127 of 141 days in its first pass", async () => {
    expect(await searchResolverNonces(world(127).spans, 0)).toEqual({ record: "record" })
  })

  it("finds the address past a deployment whose search fails, and throws the failure when none holds it", async () => {
    const failure = new Error("node unreachable")
    const failing = (nonce: number | undefined): ResolverSearchSpan<"record">[] => {
      const [first, ...rest] = world(nonce).spans
      return [{ slots: first!.slots, search: () => Promise.reject(failure) }, ...rest]
    }
    await expect(searchResolverNonces(failing(0), 0)).resolves.toEqual({ record: "record" })
    await expect(searchResolverNonces(failing(undefined), 0)).rejects.toBe(failure)
  })
})

describe("resolverSearchSpan", () => {
  it("finds the address the resolver handed out at daily nonce 999,990, in the band that holds it", async () => {
    const dai = deployment("DAI")
    const paid = await resolverHandsOut(dai, TODAY - 1, 999_990)
    const span = resolverSearchSpan(KEYS, dai, paid.address as Address, TODAY - 2, TODAY)

    expect(span.slots).toBe(3)
    expect(await span.search({ from: 999_985, to: 999_990 })).toBeNull()
    const found = await span.search({ from: 999_990, to: 999_993 })
    expect(found).toMatchObject({
      day: TODAY - 1,
      nonce: 999_990,
      messageSecret: paid.salt.toString(),
      recipientHash: paid.recipientCommitment,
      origin: { sipaFactory: DAI_FACTORY, intentHash: paid.intentHash, resweepable: true },
    })
    expect(found!.sipaAddress.toLowerCase()).toBe(paid.address)
  })

  it("finds a quiet day's nonce 15 in a search's first pass", async () => {
    const dai = deployment("DAI")
    const paid = await resolverHandsOut(dai, TODAY, 15)
    const spans = [resolverSearchSpan(KEYS, dai, paid.address as Address, TODAY - 40, TODAY)]

    const pass = await searchResolverNonces(spans, 0)

    expect(pass).toMatchObject({ record: { day: TODAY, nonce: 15 } })
  })

  it("reads nothing past the last nonce", async () => {
    const dai = deployment("DAI")
    const foreign = "0x00000000000000000000000000000000000000bb" as Address
    const spans = [resolverSearchSpan(KEYS, dai, foreign, TODAY - 1, TODAY)]

    expect(await searchResolverNonces(spans, MAX_NONCE - 3)).toBeNull()
  })
})
