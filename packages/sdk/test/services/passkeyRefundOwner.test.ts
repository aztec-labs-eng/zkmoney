import { describe, expect, it, vi } from "vitest"

import { Fr } from "@aztec-labs/aztec.js/fields"
import { WebAuthnAlphaAuthProvider } from "../../src/obsidion/alpha/auth/WebAuthnAlphaAuthProvider.js"
import { passkeyRefundOwner } from "../../src/services/FrozenRefundMigrationRuntime.js"

import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { PublicKeys } from "@aztec-labs/stdlib/keys"
import { computeAccountAddress } from "@oxide/oxide-lib/account_address.js"
import { alphaKeyCommitment } from "../../src/obsidion/alpha/account/alphaKeyCommitment.js"

async function fixture(wrongAddress = false) {
  const publicKeys = PublicKeys.default()
  const instance = {
    contractClassId: new Fr(1),
    salt: new Fr(2),
    initializationHash: new Fr(3),
    deployer: AztecAddress.ZERO,
  }
  const commitment = await alphaKeyCommitment(
    Buffer.concat([Buffer.alloc(32, 1), Buffer.alloc(32, 2)]).toString("hex"),
  )
  const address = wrongAddress
    ? AztecAddress.ZERO
    : await computeAccountAddress(publicKeys, instance, commitment)
  return {
    address,
    wallet: {
      pxe: {
        getContractInstance: async () => ({
          ...instance,
          originalContractClassId: instance.contractClassId,
          publicKeys,
        }),
      },
    },
  }
}

describe("a frozen refund's passkey owner", () => {
  it("signs through the host's signer, so a saved approval can stand in", async () => {
    const prompt = vi.fn(async () => ({
      signature: new Uint8Array(64),
      authenticatorData: new Uint8Array(37),
      clientDataJSON: new Uint8Array([123, 125]),
    }))
    const auth = new WebAuthnAlphaAuthProvider(Buffer.alloc(32, 1), Buffer.alloc(32, 2), prompt)
    const { address, wallet } = await fixture()
    const account = { getAuthProvider: () => auth, getAddress: () => address }
    const saved = vi.fn(async () => ({
      signature: new Uint8Array(64).fill(9),
      authenticatorData: new Uint8Array(37),
      clientDataJSON: new Uint8Array([123, 125]),
    }))

    const owner = await passkeyRefundOwner(wallet as never, account as never, () => saved)
    if (owner.authorizer.kind !== "passkey") throw new Error("expected a passkey owner")
    expect(owner.authorizer.passkeySet).toHaveLength(8)
    expect(owner.authorizer.passkeySet.filter((slot) => !slot.isZero())).toHaveLength(1)
    const signed = await owner.authorizer.signer.sign(new Fr(5n))

    expect(saved).toHaveBeenCalledWith(new Fr(5n).toBuffer())
    expect(prompt).not.toHaveBeenCalled()
    expect(signed.signature[0]).toBe(9)
  })

  it("rejects a refund whose key does not reproduce the account address", async () => {
    const auth = new WebAuthnAlphaAuthProvider(Buffer.alloc(32, 1), Buffer.alloc(32, 2), vi.fn())
    const { address, wallet } = await fixture(true)
    const account = { getAuthProvider: () => auth, getAddress: () => address }
    await expect(passkeyRefundOwner(wallet as never, account as never)).rejects.toThrow(
      /preimage hashes/,
    )
  })
})
