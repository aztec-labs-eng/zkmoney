/**
 * The shared migration session keeps a run's approvals under the passkey that signs them, for the
 * consent prompt and the source's refund prompts alike: another passkey on the same run is asked
 * again, and the first passkey's saved approvals answer when it returns.
 */
import { describe, expect, it, vi } from "vitest"

type Hex = `0x${string}`
type ConsentSigner = (digest: Hex) => Promise<unknown>

const h = vi.hoisted(() => ({
  services: [] as Array<{ signConsent: (digest: `0x${string}`) => Promise<unknown> }>,
}))

vi.mock("@obsidion/sdk", () => ({
  MetadataMigrationService: class {
    constructor(o: { signConsent: (digest: `0x${string}`) => Promise<unknown> }) {
      h.services.push(o)
    }
  },
  readMetadataDestination: async () => ({
    metadataRegistry: "0x1",
    forwardingTable: "0x2",
    nameRegistry: "0x3",
    rollupVersion: "7",
  }),
  metadataMigrationContext: async () => ({}),
  readNameClaimLog: vi.fn(),
  SipaSelfResolver: class {
    userPublicKey = "0xpk"
  },
  fetchSipaResolverOperators: async () => [],
  resolverSelectionPolicy: () => ({}),
  selectManifestResolverOperator: () => ({ owner: "0xop" }),
}))
vi.mock("../../src/oxide/oxideAccountKeys", () => ({
  deriveBootstrapKey: () => ({ address: "0xboot" }),
  selfSipaResolverKeys: () => ({}),
}))
vi.mock("../../src/oxide/metadataConsent", () => ({
  metadataConsentPrompts: async () => true,
  signMetadataConsent: async (deps: { passkey: { signChallenge: ConsentSigner } }, digest: Hex) =>
    deps.passkey.signChallenge(digest),
}))
vi.mock("../../src/oxide/metadataMigrationBinding", () => ({ metadataMigrationBinding: vi.fn() }))
vi.mock("../../src/oxide/deploymentScanRange", () => ({ deploymentScanRange: async () => ({}) }))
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
  consent: vi.fn(async () => ({ signature: qx })),
  refund: vi.fn(async () => assertion()),
})

async function compose(storage: ReturnType<typeof memory>, who: ReturnType<typeof passkey>) {
  let wrapped: RefundSigner | undefined
  await createMetadataMigrationSession({
    wallet: {} as never,
    account: { getAddress: () => "0xl2" } as never,
    contracts: {} as never,
    tokenService: {} as never,
    current: { portal: "0xportal" } as never,
    network: "sandbox" as never,
    secretKey: {} as never,
    client: {} as never,
    storage,
    lock: (fn) => fn(),
    key: "run",
    passkey: { publicKey: who.key as never, signChallenge: who.consent as never },
    source: async (_context, _batches, savedRefundSigner) => {
      wrapped = savedRefundSigner(who.refund as never) as unknown as RefundSigner
      return {} as never
    },
  })
  return { refund: wrapped!, consent: h.services.at(-1)!.signConsent }
}

describe("the migration session's approvals", () => {
  it("are the signing passkey's own, for consent and the source's refunds alike", async () => {
    const storage = memory()
    const challenge = Buffer.from("aa".repeat(32), "hex")
    const digest = `0x${"bb".repeat(32)}` as const
    const alice = passkey("0x01", "0x02")
    const bob = passkey("0x03", "0x04")

    const first = await compose(storage, alice)
    await first.refund(challenge)
    await first.consent(digest)
    const second = await compose(storage, bob)
    await second.refund(challenge)
    await second.consent(digest)
    expect(bob.refund).toHaveBeenCalledOnce()
    expect(bob.consent).toHaveBeenCalledOnce()

    const again = await compose(storage, alice)
    await again.refund(challenge)
    await again.consent(digest)
    expect(alice.refund).toHaveBeenCalledOnce()
    expect(alice.consent).toHaveBeenCalledOnce()
  })
})
