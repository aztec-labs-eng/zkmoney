import type { Address, PublicClient, WalletClient } from 'viem';

import { ForwardingTableAbi, ForwardingTableBytecode } from '../artifacts.js';
import { deployContract } from './deploy_contract.js';
import type { SIPAFactories } from './deploy_sipa_factory.js';

export { REGISTRATION_SWEEP_FEE } from '@obsidion/core/constants';

/**
 * What a sweep of each SIPA type pays the table's beneficiary by default, in the units of the row's token. A relay
 * pays the relayer, so a row takes no sweep tip.
 *
 * A deposit and a passkey add pay their fee through the row. A registration pays the fee its terms sign, which is at
 * least `REGISTRATION_SWEEP_FEE`, so its row adds none.
 */
export const DEPOSIT_SWEEP_FEE = 250_000_000_000_000_000n;
export const ADD_PASSKEY_SWEEP_FEE = 350_000_000_000_000_000n;

/** The fees of the SIPAs of one factory in a forwarding table row. `IForwardingTable.FactoryFees`. */
export interface ForwardingTableFactoryFees {
  sipaFactory: Address;
  beneficiaryFee: bigint;
  sweepTip: bigint;
}

/** One row that the forwarding table constructor lists. `IForwardingTable.InitialRow`. */
export interface ForwardingTableInitialRow {
  token: Address;
  portal: Address;
  factories: ForwardingTableFactoryFees[];
}

/** Each factory of `sipaFactories` with its default fee for the beneficiary and no sweep tip. */
export function defaultForwardingTableFees(sipaFactories: Partial<SIPAFactories>): ForwardingTableFactoryFees[] {
  const fees: [Address | undefined, bigint][] = [
    [sipaFactories.depositSIPAFactory, DEPOSIT_SWEEP_FEE],
    [sipaFactories.registrationSIPAFactory, 0n],
    [sipaFactories.addPasskeySIPAFactory, ADD_PASSKEY_SWEEP_FEE],
  ];
  return fees.flatMap(([sipaFactory, beneficiaryFee]) =>
    sipaFactory ? [{ sipaFactory, beneficiaryFee, sweepTip: 0n }] : [],
  );
}

/**
 * Deploy a forwarding table for one rollup version. Each SIPA factory pins its table, so deploy the table before the
 * factories with no `rows`, then list each token with `addForwardingTableRow`. Each row's portal must hold the row's
 * token and have the table's rollup version.
 */
export function deployForwardingTable(
  walletClient: WalletClient,
  publicClient: PublicClient,
  args: { owner: Address; rollupVersion: bigint; beneficiary: Address; rows: ForwardingTableInitialRow[] },
): Promise<Address> {
  return deployContract(walletClient, publicClient, ForwardingTableAbi, ForwardingTableBytecode, [args]);
}

/**
 * List `token` in `forwardingTable` with `portal` and the `fees` of each factory. The table is append-only, so a token
 * that the table lists already reverts. `walletClient` must sign as the table's owner.
 */
export async function addForwardingTableRow(
  walletClient: WalletClient,
  publicClient: PublicClient,
  forwardingTable: Address,
  row: ForwardingTableInitialRow,
): Promise<void> {
  const hash = await walletClient.writeContract({
    address: forwardingTable,
    abi: ForwardingTableAbi,
    functionName: 'addRow',
    args: [row.token, row.portal, row.factories],
  } as never);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') {
    throw new Error(`ForwardingTable.addRow(${row.token}) reverted in tx ${hash}`);
  }
}

/**
 * List `fees` for `token` in `forwardingTable`, which already lists the token. The table is append-only, so a factory
 * that the row lists already reverts. `walletClient` must sign as the table's owner.
 */
export async function addForwardingTableFactories(
  walletClient: WalletClient,
  publicClient: PublicClient,
  forwardingTable: Address,
  token: Address,
  fees: ForwardingTableFactoryFees[],
): Promise<void> {
  const hash = await walletClient.writeContract({
    address: forwardingTable,
    abi: ForwardingTableAbi,
    functionName: 'addFactories',
    args: [token, fees],
  } as never);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') {
    throw new Error(`ForwardingTable.addFactories(${token}) reverted in tx ${hash}`);
  }
}
