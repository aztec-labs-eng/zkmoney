import { describe, expect, it } from "vitest"

import {
  getAppAttestCertChainVkey,
  getAppAttestCertChainVkeyHash,
  getAppAttestCertChainVkBase64,
} from "../src/feePaymentMethod/app_attest_vkey"

const EXPECTED_CERT_CHAIN_VKEY_HASH =
  "0x29ae99784dd65b959c2de8b4e7334e8cae67bc26166612559fb0bd24c9bbbd20"

describe("App Attest cert-chain vkey", () => {
  it("matches the trusted ObsidionFPC vkey hash", async () => {
    expect(getAppAttestCertChainVkBase64()).toHaveLength(4908)
    expect(getAppAttestCertChainVkey()).toHaveLength(115)

    const hash = await getAppAttestCertChainVkeyHash()

    expect(hash.toString()).toBe(EXPECTED_CERT_CHAIN_VKEY_HASH)
  })
})
