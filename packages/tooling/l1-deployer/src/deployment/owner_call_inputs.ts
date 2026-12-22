import type { ParsedSpec, Plan, PreparedResource } from 'etherplan';
import type { PublicClient } from 'viem';

import { record, requireValue, stringField } from '../lib/commands.js';

type Json = Record<string, unknown>;
const jsonValue = (value: unknown): unknown =>
  typeof value === 'bigint' ? value.toString() : Array.isArray(value) ? value.map(jsonValue) : value;

// Sets `previousConfig` of each migration from the live config of its subsidy. Keep the before values of interrupted
// calls; later reads can already see their successful writes.
export async function prepareOwnerCallInputs(
  variables: Json,
  spec: ParsedSpec,
  resources: PreparedResource[],
  client: PublicClient,
  unfinished: Plan | null,
): Promise<void> {
  const owner = stringField(variables.portalOwner, 'Portal owner').toLowerCase();
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  for (const instance of spec.modules?.instances ?? []) {
    const [module, index, ...nested] = instance.path;
    if (nested.length || typeof index !== 'object' || module !== 'migration') continue;
    const id = instance.resources.call?.setConfig;
    if (!id) continue;
    const migration = record(record(variables.migrationFeatures, 'migration modules')[index.key], 'migration module');
    const call = resources.find(resource => resource.id === id);
    requireValue(call?.kind === 'call', `missing owner call ${id}`);
    const code = await client.getCode({ address: call.address, blockNumber });
    if (!code || code === '0x') continue;
    const observedOwner = await client.readContract({
      address: call.address,
      abi: call.abi,
      functionName: 'owner',
      blockNumber,
    });
    requireValue(String(observedOwner).toLowerCase() === owner, `${id} owner differs from the Portal owner`);
    const saved = unfinished?.resources.find(
      resource =>
        resource.id === id &&
        resource.kind === 'call' &&
        resource.address.toLowerCase() === call.address.toLowerCase() &&
        resource.method === call.method &&
        resource.check.functionName === call.check.functionName &&
        JSON.stringify(resource.check.args) === JSON.stringify(call.check.args),
    );
    migration.previousConfig =
      saved?.kind === 'call'
        ? saved.before.expected
        : jsonValue(
            await client.readContract({
              address: call.address,
              abi: call.abi,
              functionName: call.check.functionName,
              args: call.check.args,
              blockNumber,
            }),
          );
  }
}
