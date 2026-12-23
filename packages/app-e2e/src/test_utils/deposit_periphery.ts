import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { NameRegistryAbi } from '@obsidion/l1-contracts/abis/NameRegistry.js';
import { setResolverOperator } from '@obsidion/l1-contracts/account_metadata_registry.js';
import { defaultForwardingTableFees } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import { readSIPAImplementations } from '@obsidion/l1-contracts/deploy/deploy_sipa_factory.js';
import { type Address, type PublicClient, bytesToHex } from 'viem';

import { addTestForwardingTableRows } from './deposit/forwarding_table.js';

export interface DepositPeriphery {
  resolverOperator: EthAddress;
  accountMetadataRegistry: EthAddress;
  /** The table that both factories pin. It lists `token` at `portal` for the deposit and the registration factory. */
  forwardingTable: EthAddress;
  depositSIPAImplementation: EthAddress;
  registrationSIPAImplementation: EthAddress;
}

export async function deployDepositPeriphery(
  l1Client: ExtendedViemWalletClient,
  args: {
    nameRegistry: EthAddress;
    depositSIPAFactory: EthAddress;
    registrationSIPAFactory: EthAddress;
    /** The table that both factories pin. The deployer must own it. */
    forwardingTable: EthAddress;
    portal: EthAddress;
    token: Address;
    resolverUrl: string;
    /** The MLKEM1024-P384 public key of the operator, which accounts seal their resolver shared secrets to. */
    operatorPublicKey: Uint8Array;
  },
): Promise<DepositPeriphery> {
  // A SIPA reaches the portal through its factory's forwarding table, so the table lists the token for each factory.
  const publicClient = l1Client as unknown as PublicClient;
  const factories = {
    depositSIPAFactory: args.depositSIPAFactory.toString() as Address,
    registrationSIPAFactory: args.registrationSIPAFactory.toString() as Address,
  };
  const forwardingTable = args.forwardingTable.toString() as Address;
  await addTestForwardingTableRows(l1Client, publicClient, forwardingTable, {
    rows: [{ token: args.token, portal: args.portal.toString() as Address }],
    fees: defaultForwardingTableFees(factories),
  });
  const { depositSIPAImplementation, registrationSIPAImplementation } = await readSIPAImplementations(
    publicClient,
    factories,
  );
  const resolverOperator = EthAddress.fromString(l1Client.account.address);

  const accountMetadataRegistry = await l1Client.readContract({
    address: args.nameRegistry.toString() as Address,
    abi: NameRegistryAbi,
    functionName: 'accountMetadataRegistry',
  });
  await setResolverOperator(
    l1Client,
    publicClient,
    accountMetadataRegistry,
    { l2Address: `0x${'11'.repeat(32)}`, url: args.resolverUrl, oxidePortal: forwardingTable },
    bytesToHex(args.operatorPublicKey),
  );

  return {
    resolverOperator,
    accountMetadataRegistry: EthAddress.fromString(accountMetadataRegistry),
    forwardingTable: EthAddress.fromString(forwardingTable),
    depositSIPAImplementation: EthAddress.fromString(depositSIPAImplementation),
    registrationSIPAImplementation: EthAddress.fromString(registrationSIPAImplementation),
  };
}
