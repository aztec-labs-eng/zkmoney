import { deployL1Contract } from '@aztec-labs/ethereum/deploy-l1-contract';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import type { Hex } from 'viem';

import { MigrationExecutorAbi, MigrationExecutorBytecode } from '../abis/MigrationExecutor.js';

export interface DeployMigrationExecutorArgs {
  sourcePortal: EthAddress;
  destinationPortal: EthAddress;
  payoutToken: EthAddress;
  subsidyOwner: EthAddress;
  operationExecutorCodeHash: Hex;
  priceFeed: EthAddress;
}

export async function deployMigrationExecutor(
  client: ExtendedViemWalletClient,
  args: DeployMigrationExecutorArgs,
): Promise<{ executor: EthAddress; subsidy: EthAddress }> {
  const { address } = await deployL1Contract(client, MigrationExecutorAbi, MigrationExecutorBytecode, [
    args.sourcePortal.toString(),
    args.destinationPortal.toString(),
    args.payoutToken.toString(),
    args.subsidyOwner.toString(),
    args.operationExecutorCodeHash,
    args.priceFeed.toString(),
  ]);
  const subsidy = await client.readContract({
    address: address.toString(),
    abi: MigrationExecutorAbi,
    functionName: 'SUBSIDY',
  });
  return { executor: address, subsidy: EthAddress.fromString(subsidy) };
}
