import {
  type MigrationKind,
  PROTOCOL_VERSION,
  type ProtocolVersion,
  type RecoveryKind,
  isSupportedVersion,
} from './protocol.js';
import type { SourceEntry } from './source_list.js';

export type MigrationPath = 'sipa' | 'direct';

export const MIN_PROTOCOL: Record<MigrationPath, number> = { sipa: 1, direct: 2 };

export interface RequiredScenario {
  id: string;
  portal: string;
  recovery: RecoveryKind;
  notes?: number;
  amount: bigint;
  relayerTip: bigint;
  firstPortalOnly?: boolean;
  migration?: MigrationPath;
  record?: 'user-op';
}

export function migrationPath(scenario: Pick<RequiredScenario, 'migration'>): MigrationPath {
  return scenario.migration ?? 'sipa';
}

export function noteCount(scenario: Pick<RequiredScenario, 'notes'>): number {
  return scenario.notes ?? 1;
}

export type RecoveryCatalog = Record<
  MigrationKind,
  readonly (Omit<RequiredScenario, 'id' | 'portal'> & { name: string })[]
>;

const E18 = 10n ** 18n;

export const RECOVERIES: RecoveryCatalog = {
  'inter-rollup': [
    { name: 'frozen-notes', recovery: 'frozen-notes', amount: 1_500n * E18, relayerTip: 20n * E18, notes: 1 },
    {
      name: 'frozen-notes-two-proofs',
      recovery: 'frozen-notes',
      amount: 1_100n * E18,
      relayerTip: 24n * E18,
      notes: 21,
      firstPortalOnly: true,
    },
    { name: 'frozen-deposit', recovery: 'frozen-deposit', amount: 1_200n * E18, relayerTip: 21n * E18 },
    { name: 'unprocessed-deposit', recovery: 'unprocessed-deposit', amount: 900n * E18, relayerTip: 22n * E18 },
    { name: 'withdrawal', recovery: 'withdrawal', amount: 700n * E18, relayerTip: 23n * E18 },
    {
      name: 'frozen-notes-direct',
      recovery: 'frozen-notes',
      amount: 1_000n * E18,
      relayerTip: 0n,
      notes: 1,
      migration: 'direct',
      firstPortalOnly: true,
    },
    {
      name: 'frozen-deposit-direct',
      recovery: 'frozen-deposit',
      amount: 800n * E18,
      relayerTip: 0n,
      migration: 'direct',
    },
    {
      name: 'frozen-notes-direct-record',
      recovery: 'frozen-notes',
      amount: 1_400n * E18,
      relayerTip: 0n,
      notes: 1,
      migration: 'direct',
      record: 'user-op',
      firstPortalOnly: true,
    },
  ],
  'intra-rollup': [],
};

export function sourceProtocol(
  source: Pick<SourceEntry, 'kind'> & ({ protocol: number } | { fromCheckout: true }),
): ProtocolVersion {
  const protocol = 'fromCheckout' in source ? PROTOCOL_VERSION : source.protocol;
  if (!isSupportedVersion(protocol)) {
    throw new Error(`The source speaks protocol ${protocol}, which this side does not speak`);
  }
  return protocol;
}

export function requiredScenarios(
  source: Pick<SourceEntry, 'kind' | 'portals'> & ({ protocol: number } | { fromCheckout: true }),
  catalog: RecoveryCatalog = RECOVERIES,
): RequiredScenario[] {
  const recoveries = catalog[source.kind];
  if (recoveries.length === 0) {
    throw new Error(`The migration tests define no required scenarios for ${source.kind} sources yet`);
  }
  const protocol = sourceProtocol(source);
  return source.portals.flatMap(portal =>
    recoveries
      .filter(r => !r.firstPortalOnly || portal === source.portals[0])
      .filter(r => MIN_PROTOCOL[migrationPath(r)] <= protocol)
      .map(({ name, ...r }) => ({ id: `${portal}-${name}`, portal, ...r })),
  );
}

export class ScenarioChecklist {
  private readonly completed = new Set<string>();

  constructor(private readonly required: readonly RequiredScenario[]) {}

  complete(id: string): void {
    if (!this.required.some(s => s.id === id)) {
      throw new Error(`Scenario ${id} is not a required scenario`);
    }
    if (this.completed.has(id)) {
      throw new Error(`Scenario ${id} completed twice`);
    }
    this.completed.add(id);
  }

  assertComplete(): void {
    const missing = this.required.filter(s => !this.completed.has(s.id)).map(s => s.id);
    if (missing.length > 0) {
      throw new Error(`Required scenarios did not complete: ${missing.join(', ')}`);
    }
  }
}
