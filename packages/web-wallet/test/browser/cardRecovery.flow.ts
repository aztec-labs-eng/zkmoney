import { ed25519 } from "@noble/curves/ed25519"
import { ContractService, NodeContractServiceStorage, Network } from "@obsidion/contracts"
import {
  createCardCommands,
  createCardGateway,
  fixed,
  loadRecords,
  openDatabase,
} from "@obsidion/front-core/headless"
import { openWalletDatabase } from "@obsidion/front-core/opfs"
import {
  CardFastWithdrawalExecution,
  decodeCardFastWithdrawal,
  type CardFinalizedControlInput,
} from "@obsidion/sdk/card"
import type { ObsidionWallet } from "@obsidion/sdk"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import { openCardWithdrawalFlow } from "@obsidion/wallet-features/flows/card/cardWithdrawalFlow"
import { namespaceOf } from "../../src/session/session"
import { readCardRecoveryControl } from "../../src/platform/cardRecoveryWallet"
import { assertCardRecoveryPacket, type RecoveryGatewayPacket } from "./cardRecovery.packet"

/** Composes the real durable flow. An imported external hash does not imply earlier service admission. */
export async function openCardRecoveryFlow(input: {
  context: CardFinalizedControlInput
  wallet: ObsidionWallet
  signer: RegisteredTeeSigner
  packet: RecoveryGatewayPacket
  expectedW: Uint8Array
  externalAttempt?: { txHash: string; expiresAtMs: number }
}) {
  const { context, wallet, packet } = input
  assertCardRecoveryPacket(packet, input.expectedW)
  const account = decodeCardFastWithdrawal(input.expectedW).cardholder
  // This test namespace uses the controller address as its id.
  const namespace = namespaceOf(account.toString().slice(2))
  const backend = await openWalletDatabase(
    context.finality.protocolVersion.toNumber().toString(),
    true,
  )
  const ended = new AbortController()
  const seed = packet.authSeedTestOnly.slice()
  try {
    const commands = createCardCommands(
      openDatabase(backend).scoped(namespace.prefix, ended.signal),
    )
    await commands.ready
    const command = packet.command
    const previous = (await loadRecords(commands.view)).find((record) => record.id === command.id)
    if (previous?.operation && previous.operation !== command.operation)
      throw new Error("Recovered operation identity changed")
    await commands.apply(command.id, { type: "prepare", command })
    if (!previous) {
      await commands.apply(command.id, { type: "accepted", operation: command.operation! })
      if (input.externalAttempt) {
        await commands.apply(command.id, { type: "withdrawalStart", operation: command.operation! })
        await commands.apply(command.id, { type: "withdrawalHash", ...input.externalAttempt })
      }
    }
    const contracts = new ContractService(
      new NodeContractServiceStorage(),
      wallet.node,
      wallet.pxe,
      Network.TESTNET,
      {
        source: "local-ledger",
        oxideEnvProfile: null,
        resolveClassArtifact: (classId) => context.contracts.getArtifactForClass(classId),
      },
    )
    const metadata = async (owner: typeof account) => {
      const complete = (await wallet.pxe.getRegisteredAccounts()).find((entry) =>
        entry.address.equals(owner),
      )
      if (!complete) throw new Error("Fixture spend owner is not registered")
      const keys = await wallet.pxe.getAccountSecretKeys(owner)
      return {
        ownerAddressPreimage: complete,
        masterNullifierHidingKey: keys.masterNullifierHidingSecretKey,
      }
    }
    const execution = new CardFastWithdrawalExecution(
      wallet,
      contracts,
      context.descriptor,
      input.signer,
      context.profile,
      packet.nativeKeys,
      {
        resolveSpendMetadata: async (effect) => ({
          ...(await metadata(effect.owner)),
          creationTxHash: effect.creationTxHash,
        }),
        resolveDepositSpendMetadata: metadata,
      },
    )
    const fixedSession = fixed("fixture.card-session", packet.session)
    const flow = openCardWithdrawalFlow({
      gateway: createCardGateway(
        { ...packet.gatewayConfig, url: location.origin },
        fetch,
        Date.now,
      ),
      session: {
        ...fixedSession,
        ready(signal) {
          if (Date.now() >= packet.sessionExpiresAt) throw new Error("Fixture card session expired")
          return fixedSession.ready(signal)
        },
      },
      signer: { publicKey: ed25519.getPublicKey(seed), sign: (bytes) => ed25519.sign(bytes, seed) },
      commands,
      now: Date.now,
      requestRef: () => {
        throw new Error("Recovery must retain its original request")
      },
      refresh() {},
      vaultId: command.withdrawal!.vaultId,
      controller: account,
      execution,
      finality: context.finality,
      readFinalizedControl: (signal) => readCardRecoveryControl(context, signal),
    })
    flow.start(ended.signal)
    await flow.resume()
    return {
      async snapshot() {
        return { state: flow.state.get(), records: await loadRecords(commands.view) }
      },
      async check() {
        await flow.check()
      },
      async execute() {
        await flow.execute({ fee: {} })
      },
      async close() {
        ended.abort()
        seed.fill(0)
        await backend.close()
      },
    }
  } catch (error) {
    ended.abort()
    seed.fill(0)
    await backend.close()
    throw error
  }
}
