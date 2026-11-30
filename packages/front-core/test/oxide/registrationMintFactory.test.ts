// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createRegistrationSipaDeriver,
  NO_NAME_PORTAL_RECIPIENT,
  oxideEnvFromTuple,
  readRegistrationFactoryAccepted,
} from "../../src/oxide/oxideRegistrationDeps"

const FACTORY = "0x0000000000000000000000000000000000000013"
const RETIRED_FACTORY = "0x00000000000000000000000000000000000000f0"
const CONTROLLER = "0x00000000000000000000000000000000000000c0"
const TUPLE = {
  rollupVersion: "3",
  registry: "0x0000000000000000000000000000000000000001",
  ensDomain: "oxidestaging.eth",
  token: "0x0000000000000000000000000000000000000004",
  l2Token: `0x${"0a".repeat(32)}`,
  portal: "0x0000000000000000000000000000000000000012",
  registrationSIPAFactory: FACTORY,
  forwardingTable: "0x0000000000000000000000000000000000000014",
  sipaRecoveryProtocol: "account",
} as unknown as OxideEnvTuple

/** A chain whose registry names `CONTROLLER`, which sweeps from `accepted`. */
const chain = (accepted: Address) => ({
  readContract: async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
    if (functionName === "registrationController") return CONTROLLER
    if (functionName === "isRegistrationFactory") return args?.[0] === accepted
    // The factory's registration implementation.
    return "0x00000000000000000000000000000000000000b2"
  },
})

const deriveOn = (accepted: Address, mints?: true) => {
  const publicClient = chain(accepted) as never
  return createRegistrationSipaDeriver({
    publicClient,
    env: oxideEnvFromTuple(TUPLE, {
      resolverOperator: "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871",
      l1ChainId: 1,
      accountFactory: "0x0000000000000000000000000000000000000002",
      namePortalRecipient: NO_NAME_PORTAL_RECIPIENT,
    }),
    tuple: TUPLE,
    predict: (async (_client: unknown, _factory: unknown, args: { intentHash: Hex }) =>
      `0x${args.intentHash.slice(-40)}` as Address) as never,
    ...(mints && {
      accepts: (factory: Address) =>
        readRegistrationFactoryAccepted(publicClient, TUPLE.registry as Address, factory),
    }),
  })({
    owner: "0x00000000000000000000000000000000000000c3",
    nameHash: `0x${"0d".repeat(32)}`,
    l2Address: `0x${"0e".repeat(32)}`,
    fee: 5n * 10n ** 17n,
    masterSecret: new Fr(7n),
  })
}

describe("createRegistrationSipaDeriver against the live controller", () => {
  it("mints no address while the controller sweeps from another factory than the manifest's", async () => {
    // Nov 11: the registry moved to the new controller 26 minutes before the manifest followed.
    await expect(deriveOn(RETIRED_FACTORY, true)).rejects.toMatchObject({
      code: "registration.deploymentMoving",
    })
  })

  it("mints once the controller and the manifest name one factory", async () => {
    await expect(deriveOn(FACTORY, true)).resolves.toMatchObject({
      sipaAddress: expect.any(String),
    })
  })

  it("re-derives a committed address whatever the controller names, so recovery is never held", async () => {
    await expect(deriveOn(RETIRED_FACTORY)).resolves.toMatchObject({
      sipaAddress: expect.any(String),
    })
  })
})
