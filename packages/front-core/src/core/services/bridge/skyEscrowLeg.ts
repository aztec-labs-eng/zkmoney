import {
  encodeSkyEscrowDeploy,
  predictSkyEscrowAddressLocally,
  SkyRoute,
  type SkyEscrowArgs,
} from "@obsidion/app-client/sky/sky_savings.js"
import { encodeSkyEscrowDeployOnly } from "@obsidion/sdk"
import type { Address } from "viem"
import type { EscrowKind, SkyLeg } from "./escrowLeg"

export const skyRoute = (direction: "in" | "out"): SkyRoute =>
  direction === "in" ? SkyRoute.Stake : SkyRoute.Unstake

export function skyLeg(factory: Address, escrow: Address, args: SkyEscrowArgs): SkyLeg {
  const { nonce, recoveryCommitment, relayerTip } = args
  return { kind: "sky", factory, escrow, nonce, recoveryCommitment, relayerTip, args }
}

export const skyEscrow: EscrowKind<SkyLeg> = {
  leg(record) {
    const sky = record.skyMove
    if (!sky) return undefined
    return skyLeg(sky.factory, record.recipient, {
      route: skyRoute(sky.direction),
      recipientCommitment: sky.recipientCommitment,
      recoveryCommitment: sky.recoveryCommitment,
      relayerTip: BigInt(sky.relayerTip),
      nonce: sky.nonce,
    })
  },
  predict: predictSkyEscrowAddressLocally,
  execute: encodeSkyEscrowDeploy,
  deploy: encodeSkyEscrowDeployOnly,
  payee: (leg) => leg.escrow,
}
