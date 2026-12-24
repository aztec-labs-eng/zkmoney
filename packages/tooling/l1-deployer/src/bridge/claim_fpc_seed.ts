import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { bytes32, environmentsDirectory, parseJson, record, requireValue, stringField } from '../lib/commands.js';
import { environmentName } from '../lib/environment.js';
import { seedName } from '../lib/seed_name.js';
import { parseUnitId } from '../lib/unit_id.js';

// The ClaimFPC that FPC funders pay: its class, its salt, and the parts of its config that no contract of the root
// gives. zk.money's L2 deploy builds the same config from the deploy target and the domain owner's key, and places the
// ClaimFPC at the address that both derive.
export type ClaimFpcSeed = {
  classId: string;
  salt: string;
  // The uncompressed key (0x04 || x || y) of the NameRegistry's domain owner, which signs NameClaims.
  domainOwnerPubKey: string;
  // The L2 address that the NamePortal's messages name.
  namePortalRecipient: string;
  // The latest NameClaim deadline that the migration rail accepts, as an L1 timestamp in seconds.
  migrationClaimDeadline: string;
};

const fields = ['classId', 'salt', 'domainOwnerPubKey', 'namePortalRecipient', 'migrationClaimDeadline'];

export function parseClaimFpcSeed(value: unknown): ClaimFpcSeed {
  const seed = record(value, 'claimFpc');
  requireValue(
    Object.keys(seed).sort().join() === [...fields].sort().join(),
    `claimFpc must contain exactly ${fields.join(', ')}`,
  );
  const hex32 = (name: 'classId' | 'salt' | 'namePortalRecipient') =>
    stringField(seed[name], `claimFpc.${name}`, bytes32).toLowerCase();
  const parsed = {
    classId: hex32('classId'),
    salt: hex32('salt'),
    domainOwnerPubKey: stringField(
      seed.domainOwnerPubKey,
      'claimFpc.domainOwnerPubKey',
      /^0x04[a-fA-F0-9]{128}$/,
    ).toLowerCase(),
    namePortalRecipient: hex32('namePortalRecipient'),
    // A uint32, as the L1 deadline of a NameClaim is, so a value in milliseconds does not pass.
    migrationClaimDeadline: stringField(
      seed.migrationClaimDeadline,
      'claimFpc.migrationClaimDeadline',
      /^[1-9][0-9]{0,9}$/,
    ),
  };
  requireValue(BigInt(parsed.classId) !== 0n, 'claimFpc.classId must be nonzero');
  requireValue(BigInt(parsed.namePortalRecipient) !== 0n, 'claimFpc.namePortalRecipient must be nonzero');
  requireValue(
    BigInt(parsed.migrationClaimDeadline) < 2n ** 32n,
    'claimFpc.migrationClaimDeadline must be an L1 timestamp in seconds',
  );
  return parsed;
}

// zk.money's ClaimFPC seed of one bridge. Another value moves the ClaimFPC, and with it the bridge's FPC funder.
function claimFpcSeedFile(environment: string, bridgeId: string): string {
  stringField(environment, 'environment', environmentName);
  return path.join(
    environmentsDirectory(),
    'deployments/seeds',
    environment,
    'claim-fpcs',
    `${seedName(environment, parseUnitId('bridge', bridgeId))}.json`,
  );
}

// A bridge without a ClaimFPC seed deploys no FPC funder.
export function findClaimFpcSeed(environment: string, bridgeId: string): ClaimFpcSeed | null {
  const file = claimFpcSeedFile(environment, bridgeId);
  return existsSync(file) ? parseClaimFpcSeed(parseJson(readFileSync(file), `ClaimFPC seed ${file}`)) : null;
}
