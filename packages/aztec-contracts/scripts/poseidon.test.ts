import { describe, it } from "vitest"
import {
  Grumpkin,
  poseidon2Hash,
  //   poseidon2HashAccumulate,
  poseidon2HashBytes,
  poseidon2HashWithSeparator,
} from "@aztec/foundation/crypto"
import { Fq } from "@aztec/aztec.js"
import { poseidon2HashAccumulate } from "@aztec/foundation/crypto"

// pnpm test scripts/fetchTokenBalance.test.ts

export async function poseidonTest() {
  const init = [0, 1, 2, 3]
  const ret = await poseidon2Hash(init)
  console.log("poseidonTest result: ", ret.toString())
}

// describe("Script", async () => {
//   it("script", async () => {
//     await poseidonTest()
//   })
// })

export async function poseidon2HashWithSeparatorTest() {
  const init = [0, 1, 2, 3]
  const ret = await poseidon2HashWithSeparator(init, 4)
  console.log("poseidon2HashWithSeparatorTest result: ", ret.toString())
}

// describe("Script", async () => {
//   it("script", async () => {
//     await poseidon2HashWithSeparatorTest()
//   })
// })

export async function poseidon2HashBytesTest() {
  const init = Buffer.from([0, 1, 2, 3])
  const ret = await poseidon2HashBytes(init)
  console.log("poseidon2HashBytesTest result: ", ret.toString())
  // 0x2ca37041562431e9cacdf323385b4264011ace11287f2c2ec694d41ab45da546
}

// describe("Script", async () => {
//   it("script", async () => {
//     await poseidon2HashBytesTest()
//   })
// })

export async function grumpkinTest() {
  const grumpkin = new Grumpkin()
  // add
  const addRet = await grumpkin.add(Grumpkin.generator, Grumpkin.generator)
  console.log("grumpkinTest result: ", addRet.toString())
  // 0x06ce1b0827aafa85ddeb49cdaa36306d19a74caa311e13d46d8bc688cdbffffe1c122f81a3a14964909ede0ba2a6855fc93faf6fa1a788bf467be7e7a43f80ac

  // mul
  const mulRet = await grumpkin.mul(Grumpkin.generator, new Fq(1n))
  console.log("grumpkinTest result: ", mulRet.toString())
  // 0x00000000000000000000000000000000000000000000000000000000000000010000000000000002cf135e7506a45d632d270d45f1181294833fc48d823f272c
}

describe("Script", async () => {
  it("script", async () => {
    await grumpkinTest()
  })
})
