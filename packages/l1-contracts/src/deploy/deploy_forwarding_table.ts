import type { Address, PublicClient, WalletClient } from 'viem';

import { ForwardingTableAbi, ForwardingTableBytecode } from '../artifacts.js';
import { deployContract } from './deploy_contract.js';
import type { SIPAFactories } from './deploy_sipa_factory.js';

export const DEPOSIT_SWEEP_FEE = 250_000_000_000_000_000n;
export const REGISTRATION_SWEEP_FEE = 500_000_000_000_000_000n;
export const ADD_PASSKEY_SWEEP_FEE = 350_000_000_000_000_000n;

export interface ForwardingTableFactoryFees {
  sipaFactory: Address;
  beneficiaryFee: bigint;
  sweepTip: bigint;
}

export interface ForwardingTableInitialRow {
  token: Address;
  portal: Address;
  factories: ForwardingTableFactoryFees[];
}

export function defaultForwardingTableFees(sipaFactories: Partial<SIPAFactories>): ForwardingTableFactoryFees[] {
  const tips: [Address | undefined, bigint][] = [
    [sipaFactories.depositSIPAFactory, DEPOSIT_SWEEP_FEE],
    [sipaFactories.registrationSIPAFactory, REGISTRATION_SWEEP_FEE],
    [sipaFactories.addPasskeySIPAFactory, ADD_PASSKEY_SWEEP_FEE],
  ];
  return tips.flatMap(([sipaFactory, sweepTip]) =>
    sipaFactory ? [{ sipaFactory, beneficiaryFee: 0n, sweepTip }] : [],
  );
}

export function deployForwardingTable(
  walletClient: WalletClient,
  publicClient: PublicClient,
  args: { owner: Address; rollupVersion: bigint; beneficiary: Address; rows: ForwardingTableInitialRow[] },
): Promise<Address> {
  return deployContract(walletClient, publicClient, ForwardingTableAbi, ForwardingTableBytecode, [args]);
}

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
