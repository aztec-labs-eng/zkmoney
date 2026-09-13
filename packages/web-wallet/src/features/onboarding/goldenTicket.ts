/**
 * A signup that came from a paylink spends the link's golden ticket before the NameClaim, so the
 * claim quotes the reduced schedule. Best effort: any failure leaves the standard path in place.
 */
import { EthAddress } from "@aztec/aztec.js/addresses"
import type { Fr } from "@aztec/aztec.js/fields"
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
  const params = decodePaylinkInline(args.fragment)
  // The link's own amount is unauthenticated, but proving below it can only fail in-circuit.
  if (params.amount < threshold) return "below_threshold"

  const owner = EthAddress.fromString(deriveBootstrapKey(args.secretKey).address)
  const ticket = await buildGoldenTicketWitness(
    { wallet: args.wallet, contractService: ContractService.getInstance() },
    params,
    { threshold, owner },
  )
  const { proof } = await proveGoldenTicketInBrowser(ticket.inputs)
  const { status } = await args.accountService.redeemGoldenTicket({
    proof: `0x${Buffer.from(proof).toString("hex")}`,
    root: ticket.publicInputs.root.toString() as `0x${string}`,
    blockNumber: ticket.publicInputs.blockNumber,
    nullifier: ticket.nullifier.toString() as `0x${string}`,
  })
  return status
}
