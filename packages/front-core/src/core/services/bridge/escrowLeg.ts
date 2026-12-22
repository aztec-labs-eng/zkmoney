import type { SkyEscrowArgs } from "@obsidion/app-client/sky/sky_savings.js"
import { ACROSS_INPUT_TOKEN_DECIMALS } from "@obsidion/l1-contracts/across_bridge_on_withdraw.js"
import {
  buildEscrowRecoverCall,
  type L1LogPosition,
  type AcrossBridgeEscrowArgs,
  type BridgeOutProviderId,
  type BridgeOutToken,
  type SwapEscrowCall,
  type SwapEscrowCommitment,
} from "@obsidion/sdk"
import { isAddressEqual, type Address, type Hex } from "viem"
import { acrossEscrow } from "./acrossEscrowLeg"
import { skyEscrow } from "./skyEscrowLeg"
import { swapEscrow } from "./swapEscrowLeg"
import type { WithdrawalRecord } from "./types"

interface EscrowLegBase {
  factory: Address
  escrow: Address
  nonce: Hex
  recoveryCommitment: Hex
  relayerTip: bigint
}

export type SwapLeg = EscrowLegBase & { kind: "swap"; args: SwapEscrowCommitment }

export type BridgeLeg = EscrowLegBase & {
  kind: "bridge"
  provider: BridgeOutProviderId
  args: AcrossBridgeEscrowArgs
  destination: { chainId: number; token: BridgeOutToken; recipient: Address; minReceived: bigint }
}

export type SkyLeg = EscrowLegBase & { kind: "sky"; args: SkyEscrowArgs }

export type EscrowLeg = SwapLeg | BridgeLeg | SkyLeg

export interface EscrowKind<L extends EscrowLeg> {
  leg(record: WithdrawalRecord): L | undefined
  predict(factory: Address, args: L["args"]): Address
  execute(args: L["args"]): Hex
  deploy(args: L["args"]): Hex
  payee(leg: L): Address
}

const KINDS: {
  swap: EscrowKind<SwapLeg>
  sky: EscrowKind<SkyLeg>
  bridge: Record<BridgeOutProviderId, EscrowKind<BridgeLeg>>
} = { swap: swapEscrow, sky: skyEscrow, bridge: { across: acrossEscrow } }

function recordKind(record: WithdrawalRecord): EscrowKind<EscrowLeg> | undefined {
  const kind = record.skyMove
    ? KINDS.sky
    : record.bridgeOut
    ? KINDS.bridge[record.bridgeOut.provider]
    : record.swapOutput
    ? KINDS.swap
    : undefined
  return kind as EscrowKind<EscrowLeg> | undefined
}

function legKind<L extends EscrowLeg>(leg: L): EscrowKind<L> {
  const kind = leg.kind === "bridge" ? KINDS.bridge[leg.provider] : KINDS[leg.kind]
  return kind as unknown as EscrowKind<L>
}

export function escrowLeg(record: WithdrawalRecord): EscrowLeg | undefined {
  const kind = recordKind(record)
  const leg = kind?.leg(record)
  return leg && isAddressEqual(kind!.predict(leg.factory, leg.args), leg.escrow) ? leg : undefined
}

export function escrowRunCall(leg: EscrowLeg): SwapEscrowCall {
  return { to: leg.factory, data: legKind(leg).execute(leg.args) }
}

export function escrowRunPayee(leg: EscrowLeg): Address {
  return legKind(leg).payee(leg)
}

export function escrowRelease(
  record: Pick<WithdrawalRecord, "releasedIn">,
): L1LogPosition | undefined {
  const at = record.releasedIn
  return at && { blockNumber: BigInt(at.blockNumber), logIndex: at.logIndex }
}

export const isBridgeRefund = (record: Pick<WithdrawalRecord, "bridgeOut" | "swapExecuteTxHash">) =>
  !!record.bridgeOut && !!record.swapExecuteTxHash

export function escrowHeldToken(
  leg: EscrowLeg,
  record: Pick<WithdrawalRecord, "bridgeOut" | "swapExecuteTxHash">,
  dai: Address,
): Address {
  return leg.kind === "bridge" && isBridgeRefund(record) ? leg.args.acrossInputToken : dai
}

export function escrowHeldDecimals(
  record: Pick<WithdrawalRecord, "bridgeOut" | "swapExecuteTxHash" | "tokenDecimals">,
): number {
  return isBridgeRefund(record) ? ACROSS_INPUT_TOKEN_DECIMALS : record.tokenDecimals
}

export function escrowRecoverCall(
  leg: EscrowLeg,
  params: Omit<Parameters<typeof buildEscrowRecoverCall>[0], "escrow" | "deploy">,
): SwapEscrowCall {
  return buildEscrowRecoverCall({
    ...params,
    escrow: leg.escrow,
    deploy: { to: leg.factory, data: legKind(leg).deploy(leg.args) },
  })
}
