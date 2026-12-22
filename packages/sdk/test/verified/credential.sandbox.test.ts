/**
 * Oxide's ZkPassportCredentials and its policy evaluator, deployed from their pins, read as the
 * verify flow reads them before a scan. Issuing a credential needs a real zkPassport proof, which no
 * sandbox makes.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import {
  getZkPassportCredentialsArtifact,
  getZkPassportPolicyEvaluatorArtifact,
} from "@obsidion/contracts"
import { readCredential, readCredentialPolicy } from "../../src/index.js"
import { TIMEOUT } from "../utils/index.js"
import { setupTest, type TestSetupResult } from "../utils/helper.js"

const DAY_SECONDS = 24 * 60 * 60
const SALTED_IDENTIFIER = 1
// Age 18, strict sanctions, a regular face match, a chip or Aadhaar; DEU, FRA, ITA and NLD in, IRN
// and PRK out.
const REQUIREMENTS = [
  0x020406010212n,
  0x49524e4e4c44495441465241444555n,
  0x50524bn,
  ...Array<bigint>(29).fill(0n),
]

describe("a zkPassport credential's reads", () => {
  let setup: TestSetupResult
  let credentials: AztecAddress
  let policyId: string

  beforeAll(async () => {
    setup = await setupTest()
    const admin = setup.accounts[0]!.getAddress()
    const send = await setup.wallet.getDefaultSendOptions(admin)
    const { contract: evaluator } = await Contract.deploy(
      setup.wallet,
      await getZkPassportPolicyEvaluatorArtifact(),
      [true, SALTED_IDENTIFIER, AztecAddress.ZERO],
      "constructor",
    ).send(send)
    const { contract } = await Contract.deploy(
      setup.wallet,
      await getZkPassportCredentialsArtifact(),
      [1n, admin, evaluator.address],
      "constructor",
    ).send(send)
    credentials = contract.address
    const create = contract.methods.create_policy!(
      1n,
      REQUIREMENTS,
      30 * DAY_SECONDS,
      [0n, 0n, 0n, 0n],
      true,
      false,
      false,
      false,
    )
    policyId = String((await create.simulate({ from: admin })).result)
    await create.send(send)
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
    "reads the policy as a proof request needs it",
    async () => {
      const owner = setup.accounts[1]!.getAddress()
      expect(await readCredentialPolicy(setup.wallet, credentials, policyId, owner)).toEqual({
        credentials: credentials.toString(),
        policyId,
        termsVersion: 0,
        scope: expect.stringMatching(/^0x[0-9a-f]{64}$/),
        requirements: {
          minimumAge: 18,
          sanctions: "strict",
          faceMatch: "regular",
          methods: ["chip", "aadhaar"],
          includedCountries: ["DEU", "FRA", "ITA", "NLD"],
          excludedCountries: ["IRN", "PRK"],
        },
      })
    },
    TIMEOUT,
  )
})
