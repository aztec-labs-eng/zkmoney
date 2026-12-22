import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';

import { deployForwardingTable, type ForwardingTableFactoryFees, addForwardingTableRow } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import type { Address, PublicClient } from 'viem';

export function deployTestForwardingTable(
  l1Client: ExtendedViemWalletClient,
  publicClient: PublicClient,
  rollupVersion: bigint,
): Promise<Address> {
  return deployForwardingTable(l1Client, publicClient, {
    owner: l1Client.account.address,
    rollupVersion,
    beneficiary: l1Client.account.address,
    rows: [],
  });
}

export async function addTestForwardingTableRows(
  l1Client: ExtendedViemWalletClient,
  publicClient: PublicClient,
  forwardingTable: Address,
  args: { rows: { token: Address; portal: Address }[]; fees: ForwardingTableFactoryFees[] },
): Promise<void> {
  for (const row of args.rows) {
    await addForwardingTableRow(l1Client, publicClient, forwardingTable, { ...row, factories: args.fees });
  }
}
