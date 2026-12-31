/**
 * The shared migration session keeps a run's approvals under the passkey that signs them, for the
 * record update and the source's refund prompts alike: another passkey on the same run is asked
 * again, and the first passkey's saved approvals answer when it returns. It also builds the witness
 * that opens the migration rail.
 */
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"

type Hex = `0x${string}`
type RecordSigner = (userOpHash: Hex, expectedStateHash: Hex) => Promise<unknown>

const h = vi.hoisted(() => ({
  services: [] as Array<{ signRecordUpdate: RecordSigner }>,
  /** The name claim the registry logged for the account, if it holds a name. */
  claim: null as { nameHash: Hex; nonce: string; deadline: string; signature: Hex } | null,
  /** The bootstrap key's proof, which the sdk derives from the key. */
  keyProof: {
    bootstrapPubKeyX: new Uint8Array(32).fill(1),
    bootstrapPubKeyY: new Uint8Array(32).fill(2),
    keyWitness: new Uint8Array(32).fill(3),
  },
}))

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
vi.mock("@obsidion/sdk", () => ({
  REGISTERED_REQUEST_LIFETIME_S: 7_200n,
  RELAY_EXPIRY_MARGIN_MS: 600_000,
  MetadataMigrationService: class {
    constructor(o: { signRecordUpdate: RecordSigner }) {
      h.services.push(o)
    }
  },
  readBridgeDestination: async () => ({
    metadataRegistry: "0x1",
    forwardingTable: "0x2",
    nameRegistry: "0x3",
    rollupVersion: "7",
  }),
  metadataMigrationContext: async () => ({}),
  readNameClaimLog: async () => h.claim,
  bootstrapKeyProof: () => h.keyProof,
  accountRecordState: vi.fn(),
  SipaSelfResolver: class {
    userPublicKey = "0xpk"
  },
  selectManifestResolverOperator: () => ({ owner: "0xop" }),
}))
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
vi.mock("../../src/oxide/oxideAccountKeys", async (original) => ({
  ...(await original<typeof import("../../src/oxide/oxideAccountKeys")>()),
  deriveBootstrapKey: () => ({ address: "0xboot" }),
  selfSipaResolverKeys: () => ({}),
}))
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
vi.mock("../../src/oxide/deploymentScanRange", () => ({ deploymentScanRange: async () => ({}) }))
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
vi.mock("../../src/oxide/oxideRegistrationDeps", () => ({
  createOxideL1Reader: () => ({ predictAccountAddress: async () => "0xowner" }),
  resolveOxideAccountFactory: () => "0xfactory",
}))

const { createMetadataMigrationSession } = await import(
  "../../src/core/migration/createMetadataMigrationSession"
)

type RefundSigner = (challenge: Buffer) => Promise<unknown>

function memory() {
  const items = new Map<string, string>()
  return {
    getItem: async (key: string) => items.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      items.set(key, value)
    },
  }
}

const assertion = () => ({
  signature: new Uint8Array([1]),
  authenticatorData: new Uint8Array([2]),
  clientDataJSON: new TextEncoder().encode("{}"),
})

const passkey = (qx: string, qy: string) => ({
  key: { qx, qy },
  record: vi.fn(async () => ({
    signature: `0x${"11".repeat(64)}`,
    webauthn: { authenticatorData: "0x22", clientDataJSON: "{}", challengeIndex: 0, typeIndex: 0 },
  })),
  refund: vi.fn(async () => assertion()),
})

async function compose(storage: ReturnType<typeof memory>, who: ReturnType<typeof passkey>) {
  let wrapped: RefundSigner | undefined
  let gate: (() => Promise<unknown>) | undefined
  await createMetadataMigrationSession({
    wallet: {} as never,
    account: { getAddress: () => "0xl2" } as never,
    contracts: {} as never,
    tokenService: {} as never,
    current: { portal: "0xportal" } as never,
    secretKey: new Fr(5n),
    namePortalRecipient: `0x${"00".repeat(31)}0e`,
    deposits: {} as never,
    client: {} as never,
    claimBaseFee: async () => 1n,
    scans: { operatorRecords: () => ({ read: async () => [] } as never) },
    storage,
    lock: (fn) => fn(),
    key: "run",
    passkey: { publicKey: who.key as never, signChallenge: who.record as never },
    source: async (context, _batches, savedRefundSigner) => {
      wrapped = savedRefundSigner(who.refund as never) as unknown as RefundSigner
      gate = context.migrationGate
      return {} as never
    },
  })
  return { refund: wrapped!, record: h.services.at(-1)!.signRecordUpdate, gate: gate! }
}

describe("the migration session's approvals", () => {
  const userOpHash = `0x${"bb".repeat(32)}` as const
  const state = `0x${"cc".repeat(32)}` as const

  it("are the signing passkey's own, for the record update and the source's refunds alike", async () => {
    const storage = memory()
    const challenge = Buffer.from("aa".repeat(32), "hex")
    const alice = passkey("0x01", "0x02")
    const bob = passkey("0x03", "0x04")

    const first = await compose(storage, alice)
    await first.refund(challenge)
    await first.record(userOpHash, state)
    const second = await compose(storage, bob)
    await second.refund(challenge)
    await second.record(userOpHash, state)
    expect(bob.refund).toHaveBeenCalledOnce()
    expect(bob.record).toHaveBeenCalledOnce()

    const again = await compose(storage, alice)
    await again.refund(challenge)
    await again.record(userOpHash, state)
    expect(alice.refund).toHaveBeenCalledOnce()
    expect(alice.record).toHaveBeenCalledOnce()
  })

  it("hold a record update's approval only over the record state it was given for", async () => {
    const storage = memory()
    const alice = passkey("0x01", "0x02")

    await (await compose(storage, alice)).record(userOpHash, state)
    await (await compose(storage, alice)).record(userOpHash, state)
    expect(alice.record).toHaveBeenCalledOnce()

    // The record moved and the nonce did not: the same user operation hash asks again.
    await (await compose(storage, alice)).record(userOpHash, `0x${"dd".repeat(32)}`)
    expect(alice.record).toHaveBeenCalledTimes(2)
  })
})

describe("the migration session's gate witness", () => {
  it("is the account's logged name claim under its bootstrap key's proof", async () => {
    h.claim = {
      nameHash: `0x${"ab".repeat(32)}`,
      nonce: "7",
      deadline: "1794082763",
      // The domain owner's signature, with its recovery byte.
      signature: `0x${"cd".repeat(64)}1b`,
    }
    const { gate } = await compose(memory(), passkey("0x01", "0x02"))

    const word = (n: number) =>
      Uint8Array.from(Buffer.from(n.toString(16).padStart(64, "0"), "hex"))
    expect(await gate()).toEqual({
      kind: "migration",
      ...h.keyProof,
      nameHash: new Uint8Array(32).fill(0xab),
      nonce: word(7),
      deadline: word(1794082763),
      claimSig: new Uint8Array(64).fill(0xcd),
    })
  })

  it("is refused to an account that holds no name", async () => {
    h.claim = null
    const { gate } = await compose(memory(), passkey("0x01", "0x02"))

    await expect(gate()).rejects.toMatchObject({ code: "migration.nameClaimMissing" })
  })
})
