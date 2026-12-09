import { address, bytes32, requireValue, stringField } from '../lib/commands.js';
import type { FeatureSeed } from './feature_seed.js';

// The relay feature (etherplan/modules/features/relay) deploys the RelayWithdrawalAdapter, and its seed names the
// contracts of the relay that the deployment uses.
export const relayFeatureProject = 'relay';
export const relayExitAdapterContract = 'relayWithdrawalAdapter';

// The `relay` section of a deployment's entry: the L2 RelayLedger and RelaySponsor, the L1 RelayVault and
// RelayExecutor, and the adapter that a relayed withdrawal targets. The wallet requests its L1 calls through the
// sponsor when an entry has the section.
export type RelayFields = {
  ledger: string;
  sponsor: string;
  vault: string;
  executor: string;
  exitAdapter: string;
};

const zero = /^0x0+$/;

function nonZero(value: unknown, name: string, pattern: RegExp): string {
  const text = stringField(value, name, pattern);
  requireValue(!zero.test(text), `${name} is zero`);
  return text;
}

// The relay's contracts that a relay feature seed names.
export function relayOf(variables: FeatureSeed['variables']): Omit<RelayFields, 'exitAdapter'> {
  return {
    ledger: nonZero(variables.relayLedger, 'relay feature relayLedger', bytes32),
    sponsor: nonZero(variables.relaySponsor, 'relay feature relaySponsor', bytes32),
    vault: nonZero(variables.relayVaultAddress, 'relay feature relayVaultAddress', address),
    executor: nonZero(variables.relayExecutorAddress, 'relay feature relayExecutorAddress', address),
  };
}

// The `relay` section that the features of a deployment give: none without a relay feature.
export function relayFields(
  features: { project: string; seed: Pick<FeatureSeed, 'variables'>; contracts: Record<string, { address: string }> }[],
): RelayFields | undefined {
  const relays = features.filter(feature => feature.project === relayFeatureProject);
  requireValue(relays.length <= 1, 'a deployment has more than one relay feature');
  const [relay] = relays;
  if (!relay) return undefined;
  const adapter = relay.contracts[relayExitAdapterContract];
  requireValue(adapter, `the relay feature deployed no ${relayExitAdapterContract}`);
  return { ...relayOf(relay.seed.variables), exitAdapter: nonZero(adapter!.address, 'relay exit adapter', address) };
}
