import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { rowKeyPattern } from '../forwarding_table/forwarding_table.js';
import { parseJson, record, requireValue, root, stringField } from '../lib/commands.js';
import { environmentName, rollupVersionPattern } from '../lib/environment.js';
import { seedName } from '../lib/seed_name.js';
import { parseUnitId } from '../lib/unit_id.js';

// A feature is a set of contracts that serve one or more bridges, or every Portal of the L2, such as a withdrawal
// executor or an escrow factory.
// Its Etherplan module is etherplan/modules/features/<project>. The seed names that project, the L2, the bridges the
// contracts bind (role -> bridge ID), and the other variables of the project.
export type FeatureSeed = {
  project: string;
  rollupVersion: string;
  bridges: Record<string, string>;
  variables: Record<string, string | number | boolean>;
};
// The seed file of a feature. It binds each role to a bridge key of the deployment (role -> key), and the run gives
// the bridge ID of each key.
export type FeatureSeedFile = FeatureSeed;

export const featureProjectPattern = /^[a-z][a-z0-9-]*$/;
export const bridgeRolePattern = /^[a-z][a-zA-Z0-9]{0,31}$/;
const variablePattern = /^[a-z][a-zA-Z0-9]*$/;

// Reserved bridge binding names in a published feature seed.
export const bridgeVariableSuffixes = [
  'Portal',
  'PortalCodeHash',
  'Underlying',
  'PlainWithdrawalExecutor',
  'FpcFunder',
  'FpcBeneficiary',
] as const;

// The root supplies these shared inputs. A seed must not set them.
export const reservedVariables = ['chainId', 'mixer', 'owner', 'rollupVersion', 'rollup', 'registry'] as const;

export function featureModuleDirectory(project: string): string {
  return path.join(root, 'etherplan/modules/features', project);
}

// The root's module call of a project: `fee-pool` becomes `feePool`.
export function featureModuleCallName(project: string): string {
  return project.replace(/-([a-z0-9])/g, (_, next: string) => next.toUpperCase());
}

// The name of a contract that the constructor of `contract` created, after its getter: `<id><Getter>`. A getter in
// capitals, such as SUBSIDY, becomes Subsidy.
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

// The Etherplan pin variables of a contract that the feature project deploys with a pinned runtime: `<id>CodeHash`
// for the contract, and `<id><Getter>CodeHash` for each contract that its constructor creates.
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

// The directory of zk.money's checked-in feature seeds. Only tests set OXIDE_SEEDS_DIR.
function featureSeedsDirectory(): string {
  return process.env.OXIDE_SEEDS_DIR || path.join(root, 'environments/deployments/seeds');
}

// The path of the seed file of one feature in one environment.
function featureSeedPath(environment: unknown, featureId: unknown): string {
  return path.join(
    featureSeedsDirectory(),
    stringField(environment, 'environment', environmentName),
    'features',
    `${seedName(environment, parseUnitId('feature', featureId))}.json`,
  );
}

// The inputs declared by a module's .ethp files. Root preparation rejects undeclared seed variables.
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

// Validate the migration subsidy settings before the root plans its owner-signed configuration calls.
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

// The spender terms of the fee-pool funder. A rate cap below the minimum leaves the funder unable to fund, so the run
// stops before apply.
export function requireFeePoolSpenderTerms(variables: FeatureSeed['variables']): void {
  const minimum = requireUintDecimal(variables, 'minFundableBalance', 256);
  const rateCap = requireUintDecimal(variables, 'amountPerPeriod', 192);
  const period = requireUintDecimal(variables, 'period', 64);
  const idleTimeout = requireUintDecimal(variables, 'idleTimeout', 64);
  const activeUntil = requireUintDecimal(variables, 'activeUntil', 64);
  requireUintDecimal(variables, 'reserve', 192);
  requireValue(minimum > 0n, 'feature variable minFundableBalance must be nonzero');
  requireValue(activeUntil < 2n ** 64n - 1n, 'feature variable activeUntil must be below the uint64 maximum');
  requireValue(
    activeUntil > BigInt(Math.floor(Date.now() / 1000)),
    'feature variable activeUntil must be in the future',
  );
  requireValue(period > 0n, 'feature variable period must be nonzero');
  requireValue(idleTimeout > 0n, 'feature variable idleTimeout must be nonzero');
  requireValue(rateCap >= period, 'feature variable amountPerPeriod must refill at least one wei per second of period');
  requireValue(rateCap >= minimum, 'feature variable amountPerPeriod must be at least minFundableBalance');
}

// The seed file of one feature.
export function readFeatureSeedFile(environment: unknown, featureId: unknown): FeatureSeedFile {
  return parseFeatureSeedFile(parseJson(readFileSync(featureSeedPath(environment, featureId)), 'feature seed'));
}

// A feature seed file. A role names a bridge key, such as a row of an app, not a bridge ID.
export function parseFeatureSeedFile(value: unknown): FeatureSeedFile {
  const file = record(value, 'feature seed');
  const keys = record(file.bridges, 'feature bridges');
  for (const [role, key] of Object.entries(keys)) {
    requireValue(
      typeof key === 'string' && rowKeyPattern.test(key),
      `feature bridge ${role} must name a bridge key, not ${String(key)}`,
    );
  }
  // Parse with a stand-in bridge ID for each key, so that the checks stay those of a published seed.
  const stands = Object.fromEntries(Object.entries(keys).map(([role, key]) => [role, `brg-${key as string}`]));
  const seed = parseFeatureSeed({ ...file, bridges: stands });
  return { ...seed, bridges: Object.fromEntries(Object.keys(seed.bridges).map(role => [role, keys[role] as string])) };
}

// The seed that a feature deploys: its seed file with the bridge of each key.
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

// FeePool cannot update a listed spender, so a later revision that changed these would record terms the pool lacks.
export function requireSameFeePoolSpenderTerms(
  before: FeatureSeed['variables'],
  after: FeatureSeed['variables'],
  id: string,
): void {
  for (const name of ['amountPerPeriod', 'period', 'idleTimeout', 'activeUntil', 'reserve'])
    requireValue(
      before[name] === after[name],
      `feature ${id} cannot change ${name}: the pool keeps the funder's first terms; a renewal needs a new funder`,
    );
}

function requireUintDecimal(variables: FeatureSeed['variables'], name: string, bits: number): bigint {
  const raw = variables[name];
  requireValue(
    typeof raw === 'string' && /^(0|[1-9][0-9]*)$/.test(raw) && BigInt(raw) < 2n ** BigInt(bits),
    `feature variable ${name} must be a decimal string that fits uint${bits}`,
  );
  return BigInt(raw);
}
