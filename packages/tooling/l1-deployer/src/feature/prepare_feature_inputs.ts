import { parseHcl } from 'etherplan';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Address, PublicClient } from 'viem';

import type { RootCommon, bridgeInputs } from '../bridge/prepare_bridge_inputs.js';
import { requireValue } from '../lib/commands.js';
import { environmentChain } from '../lib/environment.js';
import { etherplanMixer, parseUnitId } from '../lib/unit_id.js';
import { type Store, readCurrent } from '../lib/unit_record.js';
import { type FactoryFees, type RowTarget, parseFees, planRowWrites } from '../names/table_rows.js';
import { type FeaturePins, pinVariables } from './feature_pins.js';
import { featureUnit } from './feature_record.js';
import {
  declaredVariables,
  featureModuleDirectory,
  parseMigrationSubsidyConfig,
  readFeatureSeedFile,
  withFeatureBridges,
} from './feature_seed.js';

// The name-core of the root, which a verified feature lists its factory beside: its table key, the last row that it
// writes on the table or null, the bridge key of each of its rows, and, once preparation has bound it, the table's
// address with a client that reads it.
export type FeatureNameCore = {
  forwardingTable: string;
  lastForwardingRow: string | null;
  rows: string[];
  live?: { table: string; client: PublicClient };
};

// Whether a run lists the verified factory on the dai row. Before the table and the factory's pin are bound, it does.
// After, the live row decides: a factory listed with the seed's fees needs no call, and planRowWrites refuses other
// fees. A deployed table without the row refuses too, since the call's check cannot hold both before and after
// name-core writes the row in the same run.
async function verifiedFactoryWritten(
  live: FeatureNameCore['live'],
  factory: string | undefined,
  row: Omit<RowTarget, 'factories'>,
  fees: FactoryFees,
): Promise<boolean> {
  if (!live || !factory) return true;
  const table = live.table as Address;
  const code = await live.client.getCode({ address: table });
  const [write] = await planRowWrites(live.client, table, {
    dai: { ...row, factories: { [factory.toLowerCase()]: fees } },
  });
  requireValue(
    code === undefined || code === '0x' || !write || write.listed,
    `forwarding table ${table} lists no dai row yet; deploy once without the verified feature, so that name-core ` +
      'writes the row first',
  );
  return write !== undefined;
}

// Feature roles name selected bridge keys; the root connects their owned resources.
export async function featureInputs(
  environment: string,
  id: string,
  bridges: Record<string, Awaited<ReturnType<typeof bridgeInputs>>>,
  common: RootCommon,
  operationExecutorCodeHash: string,
  pins: FeaturePins,
  store: Store,
  nameCore: FeatureNameCore | null,
) {
  parseUnitId('feature', id);
  const file = readFeatureSeedFile(environment, id);
  requireValue(
    ['across', 'cctp', 'swap', 'migration', 'multistep', 'sky', 'verified'].includes(file.project),
    `feature ${id} has no root module`,
  );
  const directory = featureModuleDirectory(file.project);
  requireValue(existsSync(path.join(directory, 'main.ethp')), `missing feature module ${file.project}`);
  const seed = withFeatureBridges(
    file,
    Object.fromEntries(Object.entries(bridges).map(([key, bridge]) => [key, bridge.id])),
  );
  requireValue(seed.rollupVersion === common.rollupVersion, `feature ${id} serves another L2`);
  const current = readCurrent(store, featureUnit, id);
  if (current) {
    const before = current.record;
    requireValue(
      before.project === seed.project &&
        before.l1ChainId === common.chainId &&
        before.l1GenesisHash.toLowerCase() === environmentChain(environment).genesisHash.toLowerCase() &&
        before.rollup.toLowerCase() === common.rollup.toLowerCase() &&
        before.rollupVersion === seed.rollupVersion,
      `project and L2 are fixed for feature ${id}`,
    );
    requireValue(
      JSON.stringify(before.seed.bridges) === JSON.stringify(seed.bridges),
      `bridges are fixed for feature ${id}`,
    );
  }
  const configure = seed.project === 'migration' ? parseMigrationSubsidyConfig(seed.variables) : {};
  const declared = declaredVariables(directory);
  // Carry the module's declared zero pin defaults while a fork measures them. Final root preparation requires a
  // matching measured pin for every pinned contract; these defaults can never become final preparation evidence.
  const defaults: Record<string, string> = {};
  const declarations = path.join(directory, 'variables.ethp');
  for (const block of parseHcl(declarations, readFileSync(declarations, 'utf8')).blocks) {
    const value = block.body.attributes.get('default')?.value;
    if (
      block.type === 'variable' &&
      block.labels[0]?.endsWith('CodeHash') &&
      value?.kind === 'literal' &&
      value.value === `0x${'00'.repeat(32)}`
    )
      defaults[block.labels[0]] = value.value;
  }
  const unknown = Object.keys(seed.variables).filter(name => !declared.has(name) && !Object.hasOwn(configure, name));
  requireValue(unknown.length === 0, `feature module ${seed.project} declares no ${unknown.join(', ')}`);
  if (seed.variables.operationExecutorCodeHash !== undefined)
    requireValue(
      String(seed.variables.operationExecutorCodeHash).toLowerCase() === operationExecutorCodeHash.toLowerCase(),
      `feature ${id} pins another OperationExecutor code hash`,
    );
  const variables: Record<string, unknown> = {
    ...defaults,
    ...seed.variables,
    ...pinVariables(pins),
    mixer: etherplanMixer(environment, 'feature', id),
  };
  for (const name of Object.keys(configure)) delete variables[name];
  delete variables.operationExecutorCodeHash;
  for (const [role, key] of Object.entries(file.bridges)) {
    const name = `${role}Underlying`;
    if (declared.has(name)) variables[name] = bridges[key]!.variables.underlyingAddress;
    const fpc = `${role}FpcBeneficiary`;
    if (declared.has(fpc)) {
      requireValue(
        bridges[key]!.variables.fpcBeneficiary,
        `feature ${id} binds bridge ${key} as ${role}, which has no ClaimFPC`,
      );
      variables[fpc] = bridges[key]!.variables.fpcBeneficiary;
    }
  }
  if (seed.project === 'migration') {
    requireValue(Object.keys(file.bridges).join(',') === 'destination', 'migration must bind the destination bridge');
    variables.destinationBridge = file.bridges.destination;
    variables.subsidyConfig = [
      configure.targetRelayerProfit,
      configure.maxSubsidyPerOperation,
      configure.minMigratedAmount,
    ];
    variables.previousConfig = ['0', '0', '0'];
  } else if (seed.project === 'sky') {
    requireValue(
      file.bridges.sUsds && Object.keys(file.bridges).every(role => role === 'sUsds' || role === 'dai'),
      'Sky must bind sUsds and may bind dai',
    );
    variables.sUsdsBridge = file.bridges.sUsds;
    variables.daiBridge = file.bridges.dai ?? null;
    if (file.bridges.dai) {
      requireValue(
        String(seed.variables.skyDaiAddress).toLowerCase() ===
          bridges[file.bridges.dai]!.variables.underlyingAddress.toLowerCase(),
        'Sky DAI token differs from its bound bridge',
      );
      variables.daiPortal = null;
      variables.daiPortalCodeHash = null;
    }
  } else if (seed.project === 'multistep') {
    requireValue(Object.keys(file.bridges).length === 0, 'multistep binds no bridge');
    const converter = seed.variables.skyDaiUsdsAddress;
    variables.skyDaiUsds =
      converter === undefined ? null : { address: converter, codeHash: seed.variables.skyDaiUsdsCodeHash };
    delete variables.skyDaiUsdsAddress;
    delete variables.skyDaiUsdsCodeHash;
  } else if (seed.project === 'verified') {
    requireValue(Object.keys(file.bridges).join(',') === 'dai', 'verified must bind only the dai bridge');
    const dai = bridges[file.bridges.dai!]!;
    // The wallet serves a verified feature only on a bridge whose Portal checks a DepositAuth.
    requireValue(
      dai.evidence.oxide.verification,
      `feature ${id} binds bridge ${dai.id} as dai, which the bridges file lists without a verification`,
    );
    // The factory joins name-core's row of the dai bridge, so name-core lists or writes that row first.
    requireValue(
      nameCore?.rows.includes(file.bridges.dai!),
      `feature ${id} binds bridge key ${file.bridges.dai} as dai, which is not a row of the selected name-core`,
    );
    const fees = parseFees(
      { sweepTip: seed.variables.sweepTip, beneficiaryFee: seed.variables.beneficiaryFee },
      `feature ${id} fees`,
    );
    variables.sweepTip = fees.sweepTip;
    variables.beneficiaryFee = fees.beneficiaryFee;
    variables.forwardingTable = nameCore!.forwardingTable;
    variables.lastForwardingRow = nameCore!.lastForwardingRow;
    variables.daiBridge = file.bridges.dai;
    variables.written = await verifiedFactoryWritten(
      nameCore!.live,
      pins.depositSIPAFactory?.address,
      { token: dai.variables.underlyingAddress.toLowerCase(), portal: dai.variables.portal.toLowerCase() },
      fees,
    );
  } else requireValue(Object.keys(file.bridges).join(',') === 'dai', `${seed.project} must bind the dai bridge`);
  return {
    project: seed.project,
    variables,
    evidence: {
      id,
      seed,
      previous: current?.ref ?? null,
      pins,
      configure,
    },
  };
}
