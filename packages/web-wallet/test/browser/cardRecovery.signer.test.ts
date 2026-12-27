// @vitest-environment node
import { expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { BlockHeader } from "@aztec-labs/stdlib/tx"
import { encodeRequest } from "@oxide/oxide-lib/codec.js"
import type { TokenOperation } from "@oxide/oxide-lib/types.js"
import {
  cardRecoveryBrowserSigner,
  cardRecoverySignerHost,
  CardRecoverySignerClosedError,
} from "./cardRecovery.signer"

const metadata = {
  teeRegistry: `0x${"01".repeat(20)}`,
  publicKeyX: `0x${"02".repeat(32)}`,
  publicKeyY: `0x${"03".repeat(32)}`,
  registrationLeafIndex: "4",
}
const operation = (): TokenOperation => ({
  attestationVersion: 1,
  anchorBlockHeader: BlockHeader.empty(),
  spentNotes: [],
  createdNotes: [],
  deposits: [],
  withdrawals: [],
})
const output = () => ({
  manifestDigest: new Fr(99),
  signatures: [],
  withdrawalSignatures: [],
  requiredNullifiers: [new Fr(8)],
  teeNotes: [new Fr(9)],
  withdrawalMessageHashes: [],
  publicKey: {
    x: Buffer32.fromString(metadata.publicKeyX),
    y: Buffer32.fromString(metadata.publicKeyY),
  },
  registrationLeafIndex: 4n,
})
function signer() {
  return {
    ...cardRecoveryBrowserSigner(metadata, async () => {
      throw new Error("Unused transport")
    }),
    publicKey: output().publicKey,
    registrationLeafIndex: 4n,
    async signTokenOperation(input: TokenOperation) {
      expect(input.attestationVersion).toBe(1)
      expect(input.anchorBlockHeader.toBuffer()).toEqual(operation().anchorBlockHeader.toBuffer())
      return output()
    },
  }
}

it("roundtrips the exact operation and result through published schemas", async () => {
  const host = cardRecoverySignerHost(signer())
  const browser = cardRecoveryBrowserSigner(host.metadata, host.invoke)
  const result = await browser.signTokenOperation(operation())
  expect(result.manifestDigest?.equals(new Fr(99))).toBe(true)
  expect(result.requiredNullifiers[0]?.equals(new Fr(8))).toBe(true)
  expect(result.publicKey.x.equals(output().publicKey.x)).toBe(true)
  expect(result.registrationLeafIndex).toBe(4n)
  host.close()
  await expect(browser.signTokenOperation(operation())).rejects.toThrow(
    CardRecoverySignerClosedError,
  )
})

it.each([
  encodeRequest("getAttestation", undefined),
  JSON.stringify({ method: "signTokenOperation", params: {} }),
])("rejects unsupported or invalid input before signing", async (request) => {
  let calls = 0
  const host = cardRecoverySignerHost({
    ...signer(),
    async signTokenOperation() {
      calls++
      return output()
    },
  })
  await expect(host.invoke(request)).rejects.toThrow()
  expect(calls).toBe(0)
})

it("preserves a signer rejection and rejects a changed signer identity", async () => {
  const rejected = cardRecoverySignerHost({
    ...signer(),
    async signTokenOperation() {
      throw new Error("Operation authorization rejected")
    },
  })
  await expect(rejected.invoke(encodeRequest("signTokenOperation", operation()))).rejects.toThrow(
    "Operation authorization rejected",
  )
  const changed = cardRecoverySignerHost({
    ...signer(),
    async signTokenOperation() {
      return { ...output(), registrationLeafIndex: 5n }
    },
  })
  await expect(changed.invoke(encodeRequest("signTokenOperation", operation()))).rejects.toThrow(
    "Fixture signer identity changed",
  )
})

it("rejects malformed host results through the published response schema", async () => {
  const browser = cardRecoveryBrowserSigner(metadata, async () => '{"ok":true,"result":{}}')
  await expect(browser.signTokenOperation(operation())).rejects.toThrow()
})
