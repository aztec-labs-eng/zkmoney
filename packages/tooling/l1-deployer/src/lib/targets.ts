import { readFileSync } from 'node:fs';
import path from 'node:path';

import { parseJson, record, repoRoot, requireValue, stringField } from './commands.js';

// The wallet's deploy targets (iac/oxide-periphery/targets.json): the Oxide environment and the tier of each target,
// and the patterns of the target's SSM paths. The deployer works in Oxide environments, and finds every AWS resource
// of the environment through the target that deploys it.
export type DeployTarget = { target: string; oxideEnvironment: string; tier: 'dev' | 'staging' | 'prod' };

export const targetsFile = path.join(repoRoot, 'iac/oxide-periphery/targets.json');

function targetsDocument() {
  const document = record(parseJson(readFileSync(targetsFile), targetsFile), targetsFile);
  return { targets: record(document.targets, 'targets'), names: record(document.names, 'name patterns') };
}

export function deployTargets(): DeployTarget[] {
  return Object.entries(targetsDocument().targets).map(([target, value]) => {
    const entry = record(value, `target ${target}`);
    return {
      target: stringField(target, 'target', /^[a-z][a-z0-9-]*$/),
      oxideEnvironment: stringField(entry.oxideEnvironment, `${target} Oxide environment`, /^[a-z][a-z0-9-]*$/),
      tier: stringField(entry.tier, `${target} tier`, /^(dev|staging|prod)$/) as DeployTarget['tier'],
    };
  });
}

// The target that deploys an Oxide environment.
export function deployTarget(environment: string): DeployTarget {
  const found = deployTargets().filter(target => target.oxideEnvironment === environment);
  requireValue(found.length === 1, `${targetsFile} has no single target for ${environment}`);
  return found[0]!;
}

// An SSM path of the environment's target: factsPath or ssmPath.
export function targetPath(environment: string, name: 'factsPath' | 'ssmPath'): string {
  const { target, tier } = deployTarget(environment);
  return stringField(targetsDocument().names[name], `${name} pattern`)
    .replaceAll('<target>', target)
    .replaceAll('<tier>', tier);
}

// The state key of the target's iac/oxide-periphery root, in its tier's state bucket (iac/oxide-periphery/README.md).
export function peripheryStateKey(environment: string): string {
  return `iac/envs/${deployTarget(environment).target}/oxide-periphery/terraform.tfstate`;
}
