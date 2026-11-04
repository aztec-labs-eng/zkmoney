// @vitest-environment node
import { persistedRotation } from "@obsidion/front-core"
import { ContractService, OxideSipaIntent, type ObsidionWallet } from "@obsidion/sdk"
import { encodeAddPasskeyIntentData, encodeAddPasskeyProofs } from "@oxide/l1-contracts"
import { describe, expect, it, vi } from "vitest"
import {
  OWNER,
  SIPA,
  addr,
  signedRecord,
  storedRotation,
  testRotations,
  word,
} from "../../support/backupAdd"

const fakes = vi.hoisted(() => ({
  sweeps: vi.fn(() => []),
}))

vi.mock("../../../src/config/oxideTuple", () => ({
  getFeeTokenBridgeTuple: async () => ({
    l2Token: `0x${"2a".repeat(32)}`,
    token: addr(0xd4),
    sipaFactory: addr(0xfa),
    operationExecutor: addr(0xe0),
  }),
  l1PublicClient: () => ({}),
  requireTupleField: (tuple: Record<string, unknown>, field: string) => tuple[field],
}))
vi.mock("../../../src/config/classArtifacts", () => ({ getWebOxideToken: async () => ({}) }))
vi.mock("../../../src/features/sipa/sipaSweep", () => ({ readSipaDeployed: async () => false }))
vi.mock("../../../src/features/sipa/sipaSweepRoutes", () => ({
  getSipaSweepRoutes: async () => [],
}))
vi.mock("../../../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: vi.fn() }))
vi.mock("../../../src/features/registration/claimSponsorship", () => ({
  claimSponsorContext: async () => ({ fpcAddress: {}, fpcArtifact: {}, railId: 1, policy: {} }),
  noteSubscribed: vi.fn(),
}))
vi.mock("../../../src/features/registration/registrationResume", () => ({
  unlockedSessionKeys: async () => ({ account: { getAddress: () => "0xuser" } }),
}))
vi.mock("../../../src/features/registration/webRegistrationBroadcast", () => ({
  registeredBroadcaster: async () => ({}),
}))
vi.mock("../../../src/session/session", () => ({ session: () => ({}) }))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  buildSipaSweepBroadcasts: fakes.sweeps,
  buildClaimSponsorPayload: async () => ({}),
  claimFpcSponsoredFee: () => ({}),
}))

const { rotationExecutor } = await import(
  "../../../src/features/broadcasts/rotationBroadcastExecutor"
)

describe("the rotation broadcast", () => {
  it("sweeps the deposit address as an add-passkey intent, with the intent's data and the root key's proof", async () => {
    const store = testRotations()
    await store.put(signedRecord({ phase: "published" }))
    vi.spyOn(ContractService, "getInstance").mockReturnValue({} as never)
    const wallet = {
      sendTx: vi.fn(
        async (_payload: unknown, options: { onTxHash: (h: string) => Promise<void> }) => {
          await options.onTxHash(word(0x7a))
          return { receipt: { txHash: { toString: () => word(0x7a) } } }
        },
      ),
    } as unknown as ObsidionWallet
    const executor = rotationExecutor(wallet, { l1ChainId: 11155111 } as never, store)

    const sent = await executor.send(
      {
        kind: "deposit",
        address: SIPA.toLowerCase(),
        source: { type: "rotation", owner: OWNER },
        state: "proving",
        createdAt: 1,
        failures: 0,
      },
      { onTxHash: vi.fn() },
    )

    expect(sent).toBe(word(0x7a))
    const rotation = persistedRotation(storedRotation())
    expect(fakes.sweeps).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        intent: OxideSipaIntent.AddPasskey,
        intentData: encodeAddPasskeyIntentData(rotation.intent),
        proofs: encodeAddPasskeyProofs(rotation.signature),
      }),
    )
    expect((await store.get(OWNER))?.publish).toMatchObject({ count: 1, txHash: word(0x7a) })
  })
})
