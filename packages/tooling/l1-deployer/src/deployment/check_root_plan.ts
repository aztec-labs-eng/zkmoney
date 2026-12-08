import type { ModuleInstance, Plan } from 'etherplan';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { createPublicClient, http, keccak256, parseAbi, stringToHex } from 'viem';

import { oxideDeployment } from '../bridge/bridges_file.js';
import { parseWithdrawalExecutorPins, requireBridgePlanMatchesPins } from '../bridge/withdrawal_executor_pins.js';
import { feeJarOwner } from '../fees/fees.js';
import { address, hex64, parseJson, record, requireValue, stringField } from '../lib/commands.js';
import { playgroundPeriphery } from '../lib/periphery_context.js';
import { sha256 } from '../lib/s3_catalog_store.js';
import { etherplanMixer } from '../lib/unit_id.js';
import { liveCall, liveCodeHash, requirePermanentContracts } from '../names/common.js';
import {
  type AccountFactoryPins,
  type AdoptedAccountFactory,
  requirePlanMatchesPins,
} from '../resolver/account_factory_pins.js';
import { requirePlaygroundPlan } from './check_playground_plan.js';
import { playgroundFeeFactory, playgroundSelection, requirePlaygroundSourceAuthority } from './playground_recipe.js';
import { rootBridgesFile, rootResources } from './prepare_root_inputs.js';

type Json = Record<string, unknown>;

// The plan resources of one module instance. Each resource has the ID that it has in its module, such as
// contract:portalFactory, because the checks of a unit name its resources with these IDs.
function unitResources(plan: Plan, instance: ModuleInstance): Json[] {
  return Object.entries(instance.resources).flatMap(([kind, ids]) =>
    Object.entries(ids).map(([name, id]) => {
      const resource = plan.resources.find(item => item.id === id);
      requireValue(resource, `the plan has no ${id}`);
      return { ...resource, id: `${kind}:${name}` };
    }),
  );
}

// The checks between the plan and the apply of the deployment root. `inputs` is the evidence of prepare_root_inputs.
// A unit that has a revision keeps the contracts that are fixed for its ID. A contract with a pinned runtime deploys
// only where, and as, its computed pins expect. Permanent name contracts stay fixed within their unit IDs. The
// preparation checks feature pins; Etherplan refuses pipeline plans with conflicts or unverified resources.
export function requireRootPlan(plan: Plan, inputs: Json): void {
  const bridges = record(inputs.bridges, 'evidence of the bridges');
  for (const instance of plan.modules?.instances ?? []) {
    const [module, index, ...nested] = instance.path;
    if (nested.length > 0) continue;
    const key = typeof index === 'object' ? index.key : '';
    const resources = unitResources(plan, instance);
    try {
      if (module === 'bridge') {
        const pins = record(bridges[key], `evidence of bridge ${key}`).pins;
        requireBridgePlanMatchesPins({ resources }, parseWithdrawalExecutorPins(pins));
      } else if (module === 'accounts') {
        const accounts = record(inputs.accounts, 'evidence of the accounts');
        const pins = record(accounts.pins, 'account factory pins');
        requirePlanMatchesPins({ resources }, pins as AccountFactoryPins | AdoptedAccountFactory);
        if (record(accounts.selection, 'accounts selection').previous !== null)
          requirePermanentContracts('accounts', resources);
      } else if (module === 'forwardingTable') {
        const table = record(record(inputs.forwardingTables, 'forwarding tables')[key], `evidence of table ${key}`);
        if (table.previous !== null) requirePermanentContracts('forwarding-table', resources);
      } else if (module === 'fees') {
        if (record(inputs.fees, 'evidence of the fees').previous !== null) requirePermanentContracts('fees', resources);
      }
    } catch (error) {
      throw new Error(`${String(module)}${key && `[${key}]`}: ${(error as Error).message}`);
    }
  }
  const addresses = plan.resources
    .filter(resource => resource.id.startsWith('contract:'))
    .map(resource => resource.address.toLowerCase());
  requireValue(new Set(addresses).size === addresses.length, 'the plan has duplicate contract addresses');
}

// check_root_plan PLAN_JSON INPUTS_JSON
export async function checkRootPlan(args: string[]): Promise<void> {
  const [planFile, inputsFile, ...extra] = args;
  requireValue(planFile && inputsFile && extra.length === 0, 'usage: check_root_plan PLAN_JSON INPUTS_JSON');
  const plan = record(parseJson(readFileSync(planFile), 'root plan'), 'root plan') as unknown as Plan;
  requireValue(
    Array.isArray(plan.resources) && Array.isArray(plan.modules?.instances),
    'the root plan has no module resources',
  );
  const inputs = record(parseJson(readFileSync(inputsFile), 'root inputs'), 'root inputs');
  requireRootPlan(plan, inputs);
  const environment = stringField(inputs.environment, 'root environment');
  const playground = playgroundPeriphery(environment);
  if (playground) {
    const selection = playgroundSelection(playground);
    requireValue(isDeepStrictEqual(inputs.selection, selection), 'plan inputs do not select the playground recipe');
    const file = rootBridgesFile(environment, record(inputs.externalBindings, 'root bindings'));
    const { source } = playground;
    const { l1RpcUrl, chain } = source;
    requireValue(
      plan.chain.id === chain.chainId && plan.chain.genesisHash.toLowerCase() === chain.genesisHash.toLowerCase(),
      'playground plan belongs to another L1',
    );
    const { owner: portalOwner } = requirePlaygroundSourceAuthority(
      oxideDeployment(file, source.deploymentId),
      source.contractDeployments,
      l1RpcUrl,
    );
    requireValue(record(inputs.root, 'root').owner === portalOwner, 'root inputs do not use the approved Portal owner');
    const nameOwner = stringField(
      record(record(inputs.accounts, 'accounts').selection, 'account selection').owner,
      'name owner',
      address,
    );
    const varFile = stringField(inputs.varFile, 'root variable file');
    const digest = stringField(inputs.varFileSha256, 'root variable file SHA-256', hex64);
    requireValue(sha256(readFileSync(varFile)) === digest, 'root variable file SHA-256 mismatch');
    const { spec, resources } = await rootResources(varFile);
    const fees = spec.modules?.instances.find(instance => instance.path.length === 2 && instance.path[0] === 'fees');
    const feeJarDeploy = fees?.resources.call?.deployFeeJar;
    const feeJarReleaser = fees?.resources.call?.updateFeeJar;
    const jar = resources.find(resource => resource.id === fees?.resources.external?.feeJarFactory);
    const factory = playgroundFeeFactory();
    requireValue(
      feeJarDeploy &&
        feeJarReleaser &&
        jar?.kind === 'external' &&
        jar.address.toLowerCase() === factory.address &&
        jar.expectedCodeHash === factory.codeHash &&
        liveCodeHash(jar.address, l1RpcUrl).toLowerCase() === factory.codeHash,
      'the shared fee-jar factory does not match its recipe',
    );
    const salt = keccak256(stringToHex(etherplanMixer(environment, 'fees', selection.fees)));
    const predicted = liveCall(l1RpcUrl, factory.address, 'predictJar(address,bytes32)(address)', [portalOwner, salt]);
    const deployJar = resources.find(resource => resource.id === feeJarDeploy);
    requireValue(
      deployJar?.kind === 'call' &&
        deployJar.args[5] === salt &&
        String(deployJar.args[3]).toLowerCase() === feeJarOwner.toLowerCase() &&
        deployJar.after.address?.toLowerCase() === predicted.toLowerCase(),
      'the factory call must create the scoped fee jar with no active owner',
    );
    const client = createPublicClient({ transport: http(l1RpcUrl) });
    const blockNumber = await client.getBlockNumber();
    await requirePlaygroundPlan(plan, {
      resources,
      owners: { portalOwner, nameOwner },
      feeJarDeploy,
      feeJarReleaser,
      liveOwner: async target => {
        const address = target as `0x${string}`;
        const code = await client.getCode({ address, blockNumber });
        if (!code || code === '0x') return undefined;
        return client.readContract({
          address,
          abi: parseAbi(['function owner() view returns (address)']),
          functionName: 'owner',
          blockNumber,
        });
      },
    });
  }
  console.log(`Checked root plan ${plan.planHash}`);
}
