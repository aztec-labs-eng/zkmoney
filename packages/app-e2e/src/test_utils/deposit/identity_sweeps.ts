import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';

import { computeRecipientCommitment } from '@oxide/oxide-lib/recipient_commitment.js';

import {
  type R1PublicKeyArg,
  accountPersonalSignHash,
  deployAccount,
  predictAccountAddressLocally,
} from '@obsidion/l1-contracts/account.js';
import { type UserRecordArg } from '@obsidion/l1-contracts/account_metadata_registry.js';
import { CANONICAL_ENTRY_POINT_V08, getAccountNonce, getUserOpHash } from '@obsidion/l1-contracts/entrypoint.js';
import {
  EMPTY_SIGNED_TERMS,
  encodeRegistrationIntentData,
  encodeRegistrationProofs,
  encodeRegistrationRecord,
  registrationConsentDigest,
} from '@obsidion/l1-contracts/intent.js';
import { type BroadcastL1Operation, L1OperationCondition } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { claimName, signDomainAuth, updateRegistrationController } from '@obsidion/l1-contracts/name_registry.js';
import { buildR1InstallUserOp } from '@obsidion/l1-contracts/r1_install.js';
import { predictSIPA } from '@obsidion/l1-contracts/sipa_factory.js';
import { buildSipaDeployAndSweepOperation } from '@obsidion/l1-contracts/sipa_sweep_operation.js';
import { type Address, type Hex, type PublicClient, bytesToHex, keccak256, toBytes, zeroHash } from 'viem';
import { type PrivateKeyAccount, generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { hashToScalar, privateR1KeyToPublicKey } from '../../utils.js';
import { sealSharedSecret } from '../resolver/name_resolution.js';

const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/** Hands out the NameRegistry's domain nonces. A nonce is spent registry-wide, so every claim takes the next one. */
export class DomainNonces {
  private next = 1n;

  take(): bigint {
    return this.next++;
  }
}

/** The registry contracts that a registration settles through. */
export interface IdentityContracts {
  nameRegistry: Address;
  accountMetadataRegistry: Address;
  registrationSIPAFactory: Address;
  accountFactory: Address;
}

/** Everything a payer settles before funding a registration SIPA, and the sweep that the relayer runs. */
export interface RegistrationFixture {
  bootstrap: PrivateKeyAccount;
  /** The bootstrap key's 4337 account: the record's `owner` and the account the sweep deploys. */
  owner: Address;
  /** The P-256 key the sweep installs on that account. */
  r1Key: R1PublicKeyArg;
  nameHash: Hex;
  /** The record the sweep writes, which commits to the account's resolver shared secret. */
  record: UserRecordArg;
  /** The account's resolver shared secret sealed to the record's operator, which the sweep posts beside the record. */
  handover: Hex;
  intentData: Hex;
  intentHash: Hex;
  proofs: Hex;
  sipa: Address;
  sharedSecretSalt: Fr;
  operation: BroadcastL1Operation;
}

/**
 * Builds a registration: the identity record (owner, name, metadata record), the account's resolver shared secret sealed to the
 * record's operator, the authorizations that the sweep reveals, the SIPA address that the record commits to, and the
 * sweep through `depositSubsidy`.
 */
export async function prepareRegistrationSipa(
  publicClient: PublicClient,
  args: {
    chainId: number;
    contracts: IdentityContracts;
    domainOwner: PrivateKeyAccount;
    nonce: bigint;
    resolverOperator: Address;
    /** The public key of `resolverOperator`'s entry, which the account's resolver shared secret is sealed to. */
    operatorPublicKey: Uint8Array;
    /** The account's resolver shared secret. Defaults to a random one. */
    resolverSharedSecret?: Fr;
    /** The key the account bootstraps from. Defaults to a random one. */
    bootstrap?: PrivateKeyAccount;
    depositSubsidy: Address;
    operationExecutor: Address;
    token: Address;
    recoveryCommitment: Fr;
    rollupVersion: bigint;
    /** The L2 account that the record names and that the deposit's remainder bridges to. */
    recipient: AztecAddress;
    name: string;
    /** The whole fee the controller charges. */
    fee: bigint;
    /** The L2 recipient of the name relay, or none. */
    namePortalRecipient?: Hex;
  },
): Promise<RegistrationFixture> {
  const { contracts, rollupVersion } = args;
  const bootstrap = args.bootstrap ?? privateKeyToAccount(generatePrivateKey());
  const owner = predictAccountAddressLocally(contracts.accountFactory, bootstrap.address);
  const nameHash = keccak256(toBytes(args.name));
  const { sharedSecretCommitment, handover } = await sealSharedSecret(
    args.operatorPublicKey,
    args.resolverSharedSecret ?? Fr.random(),
    {
      chainId: BigInt(args.chainId),
      registry: contracts.accountMetadataRegistry,
      account: owner,
      operator: args.resolverOperator,
    },
  );
  const record: UserRecordArg = {
    l2Address: args.recipient.toString() as Hex,
    rollupVersion,
    sharedSecretCommitment,
    resolverOperator: args.resolverOperator,
  };

  // The remainder of the deposit bridges to this L2 recipient, exactly as a plain deposit's does.
  const sharedSecretSalt = Fr.random();
  const recipientCommitment = bytesToHex(
    (await computeRecipientCommitment(sharedSecretSalt, args.recipient)).toBuffer(),
  );
  const intentData = encodeRegistrationIntentData({
    owner,
    nameHash,
    record,
    fee: args.fee,
    recipientCommitment,
    namePortalRecipient: args.namePortalRecipient ?? zeroHash,
  });
  const intentHash = keccak256(intentData);

  // The address the payer funds, which the consent below names.
  const sipa = await predictSIPA(publicClient, contracts.registrationSIPAFactory, {
    intentHash,
    recoveryCommitment: args.recoveryCommitment.toString() as Hex,
    resweepable: false,
  });

  // Consent covers the record slice and the handover, bound to this chain, this metadata registry, and the settling
  // address. One signature authorizes one address. The owner account validates it through ERC-1271, so the bootstrap
  // key signs the account's ERC-7739 PersonalSign wrapper of the digest.
  const recordData = encodeRegistrationRecord(owner, nameHash, record);
  const consentDigest = registrationConsentDigest(
    recordData,
    handover,
    BigInt(args.chainId),
    contracts.accountMetadataRegistry,
    sipa,
  );
  const consentSig = await bootstrap.sign({ hash: accountPersonalSignHash(owner, args.chainId, consentDigest) });

  const deadline = (await publicClient.getBlock()).timestamp + 3_600n;
  const domainAuth = await signDomainAuth(args.domainOwner, {
    chainId: args.chainId,
    nameRegistry: contracts.nameRegistry,
    nameHash,
    userAddress: owner,
    nonce: args.nonce,
    deadline,
  });

  // The r1 install: the SIPA rebuilds this exact UserOp at sweep time, so the bootstrap key signs its hash.
  const r1Key = privateR1KeyToPublicKey(hashToScalar(`r1:${args.name}`, P256_N));
  const keys = [{ key: r1Key, metadata: '0x' as Hex }];
  const installOp = buildR1InstallUserOp(
    owner,
    await getAccountNonce(publicClient, CANONICAL_ENTRY_POINT_V08, owner),
    keys,
  );
  const r1Install = {
    keys,
    signature: await bootstrap.sign({
      hash: await getUserOpHash(publicClient, CANONICAL_ENTRY_POINT_V08, installOp),
    }),
  };

  const proofs = encodeRegistrationProofs({
    consentSig,
    bootstrap: bootstrap.address,
    domainAuth,
    signedTerms: EMPTY_SIGNED_TERMS,
    r1Install,
    handover,
  });

  const operation = buildSipaDeployAndSweepOperation({
    sipa,
    sipaFactory: contracts.registrationSIPAFactory,
    deployArgs: { intentHash, recoveryCommitment: args.recoveryCommitment.toString() as Hex, resweepable: false },
    sweepArgs: { token: args.token, relayer: args.operationExecutor, intentData, proofs },
    depositSubsidy: args.depositSubsidy,
    payoutToken: args.token,
    condition: L1OperationCondition.immediate(),
  });

  return {
    bootstrap,
    owner,
    r1Key,
    nameHash,
    record,
    handover,
    intentData,
    intentHash,
    proofs,
    sipa,
    sharedSecretSalt,
    operation,
  };
}

/**
 * Deploys an Oxide account for a new bootstrap key and claims `name` for it, with the domain owner acting as the
 * registration controller. The account has no auth key, so its bootstrap key signs for it. The caller sets the real
 * controller afterwards.
 */
export async function deployNamedAccount(
  l1Client: ExtendedViemWalletClient,
  publicClient: PublicClient,
  args: { contracts: IdentityContracts; domainOwner: PrivateKeyAccount; nonce: bigint; name: string },
): Promise<{ bootstrap: PrivateKeyAccount; owner: Address; nameHash: Hex }> {
  const { contracts } = args;
  const bootstrap = privateKeyToAccount(generatePrivateKey());
  const { account: owner } = await deployAccount(l1Client, publicClient, contracts.accountFactory, bootstrap.address, {
    waitForReceipt: true,
  });
  const nameHash = keccak256(toBytes(args.name));
  await updateRegistrationController(l1Client, publicClient, contracts.nameRegistry, args.domainOwner.address);
  const domainAuth = await signDomainAuth(args.domainOwner, {
    chainId: l1Client.chain.id,
    nameRegistry: contracts.nameRegistry,
    nameHash,
    userAddress: owner,
    nonce: args.nonce,
    deadline: (await publicClient.getBlock()).timestamp + 3_600n,
  });
  await claimName(l1Client, publicClient, contracts.nameRegistry, nameHash, owner, domainAuth);
  return { bootstrap, owner, nameHash };
}

/** A stand-in 20-byte passkey credential ID. */
export const CREDENTIAL_ID = bytesToHex(new Uint8Array(20).fill(0x11));
/** A stand-in encrypted wallet key of the real size: 62 bytes. */
export const ENCRYPTED_WALLET_KEY = bytesToHex(new Uint8Array(62).fill(0xee));
