import { L1ContractsNames } from '@aztec-labs/ethereum/l1-contract-addresses';
import { Agent } from '@aztec-labs/foundation/json-rpc/undici';
import { EmbeddedWallet } from '@aztec-labs/wallets/embedded';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';

import { oxideDeployment, readBridgesFile } from '../bridge/bridges_file.js';
import { claimFpcPasswordHash } from '../bridge/derive_claim_fpc_address.js';
import { portalBindings } from '../bridge/prepare_bridge_inputs.js';
import { environmentBridgesFile } from '../composer/compose_deployment.js';
import {
  playgroundBridgeSeed,
  playgroundContractApproval,
  playgroundSeeds,
  playgroundSelection,
  requirePlaygroundSourceAuthority,
} from '../deployment/playground_recipe.js';
import { rootBridgesFile, rootPortalOwner } from '../deployment/prepare_root_inputs.js';
import { l1Rpc, l2Node, requirePlaygroundNodeL2, selectL2 } from '../lib/l2.js';
import { repoRoot } from '../lib/commands.js';
import { peripheryContextCommand } from '../lib/periphery_command.js';
import { playgroundPeriphery } from '../lib/periphery_context.js';
import { catalogPath, parseCatalogRef } from '../lib/s3_catalog_store.js';
import { peripheryStateKey, targetPath } from '../lib/targets.js';
import { etherplanMixer } from '../lib/unit_id.js';

const owner = '0x5ee9e77baa272deeb932edd917ede5457195b1a0';
const ownerChecksummed = '0x5ee9E77BAA272dEEb932EDd917EDE5457195B1a0';
const portal = '0xa9604f4c0f27937d9e8d2534308f104b8f625afd';
const portalChecksummed = '0xa9604F4C0f27937D9e8D2534308F104b8f625afd';

function bridgesFile(listed: { portalOwner: string; portal: string }) {
  const address = (digit: string) => `0x${digit.repeat(40)}`;
  const bytes32 = (digit: string) => `0x${digit.repeat(64)}`;
  return {
    schemaVersion: '5',
    deployments: [
      {
        deploymentId: 'dep-v1',
        label: 'v6.0.0',
        chainId: '11155111',
        rollupVersion: '679261766',
        teeRegistry: address('1'),
        portalFactory: address('2'),
        portalOwner: listed.portalOwner,
        certManager: address('3'),
        nitroValidator: address('4'),
        pcr0: 'a'.repeat(96),
        enclaveUrl: 'https://enclave.example',
        bridges: [
          {
            key: 'dai',
            bridgeId: 'brg-dai-v1',
            deployedAtBlock: '12204593',
            underlying: address('5'),
            underlyingCodeHash: bytes32('6'),
            portal: listed.portal,
            portalCodeHash: bytes32('7'),
            l2Token: bytes32('8'),
            l2TokenImmutables: {
              maxNoteAmount: '5166000000000000000000',
              name: 'Test DAI',
              symbol: 'DAI',
              decimals: 18,
            },
            proverSubsidy: address('9'),
            firstProverProofSubmitter: address('a'),
            frozenNotesRefundVerifier: address('b'),
            frozenDepositsRefundVerifier: address('c'),
            unprocessedDepositRefundVerifier: address('d'),
            frozenNotesRefundVkSha256: 'e'.repeat(64),
            frozenDepositsRefundVkSha256: 'f'.repeat(64),
            unprocessedDepositRefundVkSha256: '0'.repeat(64),
          },
        ],
      },
    ],
  };
}

function parsed(listed: { portalOwner: string; portal: string }) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bridges-file-'));
  try {
    const file = path.join(directory, 'releases.json');
    writeFileSync(file, JSON.stringify(bridgesFile(listed)));
    return oxideDeployment(readBridgesFile('https://oxide.example/bridges/releases.json', file), 'dep-v1');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const upper = (value: string) => `0x${value.slice(2).toUpperCase()}`;

function stagePlayground(t: TestContext) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'playground-source-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const approval = JSON.parse(readFileSync(path.join(repoRoot, 'targets/playground-sources/global-dev.json'), 'utf8'));
  const [sample] = bridgesFile({ portalOwner: owner, portal }).deployments;
  const susds = {
    ...sample!.bridges[0]!,
    key: 'susds',
    bridgeId: 'brg-susds-v1',
    portal: `0x${'c'.repeat(40)}`,
    underlying: `0x${'d'.repeat(40)}`,
    l2TokenImmutables: { ...sample!.bridges[0]!.l2TokenImmutables, name: 'Test sUSDS', symbol: 'sUSDS' },
  };
  const entry = { ...sample!, deploymentType: 'oxide-bridge', bridges: [...sample!.bridges, susds] };
  const bytes = Buffer.from(`${JSON.stringify({ schemaVersion: '5', deployments: [entry] })}\n`);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const snapshot = path.join(directory, `bridge-${digest}.json`);
  writeFileSync(snapshot, bytes);
  const source = {
    ...approval,
    deploymentId: entry.deploymentId,
    primaryPortal: portal,
    rollupVersion: entry.rollupVersion,
    bridges: entry.bridges.map(({ key, portal, bridgeId }) => ({ key, portal, bridgeId })),
    snapshot: { file: path.basename(snapshot), sha256: digest },
  };
  const stage = (name: string, changed: Record<string, unknown> = {}) => {
    const scope = `plyg-${name}`;
    const file = path.join(directory, `${scope}.json`);
    const prefix = `/obsidion/plyg/deployments/${name}`;
    writeFileSync(file, JSON.stringify({
      destination: {
        environment: 'playground',
        target: `playground/${name}`,
        deployment: name,
        scope,
        profilePrefix: scope,
        generation: 'v6',
        awsAccountId: '537528034684',
        awsRegion: 'eu-west-2',
        domain: `${name}.plyg.zk.money`,
        cdnDomain: `cdn.${name}.plyg.zk.money`,
        resolverDomain: `resolver-${name}.plyg.zk.money`,
        ssmPrefix: prefix,
        peripherySsmPrefix: `${prefix}/periphery/`,
        terraformRoot: 'playground/app',
        stateBucket: 'zkmoney-tfstate-dev',
        stateKey: `iac/envs/plyg/deployments/${name}/terraform.tfstate`,
      },
      source: { ...source, ...changed },
      policy: { relayer: 'shared', resolverRequired: true, peripheryRecipe: { name: 'zk-money', walletBridgeKeys: ['dai', 'susds'] } },
    }));
    process.env.PERIPHERY_RESOLVED_TARGET = file;
    return scope;
  };
  const variables = [
    'PERIPHERY_RESOLVED_TARGET', 'OXIDE_BRIDGES_FILE', 'ETH_RPC_URL', 'PATH', 'TARGET_ENVIRONMENT',
    'AZTEC_NODE_URL', 'PLAYGROUND_DEPLOY_AZTEC_NODE', 'GITHUB_ENV',
  ] as const;
  const before = variables.map(name => [name, process.env[name]] as const);
  t.after(() => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  delete process.env.PERIPHERY_RESOLVED_TARGET;
  return { stage, bytes, digest, directory, snapshot, source };
}

test('one reviewed recipe creates scoped units and one reusable ClaimFPC for the two pinned wallet rows', async t => {
  const { stage } = stagePlayground(t);
  const scope = stage('alpha');
  const context = playgroundPeriphery(scope)!;
  const deployment = oxideDeployment(rootBridgesFile(scope), context.source.deploymentId);
  const selection = playgroundSelection(context);
  const persistedHash = await claimFpcPasswordHash('offline test password');
  const first = await playgroundSeeds(context, deployment, persistedHash);
  assert.deepEqual(await playgroundSeeds(context, deployment, persistedHash), first);
  assert.deepEqual(selection.bridges, { dai: 'brg-dai-plyg-alpha', susds: 'brg-susds-plyg-alpha' });
  assert.equal(deployment.bridges.dai!.bridgeId, 'brg-dai-v1');
  assert.throws(
    () => requirePlaygroundSourceAuthority(deployment, context.source.contractDeployments, context.source.l1RpcUrl),
    /Portal authority is not approved/,
  );
  assert.equal(first.nameCore.seed.feeTokenAddress, deployment.bridges.dai!.underlying);
  assert.deepEqual(Object.keys(first.nameCore.seed.sweepFees.deposit!), ['dai', 'susds']);
  assert.deepEqual(first.fees.seed.claimFpc, first.claimFpc);
  const sourceApproval = {
    portalOwner: deployment.portalOwner,
    portalFactory: deployment.portalFactory,
    rollupVersion: deployment.rollupVersion,
    portalFactoryCodeHash: `0x${'1'.repeat(64)}`,
    caps: { txAmountCap: '5166000000000000000000', rate: '1', globalLimit: '100000000000000000000000' },
  };
  const otherSource = {
    ...deployment,
    deploymentId: 'dep-v2',
    portalFactory: `0x${'2'.repeat(40)}`,
    portalOwner: `0x${'3'.repeat(40)}`,
  };
  const approvals = {
    [deployment.deploymentId]: sourceApproval,
    [otherSource.deploymentId]: {
      ...sourceApproval,
      portalFactory: otherSource.portalFactory,
      portalOwner: otherSource.portalOwner,
      caps: { ...sourceApproval.caps, rate: '2' },
    },
  };
  const caps = playgroundContractApproval(deployment, approvals).caps;
  const alternate = playgroundContractApproval(otherSource, approvals);
  assert.equal(alternate.owner, otherSource.portalOwner);
  assert.equal(alternate.caps.rate, '2');
  assert.throws(
    () => playgroundContractApproval({ ...otherSource, portalOwner: deployment.portalOwner }, approvals),
    /not approved/,
  );
  const bridge = playgroundBridgeSeed(
    deployment.bridges.susds!,
    deployment.rollupVersion,
    selection.bridgeFactory,
    caps,
  );
  const otherBridge = playgroundBridgeSeed(
    otherSource.bridges.susds!,
    otherSource.rollupVersion,
    selection.bridgeFactory,
    alternate.caps,
  );
  assert.equal(bridge.deployment.rate, '1');
  assert.equal(otherBridge.deployment.rate, '2');
  assert.equal(otherBridge.deployment.withdrawalFee, bridge.deployment.withdrawalFee);
  assert.equal(bridge.deployment.underlyingAddress, deployment.bridges.susds!.underlying);
  assert.equal(bridge.deployment.withdrawalSubsidyEnabled, false);
  assert.equal(bridge.policies.pricing.maxSubsidyPerWithdrawal, '0');

  const other = playgroundPeriphery(stage('beta'))!;
  const second = await playgroundSeeds(other, deployment, persistedHash);
  assert.notEqual(playgroundSelection(other).fees, selection.fees);
  assert.notEqual(second.claimFpc.salt, first.claimFpc.salt);
  assert.notEqual(second.beneficiary, first.beneficiary);
  const changedPassword = await playgroundSeeds(
    context,
    deployment,
    await claimFpcPasswordHash('another offline password'),
  );
  assert.equal(changedPassword.claimFpc.salt, first.claimFpc.salt);
  assert.notEqual(changedPassword.beneficiary, first.beneficiary);
});

test('root and composer share the approved playground snapshot, not a wallet override or another destination', t => {
  const { stage, bytes, digest, directory, snapshot, source } = stagePlayground(t);
  const bin = path.join(directory, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'aws'), `#!/usr/bin/env bash
case "$1 $2 $4" in
  'sts get-caller-identity eu-west-2') echo '{"Account":"537528034684"}' ;;
  'ssm get-parameter /obsidion/plyg/facts/foundation')
    cat <<'JSON'
{"Parameter":{"Value":"{\\"etherplan\\":{\\"table_name\\":\\"test-table\\",\\"bucket\\":\\"test-bucket\\",\\"kms_key_arn\\":\\"arn:aws:kms:eu-west-2:537528034684:key/00000000-0000-0000-0000-000000000000\\"}}"}}
JSON
    ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  const configurations: unknown[] = [];
  const log = t.mock.method(console, 'log', (value: string) => configurations.push(JSON.parse(value)));
  assert.throws(() => rootBridgesFile('plyg-migr-a'), /PERIPHERY_RESOLVED_TARGET is required/);
  process.env.OXIDE_BRIDGES_FILE = path.join(directory, 'wallet-override.json');
  process.env.ETH_RPC_URL = 'https://wallet-override.example';
  const a = stage('migr-a');
  const binding = { url: source.bridgeManifestUrl, sha256: digest, file: path.join(directory, 'not-the-snapshot.json') };
  assert.deepEqual(rootBridgesFile(a, { bridgesFile: binding }).bytes, bytes);
  assert.deepEqual(environmentBridgesFile(a), rootBridgesFile(a));
  assert.equal(l1Rpc(a), 'https://ethereum-sepolia-rpc.publicnode.com');
  assert.throws(() => environmentBridgesFile('v6-dev'), /requires a plyg-/);
  assert.throws(() => rootBridgesFile('plyg-migr-b'), /expected a run-scoped plyg-migr-b/);
  assert.throws(() => rootBridgesFile(a, { bridgesFile: { ...binding, sha256: '0'.repeat(64) } }), /differs from the bindings/);
  const pathA = catalogPath(a, `deployments/bridge/brg-v1/${digest}.json`);
  assert.equal(pathA, `playgrounds/plyg-migr-a/deployments/bridge/brg-v1/${digest}.json`);
  assert.equal(targetPath(a, 'ssmPath'), '/obsidion/plyg/deployments/migr-a/periphery');
  assert.equal(peripheryStateKey(a), 'iac/envs/plyg/deployments/migr-a/terraform.tfstate');
  assert.equal(etherplanMixer(a, 'bridge', 'brg-v1'), 'oxide/plyg-migr-a/brg-v1');
  peripheryContextCommand(['backend', a, 'deployment']);
  const b = stage('migr-b');
  assert.deepEqual(environmentBridgesFile(b).bytes, bytes);
  peripheryContextCommand(['backend', b, 'deployment']);
  log.mock.restore();
  const backend = {
    kind: 'aws',
    region: 'eu-west-2',
    tableName: 'test-table',
    bucket: 'test-bucket',
    kmsKeyId: 'arn:aws:kms:eu-west-2:537528034684:key/00000000-0000-0000-0000-000000000000',
    confirmations: 1,
  };
  assert.deepEqual(configurations, [a, b].map(environment => ({
    ...backend,
    scope: { project: 'deployment', environment, label: 'main' },
  })));
  assert.throws(() => parseCatalogRef({ path: pathA, sha256: digest }, b), /wrong environment/);
  assert.equal(etherplanMixer(b, 'bridge', 'brg-v1'), 'oxide/plyg-migr-b/brg-v1');
  stage('migr-a', { bridgeManifestUrl: 'https://wallet-override.example/releases.json' });
  assert.throws(() => rootBridgesFile(a), /does not match the approved global-dev profile/);
  stage('migr-a', { rollupVersion: '12' });
  assert.throws(() => rootBridgesFile(a), /deployment does not match the resolved source/);
  stage('migr-a', { snapshot: { ...source.snapshot, file: '../releases.json' } });
  assert.throws(() => rootBridgesFile(a), /invalid bridge snapshot file/);
  stage('migr-a');
  const target = process.env.PERIPHERY_RESOLVED_TARGET!;
  const wrongAccount = JSON.parse(readFileSync(target, 'utf8'));
  wrongAccount.destination.awsAccountId = '999999999999';
  writeFileSync(target, JSON.stringify(wrongAccount));
  assert.throws(() => rootBridgesFile(a), /resolved periphery destination does not match/);
  stage('migr-a');
  writeFileSync(snapshot, Buffer.concat([bytes, Buffer.from(' ')]));
  assert.throws(() => environmentBridgesFile(a), /bridge snapshot SHA-256 mismatch/);
  assert.throws(() => rootBridgesFile(a), /bridge snapshot SHA-256 mismatch/);
});

test('planning requires the variable file bytes pinned by the playground root inputs', t => {
  const { stage, digest, directory, snapshot, source } = stagePlayground(t);
  const environment = stage('migr-a');
  const varFile = path.join(directory, 'root.ethpvars');
  const inputs = path.join(directory, 'inputs.json');
  const variables = 'chainId = 11155111\n';
  const varFileSha256 = createHash('sha256').update(variables).digest('hex');
  const evidence = {
    environment,
    varFile,
    varFileSha256,
    externalBindings: { bridgesFile: { url: source.bridgeManifestUrl, sha256: digest, file: snapshot } },
  };
  writeFileSync(varFile, variables);
  writeFileSync(inputs, JSON.stringify(evidence));
  const printed: string[] = [];
  t.mock.method(console, 'log', (value: string) => printed.push(value));
  peripheryContextCommand(['root-inputs', environment, inputs]);
  assert.deepEqual(printed, [varFile]);
  writeFileSync(varFile, `${variables}\n`);
  assert.throws(() => peripheryContextCommand(['root-inputs', environment, inputs]), /variable file SHA-256 mismatch/);
  writeFileSync(inputs, JSON.stringify({ ...evidence, varFileSha256: undefined }));
  assert.throws(() => peripheryContextCommand(['root-inputs', environment, inputs]), /root variable file SHA-256/);
});

test('two dispatches from one bridge fixture bind periphery inputs to separate playgrounds', t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'playground-handoff-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const original = process.env.PERIPHERY_RESOLVED_TARGET;
  t.after(() => {
    if (original === undefined) delete process.env.PERIPHERY_RESOLVED_TARGET;
    else process.env.PERIPHERY_RESOLVED_TARGET = original;
  });
  const url = 'https://global-dev.oxide.dev.zk.money/v6/global-dev/bridges/releases.json';
  const sample = bridgesFile({ portalOwner: owner, portal }).deployments[0]!;
  const deployments = [
    { name: 'migr-a', id: 'dep-first', portals: [portal, `0x${'c'.repeat(40)}`] },
    { name: 'migr-b', id: 'dep-second', portals: [`0x${'d'.repeat(40)}`, `0x${'e'.repeat(40)}`] },
  ];
  const release = JSON.stringify({
    schemaVersion: '5',
    deployments: deployments.map(({ id, portals }) => ({
      ...sample,
      deploymentType: 'oxide-bridge',
      deploymentId: id,
      bridges: ['dai', 'susds'].map((key, i) => ({
        ...sample.bridges[0]!,
        key,
        bridgeId: `brg-${key}-${id.slice(4)}`,
        portal: portals[i],
      })),
    })),
  });
  const preload = path.join(directory, 'fetch.mjs');
  writeFileSync(preload, `globalThis.fetch = async url => {
    if (url !== ${JSON.stringify(url)}) throw new Error('Unexpected fetch: ' + url);
    return new Response(${JSON.stringify(release)});
  };`);
  const dispatch = ({ name, id }: (typeof deployments)[number], attempt: string) => {
    const out = path.join(directory, attempt);
    const outputs = path.join(directory, `${attempt}.outputs`);
    const scope = `plyg-${name}`;
    const result = spawnSync(
      'bash', ['packages/tooling/deployctl/bin/deployctl', 'playground', 'dispatch', out],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          NODE_OPTIONS: `--import=${preload}`,
          GITHUB_REF: 'refs/heads/main',
          GITHUB_OUTPUT: outputs,
          OPERATION: 'prepare',
          DEPLOYMENT: name,
          BRIDGE_URL: url,
          BRIDGE_DEPLOYMENT: id,
          PLYG_AWS_ACCOUNT_ID: process.env.PLYG_AWS_ACCOUNT_ID,
          PLYG_AWS_REGION: process.env.PLYG_AWS_REGION,
          PLYG_STATE_BUCKET: process.env.PLYG_STATE_BUCKET,
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const target = path.join(out, `${scope}.json`);
    const bytes = readFileSync(target);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    assert.equal(readFileSync(outputs, 'utf8').split('\n')[0], `sha256=${sha256}`);
    return { target, bytes, scope, sha256 };
  };

  const [a, b] = deployments.map(spec => {
    const artifact = dispatch(spec, spec.name);
    process.env.PERIPHERY_RESOLVED_TARGET = artifact.target;
    const context = playgroundPeriphery(artifact.scope)!;
    const bridge = rootBridgesFile(artifact.scope);
    const selected = oxideDeployment(bridge, context.source.deploymentId);
    assert.equal(selected.deploymentId, spec.id);
    assert.deepEqual(Object.values(selected.bridges).map(row => row.portal.toLowerCase()), spec.portals);
    assert.equal(context.destination.resolverDomain, `resolver-${spec.name}.plyg.zk.money`);
    assert.equal(peripheryStateKey(artifact.scope), `iac/envs/plyg/deployments/${spec.name}/terraform.tfstate`);
    assert.equal(targetPath(artifact.scope, 'ssmPath'), `/obsidion/plyg/deployments/${spec.name}/periphery`);
    assert.equal(bridge.bytes.toString(), release);

    const varFile = path.join(directory, `${spec.name}.ethpvars`);
    const vars = `daiPortal = "${spec.portals[0]}"\n`;
    writeFileSync(varFile, vars);
    const inputs = path.join(directory, `${spec.name}.inputs.json`);
    writeFileSync(inputs, JSON.stringify({
      environment: artifact.scope,
      varFile,
      varFileSha256: createHash('sha256').update(vars).digest('hex'),
      externalBindings: { bridgesFile: { url: bridge.url, sha256: bridge.sha256 } },
    }));
    const printed = t.mock.method(console, 'log', () => {});
    peripheryContextCommand(['root-inputs', artifact.scope, inputs]);
    assert.equal(printed.mock.calls[0]?.arguments[0], varFile);
    printed.mock.restore();
    return { ...artifact, inputs };
  });
  assert.notEqual(a!.sha256, b!.sha256);
  assert.throws(() => peripheryContextCommand(['root-inputs', b!.scope, a!.inputs]), /another periphery destination/);
  assert.deepEqual(dispatch(deployments[0]!, 'retry').bytes, a!.bytes);
});

test('preflight and commands authenticate at the protected deploy endpoint without exporting it', async t => {
  const { stage, source, directory } = stagePlayground(t);
  const environment = stage('migr-a');
  process.env.TARGET_ENVIRONMENT = environment;
  process.env.AZTEC_NODE_URL = 'https://wallet-override.example/';
  process.env.PLAYGROUND_DEPLOY_AZTEC_NODE = JSON.stringify({ apiKey: 'test-key' });
  assert.throws(() => l2Node(), /invalid PLAYGROUND_DEPLOY_AZTEC_NODE.url/);
  const protectedUrl = 'https://deploy.example/aztec/test-path-token';
  process.env.PLAYGROUND_DEPLOY_AZTEC_NODE = JSON.stringify({ url: protectedUrl, apiKey: 'test-key' });
  const rollup = `0x${'1'.repeat(40)}`;
  const l2 = { rollup, rollupVersion: source.rollupVersion };
  let registry = source.l1.registryAddress;
  let redirect = false;
  const destinations: string[] = [];
  t.mock.method(Agent.prototype, 'request', (async (request: {
    origin: string;
    path: string;
    headers: string[];
    body: Buffer;
  }) => {
    destinations.push(`${request.origin}${request.path}`);
    assert.equal(request.headers[request.headers.indexOf('x-api-key') + 1], 'test-key');
    const [{ id }] = JSON.parse(request.body.toString());
    const l1ContractAddresses = Object.fromEntries(L1ContractsNames.map(name => [name, rollup]));
    const body = {
      jsonrpc: '2.0',
      id,
      result: {
        nodeVersion: 'test',
        l1ChainId: 11155111,
        rollupVersion: Number(l2.rollupVersion),
        l1ContractAddresses: { ...l1ContractAddresses, registryAddress: registry },
        protocolContractAddresses: Object.fromEntries(
          ['classRegistry', 'feeJuice', 'instanceRegistry', 'multiCallEntrypoint'].map(name => [name, `0x${'0'.repeat(63)}1`]),
        ),
        realProofs: true,
        txsLimits: { gas: { daGas: 1, l2Gas: 1 } },
      },
    };
    return {
      statusCode: redirect ? 307 : 200,
      headers: redirect ? { location: 'https://wallet-override.example/' } : {},
      body: { text: async () => JSON.stringify([body]) },
    };
  }) as unknown as typeof Agent.prototype.request);
  await requirePlaygroundNodeL2(environment, l2);
  const { publishL2Broadcaster } = await import('../channel/deploy_l2_broadcaster.js');
  t.mock.method(EmbeddedWallet, 'create', async (node: ReturnType<typeof l2Node>) => {
    const info = await node.getNodeInfo();
    assert.equal(info.l1ContractAddresses.registryAddress.toString().toLowerCase(), registry);
    throw new Error('verified command client, no deployment');
  });
  await assert.rejects(publishL2Broadcaster('chn-v1'), /verified command client, no deployment/);
  const cast = path.join(directory, 'cast');
  writeFileSync(cast, `#!/usr/bin/env bash\n[[ $1 == call ]] || exit 2\nprintf '%s\\n' ${rollup}\n`, { mode: 0o755 });
  process.env.PATH = `${directory}${path.delimiter}${process.env.PATH}`;
  process.env.GITHUB_ENV = path.join(directory, 'github-env');
  writeFileSync(process.env.GITHUB_ENV, 'EXISTING=value\n');
  const output: string[] = [];
  const diagnostics: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  t.mock.method(console, 'error', (line: string) => diagnostics.push(line));
  await selectL2(['--rollup-version', l2.rollupVersion]);
  await selectL2(['--github-env', '--rollup-version', l2.rollupVersion]);
  assert.deepEqual(output, [`export ROLLUP_VERSION='${l2.rollupVersion}'`]);
  assert.equal(readFileSync(process.env.GITHUB_ENV, 'utf8'), `EXISTING=value\nROLLUP_VERSION=${l2.rollupVersion}\n`);
  assert.deepEqual(diagnostics, Array<string>(2).fill(`ROLLUP_VERSION: ${l2.rollupVersion}`));
  registry = `0x${'2'.repeat(40)}`;
  await assert.rejects(requirePlaygroundNodeL2(environment, l2), /does not serve the source Registry/);
  redirect = true;
  await assert.rejects(l2Node().getNodeInfo(), /307/);
  assert.deepEqual(destinations, Array<string>(6).fill(protectedUrl));
});

// Etherplan hashes constructor inputs as strings, so a root variable from the bridges file takes the form that Oxide's
// root recorded: the Portal owner from Oxide's lowercase variable, the Portal from Etherplan's EIP-55 CREATE2 address.
test('the root takes the Portal owner in lowercase and the Portal in EIP-55, whatever case the bridges file lists', () => {
  for (const listed of [
    { portalOwner: ownerChecksummed, portal },
    { portalOwner: owner, portal: portalChecksummed },
    { portalOwner: upper(owner), portal: upper(portal) },
  ]) {
    const deployment = parsed(listed);
    assert.equal(deployment.portalOwner, owner);
    assert.equal(deployment.bridges.dai!.portal, portalChecksummed);
    assert.equal(portalBindings(deployment.bridges).dai!.portal, portalChecksummed);
  }
});

// Oxide's root took the Portal owner from its bridge factory, which recorded the PORTAL_OWNER param as written:
// lowercase on v6-dev and v6-staging, EIP-55 on v6-prod.
test("the root takes the Portal owner in the case of PORTAL_OWNER, and only for the bridges file's owner", () => {
  const previous = process.env.PORTAL_OWNER;
  try {
    for (const param of [owner, ownerChecksummed]) {
      process.env.PORTAL_OWNER = param;
      assert.equal(rootPortalOwner(parsed({ portalOwner: ownerChecksummed, portal }).portalOwner), param);
    }
    process.env.PORTAL_OWNER = `0x${'1'.repeat(40)}`;
    assert.throws(() => rootPortalOwner(owner), /is not the bridges file's Portal owner/);
    delete process.env.PORTAL_OWNER;
    assert.throws(() => rootPortalOwner(owner), /PORTAL_OWNER/);
  } finally {
    if (previous === undefined) delete process.env.PORTAL_OWNER;
    else process.env.PORTAL_OWNER = previous;
  }
});
