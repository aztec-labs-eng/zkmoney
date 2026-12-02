// @vitest-environment node
/** The web's past-user prover adapter: a wallet off the list comes back as a value, any other failure still throws. */
import { describe, expect, it } from "vitest"
import { pastUserListing } from "../../../src/platform/pastUser/pastUserProver"
import { WalletError } from "@obsidion/core/errors"

const PROOF = { proof: "0xaa", publicInputs: ["0x01", "0x02", "0x03", "0x04"] }

describe("past-user listing", () => {
  it("lists a proven wallet with its proof", async () => {
    await expect(pastUserListing(Promise.resolve(PROOF))).resolves.toEqual({
      listed: true,
      ...PROOF,
    })
  })

  it("answers a wallet off the list as not listed", async () => {
    await expect(
      pastUserListing(Promise.reject(new WalletError("pastUser.notListed"))),
    ).resolves.toEqual({
      listed: false,
    })
  })

  it("rethrows any other failure", async () => {
    const failure = new Error("worker crashed")
    await expect(pastUserListing(Promise.reject(failure))).rejects.toBe(failure)
  })
})
