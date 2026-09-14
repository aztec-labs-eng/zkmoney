/**
 * A signup that came from a paylink spends the link's golden ticket before the NameClaim, so the
 * claim quotes the reduced schedule. Unavailable and below-threshold leave the standard path;
 * a prove or redeem failure surfaces to the caller instead of quoting a paid deposit.
 */
import { EthAddress } from "@aztec/aztec.js/addresses"
import type { Fr } from "@aztec/aztec.js/fields"
import type { Hex } from "viem"
import {
  buildGoldenTicketWitness,
  ContractService,
  decodePaylinkInline,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { deriveBootstrapKey, type AccountServiceClient } from "@obsidion/front-core"
import { proveGoldenTicketInBrowser } from "../paylink/goldenTicketProver"

export type GoldenTicketOutcome = "created" | "repeat" | "unavailable" | "below_threshold"

export async function redeemGoldenTicketForLink(args: {
  wallet: ObsidionWallet
  accountService: AccountServiceClient
  secretKey: Fr
  fragment: string
}): Promise<GoldenTicketOutcome> {
  const info = await args.accountService.domainInfo()
  if (!info.goldenTicket) return "unavailable"
  const threshold = BigInt(info.goldenTicket.threshold)
  // The passkey MSK determines the bootstrap EOA. The circuit and the redeem POST both name it.
  const ownerHex = deriveBootstrapKey(args.secretKey).address.toLowerCase() as Hex
  const ticket = await buildGoldenTicketWitness(
    { wallet: args.wallet, contractService: ContractService.getInstance() },
    decodePaylinkInline(args.fragment),
    { threshold, owner: EthAddress.fromString(ownerHex) },
  )
  if (ticket.amount < threshold) return "below_threshold"
  const { proof } = await proveGoldenTicketInBrowser(ticket.inputs)
  const { status } = await args.accountService.redeemGoldenTicket({
    proof: `0x${Buffer.from(proof).toString("hex")}`,
    root: ticket.publicInputs.root.toString() as Hex,
    blockNumber: ticket.publicInputs.blockNumber,
    nullifier: ticket.nullifier.toString() as Hex,
    owner: ownerHex,
  })
  return status
}
