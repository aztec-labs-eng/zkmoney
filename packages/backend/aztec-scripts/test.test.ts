import { describe, it } from "vitest"
import {
  fetchETHBalance,
  getBlock,
  getObsidionDeployerInfo,
  send_in_private,
  getTokenInfo,
  getAccountInfo,
  getArtifactHashByAddress,
  getContracts,
  uploadArtifacts,
} from "./test.js"
import { Fr } from "@aztec/aztec.js"

// pnpm test ./aztec-scripts/test.test.ts

describe("Backend", async () => {
  it("should be able to deploy contracts", async () => {
    // await fetchETHBalance()
    // await send_in_private()
    // await fetchETHBalance()
    // await getContracts()
    // await getArtifactHashByAddress()
    await uploadArtifacts()
    // await getBlock()
    // await send_in_private()

    // console.log("getObsidionDeployerInfo")
    // await getObsidionDeployerInfo()
    // console.log("getTokenInfo")
    // await getTokenInfo()
    // console.log("getAccountInfo")
    // await getAccountInfo()
    // console.log("random: ", Fr.random().toString())
  })
})
