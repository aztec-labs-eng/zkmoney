/**
 * Oxide's ZkPassportCredentials, deployed from its pin, read as the verify flow reads it before a
 * scan. Issuing a credential needs a real zkPassport proof, which no sandbox makes.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { getZkPassportCredentialsArtifact } from "@obsidion/contracts"
import { readCredential, readExcludedNationalities } from "../../src/index.js"
import { TIMEOUT } from "../utils/index.js"
import { setupTest, type TestSetupResult } from "../utils/helper.js"

const EXCLUDED = ["IRN", "PRK"]
const DAY_SECONDS = 24 * 60 * 60

// A code's three letters, first letter highest, as `create_policy` takes them.
const packed = (code: string) =>
  (code.charCodeAt(0) << 16) | (code.charCodeAt(1) << 8) | code.charCodeAt(2)

describe("a zkPassport credential's reads", () => {
  let setup: TestSetupResult
  let credentials: AztecAddress
  let policyId: number

  beforeAll(async () => {
    setup = await setupTest()
    const admin = setup.accounts[0]!.getAddress()
    const send = await setup.wallet.getDefaultSendOptions(admin)
    const { contract } = await Contract.deploy(
      setup.wallet,
      await getZkPassportCredentialsArtifact(),
      [admin, 0n, true, AztecAddress.ZERO],
      "constructor",
    ).send(send)
    credentials = contract.address
    const excluded = [...EXCLUDED.map(packed), ...Array(16 - EXCLUDED.length).fill(0)]
    // `create_policy` takes the next policy ID, and a fresh contract's first is 0.
    policyId = 0
    const duration = 30 * DAY_SECONDS
    await contract.methods.create_policy!(policyId, duration, false, 0, 0n, excluded).send(send)
  }, TIMEOUT)

  it(
    "reads no credential for an account that holds none",
    async () => {
      const owner = setup.accounts[1]!.getAddress()
      expect(await readCredential(setup.wallet, credentials, owner, policyId)).toBeNull()
    },
    TIMEOUT,
  )

  it(
    "reads the policy's excluded countries as their codes",
    async () => {
      expect(await readExcludedNationalities(setup.wallet, credentials, policyId)).toEqual(EXCLUDED)
    },
    TIMEOUT,
  )
})
