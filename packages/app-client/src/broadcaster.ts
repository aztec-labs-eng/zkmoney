import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import type { AztecNode } from '@aztec-labs/aztec.js/node';
import type { Wallet } from '@aztec-labs/aztec.js/wallet';

import { BroadcasterContract, getBroadcasterArtifact } from '@obsidion/contracts';

import type { L1OperationBroadcaster, L1OperationPairBroadcaster } from './broadcaster_calls.js';

export { broadcastL1Operation, broadcastL1OperationPair } from './broadcaster_calls.js';

type Satisfies<T extends U, U> = T;
export type _BindingsSatisfyStructuralTypes = Satisfies<
  BroadcasterContract,
  L1OperationBroadcaster & L1OperationPairBroadcaster
>;

export async function registerBroadcaster(
  node: AztecNode,
  wallet: Wallet,
  broadcaster: AztecAddress,
): Promise<BroadcasterContract> {
  const instance = await node.getContract(broadcaster);
  if (!instance) {
    throw new Error(`Broadcaster instance not found at ${broadcaster.toString()}`);
  }
  const artifact = await getBroadcasterArtifact();
  await wallet.registerContract(instance, artifact);
  return BroadcasterContract.at(broadcaster, artifact, wallet);
}
