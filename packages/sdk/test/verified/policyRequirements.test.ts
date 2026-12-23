import { expect, it } from "vitest"
import { decodeRequirements } from "../../src/services/verified/policyRequirements.js"

const words = (...set: bigint[]) => [...set, ...Array<bigint>(32 - set.length).fill(0n)]

// The first vector is the one Oxide's Noir and deployer tests pin.
it.each([
  [
    words(0x020406010212n, 0x49524e4e4c44495441465241444555n, 0x50524bn),
    {
      minimumAge: 18,
      sanctions: "strict",
      faceMatch: "regular",
      methods: ["chip", "aadhaar"],
      includedCountries: ["DEU", "FRA", "ITA", "NLD"],
      excludedCountries: ["IRN", "PRK"],
    },
  ],
  // No methods bit stands for every ID its issuer signed.
  [
    words(),
    {
      minimumAge: 0,
      sanctions: "none",
      faceMatch: "none",
      methods: ["governmentSigned"],
      includedCountries: [],
      excludedCountries: [],
    },
  ],
])("decodes a policy's requirement words", (encoded, requirements) => {
  expect(decodeRequirements(encoded)).toEqual(requirements)
})
