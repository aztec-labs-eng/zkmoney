import { hashJson, transactionFor, type Plan, type PreparedResource } from 'etherplan';
import { isDeepStrictEqual } from 'node:util';
import { requireValue } from '../lib/commands.js';

type Owners = { portalOwner: string; nameOwner: string };

export async function requirePlaygroundPlan(
  plan: Plan,
  expected: {
    resources: PreparedResource[];
    owners: Owners;
    feeJarDeploy: string;
    feeJarReleaser: string;
    liveOwner: (address: string) => Promise<string | undefined>;
  },
): Promise<void> {
  const { planHash, ...body } = plan;
  requireValue(hashJson(body) === planHash, 'playground plan hash differs from its contents');
  const signers = plan.pipeline;
  const owners = Object.fromEntries(
    Object.entries(expected.owners).map(([role, owner]) => [role, owner.toLowerCase()]),
  );
  requireValue(
    signers &&
      isDeepStrictEqual(signers.named, owners) &&
      signers.owner === null &&
      owners.portalOwner !== owners.nameOwner &&
      signers.deployers.length > 0 &&
      signers.deployers.every(at => !Object.values(owners).includes(at.toLowerCase())),
    'playground plan does not pin the approved named signers separately from deployers',
  );
  requireValue(plan.formatVersion !== 3 || plan.retirements.length === 0, 'playground plans cannot retire resources');

  const desired = new Map(expected.resources.map(item => [item.id, item]));
  const planned = new Map(plan.resources.map(item => [item.id, item]));
  const externals = new Set(expected.resources.filter(item => item.kind === 'external').map(item => item.address));
  requireValue(plan.resources.length === desired.size, 'playground plan does not have the complete recipe resources');
  const seen = new Set<string>();
  for (const resource of plan.resources) {
    const { id, kind, action } = resource;
    const wanted = desired.get(id);
    requireValue(
      wanted?.kind === kind && !seen.has(id) && resource.address === wanted.address,
      `${id} differs from the playground recipe`,
    );
    seen.add(id);
    const writes = action === 'deploy' || action === 'call';
    requireValue(
      action === 'reuse' ||
        action === 'verify' ||
        (kind === 'contract' && action === 'deploy') ||
        (kind === 'call' && action === 'call'),
      `${id} has an unsupported playground action`,
    );
    requireValue(
      isDeepStrictEqual(resource.tx, writes ? transactionFor(wanted) : undefined),
      `${id} transaction differs from the playground recipe`,
    );
    if (resource.kind === 'contract' && wanted.kind === 'contract') {
      requireValue(
        resource.signerRole === 'deployer' && wanted.signerRole === 'deployer',
        `${id} must deploy with the deployer, not a named owner`,
      );
    }
    if (resource.kind !== 'call' || wanted.kind !== 'call') continue;
    for (const field of [
      'signerRole',
      'targetId',
      'method',
      'args',
      'check',
      'before',
      'after',
      'additionalChecks',
      'ownerOnly',
      'transfersOwnership',
    ] as const) {
      requireValue(
        isDeepStrictEqual(resource[field], wanted[field]),
        `${id} ${field} differs from the playground recipe`,
      );
    }
    const owner = owners[wanted.signerRole];
    requireValue(owner && !wanted.transfersOwnership, `${id} has an unsupported playground owner effect`);
    const target = desired.get(wanted.targetId);
    if (id === expected.feeJarDeploy) {
      requireValue(
        target?.kind === 'external' &&
          target.expectedCodeHash &&
          target.address === wanted.address &&
          wanted.method === 'deploy' &&
          wanted.signerRole === 'portalOwner' &&
          wanted.before.absent === true,
        `${id} is not the approved fee-jar creation`,
      );
    } else {
      requireValue(
        target?.kind === 'contract' &&
          target.salt &&
          target.initcode &&
          (target.address === wanted.address || target.createdCode?.some(child => child.address === wanted.address)) &&
          !externals.has(wanted.address),
        `${id} targets a contract outside the scoped deployment`,
      );
      requireValue(
        wanted.ownerOnly ||
          (id === expected.feeJarReleaser && wanted.method === 'update' && wanted.signerRole === 'portalOwner'),
        `${id} is not a scoped owner call or fee-jar update`,
      );
      if (wanted.ownerOnly && action === 'call') {
        const live = await expected.liveOwner(wanted.address);
        requireValue(
          live === undefined ? planned.get(target.id)?.action === 'deploy' : live.toLowerCase() === owner,
          `${id} live owner differs from ${wanted.signerRole} or is not created by the plan`,
        );
      }
    }
  }
}
