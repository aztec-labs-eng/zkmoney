import { requireValue, stringField } from './commands.js';
import { deployEnvironment, environmentName } from './environment.js';

export type UnitKind =
  | 'bridgeFactory'
  | 'bridge'
  | 'channel'
  | 'fleet'
  | 'relayer'
  | 'accounts'
  | 'nameCore'
  | 'forwardingTable'
  | 'operator'
  | 'feature'
  | 'fees'
  | 'entry';

export const unitPrefix: Record<UnitKind, string> = {
  bridgeFactory: 'bfc',
  bridge: 'brg',
  channel: 'chn',
  fleet: 'flt',
  relayer: 'rly',
  accounts: 'acc',
  nameCore: 'nc',
  forwardingTable: 'ftb',
  operator: 'rop',
  feature: 'fea',
  fees: 'fee',
  entry: 'dep',
};

export const unitKinds = Object.keys(unitPrefix) as UnitKind[];
export const maxUnitIdLength = 32;
export const unitIdPattern = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

export function parseUnitId(kind: UnitKind, value: unknown, what = `${kind} ID`): string {
  const id = stringField(value, what);
  requireValue(
    unitIdPattern.test(id) && id.length <= maxUnitIdLength,
    `${what} must be a lowercase DNS label, at most ${maxUnitIdLength} characters: ${id}`,
  );
  return id;
}

export function unitScope(environment: unknown, kind: UnitKind, id: unknown): string {
  return `${stringField(environment, 'environment', environmentName)}/${parseUnitId(kind, id)}`;
}

export function etherplanMixer(environment: unknown, kind: UnitKind, id: unknown): string {
  return `oxide/${unitScope(environment, kind, id)}`;
}

export function unitIdCommand(args: string[]): void {
  const [kind, id, flag, ...extra] = args;
  requireValue(
    kind && id && extra.length === 0 && (flag === undefined || flag === '--mixer'),
    `usage: unit_id {${unitKinds.join('|')}} ID [--mixer]`,
  );
  requireValue((unitKinds as string[]).includes(kind), `unknown unit kind: ${kind}`);
  const unitKind = kind as UnitKind;
  console.log(flag === '--mixer' ? etherplanMixer(deployEnvironment().name, unitKind, id) : parseUnitId(unitKind, id));
}
