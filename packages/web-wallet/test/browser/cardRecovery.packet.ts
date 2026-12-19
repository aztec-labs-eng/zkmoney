import { ed25519 } from "@noble/curves/ed25519"
import {
  cardBase64,
  cardDecodeBase64,
  cardIntentBytes,
  type CardCommand,
  type CardGatewayConfig,
  type CardSession,
} from "@obsidion/front-core/headless"
import type { CardNativeKey } from "@obsidion/sdk/card"

/** Actual test gateway output. The session and seed remain in memory and prove no account onboarding. */
export interface RecoveryGatewayPacket {
  gatewayUrl: string
  gatewayConfig: CardGatewayConfig
  session: CardSession
  sessionExpiresAt: number
  authSeedTestOnly: Uint8Array
  command: CardCommand
  nativeKeys: Array<CardNativeKey & { revision: Uint8Array }>
}

/** Test packet validation failure, distinct from a serializer or transport exception. */
export class CardRecoveryPacketError extends Error {
  constructor() {
    super("Invalid recovery gateway packet")
    this.name = "CardRecoveryPacketError"
  }
}

/** Checks the recovered envelope against the exact fixture W before any durable import. */
export function assertCardRecoveryPacket(packet: RecoveryGatewayPacket, expectedW: Uint8Array) {
  const command = packet.command
  const withdrawal = command.withdrawal
  if (
    packet.authSeedTestOnly.length !== 32 ||
    !Number.isFinite(packet.sessionExpiresAt) ||
    packet.sessionExpiresAt <= Date.now() ||
    !withdrawal ||
    command.method !== "POST" ||
    command.path !== `/card/vaults/${withdrawal.vaultId}/withdrawals` ||
    command.state !== "pending" ||
    !command.operation ||
    command.authVersion !== packet.session.authVersion ||
    command.id !== command.intent.requestRef ||
    withdrawal.stage !== "waitingApproval" ||
    withdrawal.txHash !== undefined ||
    withdrawal.intent !== cardBase64(expectedW)
  )
    throw new CardRecoveryPacketError()
  const payload = JSON.parse(Buffer.from(cardDecodeBase64(command.intent.payload)).toString())
  if (
    !payload ||
    Object.keys(payload).length !== 1 ||
    payload.intent !== withdrawal.intent ||
    !ed25519.verify(
      cardDecodeBase64(command.intent.signature),
      cardIntentBytes(
        command.method,
        command.path,
        packet.session.holderId,
        command.authVersion,
        command.intent,
      ),
      ed25519.getPublicKey(packet.authSeedTestOnly),
    )
  )
    throw new CardRecoveryPacketError()
}
