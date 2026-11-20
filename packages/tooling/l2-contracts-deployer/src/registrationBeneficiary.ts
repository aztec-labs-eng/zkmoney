/**
 * Registration fees pay the beneficiary of the forwarding table the SIPA factories pin, and only the
 * table owner sets it. Oxide makes the FPC funder of the fee token's bridge that beneficiary; the
 * wallet deploy verifies the pinned tuple's funder is it and refuses otherwise.
 */
import { ForwardingTableAbi } from "@oxide/l1-contracts"
import { type Address, createPublicClient, http, isAddressEqual, zeroAddress } from "viem"

export type BeneficiaryPlan = "no-funder" | "beneficiary" | "missing"

export function beneficiaryPlan(
  fpcFunder: string | undefined,
  tableBeneficiary: string | undefined,
): BeneficiaryPlan {
  if (!fpcFunder || isAddressEqual(fpcFunder as Address, zeroAddress)) return "no-funder"
  return tableBeneficiary && isAddressEqual(fpcFunder as Address, tableBeneficiary as Address)
    ? "beneficiary"
    : "missing"
}

export async function ensureFunderBeneficiary(opts: {
  l1RpcUrl: string
  forwardingTable: Address
  fpcFunder: string | undefined
  log?: (line: string) => void
}): Promise<Exclude<BeneficiaryPlan, "missing">> {
  const log = opts.log ?? console.log
  if (beneficiaryPlan(opts.fpcFunder, undefined) === "no-funder") {
    log("oxide manifest names no FPC funder; no registration-fee beneficiary to check")
    return "no-funder"
  }
  const funder = opts.fpcFunder as Address
  const table = opts.forwardingTable
  const publicClient = createPublicClient({ transport: http(opts.l1RpcUrl) })
  const read = (functionName: "$beneficiary" | "owner") =>
    publicClient.readContract({ address: table, abi: ForwardingTableAbi, functionName })
  const current = (await read("$beneficiary")) as Address
  if (beneficiaryPlan(funder, current) === "beneficiary") {
    log(`FPC funder ${funder} is the registration-fee beneficiary of ${table}`)
    return "beneficiary"
  }
  const owner = (await read("owner")) as Address
  throw new Error(
    `FPC funder ${funder} is not the registration-fee beneficiary of ${table} (${current}); ` +
      `only the table owner ${owner} can set it: cast send ${table} 'setBeneficiary(address)' ` +
      `${funder} --rpc-url <l1 rpc> <signer of ${owner}>`,
  )
}
