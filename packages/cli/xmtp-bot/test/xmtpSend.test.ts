import { describe, expect, test, vi } from "vitest"
import { buildAztecSendTransfer } from "@obsidion/sdk"
import { sendPaymentMetadata, sendConnectBack } from "../src/xmtp.ts"

// node-sdk 6 send takes pre-encoded EncodedContent; passing the raw content
// object would encode it with the text codec and silently corrupt the wire.
function mockClient() {
  const send = vi.fn().mockResolvedValue("msg-id")
  const client = {
    conversations: { createDmWithIdentifier: vi.fn().mockResolvedValue({ send }) },
  }
  return { client: client as never, send }
}

describe("send call sites pre-encode for node-sdk 6", () => {
  test("sendPaymentMetadata passes EncodedContent, not the raw object", async () => {
    const { client, send } = mockClient()
    const content = buildAztecSendTransfer({
      senderTag: "sandbox-bot",
      token: { address: "0x" + "cd".repeat(32), symbol: "USDC", decimals: 6 },
      amountAtomic: "100000",
      networkId: "aztec-sandbox",
      txHash: "0x" + "ab".repeat(32),
    })
    await sendPaymentMetadata(client, "0x" + "11".repeat(20), content)
    const [encoded, options] = send.mock.calls[0]
    expect(encoded.type.typeId).toBe("aztec-send-transfer")
    expect(encoded.content).toBeInstanceOf(Uint8Array)
    expect(encoded).not.toHaveProperty("senderTag")
    expect(options).toHaveProperty("shouldPush")
  })

  test("sendConnectBack passes EncodedContent under the connect-back type", async () => {
    const { client, send } = mockClient()
    await sendConnectBack(client, "0x" + "22".repeat(20), {
      version: 1,
      uuid: "123e4567-e89b-42d3-a456-426614174000",
    })
    const [encoded] = send.mock.calls[0]
    expect(encoded.type.typeId).toBe("connect-back")
    expect(encoded.content).toBeInstanceOf(Uint8Array)
  })
})
