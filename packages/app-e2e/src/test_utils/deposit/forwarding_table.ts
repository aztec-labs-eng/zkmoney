import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';

import {
  deployForwardingTable,
  type ForwardingTableFactoryFees,
  addForwardingTableRow,
} from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import type { Address, PublicClient } from 'viem';

/**
 * Deploys a forwarding table for `rollupVersion` with no rows. Each SIPA factory pins its table, so deploy the table
 * before the factories, then list the rows with `addTestForwardingTableRows`. The deployer owns the table and is its
 * beneficiary.
 */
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

/**
 * Lists each token at its portal in `forwardingTable`, with the fees of each SIPA factory of `fees` for every row.
 * `defaultForwardingTableFees` gives each factory its default beneficiary fee and no sweep tip. The deployer must own
 * the table.
 */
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
