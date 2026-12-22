import type { ModuleInstance, Plan } from 'etherplan';
import { readFileSync } from 'node:fs';

import { parseWithdrawalExecutorPins, requireBridgePlanMatchesPins } from '../bridge/withdrawal_executor_pins.js';
import { parseJson, record, requireValue } from '../lib/commands.js';
import { requirePermanentContracts } from '../names/common.js';
import {
  type AccountFactoryPins,
  type AdoptedAccountFactory,
  requirePlanMatchesPins,
} from '../resolver/account_factory_pins.js';

type Json = Record<string, unknown>;

function unitResources(plan: Plan, instance: ModuleInstance): Json[] {
  return Object.entries(instance.resources).flatMap(([kind, ids]) =>
    Object.entries(ids).map(([name, id]) => {
      const resource = plan.resources.find(item => item.id === id);
      requireValue(resource, `the plan has no ${id}`);
      return { ...resource, id: `${kind}:${name}` };
    }),
  );
}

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
