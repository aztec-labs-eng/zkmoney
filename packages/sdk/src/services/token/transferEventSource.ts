import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { OxideTokenContract, type Transfer as TransferEvent } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { PrivateEvent } from "@aztec-labs/aztec.js/wallet"
import {
  decodeTransferMeta,
  type PaylinkCreatedMeta,
  type PaylinkPayoutMeta,
} from "./transferMeta.js"
import type { ContractService } from "@obsidion/contracts"
import {
  escrowInstancesForKnownClasses,
  paylinkEscrowInstance,
  paylinkTypeOf,
} from "../paylink/escrow/paylinkEscrow.js"

export interface ScannedTransferEvent {
  txHash: string
  from: string
  to: string
  amount: string
  blockNumber: number
  requestId?: string
  senderTag?: string
  recipientTag?: string
  memo?: string
  paylinkCreated?: PaylinkCreatedMeta
  paylinkPayout?: PaylinkPayoutMeta
}

type EscrowVerifier =
  | Pick<ContractService, "getArtifactForContract" | "getKnownClassIds">
  | undefined

export type WalletBalances = Record<string, bigint>

export interface WalletBalanceRead {
  balances: WalletBalances
  readAt?: Record<string, number>
}

export interface WalletSyncSnapshot extends WalletBalanceRead {
  events: ScannedTransferEvent[]
  anchorBlock: number
}

export interface WalletSyncSource extends TransferEventSource {
  readSnapshot(
    fromBlock: number,
    toBlockExclusive: number,
    opts?: { fresh?: boolean },
  ): Promise<WalletSyncSnapshot>
  readBalanceSnapshot(): Promise<WalletBalanceRead & { anchorBlock: number }>
}

export interface TransferEventSource {
  headBlock(): Promise<number>
  listIncoming(fromBlock: number, toBlockExclusive: number): Promise<ScannedTransferEvent[]>
  blockTimestampMs(blockNumber: number): Promise<number | undefined>
  anchorBlock?(): Promise<number>
}

export function createTransferEventSource(deps: {
  wallet: ObsidionWallet
  tokenAddress: string
  accountAddress: string
  contractService?: EscrowVerifier
}): TransferEventSource {
  const contractAddress = AztecAddress.fromStringUnsafe(deps.tokenAddress)
  const scope = AztecAddress.fromStringUnsafe(deps.accountAddress)
  return {
    headBlock: async () => Number(await deps.wallet.node.getBlockNumber()),
    async listIncoming(fromBlock, toBlockExclusive) {
      const events = await deps.wallet.getPrivateEvents<TransferEvent>(
        OxideTokenContract.events.Transfer,
        {
          contractAddress,
          fromBlock: BlockNumber(fromBlock),
          toBlock: BlockNumber(toBlockExclusive),
          scopes: [scope],
        },
      )
      return decodeEvents(events, deps.contractService)
    },
    async anchorBlock() {
      try {
        const header = await deps.wallet.pxe.getSyncedBlockHeader()
        return Number(header.globalVariables.blockNumber.toString())
      } catch (err) {
        if (err instanceof Error && err.message.includes("not-yet-synchronized")) return 0
        throw err
      }
    },
    async blockTimestampMs(blockNumber) {
      try {
        const block = await deps.wallet.node.getBlockData(BlockNumber(blockNumber))
        const ts = block?.header.globalVariables.timestamp
        return ts === undefined ? undefined : Number(ts) * 1000
      } catch {
        return undefined
      }
    },
  }
}

export function createWalletSyncSource(deps: {
  wallet: ObsidionWallet
  tokenAddress: string
  accountAddress: string
  contractService?: EscrowVerifier
  readBalances: () => Promise<WalletBalanceRead>
  prepareToken: () => Promise<void>
}): WalletSyncSource {
  return {
    ...createTransferEventSource(deps),
    async readSnapshot(fromBlock, toBlockExclusive, opts) {
      const { value, anchorBlock } = await deps.wallet.atAnchor(async () => {
        await deps.prepareToken()
        const events = await deps.wallet.getPrivateEvents<TransferEvent>(
          OxideTokenContract.events.Transfer,
          {
            contractAddress: AztecAddress.fromStringUnsafe(deps.tokenAddress),
            fromBlock: BlockNumber(fromBlock),
            toBlock: BlockNumber(toBlockExclusive),
            scopes: [AztecAddress.fromStringUnsafe(deps.accountAddress)],
          },
        )
        return { events, projection: await deps.readBalances() }
      }, opts)
      return {
        events: await decodeEvents(value.events, deps.contractService),
        ...value.projection,
        anchorBlock,
      }
    },
    async readBalanceSnapshot() {
      const { value, anchorBlock } = await deps.wallet.atAnchor(deps.readBalances, { fresh: true })
      return { ...value, anchorBlock }
    },
  }
}

async function decodeEvents(
  events: PrivateEvent<TransferEvent>[],
  contractService: EscrowVerifier,
): Promise<ScannedTransferEvent[]> {
  return Promise.all(events.map(decodeEvent).map((e) => verifyPayout(e, contractService)))
}

async function verifyPayout(
  event: ScannedTransferEvent,
  contractService: EscrowVerifier,
): Promise<ScannedTransferEvent> {
  const lane = event.paylinkPayout
  if (!lane) return event
  const { paylinkPayout: _, ...plain } = event
  if (!contractService) return plain
  let current: ContractInstanceWithAddress
  try {
    current = await paylinkEscrowInstance(
      contractService,
      lane.flavor,
      lane.secret,
      lane.fallbackKeyHash,
    )
  } catch {
    return plain
  }
  const payer = AztecAddress.fromStringUnsafe(event.from)
  if (current.address.equals(payer)) return event
  const escrows = await escrowInstancesForKnownClasses(
    contractService,
    paylinkTypeOf(lane.flavor),
    current,
  )
  return escrows.some((escrow) => escrow.address.equals(payer)) ? event : plain
}

function decodeEvent({ event, metadata }: PrivateEvent<TransferEvent>): ScannedTransferEvent {
  return {
    txHash: metadata.txHash.toString(),
    from: event.from.toString(),
    to: event.to.toString(),
    amount: BigInt(event.amount).toString(),
    blockNumber: Number(metadata.l2BlockNumber),
    ...decodeTransferMeta(event.meta),
  }
}
