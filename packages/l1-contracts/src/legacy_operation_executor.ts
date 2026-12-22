import { type Address, type PublicClient, getAbiItem, parseAbi, toFunctionSelector } from 'viem';

import { OperationExecutorAbi } from './abis/OperationExecutor.js';

export const LegacyOperationExecutorAbi = parseAbi([
  'function execute(address target, bytes data, address payoutToken, uint256 minPayout) returns (uint256 payout)',
]);

export type OperationExecutorVersion = 'legacy' | 'gas-to-cover';

export async function readOperationExecutorVersion(
  client: Pick<PublicClient, 'getCode'>,
  executor: Address,
): Promise<OperationExecutorVersion> {
  const code = (await client.getCode({ address: executor }))?.toLowerCase() ?? '0x';
  const has = (abi: typeof OperationExecutorAbi | typeof LegacyOperationExecutorAbi) =>
    code.includes(toFunctionSelector(getAbiItem({ abi, name: 'execute' })).slice(2));
  if (has(OperationExecutorAbi)) {
    return 'gas-to-cover';
  }
  if (has(LegacyOperationExecutorAbi)) {
    return 'legacy';
  }
  throw new Error(`no OperationExecutor execute function in the code at ${executor}`);
}
