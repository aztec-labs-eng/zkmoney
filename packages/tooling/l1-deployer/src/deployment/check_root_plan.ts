import type { ModuleInstance, Plan } from 'etherplan';
import { readFileSync } from 'node:fs';

import { parseJson, record, requireValue } from '../lib/commands.js';
import { requirePermanentContracts } from '../names/common.js';
import {
  type AccountFactoryPins,
  type AdoptedAccountFactory,
  requirePlanMatchesPins,
} from '../resolver/account_factory_pins.js';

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

// Where the pipeline of the plan signs a call: its wave, its signer and its place in the nonces of that signer.
function scheduledCall(plan: Plan, id: string | undefined) {
  for (const { wave, signerGroups } of plan.pipeline?.waves ?? []) {
    for (const { signer, actions } of signerGroups ?? []) {
      const nonceOffset = actions.find(action => action.id === id)?.nonceOffset;
      if (nonceOffset !== undefined) return { wave, signer, nonceOffset };
    }
  }
  return undefined;
}

// The FeePool keeps a spender's reserve from the spenders that the owner appends after it. A plan that appends both
// funders of the fees appends the FPC funder first: in an earlier wave, or earlier in the nonces of the same signer.
function requireFpcFunderFirst(plan: Plan, instance: ModuleInstance, resources: Json[]): void {
  const appends = ['appendFpcFunder', 'appendRelayFunder'];
  if (!appends.every(name => resources.some(item => item.id === `call:${name}` && item.action === 'call'))) return;
  const [fpc, relay] = appends.map(name => scheduledCall(plan, instance.resources.call?.[name]));
  requireValue(
    fpc &&
      relay &&
      (fpc.wave < relay.wave ||
        (fpc.wave === relay.wave && fpc.signer === relay.signer && fpc.nonceOffset < relay.nonceOffset)),
    'the plan does not append the FPC funder before the relay funder, so the FeePool would not keep the reserve of ' +
      'the FPC funder from the relay funder',
  );
}

// The checks between the plan and the apply of the deployment root. `inputs` is the evidence of prepare_root_inputs.
// A unit that has a revision keeps the contracts that are fixed for its ID. A contract with a pinned runtime deploys
// only where, and as, its computed pins expect. Permanent name contracts stay fixed within their unit IDs. A plan that
// appends both funders of the fees appends the FPC funder first. The preparation checks feature pins; Etherplan refuses
// pipeline plans with conflicts or unverified resources.
export function requireRootPlan(plan: Plan, inputs: Json): void {
  for (const instance of plan.modules?.instances ?? []) {
    const [module, index, ...nested] = instance.path;
    if (nested.length > 0) continue;
    const key = typeof index === 'object' ? index.key : '';
    const resources = unitResources(plan, instance);
    try {
      if (module === 'accounts') {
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
        requireFpcFunderFirst(plan, instance, resources);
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
export function checkRootPlan(args: string[]): void {
  const [planFile, inputsFile, ...extra] = args;
  requireValue(planFile && inputsFile && extra.length === 0, 'usage: check_root_plan PLAN_JSON INPUTS_JSON');
  const plan = record(parseJson(readFileSync(planFile), 'root plan'), 'root plan') as unknown as Plan;
  requireValue(
    Array.isArray(plan.resources) && Array.isArray(plan.modules?.instances),
    'the root plan has no module resources',
  );
  requireRootPlan(plan, record(parseJson(readFileSync(inputsFile), 'root inputs'), 'root inputs'));
  console.log(`Root plan ${plan.planHash} keeps the fixed contracts of each unit that has a revision`);
}
