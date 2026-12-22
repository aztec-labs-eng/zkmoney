import { toBufferBE } from '@aztec-labs/foundation/bigint-buffer';
import { AztecAddress } from '@aztec-labs/stdlib/aztec-address';

import {
  type UserRecordArg,
  setResolverOperator,
  setUserRecord,
} from '@obsidion/l1-contracts/account_metadata_registry.js';
import { deployForwardingTable, addForwardingTableRow, defaultForwardingTableFees } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import { deployMockPortal } from '@obsidion/l1-contracts/deploy/deploy_mock_portal.js';
import { deployNameRegistryStack } from '@obsidion/l1-contracts/deploy/deploy_name_registry_stack.js';
import { deployResolverVerifierAndZkTranscriptLib } from '@obsidion/l1-contracts/deploy/deploy_resolver_verifier.js';
import { claimName, signDomainAuth, updateRegistrationController } from '@obsidion/l1-contracts/name_registry.js';
import { secp256k1 } from '@obsidion/resolver-lib/libsecp256k1.js';
import { Secp256k1Point } from '@obsidion/resolver-lib/secp256k1_point.js';
import { deployOxideAccountFactory } from '@obsidion/l1-contracts/deploy/deploy_oxide_account_factory.js';
import { readSIPAImplementation } from '@obsidion/l1-contracts/sipa_factory.js';
import {
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
  type WalletClient,
  keccak256,
  parseAbi,
  toBytes,
} from 'viem';
import { foundry } from 'viem/chains';

export const ROLLUP_VERSION = 7n;
export const SECONDS_PER_DAY = 86_400n;

export const DEPLOYER_PRIVATE_KEY = '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6';
export const USER_PRIVATE_KEY = '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba';
export const DOMAIN_OWNER_PRIVATE_KEY = '0x5de4111a61a263f3b1036667d674c8d5fdf8bde79c046129b6f0718288d67e0d';

export const NAME = '0x05616c696365056f7869646503657468' as Hex;
export const NAME_HASH = keccak256(toBytes('namehash(alice.oxide.eth)'));
export const USER_L2_ADDRESS =
  AztecAddress.fromBigIntUnsafe(0x0ead00000000000000000000000000000000000000000000000000000000bee0n);
export const USER_PUBLIC_KEY = new Secp256k1Point(
  0x88e2ddeb04657dbd0edadf9c1f98da3b3895faa1f00527934dd35d17542ffe9bn,
  0x1e7640d7737e24e36d208effb77e86affe670a9a497aa7fb52bf4e687a17fff4n,
);
export const CIRCUIT_RESOLVER_PRIVATE_KEY = toBufferBE(
  0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdefn,
  32,
);
export const RESOLVER_OPERATOR_PUBLIC_KEY = Secp256k1Point.fromSec1(
  secp256k1.publicKeyCreate(CIRCUIT_RESOLVER_PRIVATE_KEY, false),
);
export const RESOLVER_OPERATOR_L2_ADDRESS = AztecAddress.fromBigIntUnsafe(0xc0ffeen);

export const ADDR_RESOLVER_ABI = parseAbi(['function addr(bytes32 node) view returns (address)']);

export type ResolverStack = {
  verifierAddress: Address;
  portalAddress: Address;
  forwardingTableAddress: Address;
  nameRegistryAddress: Address;
  accountMetadataRegistryAddress: Address;
  depositSIPAFactoryAddress: Address;
  sipaResolverAddress: Address;
  depositSIPAImplementation: Address;
};

export const MOCK_PORTAL_UNDERLYING = `0x${'ee'.repeat(20)}` as Address;

export async function deployResolverStack(params: {
  deployerWallet: WalletClient;
  publicClient: PublicClient;
  deployer: PrivateKeyAccount;
  domainOwner: PrivateKeyAccount;
  underlying?: Address;
}): Promise<ResolverStack> {
  const { deployerWallet, publicClient, deployer, domainOwner } = params;
  const underlying = params.underlying ?? MOCK_PORTAL_UNDERLYING;
  const { verifier: verifierAddress } = await deployResolverVerifierAndZkTranscriptLib(deployerWallet, publicClient);
  const portalAddress = await deployMockPortal(deployerWallet, publicClient, underlying, ROLLUP_VERSION);
  const forwardingTableAddress = await deployForwardingTable(deployerWallet, publicClient, {
    owner: deployer.address,
    rollupVersion: ROLLUP_VERSION,
    beneficiary: deployer.address,
    rows: [],
  });
  const accountFactory = await deployOxideAccountFactory(deployerWallet, publicClient);
  const { nameRegistry, accountMetadataRegistry, depositSIPAFactory, registrationSIPAFactory, sipaResolver } =
    await deployNameRegistryStack(deployerWallet, publicClient, {
      verifier: verifierAddress,
      domainOwner: domainOwner.address,
      forwardingTable: forwardingTableAddress,
      accountFactory,
      aztecRegistry: deployer.address,
    });
  await addForwardingTableRow(deployerWallet, publicClient, forwardingTableAddress, {
    token: underlying,
    portal: portalAddress,
    factories: defaultForwardingTableFees({ depositSIPAFactory, registrationSIPAFactory }),
  });
  const depositSIPAImplementation = await readSIPAImplementation(publicClient, depositSIPAFactory);
  return {
    verifierAddress,
    portalAddress,
    forwardingTableAddress,
    nameRegistryAddress: nameRegistry,
    accountMetadataRegistryAddress: accountMetadataRegistry,
    depositSIPAFactoryAddress: depositSIPAFactory,
    sipaResolverAddress: sipaResolver,
    depositSIPAImplementation,
  };
}

export async function registerResolverOperatorAndUser(params: {
  deployerWallet: WalletClient;
  publicClient: PublicClient;
  deployer: PrivateKeyAccount;
  domainOwner: PrivateKeyAccount;
  user: PrivateKeyAccount;
  nameRegistryAddress: Address;
  accountMetadataRegistryAddress: Address;
  forwardingTableAddress: Address;
  resolverUrl: string;
  resolverL2Address?: AztecAddress;
  userL2Address?: AztecAddress;
  userPublicKey?: Secp256k1Point;
}): Promise<void> {
  const { deployerWallet, publicClient, deployer, domainOwner, user, nameRegistryAddress } = params;
  const { accountMetadataRegistryAddress } = params;

  await setResolverOperator(deployerWallet, publicClient, accountMetadataRegistryAddress, {
    publicKey: RESOLVER_OPERATOR_PUBLIC_KEY.toCoordinates(),
    l2Address: (params.resolverL2Address ?? RESOLVER_OPERATOR_L2_ADDRESS).toString() as Hex,
    url: params.resolverUrl,
    oxidePortal: params.forwardingTableAddress,
  });

  const record: UserRecordArg = {
    l2Address: (params.userL2Address ?? USER_L2_ADDRESS).toString() as Hex,
    rollupVersion: ROLLUP_VERSION,
    publicKey: (params.userPublicKey ?? USER_PUBLIC_KEY).toCoordinates(),
    resolverOperator: deployer.address,
  };
  const deadline = (await publicClient.getBlock()).timestamp + 1_000n;
  const domainNonce = 1n;
  const domainAuth = await signDomainAuth(domainOwner, {
    chainId: foundry.id,
    nameRegistry: nameRegistryAddress,
    nameHash: NAME_HASH,
    userAddress: user.address,
    nonce: domainNonce,
    deadline,
  });
  await updateRegistrationController(deployerWallet, publicClient, nameRegistryAddress, deployer.address);
  await claimName(deployerWallet, publicClient, nameRegistryAddress, NAME_HASH, user.address, domainAuth);
  await setUserRecord(deployerWallet, publicClient, accountMetadataRegistryAddress, user.address, record);
}
