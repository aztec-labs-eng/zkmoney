import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getAddress } from 'viem';

import { address, bytes32, parseJson, record, requireValue, run, stringField } from '../lib/commands.js';
import { rollupVersionPattern } from '../lib/environment.js';
import { parseUnitId } from '../lib/unit_id.js';

// Oxide's bridges file (ZKM-2240): the public list of an environment's bridges, under the deployment ID and label of
// each app deployment. Oxide deploys each bridge's Portal, L2 token and proof submitter and lists them there;
// zk.money's root reads them from it and deploys the gadgets that point at the Portal. The records that a run publishes
// pin the bytes it read by SHA-256.

const hex64 = /^[a-f0-9]{64}$/;
const decimal = /^(0|[1-9][0-9]*)$/;
const zeroBytes32 = /^0x0{64}$/;

// One bridge of a deployment, as the bridges file lists it. The gadget fields of a bridge from before the split stay
// in the file, and zk.money's records take them from its own root instead.
export type OxideBridge = {
  key: string;
  bridgeId: string;
  deployedAtBlock: string;
  underlying: string;
  underlyingCodeHash: string;
  portal: string;
  portalCodeHash: string;
  l2Token: string;
  l2TokenImmutables: Record<string, unknown>;
  // The Portal's transaction cap, which is also the L2 token's largest note (`l2TokenImmutables.maxNoteAmount`).
  txAmountCap: string;
  firstProverProofSubmitter: string;
  frozenNotesRefundVerifier: string;
  frozenDepositsRefundVerifier: string;
  unprocessedDepositRefundVerifier: string;
  frozenNotesRefundVkSha256: string;
  frozenDepositsRefundVkSha256: string;
  unprocessedDepositRefundVkSha256: string;
  // The addresses of the gadgets that Oxide published before the split. A root that reuses every contract deploys
  // these again.
  published: Record<string, string>;
  // The Portal's DepositAuth and the tiers that it admits, on a bridge whose deposits need a verified identity.
  verification?: OxideVerification;
};

// A bridge's verification as Oxide's deployer lists it: the L2 DepositAuth, and for each tier its L2 credentials
// contract, its policy and its deposit limit. The policy ID has 128 bits, so it is a decimal string.
export type OxideVerification = {
  depositAuth: string;
  tiers: { tier: number; credentials: string; policyId: string; depositLimit: string }[];
};

// The fields that the bridges of one deployment share: the bridge factory, its L2 and the fleet that serves it.
export type OxideDeployment = {
  deploymentId: string;
  label: string;
  chainId: number;
  rollupVersion: string;
  teeRegistry: string;
  portalFactory: string;
  portalOwner: string;
  certManager: string;
  nitroValidator: string;
  pcr0: string;
  enclaveUrl: string;
  bridges: Record<string, OxideBridge>;
};

export type BridgesFile = { url: string; sha256: string; bytes: Buffer; value: Record<string, unknown> };

const gadgetFields = [
  'fpcFunder',
  'fpcBeneficiary',
  'fpcBeneficiarySalt',
  'withdrawalSubsidy',
  'plainWithdrawalExecutor',
  'stablecoinWithdrawalExecutor',
  'stablecoinWithdrawalSubsidy',
  'depositSubsidy',
] as const;

// The URL of an environment's bridges file, under its target's oxidePeriphery.bridgeSite.
export function bridgesFileUrl(site: string): string {
  return new URL('bridges/releases.json', stringField(site, 'Oxide site', /^https:\/\/[^@]+\/$/)).href;
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

// The bridges file at `url`, or the copy of it in `file`. A copy keeps the URL it came from, so a record names it.
export function readBridgesFile(url: string, file?: string): BridgesFile {
  const bytes = file
    ? readFileSync(file)
    : Buffer.from(run('curl', ['-fsSL', '--max-time', '60', url], { maxBuffer: 64 * 1024 * 1024 }).stdout);
  const value = record(parseJson(bytes, url), url);
  requireValue(value.schemaVersion === '5' && Array.isArray(value.deployments), `${url} is not a schema 5 bridges file`);
  return { url, sha256: sha256(bytes), bytes, value };
}

// The deployment `deploymentId` of a bridges file, with every field zk.money's root and records read. Etherplan hashes
// constructor inputs as strings, so an address that becomes a root variable takes the form that Oxide's root recorded
// it in, whatever the case the file lists: the Portal owner in lowercase, as Oxide's variable gave it, and the Portal
// in EIP-55, as Etherplan derived its CREATE2 address.
export function oxideDeployment(file: BridgesFile, deploymentId: string): OxideDeployment {
  parseUnitId('entry', deploymentId, 'deployment ID');
  const listed = (file.value.deployments as unknown[]).map((item, index) => record(item, `deployments[${index}]`));
  const matches = listed.filter(item => item.deploymentId === deploymentId);
  requireValue(matches.length === 1, `${file.url} lists deployment ${deploymentId} ${matches.length} times`);
  const deployment = matches[0]!;
  const what = (field: string) => `${deploymentId} ${field}`;
  requireValue(Array.isArray(deployment.bridges) && deployment.bridges.length > 0, `${deploymentId} lists no bridge`);
  const bridges: Record<string, OxideBridge> = {};
  for (const [index, item] of (deployment.bridges as unknown[]).entries()) {
    const bridge = record(item, what(`bridges[${index}]`));
    const key = stringField(bridge.key, what(`bridges[${index}].key`), /^[a-z0-9]{1,12}$/);
    requireValue(!(key in bridges), `${deploymentId} lists bridge key ${key} twice`);
    const field = (name: string, pattern: RegExp) => stringField(bridge[name], what(`${key} ${name}`), pattern);
    const l2TokenImmutables = record(bridge.l2TokenImmutables, what(`${key} l2TokenImmutables`));
    bridges[key] = {
      key,
      bridgeId: parseUnitId('bridge', bridge.bridgeId, what(`${key} bridgeId`)),
      deployedAtBlock: field('deployedAtBlock', decimal),
      underlying: field('underlying', address),
      underlyingCodeHash: field('underlyingCodeHash', bytes32),
      portal: getAddress(field('portal', address)),
      portalCodeHash: field('portalCodeHash', bytes32),
      l2Token: field('l2Token', bytes32),
      l2TokenImmutables,
      txAmountCap: stringField(l2TokenImmutables.maxNoteAmount, what(`${key} maxNoteAmount`), decimal),
      firstProverProofSubmitter: field('firstProverProofSubmitter', address),
      frozenNotesRefundVerifier: field('frozenNotesRefundVerifier', address),
      frozenDepositsRefundVerifier: field('frozenDepositsRefundVerifier', address),
      unprocessedDepositRefundVerifier: field('unprocessedDepositRefundVerifier', address),
      frozenNotesRefundVkSha256: field('frozenNotesRefundVkSha256', hex64),
      frozenDepositsRefundVkSha256: field('frozenDepositsRefundVkSha256', hex64),
      unprocessedDepositRefundVkSha256: field('unprocessedDepositRefundVkSha256', hex64),
      published: Object.fromEntries(
        gadgetFields.filter(name => bridge[name] !== undefined).map(name => [name, String(bridge[name])]),
      ),
      ...(bridge.verification === undefined
        ? {}
        : { verification: parseVerification(bridge.verification, what(`${key} verification`)) }),
    };
  }
  const chainId = Number(stringField(deployment.chainId, what('chainId'), decimal));
  return {
    deploymentId,
    label: stringField(deployment.label, what('label')),
    chainId,
    rollupVersion: stringField(deployment.rollupVersion, what('rollupVersion'), rollupVersionPattern),
    teeRegistry: stringField(deployment.teeRegistry, what('teeRegistry'), address),
    portalFactory: stringField(deployment.portalFactory, what('portalFactory'), address),
    portalOwner: stringField(deployment.portalOwner, what('portalOwner'), address).toLowerCase(),
    certManager: stringField(deployment.certManager, what('certManager'), address),
    nitroValidator: stringField(deployment.nitroValidator, what('nitroValidator'), address),
    pcr0: stringField(deployment.pcr0, what('pcr0'), /^[a-f0-9]{96}$/),
    enclaveUrl: stringField(deployment.enclaveUrl, what('enclaveUrl'), /^https:\/\/[^@]+$/),
    bridges,
  };
}

const isIndex = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

// A verification with the shape that the wallet's Oxide manifest parser takes, so that a malformed one stops the
// compose instead of failing the bridge in the wallet.
function parseVerification(value: unknown, what: string): OxideVerification {
  const verification = record(value, what);
  const nonZero = (item: unknown, field: string) => {
    const at = stringField(item, field, bytes32);
    requireValue(!zeroBytes32.test(at), `${field} is zero`);
    return at;
  };
  requireValue(
    Array.isArray(verification.tiers) && verification.tiers.length > 0,
    `${what} tiers must be a non-empty list`,
  );
  return {
    depositAuth: nonZero(verification.depositAuth, `${what} depositAuth`),
    tiers: (verification.tiers as unknown[]).map((item, index) => {
      const tier = record(item, `${what} tiers[${index}]`);
      requireValue(isIndex(tier.tier), `${what} tiers[${index}].tier must be a non-negative integer`);
      // The file can also list a small policy ID as a number.
      const policyId = isIndex(tier.policyId) ? String(tier.policyId) : tier.policyId;
      requireValue(
        typeof policyId === 'string' && /^(0|[1-9][0-9]{0,38})$/.test(policyId) && BigInt(policyId) < 1n << 128n,
        `${what} tiers[${index}].policyId must be a decimal integer below 2^128`,
      );
      return {
        tier: tier.tier as number,
        credentials: nonZero(tier.credentials, `${what} tiers[${index}].credentials`),
        policyId: policyId as string,
        depositLimit: stringField(tier.depositLimit, `${what} tiers[${index}].depositLimit`, /^[1-9][0-9]*$/),
      };
    }),
  };
}

// The bridge of `deployment` with the ID `bridgeId`.
export function oxideBridge(deployment: OxideDeployment, bridgeId: string): OxideBridge {
  const found = Object.values(deployment.bridges).filter(bridge => bridge.bridgeId === bridgeId);
  requireValue(found.length === 1, `${deployment.deploymentId} does not list bridge ${bridgeId} once`);
  return found[0]!;
}
