import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { environmentsDirectory, parseJson, record, requireValue, stringField } from '../lib/commands.js';
import { environmentName } from '../lib/environment.js';
import { seedName } from '../lib/seed_name.js';
import { parseUnitId } from '../lib/unit_id.js';

const bytes32 = /^0x[a-fA-F0-9]{64}$/;

// The ClaimFPC that a bridge's FPC funder pays Fee Juice to: the inputs of its L2 address, and nothing else. zk.money's
// L2 deploy places the ClaimFPC there and configures it, so the periphery only derives the address.
export type BridgeClaimFpc = { classId: string; salt: string; passwordHash: string };

export function parseClaimFpc(value: unknown): BridgeClaimFpc {
  const claimFpc = record(value, 'claimFpc');
  const fields = ['classId', 'salt', 'passwordHash'];
  requireValue(
    Object.keys(claimFpc).length === fields.length && fields.every(field => field in claimFpc),
    'claimFpc must contain only classId, salt, and passwordHash',
  );
  const [classId, salt, passwordHash] = fields.map(field =>
    stringField(claimFpc[field], `claimFpc.${field}`, bytes32).toLowerCase(),
  );
  requireValue(!/^0x0{64}$/.test(classId!), 'claimFpc.classId must be nonzero');
  return { classId: classId!, salt: salt!, passwordHash: passwordHash! };
}

// zk.money's ClaimFPC seed of one bridge. A new salt moves the ClaimFPC, and with it the bridge's FPC funder and the
// gadgets that pay that funder.
export function claimFpcSeedFile(environment: string, bridgeId: string): string {
  stringField(environment, 'environment', environmentName);
  return path.join(
    environmentsDirectory(),
    'deployments/seeds',
    environment,
    'claim-fpcs',
    `${seedName(environment, parseUnitId('bridge', bridgeId))}.json`,
  );
}

export function readClaimFpcSeed(environment: string, bridgeId: string): BridgeClaimFpc {
  const file = claimFpcSeedFile(environment, bridgeId);
  requireValue(existsSync(file), `missing checked-in ClaimFPC seed: ${file}`);
  return parseClaimFpc(parseJson(readFileSync(file), 'ClaimFPC seed'));
}

// A bridge without a ClaimFPC seed deploys no FPC funder.
export function findClaimFpcSeed(environment: string, bridgeId: string): BridgeClaimFpc | null {
  const file = claimFpcSeedFile(environment, bridgeId);
  return existsSync(file) ? parseClaimFpc(parseJson(readFileSync(file), 'ClaimFPC seed')) : null;
}
