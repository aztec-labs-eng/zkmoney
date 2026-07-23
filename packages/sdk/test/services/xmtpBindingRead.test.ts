/**
 * XMTP binding read primitive — unit tests against a stub client. The KV-read
 * call shape, the empty-slot short-circuit, and the propagate-not-degrade
 * transport contract are ours; the RPC itself is viem's.
 */
import { describe, expect, it } from "vitest"
import { getAddress, type Hex, type PublicClient } from "viem"
import { deriveXmtpSigner } from "../../src/xmtp/xmtpCrypto.js"
import { buildXmtpBinding } from "../../src/xmtp/xmtpBinding.js"
import { readXmtpBinding } from "../../src/services/xmtpBindingRead.js"

const CHAIN_ID = 11155111 // Sepolia
const ACCOUNT = getAddress("0x1111111111111111111111111111111111111111")
const OTHER_ACCOUNT = getAddress("0x2222222222222222222222222222222222222222")

function clientReturning(value: Hex): PublicClient {
  return { readContract: async () => value } as unknown as PublicClient
}

describe("readXmtpBinding", () => {
  it("returns null for an unset KV slot", async () => {
    expect(await readXmtpBinding(clientReturning("0x"), ACCOUNT, CHAIN_ID)).toBeNull()
  })

  it("returns the bound address for a valid published envelope", async () => {
    const material = deriveXmtpSigner(0xabcn)
    const envelope = buildXmtpBinding({ xmtpMaterial: material, account: ACCOUNT, chainId: CHAIN_ID })
    const result = await readXmtpBinding(clientReturning(envelope), ACCOUNT, CHAIN_ID)
    expect(result?.xmtpAddress).toBe(material.address)
  })

  it("returns null for an envelope bound to a different account", async () => {
    const material = deriveXmtpSigner(0xabcn)
    const envelope = buildXmtpBinding({
      xmtpMaterial: material,
      account: OTHER_ACCOUNT,
      chainId: CHAIN_ID,
    })
    // Reader asks about ACCOUNT, but the envelope was signed for OTHER_ACCOUNT.
    expect(await readXmtpBinding(clientReturning(envelope), ACCOUNT, CHAIN_ID)).toBeNull()
  })

  it("propagates a transport throw (the caller owns the degrade, not this primitive)", async () => {
    const throwing = {
      readContract: async () => {
        throw new Error("rpc down")
      },
    } as unknown as PublicClient
    await expect(readXmtpBinding(throwing, ACCOUNT, CHAIN_ID)).rejects.toThrow("rpc down")
  })
})
