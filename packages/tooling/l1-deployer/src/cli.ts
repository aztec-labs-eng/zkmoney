import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { composeDeployment } from './composer/compose_deployment.js';
import { publishDeploymentManifest } from './composer/publish_deployment_manifest.js';
import { checkRootPlan } from './deployment/check_root_plan.js';
import {
  preparePlaygroundRoot,
  prepareRoot,
  prepareRootBindings,
  publishRootL2,
} from './deployment/prepare_root_bindings.js';
import { prepareRootInputs } from './deployment/prepare_root_inputs.js';
import { runLocalRoot } from './deployment/run_local_root.js';
import { publishRootRecords } from './deployment/publish_root_records.js';
import { root } from './lib/commands.js';
import { selectL2 } from './lib/l2.js';
import { peripheryContextCommand } from './lib/periphery_command.js';
import { fundL1Key, fundL2Account } from './lib/operations_funder.js';
import { fetchCatalogObject, publishCatalogArtifact } from './lib/s3_catalog_store.js';
import { unitIdCommand } from './lib/unit_id.js';
import { rememberPointers } from './lib/unit_record.js';
import { loadAwsParams } from './load_aws_params.js';
import { publishNamesPlan } from './names/common.js';
import { namesSmoke } from './names/names_smoke.js';
import { ensCutover } from './operations/ens_cutover.js';
import { freezePortals } from './operations/freeze_portals.js';
import { fundMigrationSubsidies } from './operations/fund_migration_subsidies.js';
import { verifyEtherscan } from './operations/verify_etherscan.js';
import { checkRelayerInputs, prepareRelayer } from './relayer/prepare_relayer.js';
import { checkPlaygroundRelayerInputs, checkPlaygroundReservation, reconcilePlaygroundRelayer } from './relayer/playground_reconcile.js';
import { publishVerifiedRelayer } from './relayer/publish_relayer.js';
import { publishRelayerImage } from './relayer/publish_relayer_image.js';
import { checkRelayer, checkRelayerSecrets, startRelayer } from './relayer/relayer_runtime.js';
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
  verify_etherscan: verifyEtherscan,
  load_aws_params: loadAwsParams,
  seed_aws_params: seedAwsParams,
  prepare_root_inputs: prepareRootInputs,
  run_local_root: runLocalRoot,
  publish_root_l2: publishRootL2,
  prepare_root_bindings: prepareRootBindings,
  prepare_root: prepareRoot,
  prepare_playground_root: preparePlaygroundRoot,
  publish_root_records: publishRootRecords,
  check_root_plan: checkRootPlan,
  check_resolver_bootstrap: checkResolverBootstrap,
  check_operator_runtime: checkOperatorRuntimeCommand,
  compose_deployment: composeDeployment,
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
  relayer_playground_reconcile: reconcilePlaygroundRelayer,
  relayer_playground_check_inputs: checkPlaygroundRelayerInputs,
  relayer_playground_check_reservation: checkPlaygroundReservation,
  relayer_check_inputs: checkRelayerInputs,
  relayer_check_secrets: checkRelayerSecrets,
  relayer_publish_image: publishRelayerImage,
  relayer_publish_verified: publishVerifiedRelayer,
  relayer_start: startRelayer,
  relayer_check: checkRelayer,
  select_l2: selectL2,
  periphery_context: peripheryContextCommand,
  unit_id: unitIdCommand,
};

const shellCommands: Record<string, { interpreter: 'bash' | 'sh'; group: string }> = {
  bootstrap_resolver_foundation: { interpreter: 'bash', group: 'resolver' },
  read_resolver_foundation: { interpreter: 'bash', group: 'resolver' },
  apply_resolver_runtime: { interpreter: 'bash', group: 'resolver' },
  configure_resolver_db_url: { interpreter: 'bash', group: 'resolver' },
  build_resolver_image: { interpreter: 'bash', group: 'resolver' },
  run_deployment_root: { interpreter: 'bash', group: 'etherplan' },
  plan_playground_root: { interpreter: 'bash', group: 'etherplan' },
  run_etherplan: { interpreter: 'bash', group: 'etherplan' },
};

const available = [...Object.keys(commands), ...Object.keys(shellCommands)].sort().join(', ');

const [command, ...args] = process.argv.slice(2);
const playground =
  process.env.PERIPHERY_RESOLVED_TARGET !== undefined ||
  process.env.TARGET_ENVIRONMENT?.startsWith('plyg-') ||
  process.env.ETHP_WORKSPACE?.startsWith('plyg-') ||
  args.some(arg => arg.startsWith('plyg-'));
if (
  playground &&
  (command === 'prepare_playground_root' ||
    command === 'plan_playground_root' ||
    command === 'prepare_root' ||
    command === 'prepare_root_bindings' ||
    command === 'prepare_root_inputs' ||
    command === 'check_root_plan' ||
    ((command === 'run_deployment_root' || command === 'run_etherplan') && args[0] === 'plan'))
) {
  for (const key of [
    'CLAIM_FPC_PASSWORD',
    'NAMED_SIGNER_PRIVATE_KEYS',
    'DEPLOYER_PRIVATE_KEYS',
    'DEPLOYER_PRIVATE_KEY',
    'OWNER_PRIVATE_KEY',
    'PORTAL_OWNER_KEYSTORE_JSON',
    'PORTAL_OWNER_KEYSTORE_PASSWORD',
    'NAME_OWNER_KEYSTORE_JSON',
    'NAME_OWNER_KEYSTORE_PASSWORD',
    'OWNER_KEYSTORE_JSON',
    'OWNER_KEYSTORE_PASSWORD',
  ])
    delete process.env[key];
}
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
  rememberPointers();
  try {
    await commands[command]!(args);
  } catch (error) {
    console.error(`${command}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
