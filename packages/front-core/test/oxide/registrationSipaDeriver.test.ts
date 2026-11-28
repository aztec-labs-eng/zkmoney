// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { OxideEnvTuple } from "@obsidion/core/types"

const h = vi.hoisted(() => ({
  readSipaResolverOperatorEvents: vi.fn(),
  readRegistrationSIPAImplementation: vi.fn(
    async () => "0x00000000000000000000000000000000000000b2",
  ),
  predictSIPA: vi.fn(async (): Promise<Address> => "0x00000000000000000000000000000000000000a2"),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  readSipaResolverOperatorEvents: h.readSipaResolverOperatorEvents,
  readRegistrationSIPAImplementation: h.readRegistrationSIPAImplementation,
}))

const {
  createRegistrationSipaDeriver,
  legacyRegistrationSalt,
  NO_NAME_PORTAL_RECIPIENT,
  oxideEnvFromTuple,
  registrationCommitments,
} = await import("../../src/oxide/oxideRegistrationDeps")
const { deriveStealthKey } = await import("../../src/oxide/oxideAccountKeys")

const RESOLVER = "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871" as Address
const TUPLE = {
  rollupVersion: "3",
  registry: "0x0000000000000000000000000000000000000001",
  ensDomain: "oxidestaging.eth",
  token: "0x0000000000000000000000000000000000000004",
  portal: "0x0000000000000000000000000000000000000012",
  registrationSIPAFactory: "0x0000000000000000000000000000000000000013",
  forwardingTable: "0x0000000000000000000000000000000000000014",
} as unknown as OxideEnvTuple
const ENV_OPTS = {
  resolverOperator: RESOLVER,
  l1ChainId: 11155111,
  accountFactory: "0x0000000000000000000000000000000000000002" as Address,
  namePortalRecipient: NO_NAME_PORTAL_RECIPIENT,
}
const INPUT = {
  owner: "0x00000000000000000000000000000000000000c3" as Address,
  nameHash: `0x${"0d".repeat(32)}` as const,
  l2Address: `0x${"0e".repeat(32)}`,
  fee: 5n,
  beneficiary: "0x00000000000000000000000000000000000000f4" as Address,
  masterSecret: new Fr(7n),
}

/** The SIPA factory's prediction, as a fake that answers a fixed address. */
const predict = h.predictSIPA
const env = () =>
  oxideEnvFromTuple(TUPLE, {
    resolverOperator: RESOLVER,
    l1ChainId: 11155111,
    accountFactory: "0x0000000000000000000000000000000000000002",
    namePortalRecipient: NO_NAME_PORTAL_RECIPIENT,
  })
const input = (fee: bigint) => ({
  owner: "0x00000000000000000000000000000000000000c3" as Address,
  nameHash: `0x${"0d".repeat(32)}` as const,
  l2Address: `0x${"0e".repeat(32)}` as const,
  fee,
  beneficiary: "0x00000000000000000000000000000000000000f4" as Address,
  masterSecret: new Fr(7n),
})

describe("createRegistrationSipaDeriver", () => {
  it("records the env's resolver operator in the user record without scanning operator logs", async () => {
    const derive = createRegistrationSipaDeriver({
      publicClient: {} as never,
      env: env(),
      tuple: TUPLE,
      predict,
    })
    const derived = await derive(input(5n))
    expect(derived.sipaAddress).toBe("0x00000000000000000000000000000000000000a2")
    expect(derived.recordData.toLowerCase()).toContain(RESOLVER.slice(2).toLowerCase())
    expect(h.readSipaResolverOperatorEvents).not.toHaveBeenCalled()
  })

  it("predicts a registration SIPA through the deployment's registration factory", async () => {
    const tuple = { ...TUPLE, sipaRecoveryProtocol: "account" } as OxideEnvTuple
    const env = oxideEnvFromTuple(tuple, ENV_OPTS)
    const derive = createRegistrationSipaDeriver({ publicClient: {} as never, env, tuple, predict })

    const derived = await derive(INPUT)

    expect(derived.sipaAddress).toBe("0x00000000000000000000000000000000000000a2")
    expect(h.predictSIPA.mock.calls.at(-1)!.slice(1)).toEqual([
      TUPLE.registrationSIPAFactory,
      expect.objectContaining({ implementation: "0x00000000000000000000000000000000000000b2" }),
    ])
    expect(derived.origin).toMatchObject({
      protocol: "factory",
      sipaFactory: TUPLE.registrationSIPAFactory,
      forwardingTable: TUPLE.forwardingTable,
    })
  })

  it("refuses the intent factory, whose registrations the controller does not take", () => {
    const { registrationSIPAFactory: _, ...rest } = TUPLE
    const tuple = { ...rest, sipaFactory: TUPLE.registrationSIPAFactory } as OxideEnvTuple
    const env = oxideEnvFromTuple(tuple, ENV_OPTS)
    expect(() =>
      createRegistrationSipaDeriver({ publicClient: {} as never, env, tuple, predict }),
    ).toThrow(/the deployment has the intent factory/)
  })

  it("refuses a deployment that names no table", () => {
    const tuple = { ...TUPLE, forwardingTable: undefined } as unknown as OxideEnvTuple
    const env = oxideEnvFromTuple(tuple, ENV_OPTS)
    expect(() =>
      createRegistrationSipaDeriver({ publicClient: {} as never, env, tuple, predict }),
    ).toThrow(/forwardingTable/)
  })

  it("reads the registration implementation once for every fee it derives at", async () => {
    h.readRegistrationSIPAImplementation.mockClear()
    const derive = createRegistrationSipaDeriver({
      publicClient: {} as never,
      env: env(),
      tuple: TUPLE,
      predict,
    })
    await Promise.all([0n, 5n, 7n].map((fee) => derive(input(fee))))
    expect(h.readRegistrationSIPAImplementation).toHaveBeenCalledOnce()
  })

  it("keeps no failed implementation read", async () => {
    h.readRegistrationSIPAImplementation.mockClear().mockRejectedValueOnce(new Error("rpc down"))
    const derive = createRegistrationSipaDeriver({
      publicClient: {} as never,
      env: env(),
      tuple: TUPLE,
      predict,
    })
    await expect(derive(input(5n))).rejects.toThrow("rpc down")
    await expect(derive(input(5n))).resolves.toMatchObject({ sipaAddress: expect.any(String) })
    expect(h.readRegistrationSIPAImplementation).toHaveBeenCalledTimes(2)
  })

  it("commits to a salt and recipient commitment that registrationCommitments finds at every fee", async () => {
    const derive = createRegistrationSipaDeriver({
      publicClient: {} as never,
      env: env(),
      tuple: TUPLE,
      predict,
    })
    const resolverKey = deriveStealthKey(new Fr(9n)).publicKey
    const { masterSecret, nameHash, l2Address } = input(0n)
    const legacy = legacyRegistrationSalt(masterSecret, resolverKey, nameHash)
    const found = await registrationCommitments(masterSecret, nameHash, l2Address, [resolverKey])

    for (const fee of [0n, 49n * 10n ** 17n])
      for (const salt of [undefined, legacy]) {
        const derived = await derive({ ...input(fee), sharedSecretSalt: salt })
        expect(found).toContainEqual({
          salt: derived.sharedSecretSalt,
          commitment: derived.recipientCommitment,
        })
      }
    expect(found).toHaveLength(2)
  })
})
