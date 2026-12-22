// Shared on-chain setup for the name-resolution e2e tests
import { Fr } from '@aztec-labs/foundation/curves/bn254';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { AztecAddress } from '@aztec-labs/stdlib/aztec-address';

import { computeRecipientCommitment } from '@oxide/oxide-lib/recipient_commitment.js';

import {
  type UserRecordArg,
  setResolverOperator,
  setUserRecord,
} from '@obsidion/l1-contracts/account_metadata_registry.js';
import { deployForwardingTable, addForwardingTableRow, defaultForwardingTableFees } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import { deployMockPortal } from '@obsidion/l1-contracts/deploy/deploy_mock_portal.js';
import { deployNameRegistryStack } from '@obsidion/l1-contracts/deploy/deploy_name_registry_stack.js';
import { deployResolverVerifierAndZkTranscriptLib } from '@obsidion/l1-contracts/deploy/deploy_resolver_verifier.js';
import { encodeDepositIntentData } from '@obsidion/l1-contracts/intent.js';
import { claimName, signDomainAuth, updateRegistrationController } from '@obsidion/l1-contracts/name_registry.js';
import {
  type ResolverSharedSecretContext,
  deriveSharedSecretCommitment,
  generateOperatorKeyPair,
  sealResolverSharedSecret,
} from '@obsidion/l1-contracts/resolver_shared_secret.js';
import { deployOxideAccountFactory } from '@obsidion/l1-contracts/deploy/deploy_oxide_account_factory.js';
import { predictSIPA, readSIPAImplementation } from '@obsidion/l1-contracts/sipa_factory.js';
import { deriveRecoveryCommitment } from '@obsidion/l1-contracts/sipa_recovery_commitment.js';
import {
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
  type WalletClient,
  bytesToHex,
  keccak256,
  parseAbi,
  toBytes,
} from 'viem';
import { foundry } from 'viem/chains';

export const ROLLUP_VERSION = 7n;
export const SECONDS_PER_DAY = 86_400n;

// Anvil account [3]. Accounts [0]-[2] are taken by the sandbox (sequencer publisher, the
// RollupSetup test-side L1 client, prover publisher) — sharing them races their nonces under
// interval mining.
export const DEPLOYER_PRIVATE_KEY = '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6';
// Anvil account [5] — a funded EOA that acts as the user's identity in the registries.
export const USER_PRIVATE_KEY = '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba';
export const DOMAIN_OWNER_PRIVATE_KEY = '0x5de4111a61a263f3b1036667d674c8d5fdf8bde79c046129b6f0718288d67e0d';

export const NAME = '0x05616c696365056f7869646503657468' as Hex;
export const NAME_HASH = keccak256(toBytes('namehash(alice.oxide.eth)'));
export const USER_L2_ADDRESS =
  AztecAddress.fromBigIntUnsafe(0x0ead00000000000000000000000000000000000000000000000000000000bee0n);
/** The test user's resolver shared secret: every salt its operator's resolver issues for it hashes from this shared secret. */
export const USER_RESOLVER_SHARED_SECRET = new Fr(0x5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eedn);
export const RESOLVER_OPERATOR_L2_ADDRESS = AztecAddress.fromBigIntUnsafe(0xc0ffeen);

export const ADDR_RESOLVER_ABI = parseAbi(['function addr(bytes32 node) view returns (address)']);

export type ResolverStack = {
  verifierAddress: Address;
  portalAddress: Address;
  /** The table that the SIPA factories pin. It lists the portal's underlying at the portal. */
  forwardingTableAddress: Address;
  nameRegistryAddress: Address;
  accountMetadataRegistryAddress: Address;
  /** The deposit SIPA factory that the resolver predicts SIPAs on. */
  depositSIPAFactoryAddress: Address;
  sipaResolverAddress: Address;
  /** The implementation of the deposit factory. Resolutions are predicted against it. */
  depositSIPAImplementation: Address;
};

/** The underlying a {@link deployMockPortal} portal reports. Resolution-only e2e never sweeps, so no token is
 *  deployed for it; the forwarding table only compares the address with the portal's underlying. */
export const MOCK_PORTAL_UNDERLYING = `0x${'ee'.repeat(20)}` as Address;

/** Deploys the resolver verifier, a mock portal of `underlying`, a forwarding table, the name-resolution stack (the
 * SIPA factories on that table, NameRegistry, AccountMetadataRegistry and the wired SIPAResolver), and the table row
 * that lists the portal. */
export async function deployResolverStack(params: {
  deployerWallet: WalletClient;
  publicClient: PublicClient;
  deployer: PrivateKeyAccount;
  domainOwner: PrivateKeyAccount;
  /** The token the portal holds. Defaults to {@link MOCK_PORTAL_UNDERLYING}. */
  underlying?: Address;
}): Promise<ResolverStack> {
  const { deployerWallet, publicClient, deployer, domainOwner } = params;
  const underlying = params.underlying ?? MOCK_PORTAL_UNDERLYING;
  const { verifier: verifierAddress } = await deployResolverVerifierAndZkTranscriptLib(deployerWallet, publicClient);
  const portalAddress = await deployMockPortal(deployerWallet, publicClient, underlying, ROLLUP_VERSION);
  // Resolution-only e2e: registration-by-deposit is not exercised, so no real RegistrationController is deployed —
  // `registerResolverOperatorAndUser` blesses the deployer EOA as a stand-in controller instead.
  const forwardingTableAddress = await deployForwardingTable(deployerWallet, publicClient, {
    owner: deployer.address,
    rollupVersion: ROLLUP_VERSION,
    beneficiary: deployer.address,
    rows: [],
  });
  const accountFactory = await deployOxideAccountFactory(deployerWallet, publicClient);
  // No name notification runs here, so the deployer stands in for the Aztec registry of the NamePortal.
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

/**
 * Registers the resolver operator (pointing at `resolverUrl`, with `operatorPublicKey`) and signs up the test
 * user `alice.oxide.eth`: the domain owner authorizes the user's address to claim the name, then the record is written
 * for that address with the commitment to the user's resolver shared secret, and the shared secret sealed to the operator's key.
 */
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
  /** The operator's MLKEM1024-P384 public key, which its entry publishes and the user's shared secret is sealed to. */
  operatorPublicKey: Uint8Array;
  /** The L2 account the resolver sends notifications from. Recipients register it as a sender. */
  resolverL2Address?: AztecAddress;
  userL2Address?: AztecAddress;
  /** The shared secret the user's SIPAs are salted with. Defaults to {@link USER_RESOLVER_SHARED_SECRET}. */
  resolverSharedSecret?: Fr;
}): Promise<void> {
  const { deployerWallet, publicClient, deployer, domainOwner, user, nameRegistryAddress } = params;
  const { accountMetadataRegistryAddress } = params;

  await setResolverOperator(
    deployerWallet,
    publicClient,
    accountMetadataRegistryAddress,
    {
      l2Address: (params.resolverL2Address ?? RESOLVER_OPERATOR_L2_ADDRESS).toString() as Hex,
      url: params.resolverUrl,
      oxidePortal: params.forwardingTableAddress,
    },
    bytesToHex(params.operatorPublicKey),
  );

  const { sharedSecretCommitment, handover } = await sealSharedSecret(
    params.operatorPublicKey,
    params.resolverSharedSecret ?? USER_RESOLVER_SHARED_SECRET,
    {
      chainId: BigInt(foundry.id),
      registry: accountMetadataRegistryAddress,
      account: user.address,
      operator: deployer.address,
    },
  );
  const record: UserRecordArg = {
    l2Address: (params.userL2Address ?? USER_L2_ADDRESS).toString() as Hex,
    rollupVersion: ROLLUP_VERSION,
    sharedSecretCommitment,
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
  // Name claims and controller-driven record writes are gated on the blessed registration controller. This
  // resolution e2e never exercises registration-by-deposit, so the deployer EOA is blessed as a stand-in controller.
  await updateRegistrationController(deployerWallet, publicClient, nameRegistryAddress, deployer.address);
  await claimName(deployerWallet, publicClient, nameRegistryAddress, NAME_HASH, user.address, domainAuth);
  await setUserRecord(deployerWallet, publicClient, accountMetadataRegistryAddress, user.address, record, handover);
}

/**
 * The commitment to `sharedSecret` that the account's record holds, and the handover that the record write setting it posts:
 * the shared secret sealed to the operator's public key under `context`.
 */
export async function sealSharedSecret(
  operatorPublicKey: Uint8Array,
  sharedSecret: Fr,
  context: ResolverSharedSecretContext,
): Promise<{ sharedSecretCommitment: Hex; handover: Hex }> {
  return {
    sharedSecretCommitment: (await deriveSharedSecretCommitment(sharedSecret, context.account)).toString() as Hex,
    handover: await sealResolverSharedSecret(operatorPublicKey, sharedSecret, context),
  };
}

/**
 * A random resolver shared secret sealed under `context` to a new operator key, for the record of an account that no suite
 * resolves.
 */
export async function standInSharedSecret(context: ResolverSharedSecretContext): Promise<{ sharedSecretCommitment: Hex; handover: Hex }> {
  return sealSharedSecret((await generateOperatorKeyPair()).publicKey, Fr.random(), context);
}

/**
 * The deposit SIPA that a resolution with `salt` predicts for `account` and its L2 address, with the two commitments
 * the address commits to.
 */
export async function predictResolvedSipa(
  publicClient: PublicClient,
  depositSIPAFactory: Address,
  { salt, account, l2Address }: { salt: Fr; account: Address; l2Address: AztecAddress },
): Promise<{ recipientCommitment: Hex; recoveryCommitment: Hex; sipa: Address }> {
  const recipientCommitment = bytesToHex((await computeRecipientCommitment(salt, l2Address)).toBuffer());
  const recoveryCommitment = deriveRecoveryCommitment(salt, EthAddress.fromString(account)).toString() as Hex;
  const sipa = await predictSIPA(publicClient, depositSIPAFactory, {
    intentHash: keccak256(encodeDepositIntentData(recipientCommitment)),
    recoveryCommitment,
    resweepable: true,
  });
  return { recipientCommitment, recoveryCommitment, sipa };
}
