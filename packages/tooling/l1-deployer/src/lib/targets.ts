import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { parseJson, record, repoRoot, requireValue, stringField } from './commands.js';
import { playgroundPeriphery } from './periphery_context.js';

// The wallet's deploy targets with an Oxide periphery (targets/<target>.json `oxidePeriphery`): the Oxide environment,
// the tier and the SSM paths of each, and the file that holds the periphery's settings (environment.ts). The deployer
// works in Oxide environments, and finds every AWS resource of the environment through the target that deploys it.
export type DeployTarget = { target: string; oxideEnvironment: string; tier: 'dev' | 'staging' | 'prod' };

export const targetsDirectory = path.join(repoRoot, 'targets');

type PeripheryTarget = DeployTarget & {
  ssmPrefix: string;
  factsPath: string;
  ssmPath: string;
  document: Record<string, unknown>;
};

const ssmPathPattern = /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

function peripheryTargets(): PeripheryTarget[] {
  return readdirSync(targetsDirectory)
    .filter(file => file.endsWith('.json'))
    .flatMap(file => {
      const source = path.join(targetsDirectory, file);
      const document = record(parseJson(readFileSync(source), source), source);
      if (document.oxidePeriphery === undefined) return [];
      const target = stringField(document.target, `${file} target`, /^[a-z][a-z0-9-]*$/);
      requireValue(`${target}.json` === file, `${source} names the target ${target}`);
      const periphery = record(document.oxidePeriphery, `${target} oxidePeriphery`);
      const ssmPrefix = stringField(document.ssmPrefix, `${target} ssmPrefix`, ssmPathPattern);
      return [
        {
          target,
          oxideEnvironment: stringField(periphery.oxideEnvironment, `${target} Oxide environment`, /^[a-z][a-z0-9-]*$/),
          tier: stringField(document.tier, `${target} tier`, /^(dev|staging|prod)$/) as DeployTarget['tier'],
          ssmPrefix,
          factsPath: `${ssmPrefix}/facts/oxide-periphery/${target}`,
          ssmPath: `${ssmPrefix}/oxide-periphery/${target}`,
          document,
        },
      ];
    });
}

function peripheryTarget(environment: string): PeripheryTarget {
  const found = peripheryTargets().filter(target => target.oxideEnvironment === environment);
  requireValue(found.length === 1, `${targetsDirectory} has no single target for ${environment}`);
  return found[0]!;
}

// The file of the target that deploys an Oxide environment, or undefined when no target deploys it.
export function targetDocument(environment: string): Record<string, unknown> | undefined {
  if (playgroundPeriphery(environment)) return undefined;
  const found = peripheryTargets().filter(target => target.oxideEnvironment === environment);
  requireValue(found.length <= 1, `${targetsDirectory} has no single target for ${environment}`);
  return found[0]?.document;
}

export function deployTargets(): DeployTarget[] {
  return peripheryTargets().map(({ target, oxideEnvironment, tier }) => ({ target, oxideEnvironment, tier }));
}

// The target that deploys an Oxide environment.
export function deployTarget(environment: string): DeployTarget {
  const playground = playgroundPeriphery(environment);
  if (playground) return { target: playground.destination.scope, oxideEnvironment: environment, tier: 'dev' };
  const { target, oxideEnvironment, tier } = peripheryTarget(environment);
  return { target, oxideEnvironment, tier };
}

// An SSM path of the environment's target: its tier's ssmPrefix, factsPath or ssmPath.
export function targetPath(environment: string, name: 'ssmPrefix' | 'factsPath' | 'ssmPath'): string {
  return (playgroundPeriphery(environment)?.destination ?? peripheryTarget(environment))[name];
}
// The state key of the target's iac/oxide-periphery root, in its tier's state bucket (iac/oxide-periphery/README.md).
export function peripheryStateKey(environment: string): string {
  return playgroundPeriphery(environment)?.destination.stateKey ??
    `iac/envs/${deployTarget(environment).target}/oxide-periphery/terraform.tfstate`;
}
