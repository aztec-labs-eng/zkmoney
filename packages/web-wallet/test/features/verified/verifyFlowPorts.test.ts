// @vitest-environment node
/** A policy that can issue nothing is refused before the user scans an ID for it. */
import { afterEach, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { verifyFlowPorts } from "@obsidion/wallet-features/flows/verified/verifyFlowPorts"
import { closeTestSession } from "../../support/page"
import { openTestSession } from "../../support/session"
import { VERIFIED_DEPLOYMENT, VERIFIED_PROFILE } from "../../support/verifiedDeployment"

const USER = AztecAddress.fromStringUnsafe(`0x${"0b".repeat(32)}`)
const primed = { tuple: { rollupVersion: "1", ensDomain: "zk.money" } as never }

/**
 * A session whose every public read returns `fields`, zeros elsewhere. Each read decodes them as
 * its own type: `paused` takes field 0, and `get_policy` has `retired_at` in field 7.
 */
function sessionReading(fields: Record<number, bigint>) {
  const values = Array.from({ length: 100 }, (_, i) => new Fr(fields[i] ?? 0n))
  const wallet = {
    pxe: {
      getContractArtifact: async () => ({}),
      getContractInstance: async () => ({ originalContractClassId: Fr.ONE }),
    },
    node: { getContract: async () => ({ currentContractClassId: { equals: () => true } }) },
    simulateTx: async () => ({
      getPublicReturnValues: () => [{ values }],
      offchainEffects: [],
      publicInputs: { constants: { anchorBlockHeader: { globalVariables: { timestamp: 0n } } } },
    }),
  }
  const session = openTestSession({
    primed,
    wallet,
    account: { getAddress: () => USER },
    accountRecord: {},
    contractService: {},
  })
  let requests = 0
  const page = {
    ...session.page,
    config: { features: { verifiedDeposits: VERIFIED_PROFILE } },
    chain: { oxideDeployment: { read: async () => VERIFIED_DEPLOYMENT } },
    platform: { storage: {}, zkPassport: { open: async () => void requests++ } },
  }
  const ports = verifyFlowPorts(Object.assign(Object.create(session), { page }))!
  return { ports, requests: () => requests }
}

afterEach(closeTestSession)

it.each([
  ["a paused contract", { 0: 1n }, "verified.paused"],
  ["a retired policy", { 7: 1_800_000_000n }, "verified.paused"],
  ["requirements of an unknown schema", {}, "config.invalid"],
])("opens no request for %s", async (_, fields, code) => {
  const { ports, requests } = sessionReading(fields)
  await expect(ports.open(undefined, new AbortController().signal)).rejects.toMatchObject({ code })
  expect(requests()).toBe(0)
})
