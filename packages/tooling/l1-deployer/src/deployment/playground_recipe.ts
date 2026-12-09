import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Fr } from '@aztec-labs/aztec.js/fields';

import { type OxideBridge, type OxideDeployment } from '../bridge/bridges_file.js';
import { parseClaimFpc } from '../bridge/claim_fpc_seed.js';
import { claimFpcSalt, deriveClaimFpcAddress } from '../bridge/derive_claim_fpc_address.js';
import { parseSeedDocument } from '../bridge/parse_bridge_seed.js';
import { parseFeesSeed } from '../fees/fees.js';
import { parseForwardingTableSeedDocument } from '../forwarding_table/forwarding_table.js';
import { address, bytes32, contractPins, parseJson, record, requireValue, root, stringField } from '../lib/commands.js';
import { sha256 } from '../lib/s3_catalog_store.js';
import { liveCall, liveCodeHash } from '../names/common.js';
import { parseNameCoreSeedDocument, requireSeedRows } from '../names/name_core.js';

type PlaygroundRecipeTarget = {
  destination: { scope: string };
  source: { deploymentId: string; bridges: Record<string, unknown> };
};

function json(file: string) {
  return record(parseJson(readFileSync(file), file), file);
}

function recipe() {
  return json(path.join(root, 'environments/deployments/seeds/playground/zk-money.json'));
}

const hashSeed = <T>(seed: T) => ({ seed, sha256: sha256(Buffer.from(JSON.stringify(seed))) });

export function playgroundPlanInputs(scope: string) {
  const inputs = record(parseJson(process.env.PLAYGROUND_PLAN_INPUTS ?? '{}', 'PLAYGROUND_PLAN_INPUTS'), 'playground plan inputs');
  const scoped = record(Object.hasOwn(inputs, scope) ? inputs[scope] : undefined, `public plan inputs for ${scope}`);
  requireValue(
    Object.keys(scoped).every(key => ['claimFpcPasswordHash', 'nameOwner', 'domainOwner'].includes(key)),
    'playground plan inputs accept only the public ClaimFPC password commitment and owner addresses',
  );
  const commitment = stringField(scoped.claimFpcPasswordHash, 'ClaimFPC password commitment', /^0x[0-9a-f]{64}$/);
  requireValue(BigInt(commitment) > 0n && BigInt(commitment) < Fr.MODULUS, 'ClaimFPC password commitment must be a nonzero field');
  const owner = (key: 'nameOwner' | 'domainOwner') => {
    const value = stringField(scoped[key], key, address).toLowerCase();
    requireValue(!/^0x0{40}$/.test(value), `${key} must be nonzero`);
    return value;
  };
  return { commitment, nameOwner: owner('nameOwner'), domainOwner: owner('domainOwner') };
}

export function playgroundFeeFactory() {
  const factory = record(record(recipe().fees, 'playground fees').converter, 'playground fee converter');
  return {
    address: stringField(factory.factoryAddress, 'playground fee factory', address),
    codeHash: stringField(factory.factoryCodeHash, 'playground fee factory hash', bytes32),
  };
}

export function playgroundSelection({ destination, source }: PlaygroundRecipeTarget) {
  const environment = destination.scope;
  const keys = Object.keys(source.bridges);
  const { bridgeRows } = recipe();
  requireValue(
    JSON.stringify(keys) === JSON.stringify(bridgeRows),
    'the playground recipe does not match the wallet rows',
  );
  return {
    environment,
    oxideDeployment: source.deploymentId,
    bridgeFactory: `bfc-${environment}`,
    bridges: Object.fromEntries(keys.map(key => [key, `brg-${key}-${environment}`])),
    channel: `chn-${environment}`,
    accounts: `acc-${environment}`,
    forwardingTables: { main: `ftb-${environment}` },
    nameCore: { id: `nc-${environment}`, forwardingTable: 'main' },
    fees: `fee-${environment}`,
  };
}

export function playgroundBridgeSeed(
  bridge: OxideBridge,
  rollupVersion: string,
  bridgeFactory: string,
  caps: ReturnType<typeof playgroundContractApproval>['caps'],
) {
  return parseSeedDocument({
    deployment: {
      ...record(recipe().bridge, 'playground bridge recipe'),
      ...caps,
      underlyingAddress: bridge.underlying,
      underlyingCodeHash: bridge.underlyingCodeHash,
      bridgeFactory,
      rollupVersion,
    },
    policies: { pricing: {} },
    token: {
      name: bridge.l2TokenImmutables.name,
      symbol: bridge.l2TokenImmutables.symbol,
      decimals: bridge.l2TokenImmutables.decimals,
    },
  });
}

export async function playgroundSeeds(
  context: PlaygroundRecipeTarget,
  deployment: {
    rollupVersion: string;
    bridges: Record<string, Pick<OxideBridge, 'underlying' | 'underlyingCodeHash'>>;
  },
  passwordHash: string,
) {
  const selection = playgroundSelection(context);
  const values = recipe();
  const primary = deployment.bridges.dai!;
  const pin = record(
    record(record(json(contractPins).claim_fpc, 'ClaimFPC pin').artifacts, 'ClaimFPC artifacts')[
      'claim_fpc-ClaimFPC.json'
    ],
    'ClaimFPC artifact',
  );
  const claimFpc = parseClaimFpc({
    classId: pin.classId,
    salt: claimFpcSalt(selection.environment, selection.bridges.dai!),
    passwordHash,
  });
  const name = record(values.nameCore, 'playground name core');
  const nameCore = parseNameCoreSeedDocument({
    deployment: {
      ...record(name.deployment, 'playground name core deployment'),
      feeTokenAddress: primary.underlying,
      feeTokenCodeHash: primary.underlyingCodeHash,
    },
  });
  const rows = Object.fromEntries(
    Object.keys(selection.bridges).map(key => [
      key,
      {
        token: deployment.bridges[key]!.underlying,
      },
    ]),
  );
  requireSeedRows(nameCore, rows);
  return {
    claimFpc,
    beneficiary: await deriveClaimFpcAddress(claimFpc),
    forwardingTable: hashSeed(parseForwardingTableSeedDocument(values.forwardingTable)),
    nameCore: hashSeed(nameCore),
    fees: hashSeed(
      parseFeesSeed({
        ...record(values.fees, 'playground fees'),
        rollupVersion: deployment.rollupVersion,
        claimFpc,
      }),
    ),
  };
}

export function playgroundContractApproval(deployment: OxideDeployment, approvals: Record<string, unknown>) {
  const value = approvals[deployment.deploymentId];
  requireValue(value, `unsupported playground source ${deployment.deploymentId}: Portal authority is not approved`);
  const authority = record(value, 'playground source authority');
  const owner = deployment.portalOwner.toLowerCase();
  const factory = deployment.portalFactory.toLowerCase();
  requireValue(
    owner === authority.portalOwner &&
      factory === authority.portalFactory &&
      deployment.rollupVersion === authority.rollupVersion,
    `unsupported playground source ${deployment.deploymentId}: Portal authority is not approved`,
  );
  const caps = record(authority.caps, 'approved Portal caps');
  return {
    owner,
    factory,
    codeHash: stringField(authority.portalFactoryCodeHash, 'factory hash', bytes32),
    caps: { txAmountCap: caps.txAmountCap, rate: caps.rate, globalLimit: caps.globalLimit },
  };
}

export function requirePlaygroundSourceAuthority(
  deployment: OxideDeployment,
  approvals: Record<string, unknown>,
  rpc: string,
) {
  const approval = playgroundContractApproval(deployment, approvals);
  const { owner, factory } = approval;
  requireValue(
    liveCodeHash(factory, rpc).toLowerCase() === approval.codeHash &&
      liveCall(rpc, factory, 'owner()(address)').toLowerCase() === owner &&
      liveCall(rpc, factory, 'ROLLUP_VERSION()(uint256)').split(' ')[0] === deployment.rollupVersion &&
      liveCall(rpc, factory, 'TEE_REGISTRY()(address)').toLowerCase() === deployment.teeRegistry.toLowerCase(),
    `unsupported playground source ${deployment.deploymentId}: live Portal authority differs from the source approval`,
  );
  return approval;
}
