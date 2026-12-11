// @vitest-environment node
// The heal that rebuilds a registration's deposit record from the unlocked wallet's secret.
import { describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { healRegistrationDeposits } from "../../../src/engine/registration/registrationDepositSeed"
import type { PendingRegistrationRecord } from "../../../src/engine/registration/registrationRecord"
import { memoryStore } from "../../../src/engine/store/store"
import {
  NO_NAME_PORTAL_RECIPIENT,
  oxideEnvFromTuple,
} from "../../../src/oxide/oxideRegistrationDeps"

const TUPLE = {
  rollupVersion: "3",
  registry: "0x0000000000000000000000000000000000000001",
  ensDomain: "oxidestaging.eth",
  token: "0x0000000000000000000000000000000000000004",
  portal: "0x0000000000000000000000000000000000000012",
  registrationSIPAFactory: "0x0000000000000000000000000000000000000013",
  forwardingTable: "0x0000000000000000000000000000000000000014",
} as unknown as OxideEnvTuple
const ENV = oxideEnvFromTuple(TUPLE, {
  resolverOperator: "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871" as Address,
  l1ChainId: 11155111,
  accountFactory: "0x0000000000000000000000000000000000000002" as Address,
  namePortalRecipient: NO_NAME_PORTAL_RECIPIENT,
})
const L2 = `0x${"0e".repeat(32)}`

const registration = (tag: string, sipaAddress: string): PendingRegistrationRecord =>
  ({
    account: "0x00000000000000000000000000000000000000c3",
    tag,
    nameHash: `0x${"0d".repeat(32)}`,
    l2Address: L2,
    l1ChainId: 11155111,
    sipaAddress,
    fee: "5",
    beneficiary: "0x00000000000000000000000000000000000000b5",
    depositToken: "0x00000000000000000000000000000000000000d4",
    broadcast: true,
    phase: "confirmed",
    retries: 0,
    startTime: 0,
  } as PendingRegistrationRecord)

/** An L1 client whose every read fails. */
const l1Down = new Proxy({} as Record<string, unknown>, {
  get: () => async () => {
    throw new Error("L1 down")
  },
})

describe("healRegistrationDeposits", () => {
  it("logs each registration whose deposit record did not rebuild with its tag, and goes on", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const apply = vi.fn(async () => undefined)
    const records = [
      registration("taga", "0x00000000000000000000000000000000000000a1"),
      registration("tagb", "0x00000000000000000000000000000000000000a2"),
    ]
    const own = {
      sipaDeposits: { view: memoryStore({ records: [], loaded: true }).readonly, apply },
      registrations: { view: memoryStore({ records, loaded: true }).readonly },
      identity: memoryStore({ value: { address: L2 } }).readonly,
      auth: { getSecretKey: async () => new Fr(7n) },
    }
    const page = {
      chain: { oxideEnv: { read: async () => ({ tuple: TUPLE, env: ENV, publicClient: l1Down }) } },
      now: () => 0,
    }

    expect(await healRegistrationDeposits(own as never, page as never, "net")).toBe(0)
    expect(apply).not.toHaveBeenCalled()
    for (const tag of ["taga", "tagb"])
      expect(warn).toHaveBeenCalledWith(
        "[registration.depositUnseeded]",
        expect.objectContaining({ code: "registration.depositUnseeded", detail: tag }),
      )
    warn.mockRestore()
  })
})
