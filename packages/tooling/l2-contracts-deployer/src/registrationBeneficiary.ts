/**
 * Registration fees pay only a beneficiary of the RegistrationController the NameRegistry names,
 * and only the NameRegistry owner adds one. Oxide's name-core deploy lists its FPC funder; the
 * wallet deploy verifies the pinned tuple's funder is listed and refuses otherwise.
 */
import { NameRegistryAbi } from "@obsidion/l1-contracts/artifacts.js"
import { readIsBeneficiary } from "@obsidion/l1-contracts/registration_controller.js"
import { readRegistrationController } from "@obsidion/l1-contracts/name_registry.js"
import { type Address, createPublicClient, http, isAddressEqual, zeroAddress } from "viem"

export type BeneficiaryPlan = "no-funder" | "allowlisted" | "missing"

export function beneficiaryPlan(
  fpcFunder: string | undefined,
  allowlisted: boolean,
): BeneficiaryPlan {
  if (!fpcFunder || isAddressEqual(fpcFunder as Address, zeroAddress)) return "no-funder"
  return allowlisted ? "allowlisted" : "missing"
}

export async function ensureFunderBeneficiary(opts: {
  l1RpcUrl: string
  nameRegistry: Address
  fpcFunder: string | undefined
  log?: (line: string) => void
}): Promise<Exclude<BeneficiaryPlan, "missing">> {
  const log = opts.log ?? console.log
  if (beneficiaryPlan(opts.fpcFunder, false) === "no-funder") {
    log("oxide manifest names no FPC funder; no registration-fee beneficiary to check")
    return "no-funder"
  }
  const funder = opts.fpcFunder as Address
  const publicClient = createPublicClient({ transport: http(opts.l1RpcUrl) })
  const controller = await readRegistrationController(publicClient, opts.nameRegistry)
  const plan = beneficiaryPlan(funder, await readIsBeneficiary(publicClient, controller, funder))
  if (plan === "allowlisted") {
    log(`FPC funder ${funder} is a registration-fee beneficiary of ${controller}`)
    return plan
  }
  const owner = (await publicClient.readContract({
    address: opts.nameRegistry,
    abi: NameRegistryAbi,
    functionName: "owner",
  })) as Address
  throw new Error(
    `FPC funder ${funder} is not a registration-fee beneficiary of ${controller}; only the ` +
      `NameRegistry owner ${owner} can add it: cast send ${controller} 'addBeneficiary(address)' ` +
      `${funder} --rpc-url <l1 rpc> <signer of ${owner}>`,
  )
}
