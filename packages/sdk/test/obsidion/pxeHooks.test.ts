import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { OnchainDeliveryMode } from "@aztec-labs/stdlib/logs"
import { selfSendOnlyStrategy, withWalletHooks } from "../../src/obsidion/pxeHooks.js"

const sender = AztecAddress.fromNumberUnsafe(1)
const other = AztecAddress.fromNumberUnsafe(2)

function request(recipient: AztecAddress, deliveryMode: OnchainDeliveryMode, tsk = true) {
  return {
    contractAddress: AztecAddress.fromNumberUnsafe(3),
    contractClassId: Fr.ZERO,
    sender,
    recipient,
    deliveryMode,
    recipientTskAvailable: tsk,
  }
}

describe("selfSendOnlyStrategy", () => {
  it.each([
    ["a self-send", "recipient-tsk", sender, "unconstrained", true],
    ["a send to another local account", "non-interactive-handshake", other, "unconstrained", true],
    ["a constrained self-send", "non-interactive-handshake", sender, "constrained", true],
    ["a self-send without the key", "non-interactive-handshake", sender, "unconstrained", false],
  ] as const)("gives %s the %s strategy", async (_, type, recipient, mode, tsk) => {
    expect(await selfSendOnlyStrategy(request(recipient, mode, tsk))).toEqual({ type })
  })
})

describe("withWalletHooks", () => {
  it("keeps a strategy the caller sets", async () => {
    const own = async () => ({ type: "address-derived" } as const)
    const { hooks } = withWalletHooks({ hooks: { resolveMessagingSecretStrategy: own } })
    expect(await hooks.resolveMessagingSecretStrategy!(request(other, "unconstrained"))).toEqual({
      type: "address-derived",
    })
  })
})
