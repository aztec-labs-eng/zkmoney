import type { StateResource } from 'etherplan';

import { address, hex40, hex64, record, requireValue, stringField } from '../lib/commands.js';
import { environmentChain, requireL1Chain } from '../lib/environment.js';
import { type CatalogRef, catalogPath, parseCatalogRef } from '../lib/s3_catalog_store.js';
import {
  type Candidate,
  type RevisionOptions,
  type Store,
  type UnitRecord,
  type UnitSpec,
  publishRevision,
  readCurrent,
  readRecord,
  unchangedRevision,
} from '../lib/unit_record.js';
import {
  type DeploymentProof,
  type OwnerCalls,
  type UnitResult,
  deploymentProof,
  parseOwnerCalls,
  settledOwnerCalls,
  unitResource,
} from '../lib/unit_result.js';
import type { OxideBridge, OxideDeployment } from './bridges_file.js';

const bytes32 = /^0x[a-fA-F0-9]{64}$/;
const decimal = /^(0|[1-9][0-9]*)$/;

// zk.money's record of one bridge: the bridge as Oxide's bridges file lists it, and the gadgets that zk.money's root
// deployed for its Portal. It keeps the unit kind, the ID and the catalog path of Oxide's bridge record, so that the
// forwarding tables, features and deployments that name a bridge keep their shape. Oxide deploys and verifies its own
// half; this record pins the bridges file it read by SHA-256, and proves the creation of each gadget.
export type BridgeBody = {
  ownerCalls?: OwnerCalls;
  workspace: string;
  sourceCommit: string;
  bridgesFile: { url: string; sha256: string; deploymentId: string };
  // Oxide's deployment seed of the bridge, which the first revision of some bridges republished in this catalog. It is
  // one of their fixed values, so each later revision keeps it (bridgeRevision). Nothing reads it, and a bridge whose
  // first revision has none never has one.
  seed?: CatalogRef;
  l1ChainId: number;
  l1GenesisHash: string;
  rollupVersion: string;
  rollup: string;
  portal: string;
  portalCodeHash: string;
  token: string;
  underlying: string;
  underlyingCodeHash: string;
  txAmountCap: string;
  deployedAtBlock: string;
  l2TokenImmutables: Record<string, unknown>;
  teeRegistry: string;
  portalFactory: string;
  portalOwner: string;
  proverSubsidy: string;
  firstProverProofSubmitter: string;
  frozenNotesRefundVerifier: string;
  frozenDepositsRefundVerifier: string;
  unprocessedDepositRefundVerifier: string;
  frozenNotesRefundVkSha256: string;
  frozenDepositsRefundVkSha256: string;
  unprocessedDepositRefundVkSha256: string;
  // The withdrawal executor's SUBSIDY(), which its constructor created.
  withdrawalSubsidy: string;
  withdrawalPriceFeed: string;
  plainWithdrawalExecutor: string;
  stablecoinWithdrawalExecutor: string;
  stablecoinWithdrawalSubsidy: string;
  // The FPC funder and the ClaimFPC that it pays. A bridge without a ClaimFPC seed has neither.
  fpcFunder?: string;
  claimFpc?: { beneficiary: string; classId: string; salt: string; passwordHash: string };
  gadgetDeployment: {
    plainWithdrawalExecutor: DeploymentProof;
    // The executor's creation transaction, with the runtime hash of the subsidy that it created.
    withdrawalSubsidy: DeploymentProof;
    stablecoinWithdrawalExecutor: DeploymentProof;
    stablecoinWithdrawalSubsidy: DeploymentProof;
    fpcFunder?: DeploymentProof;
  };
};

type BridgeCandidate = Candidate<BridgeBody>;
export type BridgeReceipt = UnitRecord<BridgeBody>;

// A bridge's fixed values: its chain, everything that Oxide fixed for its Portal and token, and the seed of a bridge
// that has one. An anchor leaves out a field that a body does not have.
const fixedFields = [
  'seed',
  'l1ChainId',
  'l1GenesisHash',
  'rollupVersion',
  'rollup',
  'portal',
  'portalCodeHash',
  'token',
  'underlying',
  'underlyingCodeHash',
  'txAmountCap',
  'teeRegistry',
  'portalFactory',
  'frozenNotesRefundVerifier',
  'frozenDepositsRefundVerifier',
  'unprocessedDepositRefundVerifier',
  'frozenNotesRefundVkSha256',
  'frozenDepositsRefundVkSha256',
  'unprocessedDepositRefundVkSha256',
] as const satisfies readonly (keyof BridgeBody)[];

// The gadgets and their configuration evidence, and the contracts of Oxide that a later bridges file can change.
const gadgetFields = [
  'ownerCalls',
  'bridgesFile',
  'deployedAtBlock',
  'l2TokenImmutables',
  'portalOwner',
  'proverSubsidy',
  'firstProverProofSubmitter',
  'plainWithdrawalExecutor',
  'stablecoinWithdrawalExecutor',
  'stablecoinWithdrawalSubsidy',
  'withdrawalSubsidy',
  'withdrawalPriceFeed',
  'fpcFunder',
  'claimFpc',
  'gadgetDeployment',
] as const satisfies readonly (keyof BridgeBody)[];

const pick = (body: BridgeBody, fields: readonly (keyof BridgeBody)[]) =>
  Object.fromEntries(fields.map(field => [field, body[field]]));

// The body fields of a bridge `id` in `environment`.
function parseBridgeBody(value: unknown, environment: string, bridgeId: string): BridgeBody {
  const r = record(value, 'bridge record');
  const field = (name: string, pattern: RegExp) => stringField(r[name], name, pattern);
  const file = record(r.bridgesFile, 'bridgesFile');
  const gadgets = record(r.gadgetDeployment, 'gadgetDeployment');
  const funded = r.fpcFunder !== undefined;
  requireValue(
    funded === (r.claimFpc !== undefined) && funded === (gadgets.fpcFunder !== undefined),
    'a bridge record has an FPC funder, its ClaimFPC and its creation proof, or none of them',
  );
  const claim = funded ? record(r.claimFpc, 'claimFpc') : {};
  requireValue(Number.isSafeInteger(r.l1ChainId) && (r.l1ChainId as number) > 0, 'invalid L1 chain ID');
  const seed =
    r.seed === undefined ? undefined : parseCatalogRef(r.seed, environment, `deployments/seeds/bridges/${bridgeId}/`);
  requireValue(
    !seed || seed.path === catalogPath(environment, `deployments/seeds/bridges/${bridgeId}/${seed.sha256}.json`),
    'invalid seed catalog path',
  );
  const workspace = stringField(r.workspace, 'workspace', /^[a-z0-9_-]+$/);
  requireValue(workspace === environment, 'bridge workspace differs from its environment');
  const proof = (name: string) => deploymentProof(gadgets[name], `gadgetDeployment.${name}`);
  return {
    workspace,
    sourceCommit: stringField(r.sourceCommit, 'sourceCommit', hex40),
    ...(r.ownerCalls === undefined ? {} : { ownerCalls: parseOwnerCalls(r.ownerCalls) }),
    bridgesFile: {
      url: stringField(file.url, 'bridgesFile.url', /^https:\/\/[^@]+$/),
      sha256: stringField(file.sha256, 'bridgesFile.sha256', hex64),
      deploymentId: stringField(file.deploymentId, 'bridgesFile.deploymentId'),
    },
    ...(seed ? { seed } : {}),
    l1ChainId: r.l1ChainId as number,
    l1GenesisHash: field('l1GenesisHash', bytes32),
    rollupVersion: field('rollupVersion', decimal),
    rollup: field('rollup', address),
    portal: field('portal', address),
    portalCodeHash: field('portalCodeHash', bytes32),
    token: field('token', bytes32),
    underlying: field('underlying', address),
    underlyingCodeHash: field('underlyingCodeHash', bytes32),
    txAmountCap: field('txAmountCap', decimal),
    deployedAtBlock: field('deployedAtBlock', decimal),
    l2TokenImmutables: record(r.l2TokenImmutables, 'l2TokenImmutables'),
    teeRegistry: field('teeRegistry', address),
    portalFactory: field('portalFactory', address),
    portalOwner: field('portalOwner', address),
    proverSubsidy: field('proverSubsidy', address),
    firstProverProofSubmitter: field('firstProverProofSubmitter', address),
    frozenNotesRefundVerifier: field('frozenNotesRefundVerifier', address),
    frozenDepositsRefundVerifier: field('frozenDepositsRefundVerifier', address),
    unprocessedDepositRefundVerifier: field('unprocessedDepositRefundVerifier', address),
    frozenNotesRefundVkSha256: field('frozenNotesRefundVkSha256', hex64),
    frozenDepositsRefundVkSha256: field('frozenDepositsRefundVkSha256', hex64),
    unprocessedDepositRefundVkSha256: field('unprocessedDepositRefundVkSha256', hex64),
    withdrawalSubsidy: field('withdrawalSubsidy', address),
    withdrawalPriceFeed: field('withdrawalPriceFeed', address),
    plainWithdrawalExecutor: field('plainWithdrawalExecutor', address),
    stablecoinWithdrawalExecutor: field('stablecoinWithdrawalExecutor', address),
    stablecoinWithdrawalSubsidy: field('stablecoinWithdrawalSubsidy', address),
    ...(funded
      ? {
          fpcFunder: field('fpcFunder', address),
          claimFpc: {
            beneficiary: stringField(claim.beneficiary, 'claimFpc.beneficiary', bytes32),
            classId: stringField(claim.classId, 'claimFpc.classId', bytes32),
            salt: stringField(claim.salt, 'claimFpc.salt', bytes32),
            passwordHash: stringField(claim.passwordHash, 'claimFpc.passwordHash', bytes32),
          },
        }
      : {}),
    gadgetDeployment: {
      plainWithdrawalExecutor: proof('plainWithdrawalExecutor'),
      withdrawalSubsidy: proof('withdrawalSubsidy'),
      stablecoinWithdrawalExecutor: proof('stablecoinWithdrawalExecutor'),
      stablecoinWithdrawalSubsidy: proof('stablecoinWithdrawalSubsidy'),
      ...(funded ? { fpcFunder: proof('fpcFunder') } : {}),
    },
  };
}

export const bridgeUnit: UnitSpec<BridgeBody> = {
  kind: 'bridge',
  stages: ['verified'],
  anchoredBy: [],
  fixed: body => pick(body, fixedFields),
  facts: body => pick(body, gadgetFields),
  parseBody: (r, { id, environment }) => {
    requireL1Chain(environmentChain(environment), r, 'bridge record was deployed on another chain than its environment');
    return parseBridgeBody(r, environment, id);
  },
};

export function readBridge(store: Store, ref: unknown): BridgeReceipt {
  return readRecord(store, bridgeUnit, ref);
}

// The facts of a bridge that the completed root deployed gadgets for. `common` has the facts of the root, `oxide` the
// deployment and the bridge that the bridges file lists, `evidence` the bridge evidence of prepare_root_inputs, and
// `unit` the result of its bridge module. The constructor of the plain withdrawal executor creates its subsidy, so the
// subsidy has the creation transaction of the executor and the runtime that Etherplan pinned for the child. `proofOf`
// gives the creation proof of a contract.
export function bridgeFacts(input: {
  common: {
    environment: string;
    sourceCommit: string;
    l1ChainId: number;
    l1GenesisHash: string;
    rollupVersion: string;
    rollup: string;
    owner: string;
  };
  bridgesFile: { url: string; sha256: string };
  oxide: { deployment: OxideDeployment; bridge: OxideBridge };
  evidence: Record<string, unknown>;
  unit: UnitResult;
  rpc: string;
  proofOf: (contract: StateResource, name: string) => DeploymentProof;
}): BridgeBody {
  const { common, oxide, evidence, unit } = input;
  const { bridge, deployment } = oxide;
  const contract = (name: string) => unitResource(unit, 'contract', name);
  const proof = (name: string) => input.proofOf(contract(name), name);
  const executor = contract('plainWithdrawalExecutor');
  const executorProof = proof('plainWithdrawalExecutor');
  const created = executor.creationProof!;
  const subsidy = 'createdCode' in created ? created.createdCode : [];
  requireValue(
    subsidy.length === 1 && subsidy[0]!.getter === 'SUBSIDY' && subsidy[0]!.createNonce === 1,
    'the plain withdrawal executor has no single pinned SUBSIDY child of its constructor',
  );
  requireValue(
    unitResource(unit, 'external', 'portal').address.toLowerCase() === bridge.portal.toLowerCase(),
    `the root result has another Portal for ${bridge.key} than the bridges file`,
  );
  const claimFpc = evidence.claimFpc === null ? null : record(evidence.claimFpc, 'ClaimFPC evidence');
  return {
    workspace: common.environment,
    sourceCommit: common.sourceCommit,
    ownerCalls: settledOwnerCalls(unit, input.rpc, common.owner),
    bridgesFile: { ...input.bridgesFile, deploymentId: deployment.deploymentId },
    l1ChainId: common.l1ChainId,
    l1GenesisHash: common.l1GenesisHash,
    rollupVersion: common.rollupVersion,
    rollup: common.rollup,
    portal: bridge.portal,
    portalCodeHash: bridge.portalCodeHash,
    token: bridge.l2Token,
    underlying: bridge.underlying,
    underlyingCodeHash: bridge.underlyingCodeHash,
    txAmountCap: bridge.txAmountCap,
    deployedAtBlock: bridge.deployedAtBlock,
    l2TokenImmutables: bridge.l2TokenImmutables,
    teeRegistry: deployment.teeRegistry,
    portalFactory: deployment.portalFactory,
    portalOwner: deployment.portalOwner,
    proverSubsidy: bridge.proverSubsidy,
    firstProverProofSubmitter: bridge.firstProverProofSubmitter,
    frozenNotesRefundVerifier: bridge.frozenNotesRefundVerifier,
    frozenDepositsRefundVerifier: bridge.frozenDepositsRefundVerifier,
    unprocessedDepositRefundVerifier: bridge.unprocessedDepositRefundVerifier,
    frozenNotesRefundVkSha256: bridge.frozenNotesRefundVkSha256,
    frozenDepositsRefundVkSha256: bridge.frozenDepositsRefundVkSha256,
    unprocessedDepositRefundVkSha256: bridge.unprocessedDepositRefundVkSha256,
    withdrawalSubsidy: subsidy[0]!.address,
    withdrawalPriceFeed: unitResource(unit, 'external', 'withdrawalPriceFeed').address,
    plainWithdrawalExecutor: executor.address,
    stablecoinWithdrawalExecutor: contract('stablecoinWithdrawalExecutor').address,
    stablecoinWithdrawalSubsidy: contract('stablecoinWithdrawalSubsidy').address,
    ...(claimFpc
      ? {
          fpcFunder: contract('fpcFunder').address,
          claimFpc: {
            beneficiary: String(record(evidence.fpcFunder, 'FPC funder evidence').l2Beneficiary),
            classId: String(claimFpc.classId),
            salt: String(claimFpc.salt),
            passwordHash: String(claimFpc.passwordHash),
          },
        }
      : {}),
    gadgetDeployment: {
      plainWithdrawalExecutor: executorProof,
      withdrawalSubsidy: { ...executorProof, codeHash: subsidy[0]!.codeHash },
      stablecoinWithdrawalExecutor: proof('stablecoinWithdrawalExecutor'),
      stablecoinWithdrawalSubsidy: proof('stablecoinWithdrawalSubsidy'),
      ...(claimFpc ? { fpcFunder: proof('fpcFunder') } : {}),
    },
  };
}

// The revision that these facts give: the candidate and what a later revision keeps from the current one. A later
// revision keeps the fixed values, and takes the gadgets and the bridges file of the new run. The facts of a run never
// have a seed, so the candidate takes the seed of the current revision, if it has one, before its anchor is checked.
function bridgeRevision(store: Store, bridgeId: string, body: BridgeBody) {
  const seed = readCurrent(store, bridgeUnit, bridgeId)?.record.seed;
  const candidate: BridgeCandidate = { ...body, ...(seed ? { seed } : {}), stage: 'verified', requires: {} };
  const options: RevisionOptions<BridgeBody> = {
    carry: (current, next) => ({
      ...current.record,
      ...pick(next, gadgetFields),
      sourceCommit: body.sourceCommit,
      stage: 'verified',
      requires: next.requires,
    }),
  };
  return { candidate, options };
}

// Publishes the bridge's first revision, or a new one when only its gadgets changed. A rerun that verifies the
// current facts again publishes nothing and returns the current reference.
export function publishBridgeFacts(store: Store, bridgeId: string, body: BridgeBody): CatalogRef {
  const { candidate, options } = bridgeRevision(store, bridgeId, body);
  return publishRevision(store, bridgeUnit, bridgeId, candidate, options).ref;
}

// The current revision of the bridge when these facts would publish nothing.
export function unchangedBridge(store: Store, bridgeId: string, body: BridgeBody): CatalogRef | undefined {
  const { candidate, options } = bridgeRevision(store, bridgeId, body);
  return unchangedRevision(store, bridgeUnit, bridgeId, candidate, options);
}
