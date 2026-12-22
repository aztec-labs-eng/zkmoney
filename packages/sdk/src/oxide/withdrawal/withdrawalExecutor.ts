import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { readPlainWithdrawalFee } from "@obsidion/app-client/executors/plain_withdrawal_executor.js"
import { PlainWithdrawalExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { getAddress, isAddressEqual, zeroAddress, type Address, type PublicClient } from "viem"

export type WithdrawalExecutorKind = "plain" | "sky"

interface ExecutorBase {
  address: Address
  portal: Address
}

export interface FeeChargingExecutor extends ExecutorBase {
  kind: "plain"
  fee: bigint
  beneficiary?: Address
}

export interface FeeFreeExecutor extends ExecutorBase {
  kind: "sky"
  fee: 0n
  beneficiary?: never
}

export type WithdrawalExecutor = FeeChargingExecutor | FeeFreeExecutor

export async function readExecutorPortal(
  client: Pick<PublicClient, "readContract">,
  address: Address,
): Promise<Address> {
  const portal = await client.readContract({
    address,
    abi: PlainWithdrawalExecutorAbi,
    functionName: "PORTAL",
  })
  return getAddress(portal)
}

export async function readExecutorSubsidy(
  client: Pick<PublicClient, "readContract">,
  address: Address,
): Promise<Address> {
  const subsidy = await client.readContract({
    address,
    abi: PlainWithdrawalExecutorAbi,
    functionName: "SUBSIDY",
  })
  return getAddress(subsidy)
}

export async function readWithdrawalExecutor(
  client: Pick<PublicClient, "readContract">,
  address: Address,
  kind: WithdrawalExecutorKind,
): Promise<WithdrawalExecutor> {
  if (kind === "sky") {
    return {
      address: getAddress(address),
      kind,
      portal: await readExecutorPortal(client, address),
      fee: 0n,
    }
  }
  const [portal, fee, beneficiary] = await Promise.all([
    readExecutorPortal(client, address),
    readPlainWithdrawalFee(client, EthAddress.fromString(address)),
    client.readContract({ address, abi: PlainWithdrawalExecutorAbi, functionName: "BENEFICIARY" }),
  ])
  return {
    address: getAddress(address),
    kind,
    portal,
    fee,
    ...(isAddressEqual(beneficiary, zeroAddress) ? {} : { beneficiary: getAddress(beneficiary) }),
  }
}

export function assertExecutorServesPortal(
  executor: Pick<WithdrawalExecutor, "address" | "portal">,
  portal: Address,
): void {
  if (!isAddressEqual(executor.portal, portal)) {
    throw new Error(
      `Withdrawal executor ${executor.address} serves portal ${executor.portal}, not ${portal}`,
    )
  }
}
