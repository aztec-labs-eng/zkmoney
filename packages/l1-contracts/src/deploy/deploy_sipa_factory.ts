import type { Address, PublicClient, WalletClient } from 'viem';

import {
  AddPasskeySIPAFactoryAbi,
  AddPasskeySIPAFactoryBytecode,
  DepositSIPAFactoryAbi,
  DepositSIPAFactoryBytecode,
  RegistrationSIPAFactoryAbi,
  RegistrationSIPAFactoryBytecode,
} from '../artifacts.js';
import { readSIPAImplementation } from '../sipa_factory.js';
import { deployContract } from './deploy_contract.js';

export interface SIPAFactories {
  depositSIPAFactory: Address;
  registrationSIPAFactory: Address;
  addPasskeySIPAFactory: Address;
}

export function sipaFactoryList(sipaFactories: SIPAFactories): Address[] {
  return [sipaFactories.depositSIPAFactory, sipaFactories.registrationSIPAFactory, sipaFactories.addPasskeySIPAFactory];
}

export function deployDepositSIPAFactory(
  walletClient: WalletClient,
  publicClient: PublicClient,
  forwardingTable: Address,
): Promise<Address> {
  return deployContract(walletClient, publicClient, DepositSIPAFactoryAbi, DepositSIPAFactoryBytecode, [
    forwardingTable,
  ]);
}

export function deployRegistrationSIPAFactory(
  walletClient: WalletClient,
  publicClient: PublicClient,
  args: { accountFactory: Address; nameRegistry: Address; namePortal: Address; forwardingTable: Address },
): Promise<Address> {
  return deployContract(walletClient, publicClient, RegistrationSIPAFactoryAbi, RegistrationSIPAFactoryBytecode, [
    args.accountFactory,
    args.nameRegistry,
    args.namePortal,
    args.forwardingTable,
  ]);
}

export function deployAddPasskeySIPAFactory(
  walletClient: WalletClient,
  publicClient: PublicClient,
  args: { accountFactory: Address; nameRegistry: Address; namePortal: Address; forwardingTable: Address },
): Promise<Address> {
  return deployContract(walletClient, publicClient, AddPasskeySIPAFactoryAbi, AddPasskeySIPAFactoryBytecode, [
    args.accountFactory,
    args.nameRegistry,
    args.namePortal,
    args.forwardingTable,
  ]);
}

export interface SIPAImplementations {
  depositSIPAImplementation: Address;
  registrationSIPAImplementation: Address;
}

export async function readSIPAImplementations(
  publicClient: PublicClient,
  sipaFactories: Pick<SIPAFactories, 'depositSIPAFactory' | 'registrationSIPAFactory'>,
): Promise<SIPAImplementations> {
  const [depositSIPAImplementation, registrationSIPAImplementation] = await Promise.all([
    readSIPAImplementation(publicClient, sipaFactories.depositSIPAFactory),
    readSIPAImplementation(publicClient, sipaFactories.registrationSIPAFactory),
  ]);
  return { depositSIPAImplementation, registrationSIPAImplementation };
}
