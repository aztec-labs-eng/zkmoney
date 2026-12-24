import type { S3Client } from '@aws-sdk/client-s3';
import type { Address, PublicClient } from 'viem';

import type { NodesByLabel, ObserverNode } from './aztec_node.js';
import { type CheckResult, type Deadline, type LabelFailure, labelFailure } from './checks.js';
import {
  type Deployment,
  type DeploymentManifest,
  type FeeContracts,
  type PortalTokens,
  type RelayContracts,
  manifestChainId,
  portalToken,
} from './deployment_manifest.js';
import { type FeeInflows, type SinkState, updateFeeInflows } from './fee_inflows.js';
import { type ClaimFpcBalances, type L1Funding, readClaimFpcBalances, readL1Funding } from './relay_funding.js';
import {
  type L1Block,
  type LedgerState,
  type RelayLedger,
  type RelayRequestStats,
  updateRelayRequests,
} from './relay_requests.js';
import { type S3Location, S3StateStore, type StateStore } from './s3_state_store.js';

const STATE_SCHEMA_VERSION = 1;

export interface RelayState {
  schemaVersion: typeof STATE_SCHEMA_VERSION;
  /** The requests of each relay ledger, by its L2 address. */
  ledgers: Record<string, LedgerState>;
  /** The transfers into each fee jar and FeePool, by its lowercase address. */
  inflows: Record<string, SinkState>;
}

export type RelayStore = StateStore<RelayState>;

/** The relay readings of one label. A reading is absent when its read failed or its node is not connected. */
export interface RelayStats {
  requests?: RelayRequestStats;
  balances?: ClaimFpcBalances;
  funding?: L1Funding;
  fees?: FeeInflows;
}

export type RelayStatsByLabel = Map<string, RelayStats>;

/** The relay deployment and the fee contracts of one label, with every field that the check reads. */
interface RelayTarget {
  label: string;
  relay: Required<RelayContracts>;
  fees: Required<FeeContracts>;
  /** The tokens that the label's fees arrive in at the jar. */
  jarTokens: Address[];
}

interface LedgerGroup {
  relay: RelayLedger;
  targets: RelayTarget[];
  node?: ObserverNode;
}

export function emptyRelayState(): RelayState {
  return { schemaVersion: STATE_SCHEMA_VERSION, ledgers: {}, inflows: {} };
}

export function parseRelayState(raw: string, where: string): RelayState {
  const state = JSON.parse(raw) as Partial<RelayState> | null;
  if (
    state === null ||
    typeof state !== 'object' ||
    state.schemaVersion !== STATE_SCHEMA_VERSION ||
    !isRecord(state.ledgers) ||
    !isRecord(state.inflows)
  ) {
    throw new Error(`${where} is not a version ${STATE_SCHEMA_VERSION} relay state`);
  }
  return state as RelayState;
}

export class S3RelayStore extends S3StateStore<RelayState> {
  constructor(location: S3Location, s3: Pick<S3Client, 'send'>) {
    super(location, s3, { empty: emptyRelayState, parse: parseRelayState });
  }
}

/**
 * Reads, for each label that names a relay deployment, the ClaimFPC's relay requests, its balances, what funds it and
 * the fees that arrive. A label that names none gets no entry.
 */
export async function updateRelay(args: {
  client: PublicClient;
  manifest: DeploymentManifest;
  portalTokens: PortalTokens;
  nodes: NodesByLabel;
  store: RelayStore;
  nowSeconds: number;
  deadline: Deadline;
}): Promise<CheckResult<RelayStatsByLabel>> {
  const { client, nodes, nowSeconds, deadline } = args;
  const { value: targets, failures } = relayTargets(args.manifest, args.portalTokens);
  if (targets.length === 0) {
    return { value: new Map(), failures };
  }
  const [state, finalized, latest] = await Promise.all([
    args.store.load(),
    readL1Block(client, 'finalized'),
    readL1Block(client, 'latest'),
  ]);
  const value = new Map(targets.map(target => [target.label, {} as RelayStats]));
  const statsOf = (target: RelayTarget) => value.get(target.label)!;
  const chainId = manifestChainId(args.manifest);
  for (const { relay, node, targets: served } of ledgerGroups(targets, nodes, failures)) {
    if (node === undefined) {
      continue;
    }
    try {
      const scan = { client, node, relay, chainId, state: state.ledgers, finalized, latest, nowSeconds, deadline };
      const requests = await updateRelayRequests(scan);
      for (const target of served) {
        statsOf(target).requests = requests.get(target.fees.claimFpc);
      }
    } catch (error) {
      failures.push(...served.map(target => labelFailure(target.label, error)));
    }
  }
  const inflows = await updateFeeInflows({
    client,
    sources: targets.map(({ label, fees, jarTokens }) => ({ label, jarTokens, ...fees })),
    state: state.inflows,
    finalized: finalized.number,
    latest: latest.number,
    deadline,
  });
  failures.push(...inflows.failures);
  for (const target of targets) {
    statsOf(target).fees = inflows.value.get(target.label);
  }
  if (deadline.expired) {
    throw new Error('check deadline passed before save');
  }
  await args.store.save(state);
  await Promise.all(
    targets.map(async target => {
      const stats = statsOf(target);
      const node = nodes.get(target.label);
      const { relay, fees } = target;
      const [funding, balances] = await Promise.allSettled([
        readL1Funding({
          client,
          app: fees.claimFpc,
          vault: relay.vault,
          feePool: fees.feePool,
          funders: { fee_juice: fees.fpcFunder, relay: relay.funder },
          blockNumber: latest.number,
          nowSeconds,
        }),
        node && readClaimFpcBalances(node, { app: fees.claimFpc, ledger: relay.ledger }),
      ]);
      for (const read of [funding, balances]) {
        if (read.status === 'rejected') {
          failures.push(labelFailure(target.label, read.reason));
        }
      }
      stats.funding = funding.status === 'fulfilled' ? funding.value : undefined;
      stats.balances = balances.status === 'fulfilled' ? balances.value : undefined;
    }),
  );
  return { value, failures };
}

/** Lists the label of each deployment that names a relay deployment, or the failure of a label that names part of one. */
function relayTargets(manifest: DeploymentManifest, portalTokens: PortalTokens): CheckResult<RelayTarget[]> {
  const value: RelayTarget[] = [];
  const failures: LabelFailure[] = [];
  for (const label of new Set(manifest.deployments.map(deployment => deployment.label))) {
    const entries = manifest.deployments.filter(deployment => deployment.label === label);
    if (entries.every(entry => entry.relay === undefined)) {
      continue;
    }
    try {
      value.push(relayTargetOf(label, entries, portalTokens));
    } catch (error) {
      failures.push(labelFailure(label, error));
    }
  }
  return { value, failures };
}

function relayTargetOf(label: string, entries: Deployment[], portalTokens: PortalTokens): RelayTarget {
  const named = new Set(entries.map(entry => JSON.stringify([entry.relay, entry.fees])));
  if (named.size > 1) {
    throw new Error(`the entries of label ${label} name ${named.size} relay deployments`);
  }
  const [{ relay = {}, fees = {} }] = entries;
  const fields = {
    relayLedger: relay.ledger,
    relayVault: relay.vault,
    relayExecutor: relay.executor,
    relayFunder: relay.funder,
    'fees.fpcBeneficiary': fees.claimFpc,
    'fees.feeAsset': fees.feeAsset,
    'fees.feePool': fees.feePool,
    'fees.fpcFunderFeePool': fees.fpcFunder,
    'fees.jar': fees.jar,
    'fees.thresholdSetter': fees.thresholdSetter,
  };
  const missing = Object.entries(fields).flatMap(([name, field]) => (field === undefined ? [name] : []));
  if (missing.length > 0) {
    throw new Error(`label ${label} names a relay deployment without ${missing.join(', ')}`);
  }
  const jarTokens = entries.flatMap(entry => [
    portalToken(portalTokens, entry.portal),
    ...(entry.feeToken === undefined ? [] : [entry.feeToken]),
  ]);
  return {
    label,
    relay: relay as Required<RelayContracts>,
    fees: fees as Required<FeeContracts>,
    jarTokens: [...new Set(jarTokens)],
  };
}

/** Groups the labels by relay ledger: one scan follows the requests of every app of a ledger. */
function ledgerGroups(targets: RelayTarget[], nodes: NodesByLabel, failures: LabelFailure[]): LedgerGroup[] {
  const groups = new Map<string, LedgerGroup>();
  for (const target of targets) {
    const { ledger, vault, executor } = target.relay;
    const group = groups.get(ledger) ?? { relay: { ledger, vault, executor, apps: [] }, targets: [] };
    if (group.relay.vault !== vault || group.relay.executor !== executor) {
      const other = group.targets[0].label;
      const error = new Error(
        `labels ${other} and ${target.label} name relay ledger ${ledger} with another vault or executor`,
      );
      failures.push(labelFailure(target.label, error));
      continue;
    }
    group.relay.apps = [...new Set([...group.relay.apps, target.fees.claimFpc])];
    group.targets.push(target);
    group.node ??= nodes.get(target.label);
    groups.set(ledger, group);
  }
  return [...groups.values()];
}

async function readL1Block(client: PublicClient, blockTag: 'finalized' | 'latest'): Promise<L1Block> {
  const block = await client.getBlock({ blockTag });
  if (block.number === null) {
    throw new Error(`${blockTag} L1 block has no number`);
  }
  return { number: block.number, timestamp: block.timestamp };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
