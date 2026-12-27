import { expect, it } from "vitest"
import { ed25519 } from "@noble/curves/ed25519"
import { cardBase64, createCardGateway } from "@obsidion/front-core/headless"
import {
  assertCardRecoveryPacket,
  CardRecoveryPacketError,
  type RecoveryGatewayPacket,
} from "./cardRecovery.packet"

// Transport fixtures only. The live callback requires an actually admitted canonical W.
const bytes = new Uint8Array([1, 2, 3])
function packet(): RecoveryGatewayPacket {
  const seed = new Uint8Array(32).fill(7)
  const session = {
    token: "synthetic-session-only",
    expiresIn: 900,
    holderId: "holder",
    authVersion: "1",
    generationId: "generation",
    generation: "1",
    profile: "initial_v1" as const,
  }
  const gatewayConfig = {
    url: "http://127.0.0.1:1234",
    audience: "fixture",
    chain: "31337",
    program: "program",
    signingPublicKey: new Uint8Array(32).fill(9),
  }
  const gateway = createCardGateway(gatewayConfig, fetch, Date.now)
  const path = "/card/vaults/11111111-1111-4111-8111-111111111111/withdrawals"
  const intent = gateway.signIntent(
    "POST",
    path,
    session,
    {
      publicKey: ed25519.getPublicKey(seed),
      sign: (data) => ed25519.sign(data, seed),
    },
    "request",
    { intent: cardBase64(bytes) },
    "2000000000",
  )
  return {
    gatewayUrl: gatewayConfig.url,
    gatewayConfig,
    session,
    sessionExpiresAt: Date.now() + 900000,
    authSeedTestOnly: seed,
    nativeKeys: [],
    command: {
      id: "request",
      method: "POST",
      path,
      authVersion: "1",
      intent,
      state: "pending",
      operation: "22222222-2222-4222-8222-222222222222",
      withdrawal: {
        vaultId: "11111111-1111-4111-8111-111111111111",
        intent: cardBase64(bytes),
        stage: "waitingApproval",
      },
    },
  }
}

it("accepts the exact admitted command envelope without altering it", () => {
  const value = packet()
  const before = JSON.stringify(value.command)
  assertCardRecoveryPacket(value, bytes)
  expect(JSON.stringify(value.command)).toBe(before)
})

it.each(["expiry", "seed", "version", "path", "W", "signature", "operation"])(
  "rejects an inconsistent gateway packet: %s",
  (change) => {
    const value = packet()
    if (change === "expiry") value.sessionExpiresAt = Date.now() - 1
    if (change === "seed") value.authSeedTestOnly.fill(8)
    if (change === "version") value.command.authVersion = "2"
    if (change === "path") value.command.path += "/wrong"
    if (change === "W") value.command.withdrawal!.intent = cardBase64(new Uint8Array([9]))
    if (change === "signature") value.command.intent.signature = cardBase64(new Uint8Array(64))
    if (change === "operation") value.command.operation = undefined
    expect(() => assertCardRecoveryPacket(value, bytes)).toThrow(CardRecoveryPacketError)
  },
)
