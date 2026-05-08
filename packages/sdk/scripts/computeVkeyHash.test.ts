import { describe, expect, it } from "vitest"

import {
  getAppAttestCertChainVkey,
  getAppAttestCertChainVkeyHash,
  getAppAttestCertChainVkBase64,
  getAppAttestRootCaHash,
} from "../src/feePaymentMethod/app_attest_vkey"

const EXPECTED_CERT_CHAIN_VKEY_HASH =
  "0x29ae99784dd65b959c2de8b4e7334e8cae67bc26166612559fb0bd24c9bbbd20"
const EXPECTED_APP_ATTEST_ROOT_CA_HASH =
  "0x09ebfabfe8480d69c53c7b2d0ed07d25d2f1c0c122a8cd2747c58502cd6c23cf"

describe("App Attest cert-chain vkey", () => {
  it("matches the trusted ObsidionFPC vkey hash", async () => {
    expect(getAppAttestCertChainVkBase64()).toHaveLength(4908)
    expect(getAppAttestCertChainVkey()).toHaveLength(115)

    const hash = await getAppAttestCertChainVkeyHash()

    expect(hash.toString()).toBe(EXPECTED_CERT_CHAIN_VKEY_HASH)
  })

  it("matches the trusted Apple App Attest root CA hash", async () => {
    const hash = await getAppAttestRootCaHash()

    expect(hash.toString()).toBe(EXPECTED_APP_ATTEST_ROOT_CA_HASH)
  })
})
