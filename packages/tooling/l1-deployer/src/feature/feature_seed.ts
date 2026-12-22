import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { rowKeyPattern } from '../forwarding_table/forwarding_table.js';
import { parseJson, record, requireValue, root, stringField } from '../lib/commands.js';
import { environmentName, rollupVersionPattern } from '../lib/environment.js';
import { seedName } from '../lib/seed_name.js';
import { parseUnitId } from '../lib/unit_id.js';

export type FeatureSeed = {
  project: string;
  rollupVersion: string;
  bridges: Record<string, string>;
  variables: Record<string, string | number | boolean>;
};
export type FeatureSeedFile = FeatureSeed;

export const featureProjectPattern = /^[a-z][a-z0-9-]*$/;
export const bridgeRolePattern = /^[a-z][a-zA-Z0-9]{0,31}$/;
const variablePattern = /^[a-z][a-zA-Z0-9]*$/;

export const bridgeVariableSuffixes = [
  'Portal',
  'PortalCodeHash',
  'Underlying',
  'PlainWithdrawalExecutor',
  'FpcFunder',
  'FpcBeneficiary',
] as const;

export const reservedVariables = ['chainId', 'mixer', 'owner', 'rollupVersion', 'rollup', 'registry'] as const;

export function featureModuleDirectory(project: string): string {
  return path.join(root, 'etherplan/modules/features', project);
}

export function createdContractName(contract: string, getter: string): string {
  const name = /^[A-Z0-9_]+$/.test(getter)
    ? getter
        .toLowerCase()
        .split('_')
        .map(part => part.charAt(0).toUpperCase() + part.slice(1))
        .join('')
    : getter.charAt(0).toUpperCase() + getter.slice(1);
  return `${contract}${name}`;
}

export function pinVariable(contract: string, getter?: string): string {
  return `${getter === undefined ? contract : createdContractName(contract, getter)}CodeHash`;
}

export function parseFeatureSeed(value: unknown): FeatureSeed {
  const seed = record(value, 'feature seed');
  const fields = ['project', 'rollupVersion', 'bridges', 'variables'];
  requireValue(
    Object.keys(seed).length === fields.length && fields.every(field => field in seed),
    'feature seed must contain project, rollupVersion, bridges, and variables',
  );
  const project = stringField(seed.project, 'feature project', featureProjectPattern);
  const bridges = Object.fromEntries(
    Object.entries(record(seed.bridges, 'feature bridges'))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([role, id]) => {
        requireValue(bridgeRolePattern.test(role), `invalid feature bridge role: ${role}`);
        return [role, parseUnitId('bridge', id, `feature bridge ${role}`)];
      }),
  );
  const ids = Object.values(bridges);
  requireValue(new Set(ids).size === ids.length, 'a feature binds a bridge under two roles');
  const generated = new Set<string>([
    ...reservedVariables,
    ...Object.keys(bridges).flatMap(role => bridgeVariableSuffixes.map(suffix => `${role}${suffix}`)),
  ]);
  const variables = Object.fromEntries(
    Object.entries(record(seed.variables, 'feature variables'))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, item]) => {
        requireValue(variablePattern.test(name), `invalid feature variable name: ${name}`);
        requireValue(!generated.has(name), `feature variable ${name} is set by the deployer`);
        requireValue(
          typeof item === 'boolean' ||
            (typeof item === 'number' && Number.isSafeInteger(item)) ||
            typeof item === 'string',
          `feature variable ${name} must be a string, a safe integer, or a boolean`,
        );
        requireValue(
          typeof item !== 'string' || !item.startsWith('PENDING_'),
          `feature variable ${name} is not reviewed`,
        );
        return [name, item as string | number | boolean];
      }),
  );
  return {
    project,
    rollupVersion: stringField(seed.rollupVersion, 'feature rollup version', rollupVersionPattern),
    bridges,
    variables,
  };
}

function featureSeedsDirectory(): string {
  return process.env.OXIDE_SEEDS_DIR || path.join(root, 'environments/deployments/seeds');
}

function featureSeedPath(environment: unknown, featureId: unknown): string {
  return path.join(
    featureSeedsDirectory(),
    stringField(environment, 'environment', environmentName),
    'features',
    `${seedName(environment, parseUnitId('feature', featureId))}.json`,
  );
}

export function declaredVariables(directory: string): Set<string> {
  const names = new Set<string>();
  for (const file of readdirSync(directory).filter(name => name.endsWith('.ethp'))) {
    for (const match of readFileSync(path.join(directory, file), 'utf8').matchAll(/^variable\s+"([^"]+)"/gm)) {
      names.add(match[1]!);
    }
  }
  return names;
}

export const migrationSubsidyConfigVariables = [
  'targetRelayerProfit',
  'maxSubsidyPerOperation',
  'minMigratedAmount',
] as const;

export function parseMigrationSubsidyConfig(variables: FeatureSeed['variables']): Record<string, string> {
  return Object.fromEntries(
    migrationSubsidyConfigVariables.map(name => {
      const value = variables[name];
      requireValue(value !== undefined, `the migration feature seed sets no ${name}`);
      requireUintDecimal(variables, name, 128);
      return [name, value as string];
    }),
  );
}

export function readFeatureSeedFile(environment: unknown, featureId: unknown): FeatureSeedFile {
  return parseFeatureSeedFile(parseJson(readFileSync(featureSeedPath(environment, featureId)), 'feature seed'));
}

export function parseFeatureSeedFile(value: unknown): FeatureSeedFile {
  const file = record(value, 'feature seed');
  const keys = record(file.bridges, 'feature bridges');
  for (const [role, key] of Object.entries(keys)) {
    requireValue(
      typeof key === 'string' && rowKeyPattern.test(key),
      `feature bridge ${role} must name a bridge key, not ${String(key)}`,
    );
  }
  const stands = Object.fromEntries(Object.entries(keys).map(([role, key]) => [role, `brg-${key as string}`]));
  const seed = parseFeatureSeed({ ...file, bridges: stands });
  return { ...seed, bridges: Object.fromEntries(Object.keys(seed.bridges).map(role => [role, keys[role] as string])) };
}

export function withFeatureBridges(file: FeatureSeedFile, bridges: Record<string, string>): FeatureSeed {
  const ids = Object.entries(file.bridges).map(([role, key]) => {
    requireValue(
      Object.hasOwn(bridges, key),
      `feature binds bridge key ${key} as ${role}, and the run gives no bridge for it`,
    );
    return [role, bridges[key]!];
  });
  return parseFeatureSeed({ ...file, bridges: Object.fromEntries(ids) });
}

function requireUintDecimal(variables: FeatureSeed['variables'], name: string, bits: number): bigint {
  const raw = variables[name];
  requireValue(
    typeof raw === 'string' && /^(0|[1-9][0-9]*)$/.test(raw) && BigInt(raw) < 2n ** BigInt(bits),
    `feature variable ${name} must be a decimal string that fits uint${bits}`,
  );
  return BigInt(raw);
}
