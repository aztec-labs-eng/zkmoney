import type { Plan } from 'etherplan';
import path from 'node:path';

import { bridgeFacts, publishBridgeFacts, unchangedBridge } from '../bridge/bridge_receipt.js';
import { oxideBridge, oxideDeployment } from '../bridge/bridges_file.js';
import { parseClaimFpc } from '../bridge/claim_fpc_seed.js';
import { type BridgeSeedDocument, readSeedDocument } from '../bridge/parse_bridge_seed.js';
import { bridgeSeedRef, publishBridgeSeed } from '../bridge/publish_seed.js';
import { publishChannel } from '../channel/publish_channel.js';
import { publishFeature } from '../feature/feature_record.js';
import { publishFees } from '../fees/fees.js';
import { publishForwardingTable } from '../forwarding_table/forwarding_table.js';
import { address, cleanCommit, record, requireIgnoredOutput, requireValue, stringField } from '../lib/commands.js';
import { deployEnvironment } from '../lib/environment.js';
import { l1Rpc } from '../lib/l2.js';
import { playgroundPeriphery } from '../lib/periphery_context.js';
import type { CatalogRef } from '../lib/s3_catalog_store.js';
import { s3Store } from '../lib/unit_record.js';
import { liveDeploymentProof, recordedDeploymentProof } from '../lib/unit_result.js';
import { publishAccounts } from '../names/accounts.js';
import { readJson, writeJson } from '../names/common.js';
import { publishNameCore } from '../names/name_core.js';
import { playgroundBridgeSeed, playgroundContractApproval, playgroundSeeds } from './playground_recipe.js';
import { rootBridgesFile, rootSelection } from './prepare_root_inputs.js';
import { readRootState, requireRootResult, unitResult } from './root_result.js';

// publish_root_records ROOT_INPUTS_JSON ROOT_PLAN_JSON OUTPUT_DIR RELEASES_BUCKET: publishes the record
// of each unit of a deployment from the completed result of its root, and writes the references to
// OUTPUT_DIR/record-refs.json. ROOT_INPUTS_JSON is the evidence of prepare_root_inputs, and ROOT_PLAN_JSON is the
// plan that the run applied. OUTPUT_DIR has broadcaster.json of deploy_l2_broadcaster. Owner-call receipts come
// from the completed root state. Each unit takes upstream references from the records this run published, in this
// order: bridges, channel, accounts, fees, forwarding tables, name-core, features. A bridge's record joins the bridge that
// Oxide's bridges file lists with the gadgets of the root. A rerun publishes no revision for a unit whose facts did
// not change.
export async function publishRootRecords(args: string[]): Promise<void> {
  const [inputsFile, planFile, directory, bucket, ...extra] = args;
  requireValue(
    inputsFile && planFile && directory && bucket && extra.length === 0,
    'usage: publish_root_records ROOT_INPUTS_JSON ROOT_PLAN_JSON OUTPUT_DIR RELEASES_BUCKET',
  );
  const out = requireIgnoredOutput(directory, 'root output directory');
  const inputs = readJson(inputsFile, 'root inputs');
  const plan = readJson(planFile, 'root plan') as unknown as Plan;
  const { name: environment, chain } = deployEnvironment();
  requireValue(inputs.environment === environment, 'the root inputs belong to another environment');
  const sourceCommit = cleanCommit();
  requireValue(inputs.sourceCommit === sourceCommit, 'the root inputs were prepared from another source commit');
  requireValue(
    plan.chain.id === chain.chainId && plan.chain.genesisHash.toLowerCase() === chain.genesisHash.toLowerCase(),
    'the root plan belongs to another chain than the environment',
  );
  const state = requireRootResult(plan, await readRootState(environment, plan.chain));
  const unit = (module: string, key?: string) => unitResult(plan, state, module, key);
  const evidence = (name: string, key?: string) => {
    const all = record(inputs[name], `${name} evidence`);
    return key === undefined ? all : record(all[key], `${name} evidence of ${key}`);
  };
  const selection = rootSelection(inputs.selection);
  const store = s3Store(bucket, environment);
  const rpc = l1Rpc();

  // The bridges file that the root inputs read, and the deployment and bridges of it that the run selected.
  const file = rootBridgesFile(environment, record(inputs.externalBindings, 'root bindings'));
  const oxide = oxideDeployment(file, selection.oxideDeploymentId);
  const playground = playgroundPeriphery(environment);
  const approval = playground && playgroundContractApproval(oxide, playground.source.contractDeployments);
  if (playground) process.env.ETH_RPC_URL = rpc;
  const seeds =
    playground &&
    (await playgroundSeeds(playground, oxide, parseClaimFpc(evidence('bridges', 'dai').claimFpc).passwordHash));
  const rootEvidence = evidence('root');
  const common = {
    environment,
    sourceCommit,
    l1ChainId: chain.chainId,
    l1GenesisHash: chain.genesisHash,
    rollupVersion: stringField(rootEvidence.rollupVersion, 'rollup version'),
    rollup: stringField(rootEvidence.rollup, 'rollup', address),
    owner: stringField(rootEvidence.owner, 'Portal owner', address),
  };

  const bridgeRefs: Record<string, CatalogRef> = {};
  const bridgeSeeds: Record<string, BridgeSeedDocument> = {};
  for (const [key, id] of Object.entries(selection.bridgeIds)) {
    const bridge = evidence('bridges', key);
    if (seeds) {
      const claim = parseClaimFpc(bridge.claimFpc);
      requireValue(
        claim.classId === seeds.claimFpc.classId &&
          claim.salt === seeds.claimFpc.salt &&
          claim.passwordHash === seeds.claimFpc.passwordHash &&
          record(bridge.fpcFunder, 'FPC funder').l2Beneficiary === seeds.beneficiary,
        `bridge ${key} ClaimFPC does not match the playground recipe`,
      );
    }
    const sourceBridge = oxideBridge(oxide, playground?.source.bridges[key]?.bridgeId ?? id);
    const generated = approval
      ? playgroundBridgeSeed(sourceBridge, common.rollupVersion, selection.factoryId, approval.caps)
      : undefined;
    if (generated) bridgeSeeds[key] = generated;
    const seed = (generated ?? readSeedDocument(environment, id, selection.factoryId)).deployment;
    const seedHash = stringField(bridge.seedSha256, 'seed hash');
    const inputs = {
      common,
      bridgesFile: { url: file.url, sha256: file.sha256 },
      oxide: { deployment: oxide, bridge: sourceBridge },
      evidence: bridge,
      txAmountCap: seed.txAmountCap,
      unit: unit('bridge', key),
      rpc,
    };
    // A bridge with a revision is compared with it first. Its facts then come from the root result, with no proof
    // read again on the chain and no upload. The run verifies and publishes only a bridge that differs.
    const unchanged =
      bridge.previous !== null &&
      unchangedBridge(
        store,
        id,
        bridgeFacts({
          ...inputs,
          seed: bridgeSeedRef(id, selection.factoryId, seedHash, generated),
          proofOf: recordedDeploymentProof,
        }),
      );
    if (unchanged) {
      bridgeRefs[key] = unchanged;
      continue;
    }
    const facts = bridgeFacts({
      ...inputs,
      seed: publishBridgeSeed(id, selection.factoryId, bucket, seedHash, generated),
      proofOf: (contract, name) => liveDeploymentProof(rpc, contract, name),
    });
    bridgeRefs[key] = publishBridgeFacts(store, id, facts);
  }

  const channelRef = selection.channelId
    ? await publishChannel(
        bucket,
        selection.channelId,
        unit('channel', 'main'),
        readJson(path.join(out, 'broadcaster.json'), 'Broadcaster deployment'),
      )
    : undefined;
  const accountsRef = selection.accountsId
    ? publishAccounts(bucket, environment, selection.accountsId, evidence('accounts'), unit('accounts', 'main'))
    : undefined;

  const feesRef = publishFees({
    bucket,
    environment,
    sourceCommit,
    evidence: evidence('fees'),
    rollup: common.rollup,
    unit: unit('fees', 'main'),
    generated: seeds?.fees,
  });

  const tableRefs: Record<string, CatalogRef> = {};
  for (const key of Object.keys(selection.tableIds)) {
    tableRefs[key] = await publishForwardingTable({
      bucket,
      environment,
      sourceCommit,
      evidence: evidence('forwardingTables', key),
      owner: stringField(record(evidence('accounts').selection, 'accounts selection').owner, 'name owner', address),
      bridges: bridgeRefs,
      fees: feesRef,
      unit: unit('forwardingTable', key),
      generated: seeds?.forwardingTable,
    });
  }

  // The preparation gives a name-core only with accounts, a channel and its forwarding table.
  const coreTable = selection.core ? tableRefs[stringField(selection.core.forwardingTable, 'table key')] : undefined;
  const coreRef = selection.core
    ? await publishNameCore({
        bucket,
        environment,
        sourceCommit,
        evidence: evidence('nameCore'),
        accounts: accountsRef!,
        forwardingTable: coreTable!,
        bridges: bridgeRefs,
        channel: channelRef!,
        unit: unit('nameCore', 'main'),
        row: key => unit('nameRow', key),
        generated: seeds && { nameCore: seeds.nameCore, bridges: bridgeSeeds },
      })
    : undefined;

  const featureRefs: Record<string, CatalogRef> = {};
  for (const [key, id] of Object.entries(selection.featureIds)) {
    const feature = evidence('features', key);
    featureRefs[id] = publishFeature({
      bucket,
      environment,
      sourceCommit,
      evidence: feature,
      rollup: common.rollup,
      owner: common.owner,
      bridges: bridgeRefs,
      unit: unit(stringField(record(feature.seed, `seed of feature ${key}`).project, 'feature project'), key),
    });
  }

  // The names of the outputs of the root job. A unit that the deployment does not have gives no output.
  const refs = {
    bridge_refs: bridgeRefs,
    feature_refs: Object.keys(featureRefs).length > 0 ? featureRefs : undefined,
    channel_ref: channelRef,
    accounts_ref: accountsRef,
    fees_ref: feesRef,
    name_core_ref: coreRef,
    forwarding_table_ref: coreTable,
  };
  writeJson(path.join(out, 'record-refs.json'), refs);
  console.log(JSON.stringify(refs, null, 2));
}
