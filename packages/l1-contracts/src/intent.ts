import { type Address, type Hex, decodeAbiParameters, encodeAbiParameters } from 'viem';

import type { AuthKeyEntry } from './account.js';
import type { UserRecordArg } from './account_metadata_registry.js';
import type { DomainAuthArg } from './name_registry.js';


export function encodeDepositIntentData(recipientCommitment: Hex): Hex {
  return encodeAbiParameters([{ type: 'bytes32' }], [recipientCommitment]);
}

const REGISTRATION_RECORD_ABI = [
  { name: 'owner', type: 'address' },
  { name: 'nameHash', type: 'bytes32' },
  {
    name: 'record',
    type: 'tuple',
    components: [
      { name: 'l2Address', type: 'bytes32' },
      { name: 'rollupVersion', type: 'uint256' },
      {
        name: 'publicKey',
        type: 'tuple',
        components: [
          { name: 'x', type: 'uint256' },
          { name: 'y', type: 'uint256' },
        ],
      },
      { name: 'resolverOperator', type: 'address' },
    ],
  },
] as const;

export function encodeRegistrationRecord(owner: Address, nameHash: Hex, record: UserRecordArg): Hex {
  return encodeAbiParameters(REGISTRATION_RECORD_ABI, [owner, nameHash, record]);
}

export function decodeRegistrationRecord(recordData: Hex): { owner: Address; nameHash: Hex; record: UserRecordArg } {
  const [owner, nameHash, record] = decodeAbiParameters(REGISTRATION_RECORD_ABI, recordData);
  return { owner, nameHash, record: record as UserRecordArg };
}

export interface RegistrationIntent {
  owner: Address;
  nameHash: Hex;
  record: UserRecordArg;
  fee: bigint;
  recipientCommitment: Hex;
  namePortalRecipient: Hex;
}

const REGISTRATION_INTENT_ABI = [
  { type: 'bytes' },
  { type: 'uint256' },
  { type: 'bytes32' },
  { type: 'bytes32' },
] as const;

export function encodeRegistrationIntentData(intent: RegistrationIntent): Hex {
  return encodeAbiParameters(REGISTRATION_INTENT_ABI, [
    encodeRegistrationRecord(intent.owner, intent.nameHash, intent.record),
    intent.fee,
    intent.recipientCommitment,
    intent.namePortalRecipient,
  ]);
}

export function decodeRegistrationIntentData(intentData: Hex): RegistrationIntent {
  const [recordData, fee, recipientCommitment, namePortalRecipient] = decodeAbiParameters(
    REGISTRATION_INTENT_ABI,
    intentData,
  );
  return { ...decodeRegistrationRecord(recordData), fee, recipientCommitment, namePortalRecipient };
}

export interface SignedTermsArg {
  fee: bigint;
  minDeposit: bigint;
  nonce: bigint;
  deadline: bigint;
  signature: Hex;
}

export interface R1InstallArg {
  keys: readonly AuthKeyEntry[];
  signature: Hex;
}

export interface LegacyR1InstallArg {
  qx: Hex;
  qy: Hex;
  metadata: Hex;
  signature: Hex;
}

export interface RegistrationProofs {
  consentSig: Hex;
  bootstrap: Address;
  domainAuth: DomainAuthArg;
  signedTerms: SignedTermsArg;
  r1Install: R1InstallArg;
}

export const EMPTY_SIGNED_TERMS: SignedTermsArg = {
  fee: 0n,
  minDeposit: 0n,
  nonce: 0n,
  deadline: 0n,
  signature: '0x',
};

const SWEEP_SIG_TUPLE = {
  type: 'tuple',
  components: [
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
    { name: 'signature', type: 'bytes' },
  ],
} as const;

const SIGNED_TERMS_TUPLE = {
  type: 'tuple',
  components: [
    { name: 'fee', type: 'uint256' },
    { name: 'minDeposit', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
    { name: 'signature', type: 'bytes' },
  ],
} as const;

const R1_INSTALL_TUPLE = {
  type: 'tuple',
  components: [
    {
      name: 'keys',
      type: 'tuple[]',
      components: [
        {
          name: 'key',
          type: 'tuple',
          components: [
            { name: 'qx', type: 'bytes32' },
            { name: 'qy', type: 'bytes32' },
          ],
        },
        { name: 'metadata', type: 'bytes' },
      ],
    },
    { name: 'signature', type: 'bytes' },
  ],
} as const;

const LEGACY_R1_INSTALL_TUPLE = {
  type: 'tuple',
  components: [
    { name: 'qx', type: 'bytes32' },
    { name: 'qy', type: 'bytes32' },
    { name: 'metadata', type: 'bytes' },
    { name: 'signature', type: 'bytes' },
  ],
} as const;

const REGISTRATION_PROOFS_ABI = [
  { type: 'bytes' },
  { type: 'address' },
  SWEEP_SIG_TUPLE,
  SIGNED_TERMS_TUPLE,
  R1_INSTALL_TUPLE,
] as const;

export function encodeRegistrationProofs(proofs: RegistrationProofs): Hex {
  return encodeAbiParameters(REGISTRATION_PROOFS_ABI, [
    proofs.consentSig,
    proofs.bootstrap,
    proofs.domainAuth,
    proofs.signedTerms ?? EMPTY_SIGNED_TERMS,
    proofs.r1Install,
  ]);
}

export function encodeLegacyRegistrationProofs(
  proofs: Omit<RegistrationProofs, 'bootstrap' | 'r1Install'> & { r1Install: LegacyR1InstallArg },
): Hex {
  return encodeAbiParameters(
    [{ type: 'bytes' }, SWEEP_SIG_TUPLE, SIGNED_TERMS_TUPLE, LEGACY_R1_INSTALL_TUPLE],
    [proofs.consentSig, proofs.domainAuth, proofs.signedTerms ?? EMPTY_SIGNED_TERMS, proofs.r1Install],
  );
}

export function decodeRegistrationProofs(proofs: Hex): RegistrationProofs {
  const [consentSig, bootstrap, domainAuth, signedTerms, r1Install] = decodeAbiParameters(
    REGISTRATION_PROOFS_ABI,
    proofs,
  );
  return { consentSig, bootstrap, domainAuth, signedTerms, r1Install } as RegistrationProofs;
}
