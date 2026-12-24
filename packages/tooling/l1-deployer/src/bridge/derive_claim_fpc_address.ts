import { type NoirCompiledContract, loadContractArtifact } from '@aztec-labs/aztec.js/abi';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { planClaimFpc } from '@obsidion/sdk/claim-fpc';

import { readFileSync } from 'node:fs';
import type { Address, Hex } from 'viem';
import { publicKeyToAddress } from 'viem/accounts';

import { address, bytes32, claimFpcArtifact, parseJson, record, requireValue, stringField } from '../lib/commands.js';
import { unitSalt } from '../lib/unit_salt.js';
import type { ClaimFpcSeed } from './claim_fpc_seed.js';

export function claimFpcSalt(environment: string, bridgeId: string): string {
  return unitSalt('claim-fpc', environment, 'bridge', bridgeId);
}

const contractFields = [
  'nameRegistry',
  'accountFactory',
  'accountImplementation',
  'namePortal',
  'registrationSIPAFactory',
] as const;

// The contracts that the config of a ClaimFPC names: five that a root deploys, and the L2 address of the RelayLedger.
export type ClaimFpcContracts = Record<(typeof contractFields)[number], string> & { relayLedger: string };

export function parseClaimFpcContracts(value: unknown): ClaimFpcContracts {
  const contracts = record(value, 'ClaimFPC contracts');
  return {
    ...(Object.fromEntries(
      contractFields.map(name => [name, stringField(contracts[name], `ClaimFPC ${name}`, address).toLowerCase()]),
    ) as Record<(typeof contractFields)[number], string>),
    relayLedger: stringField(contracts.relayLedger, 'ClaimFPC relayLedger', bytes32).toLowerCase(),
  };
}

// The ClaimFPC of a seed: its L2 address, and the hash of its config, which the address commits to.
export type DerivedClaimFpc = { address: string; configHash: string | null };
export type DeriveClaimFpc = (seed: ClaimFpcSeed) => Promise<DerivedClaimFpc>;

// The address that funders get while the addresses of the contracts that a config names are unknown.
const unknownClaimFpc: DerivedClaimFpc = { address: `0x${'0'.repeat(63)}1`, configHash: null };

// Derives the ClaimFPCs of a root's seeds. Only the FPC funders depend on a ClaimFPC's address, and no config names a
// funder. So a root is resolved once without `contracts`, which gives their addresses, and then with them.
export function claimFpcDeriver(root: {
  chainId: number;
  domainOwner: string;
  contracts: ClaimFpcContracts | undefined;
}): DeriveClaimFpc {
  const { chainId, domainOwner, contracts } = root;
  const compiled = parseJson(readFileSync(claimFpcArtifact), 'ClaimFPC artifact');
  const artifact = loadContractArtifact(compiled as NoirCompiledContract);
  return async seed => {
    requireValue(
      publicKeyToAddress(seed.domainOwnerPubKey as Hex).toLowerCase() === domainOwner.toLowerCase(),
      `claimFpc.domainOwnerPubKey is not the public key of the domain owner ${domainOwner}`,
    );
    if (!contracts) return unknownClaimFpc;
    const { configHash, instance } = await planClaimFpc(
      artifact,
      {
        chainId,
        nameRegistry: contracts.nameRegistry as Address,
        accountFactory: contracts.accountFactory as Address,
        accountImplementation: contracts.accountImplementation as Address,
        namePortal: contracts.namePortal as Address,
        registrationSIPAFactory: contracts.registrationSIPAFactory as Address,
        relayLedger: contracts.relayLedger as Hex,
        domainOwnerPubKey: seed.domainOwnerPubKey as Hex,
        namePortalRecipient: seed.namePortalRecipient as Hex,
        migrationClaimDeadline: BigInt(seed.migrationClaimDeadline),
      },
      Fr.fromHexString(seed.salt),
    );
    const classId = instance.currentContractClassId.toString();
    requireValue(
      classId === seed.classId,
      `claimFpc.classId ${seed.classId} is not the class ${classId} of the ClaimFPC that this checkout pins`,
    );
    return { address: instance.address.toString(), configHash: configHash.toString() };
  };
}
