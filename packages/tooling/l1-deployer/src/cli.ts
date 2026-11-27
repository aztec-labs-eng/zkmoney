import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { composeDeployment } from './composer/compose_deployment.js';
import { copyOxideManifest, publishDeploymentManifest } from './composer/publish_deployment_manifest.js';
import { checkRootPlan } from './deployment/check_root_plan.js';
import { prepareRoot, prepareRootBindings, publishRootL2 } from './deployment/prepare_root_bindings.js';
import { prepareRootInputs } from './deployment/prepare_root_inputs.js';
import { runLocalRoot } from './deployment/run_local_root.js';
import { publishRootRecords } from './deployment/publish_root_records.js';
import { root, subprocesses } from './lib/commands.js';
import { selectL2 } from './lib/l2.js';
import { fundL1Key, fundL2Account } from './lib/operations_funder.js';
import { fetchCatalogObject, publishCatalogArtifact } from './lib/s3_catalog_store.js';
import { unitIdCommand } from './lib/unit_id.js';
import { rememberPointers } from './lib/unit_record.js';
import { loadAwsParams } from './load_aws_params.js';
import { publishNamesPlan } from './names/common.js';
import { namesSmoke } from './names/names_smoke.js';
import { convertOxideRecords, exportOxideRecords, importOxideRecords } from './operations/adopt_oxide_records.js';
import { ensCutover } from './operations/ens_cutover.js';
import { freezePortals } from './operations/freeze_portals.js';
import { fundMigrationSubsidies } from './operations/fund_migration_subsidies.js';
import { verifyEtherscan } from './operations/verify_etherscan.js';
import { checkRelayerInputs, prepareRelayer } from './relayer/prepare_relayer.js';
import { publishVerifiedRelayer } from './relayer/publish_relayer.js';
import { publishRelayerImage } from './relayer/publish_relayer_image.js';
import { checkRelayer, checkRelayerSecrets, startRelayer } from './relayer/relayer_runtime.js';
import { buildL1NameRegistrationContracts } from './resolver/build_l1_name_registration_contracts.js';
import { buildL1ResolverContracts } from './resolver/build_l1_resolver_contracts.js';
import { buildL1StealthDepositContracts } from './resolver/build_l1_stealth_deposit_contracts.js';
import { checkResolverBootstrap } from './resolver/check_resolver_bootstrap.js';
import { prepareAccounts, publishAccounts } from './names/accounts.js';
import { importLegacyKeys } from './names/import_legacy_keys.js';
import {
  namesPlanInputs,
  namesResumedPlanInputs,
  publishNamesPlan,
  reviewNamesPlan,
  verifyNamesRepeatPlan,
} from './names/common.js';
import { prepareNameCore, publishNameCore, setNameCoreRows } from './names/name_core.js';
import { currentBridgeRefs } from './names/row_bridges.js';
import { prepareForwardingTable, publishForwardingTable } from './forwarding_table/forwarding_table.js';
import { namesSmoke } from './names/names_smoke.js';
import { checkOperatorRuntimeCommand } from './resolver/check_operator_runtime.js';
import { checkResolverBootstrap } from './resolver/check_resolver_bootstrap.js';
import {
  prepareFoundation,
  prepareOperator,
  publishOperator,
  publishOperatorBootstrap,
  publishOperatorImage,
  readOperatorImage,
  setOperatorEntry,
  verifyOperatorBootstrap,
} from './resolver/operator.js';
import { publishResolverImage } from './resolver/publish_resolver_image.js';
import { readResolverOperatorAccount } from './resolver/read_resolver_operator_account.js';
import { writeResolverDbUrl } from './resolver/write_resolver_db_url.js';
import { seedAwsParams } from './seed_aws_params.js';

// The commands of zk.money's Oxide periphery deployer: oxide's deployer CLI at c6806ecc without the commands of the
// bridges, the bridge factory and the TEE fleet, which Oxide keeps.
const commands: Record<string, (args: string[]) => unknown | Promise<unknown>> = {
  freeze_portals: freezePortals,
  ens_cutover: ensCutover,
  fund_migration_subsidies: fundMigrationSubsidies,
  export_oxide_records: exportOxideRecords,
  convert_oxide_records: convertOxideRecords,
  import_oxide_records: importOxideRecords,
  verify_etherscan: verifyEtherscan,
  load_aws_params: loadAwsParams,
  seed_aws_params: seedAwsParams,
  prepare_root_inputs: prepareRootInputs,
  run_local_root: runLocalRoot,
  publish_root_l2: publishRootL2,
  prepare_root_bindings: prepareRootBindings,
  prepare_root: prepareRoot,
  publish_root_records: publishRootRecords,
  check_root_plan: checkRootPlan,
  check_resolver_bootstrap: checkResolverBootstrap,
  check_operator_runtime: checkOperatorRuntimeCommand,
  compose_deployment: composeDeployment,
  copy_oxide_manifest: copyOxideManifest,
  publish_deployment_manifest: publishDeploymentManifest,
  write_resolver_db_url: writeResolverDbUrl,
  deploy_l2_broadcaster: async args => (await import('./channel/deploy_l2_broadcaster.js')).deployL2Broadcaster(args),
  derive_claim_fpc_address: async args =>
    (await import('./bridge/derive_claim_fpc_address.js')).deriveClaimFpcAddressCommand(args),
  claim_fpc_password_hash: async args =>
    (await import('./bridge/derive_claim_fpc_address.js')).claimFpcPasswordHashCommand(args),
  names_smoke: namesSmoke,
  read_resolver_operator_account: readResolverOperatorAccount,
  publish_names_plan: publishNamesPlan,
  prepare_accounts: prepareAccounts,
  publish_accounts: publishAccounts,
  import_legacy_keys: importLegacyKeys,
  prepare_name_core: prepareNameCore,
  set_name_core_rows: setNameCoreRows,
  publish_name_core: publishNameCore,
  current_bridge_refs: currentBridgeRefs,
  current_feature_refs: currentFeatureRefs,
  feature_pins: featurePinsCommand,
  prepare_feature_inputs: prepareFeatureInputs,
  publish_feature: publishFeature,
  prepare_forwarding_table: prepareForwardingTable,
  publish_forwarding_table: publishForwardingTable,
  prepare_operator: prepareOperator,
  prepare_foundation: prepareFoundation,
  read_operator_image: readOperatorImage,
  set_operator_entry: setOperatorEntry,
  publish_operator: publishOperator,
  publish_operator_image: publishOperatorImage,
  publish_operator_bootstrap: publishOperatorBootstrap,
  verify_operator_bootstrap: verifyOperatorBootstrap,
  fetch_catalog_object: fetchCatalogObject,
  publish_catalog_artifact: publishCatalogArtifact,
  fund_l1_key: fundL1Key,
  fund_l2_account: fundL2Account,
  publish_resolver_image: publishResolverImage,
  relayer_prepare: prepareRelayer,
  relayer_check_inputs: checkRelayerInputs,
  relayer_check_secrets: checkRelayerSecrets,
  relayer_publish_image: publishRelayerImage,
  relayer_publish_verified: publishVerifiedRelayer,
  relayer_start: startRelayer,
  relayer_check: checkRelayer,
  select_l2: selectL2,
  unit_id: unitIdCommand,
};

const shellCommands: Record<string, { interpreter: 'bash' | 'sh'; group: string }> = {
  bootstrap_resolver_foundation: { interpreter: 'bash', group: 'resolver' },
  read_resolver_foundation: { interpreter: 'bash', group: 'resolver' },
  apply_resolver_runtime: { interpreter: 'bash', group: 'resolver' },
  configure_resolver_db_url: { interpreter: 'bash', group: 'resolver' },
  build_resolver_image: { interpreter: 'bash', group: 'resolver' },
  run_deployment_root: { interpreter: 'bash', group: 'etherplan' },
  run_etherplan: { interpreter: 'bash', group: 'etherplan' },
};

const available = [...Object.keys(commands), ...Object.keys(shellCommands)].sort().join(', ');

const [command, ...args] = process.argv.slice(2);
if (command === 'help' && args.length === 0) {
  console.log(`usage: pnpm --filter @obsidion/l1-deployer deploy COMMAND [ARGS]\ncommands: ${available}`);
} else if (!command || (!commands[command] && !shellCommands[command])) {
  console.error(`usage: pnpm --filter @obsidion/l1-deployer deploy COMMAND [ARGS]\ncommands: ${available}`);
  process.exitCode = 2;
} else if (shellCommands[command]) {
  const { group, interpreter } = shellCommands[command];
  const script = path.join(root, 'bash', group, `${command}.sh`);
  const result = spawnSync(interpreter, [script, ...args], { cwd: root, stdio: 'inherit' });
  if (result.error) console.error(`${command}: ${result.error.message}`);
  process.exitCode = result.status ?? 1;
} else {
  const started = Date.now();
  rememberPointers();
  try {
    await commands[command]!(args);
  } catch (error) {
    console.error(`${command}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  } finally {
    // Where the time of the command went. It goes to stderr, because callers read stdout as data.
    console.error(`timing ${JSON.stringify({ command, ms: Date.now() - started, subprocesses })}`);
  }
}
