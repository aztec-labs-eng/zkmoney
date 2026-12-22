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
} from '@obsidion/l1-contracts/intent.js';
import { type BroadcastL1Operation, L1OperationCondition } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { claimName, signDomainAuth, updateRegistrationController } from '@obsidion/l1-contracts/name_registry.js';
import { buildR1InstallUserOp } from '@obsidion/l1-contracts/r1_install.js';
import { predictSIPA } from '@obsidion/l1-contracts/sipa_factory.js';
import { buildSipaDeployAndSweepOperation } from '@obsidion/l1-contracts/sipa_sweep_operation.js';
import {
  type Address,
  type Hex,
  type PublicClient,
  bytesToHex,
  encodeAbiParameters,
  keccak256,
  toBytes,
  zeroHash,
} from 'viem';
import { type PrivateKeyAccount, generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { hashToScalar, privateR1KeyToPublicKey } from '../../utils.js';

export const SECP256K1_G = {
  x: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  y: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
};
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

export class DomainNonces {
  private next = 1n;

  take(): bigint {
    return this.next++;
  }
}

export interface IdentityContracts {
  nameRegistry: Address;
  accountMetadataRegistry: Address;
  registrationSIPAFactory: Address;
  accountFactory: Address;
}

export interface RegistrationFixture {
  bootstrap: PrivateKeyAccount;
  owner: Address;
  r1Key: R1PublicKeyArg;
  nameHash: Hex;
  intentData: Hex;
  intentHash: Hex;
  proofs: Hex;
  sipa: Address;
  sharedSecretSalt: Fr;
  operation: BroadcastL1Operation;
}

export async function prepareRegistrationSipa(
  publicClient: PublicClient,
  args: {
    chainId: number;
    contracts: IdentityContracts;
    domainOwner: PrivateKeyAccount;
    nonce: bigint;
    resolverOperator: Address;
    depositSubsidy: Address;
    operationExecutor: Address;
    token: Address;
    recoveryCommitment: Fr;
    rollupVersion: bigint;
    recipient: AztecAddress;
    name: string;
    fee: bigint;
    namePortalRecipient?: Hex;
  },
): Promise<RegistrationFixture> {
  const { contracts, rollupVersion } = args;
  const bootstrap = privateKeyToAccount(generatePrivateKey());
  const owner = predictAccountAddressLocally(contracts.accountFactory, bootstrap.address);
  const nameHash = keccak256(toBytes(args.name));
  const record: UserRecordArg = {
    l2Address: args.recipient.toString() as Hex,
    rollupVersion,
    publicKey: SECP256K1_G,
    resolverOperator: args.resolverOperator,
  };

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

  const sipa = await predictSIPA(publicClient, contracts.registrationSIPAFactory, {
    intentHash,
    recoveryCommitment: args.recoveryCommitment.toString() as Hex,
    resweepable: false,
  });

  const recordData = encodeRegistrationRecord(owner, nameHash, record);
  const consentDigest = keccak256(
    encodeAbiParameters(
      [{ type: 'bytes' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }],
      [recordData, BigInt(args.chainId), contracts.accountMetadataRegistry, sipa],
    ),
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

  return { bootstrap, owner, r1Key, nameHash, intentData, intentHash, proofs, sipa, sharedSecretSalt, operation };
}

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

export const CREDENTIAL_ID = bytesToHex(new Uint8Array(20).fill(0x11));
export const ENCRYPTED_WALLET_KEY = bytesToHex(new Uint8Array(62).fill(0xee));
