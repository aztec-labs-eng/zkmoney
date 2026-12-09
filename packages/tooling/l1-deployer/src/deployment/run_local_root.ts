import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Abi, type Hex, concat, createPublicClient, encodeDeployData, http, keccak256, toHex } from 'viem';
import { privateKeyToAddress } from 'viem/accounts';

import type { OxideBridge } from '../bridge/bridges_file.js';
import { claimFpcPasswordHash } from '../bridge/derive_claim_fpc_address.js';
import { parseSeedDocument } from '../bridge/parse_bridge_seed.js';
import { type RootCommon, bridgeInputs } from '../bridge/prepare_bridge_inputs.js';
import { withPinFork } from '../feature/feature_pins.js';
import { type ClaimFpcSeed, feesInputs, feesJar } from '../fees/fees.js';
import { forwardingTableInputs } from '../forwarding_table/forwarding_table.js';
import { deploymentAztecNode } from '../lib/aztec_node.js';
import {
  address,
  bytes32,
  contractPins,
  l1Artifacts,
  parseJson,
  record,
  requireIgnoredOutput,
  requireValue,
  root,
  run,
  stringField,
} from '../lib/commands.js';
import { registryL2 } from '../lib/l2.js';
import { etherplanMixer } from '../lib/unit_id.js';
import type { Store } from '../lib/unit_record.js';
import { accountsInputsFor } from '../names/accounts.js';
import { ethpvars, liveCodeHash, writeJson } from '../names/common.js';
import { nameCoreInputs } from '../names/name_core.js';
import { prepareOwnerCallInputs } from './owner_call_inputs.js';
import { anvilKey, measureRootPins } from './prepare_root_bindings.js';
import {
  commonVariables,
  moduleContractAddresses,
  operationExecutorRuntimeHash,
  rootResources,
} from './prepare_root_inputs.js';

const environment = 'local';
// The CREATE2 factory of every Anvil chain, which deploys the local price feed at one address per chain.
const create2Factory = '0x4e59b44847b379578588920ca78fbf26c0b4956c';
// The local ETH/USD feed of the withdrawal executors: $3,000 with 8 decimals.
const priceFeedAnswer = 3_000n * 10n ** 8n;

type UnitIds = {
  bridgeFactory: string;
  channel: string;
  accounts: string;
  forwardingTable: string;
  nameCore: string;
  fees: string;
};

// The local name core's terms and the NameRegistry's domain owner, which signs the account service's registration terms.
// Each one left out keeps v6-dev's seed or the first Anvil account.
export type LocalNameOverrides = { registrationFee?: string; registrationMin?: string; domainOwner?: string };

const usage =
  'usage: run_local_root OUTPUT_DIR LOCAL_BRIDGES_JSON [--registration-fee WEI] [--registration-min WEI] [--domain-owner ADDRESS]';

export function parseLocalRootArgs(args: string[]): {
  directory: string;
  bridgesFile: string;
  overrides: LocalNameOverrides;
} {
  const [directory, bridgesFile, ...options] = args;
  requireValue(directory && bridgesFile && !directory.startsWith('--') && !bridgesFile.startsWith('--'), usage);
  const overrides: LocalNameOverrides = {};
  const names = {
    '--registration-fee': 'registrationFee',
    '--registration-min': 'registrationMin',
    '--domain-owner': 'domainOwner',
  } as const;
  while (options.length) {
    const [flag, value] = options.splice(0, 2);
    const name = names[flag as keyof typeof names];
    requireValue(name && value !== undefined && overrides[name] === undefined, usage);
    if (name === 'domainOwner') {
      const owner = stringField(value, 'domain owner', address);
      requireValue(BigInt(owner) !== 0n, 'domain owner must not be the zero address');
      overrides.domainOwner = owner.toLowerCase();
    } else {
      const amount = stringField(value, name, /^(0|[1-9][0-9]*)$/);
      requireValue(BigInt(amount) > 0n, `${name} must be positive`);
      overrides[name] = amount;
    }
  }
  return { directory: directory!, bridgesFile: bridgesFile!, overrides };
}

// The tag of the local bridges on a chain. Overrides change it, so each set of terms gets its own units and workspace.
export function localTag(bridgesBytes: Uint8Array, genesisHash: string, overrides: LocalNameOverrides): string {
  const hash = createHash('sha256').update(bridgesBytes).update(genesisHash);
  if (Object.keys(overrides).length > 0) {
    hash.update(JSON.stringify([overrides.registrationFee, overrides.registrationMin, overrides.domainOwner]));
  }
  return hash.digest('hex').slice(0, 8);
}

type LocalBridge = {
  underlying: string;
  portal: string;
  l2Token: string;
  proverSubsidy: string;
  firstProverProofSubmitter: string;
};

// A catalog with no records, so every unit of a local run is new. A local run publishes no records.
function emptyStore(): Store {
  const none = () => {
    throw new Error('a local run has no catalog');
  };
  return { environment, fetch: none, list: () => [], publish: none, pointer: () => undefined, movePointer: none };
}

// Deploys a contract of the forge output through the CREATE2 factory, once for each chain and arguments.
function deployOnce(rpc: string, name: string, args: unknown[]): string {
  const file = path.join(l1Artifacts, `${name}.sol`, `${name}.json`);
  const artifact = record(parseJson(readFileSync(file), file), file);
  const initcode = encodeDeployData({
    abi: artifact.abi as Abi,
    bytecode: stringField(record(artifact.bytecode, `${name} bytecode`).object, `${name} init code`) as Hex,
    args,
  });
  const salt = keccak256(toHex(`oxide/${environment}/${name}`));
  const predicted = /0x[a-fA-F0-9]{40}(?![a-fA-F0-9])/.exec(
    run('cast', ['create2', '--deployer', create2Factory, '--salt', salt, '--init-code', initcode]).stdout,
  )?.[0];
  const at = stringField(predicted, `${name} address`, address);
  if (run('cast', ['code', at, '--rpc-url', rpc]).stdout.trim() === '0x') {
    run('cast', ['send', create2Factory, concat([salt, initcode]), '--private-key', anvilKey, '--rpc-url', rpc]);
  }
  requireValue(run('cast', ['code', at, '--rpc-url', rpc]).stdout.trim() !== '0x', `${name} was not deployed`);
  return at.toLowerCase();
}

// The local environment of the chain: a profile with its L1 and Registry, and the app seeds of its bridges. The name
// core lists every bridge on the forwarding table, and the bridge `feeKey` pays name fees. The name-core seed takes
// v6-dev's terms and sweep gas ceilings, fees for tokens with 18 decimals, and a deposit config of 0 for each row,
// unless the overrides give its terms, and it takes that bridge's token as its fee token.
function writeLocalEnvironment(
  directory: string,
  ids: UnitIds,
  chain: { chainId: number; genesisHash: string; registryAddress: string; registryCodeHash: string },
  bridges: Record<string, LocalBridge & { underlyingCodeHash: string }>,
  feeKey: string,
  overrides: LocalNameOverrides,
): void {
  const profiles = path.join(directory, 'profiles');
  const seeds = path.join(directory, 'deployments/seeds', environment);
  for (const dir of [profiles, ...['forwarding-tables', 'name-cores', 'fees'].map(kind => path.join(seeds, kind))]) {
    mkdirSync(dir, { recursive: true });
  }
  writeJson(path.join(profiles, `${environment}.json`), {
    accountId: '000000000000',
    region: 'eu-west-2',
    domain: 'localhost',
    catalogPrefix: 'local/',
    chain,
    allowUnprofitableRelayer: true,
    oxide: { site: 'https://localhost/' },
  });
  writeJson(path.join(seeds, 'forwarding-tables', `${ids.forwardingTable}.json`), { beneficiaryRow: feeKey });
  const fees = (sweepTip: string) => ({ sweepTip, beneficiaryFee: '0' });
  const template = record(
    parseJson(readFileSync(path.join(root, 'environments/deployments/seeds/v6-dev/name-cores/nc.json')), 'seed'),
    'v6-dev name-core seed',
  );
  writeJson(path.join(seeds, 'name-cores', `${ids.nameCore}.json`), {
    deployment: {
      ...record(template.deployment, 'v6-dev name-core deployment'),
      feeTokenAddress: bridges[feeKey]!.underlying.toLowerCase(),
      feeTokenCodeHash: bridges[feeKey]!.underlyingCodeHash,
      sweepFees: {
        deposit: Object.fromEntries(
          Object.keys(bridges)
            .sort()
            .map(key => [key, fees('250000000000000000')]),
        ),
        registration: { [feeKey]: fees('500000000000000000') },
        add_passkey: { [feeKey]: fees('350000000000000000') },
      },
      depositConfigs: Object.fromEntries(
        Object.keys(bridges)
          .sort()
          .map(key => [key, { targetRelayerProfit: '0', maxSubsidyPerOperation: '0', minCreditedAmount: '0' }]),
      ),
      ...(overrides.registrationMin && { registrationMin: overrides.registrationMin }),
      ...(overrides.registrationFee && { registrationFee: overrides.registrationFee }),
    },
  });
}

// The local fees: they pool the rollup's fee asset and fund the local ClaimFPC. The stand-in jar factory creates their
// jar, and the setter reads the local ETH/USD feed. The pool terms are v6-dev's, active until 2100.
function writeLocalFees(
  directory: string,
  id: string,
  rollupVersion: string,
  claimFpc: ClaimFpcSeed,
  feeAsset: { address: string; codeHash: string },
  factory: { address: string; codeHash: string },
  feed: { address: string; codeHash: string },
): void {
  const template = record(
    parseJson(readFileSync(path.join(root, 'environments/deployments/seeds/v6-dev/fees/fee.json')), 'seed'),
    'v6-dev fees seed',
  );
  writeJson(path.join(directory, 'deployments/seeds', environment, 'fees', `${id}.json`), {
    rollupVersion,
    claimFpc,
    feeAsset,
    pool: { ...record(template.pool, 'v6-dev fees pool'), activeUntil: '4102444800' },
    converter: {
      factoryAddress: factory.address,
      factoryCodeHash: factory.codeHash,
      ethUsdFeedAddress: feed.address,
      ethUsdFeedCodeHash: feed.codeHash,
      targetUsd: record(template.converter, 'v6-dev fee converter').targetUsd,
    },
  });
}

// run_local_root OUTPUT_DIR LOCAL_BRIDGES_JSON: deploys zk.money's Etherplan root on the L1 of a local Aztec network,
// for the bridges that Oxide's run_local_bridges deployed there (its local-bridges.json): the gadgets of each bridge,
// the channel, the accounts, the fees, a forwarding table that lists every bridge, and a name core. The first Anvil account
// deploys the contracts and owns them, as in Oxide's local run. ETH_RPC_URL and AZTEC_NODE_URL default to the ports of
// `aztec start --local-network`. It uses no AWS account, no catalog and no Etherplan backend. A run again with the
// same local-bridges.json on the same chain deploys nothing new. It writes the local environment it derived and
// root.ethpvars to OUTPUT_DIR, and local-root.json with the address of each contract. --registration-fee and
// --registration-min set the name core's terms in the fee token's base units, and --domain-owner the NameRegistry's
// domain owner, which signs registration terms.
export async function runLocalRoot(args: string[]): Promise<void> {
  const { directory, bridgesFile, overrides } = parseLocalRootArgs(args);
  const out = requireIgnoredOutput(directory, 'local root directory');
  mkdirSync(out, { recursive: true });
  const bridgesBytes = readFileSync(bridgesFile);
  const local = record(parseJson(bridgesBytes, 'local bridges'), 'local bridges');
  const localBridges = Object.fromEntries(
    Object.entries(record(local.bridges, 'local bridges')).map(([key, value]) => {
      const bridge = record(value, `local bridge ${key}`);
      return [
        key,
        {
          underlying: stringField(bridge.underlying, `${key} underlying`, address),
          portal: stringField(bridge.portal, `${key} Portal`, address),
          l2Token: stringField(bridge.l2Token, `${key} L2 token`, bytes32),
          proverSubsidy: stringField(bridge.proverSubsidy, `${key} ProverSubsidy`, address),
          firstProverProofSubmitter: stringField(
            bridge.firstProverProofSubmitter,
            `${key} FirstProverProofSubmitter`,
            address,
          ),
        },
      ];
    }),
  );
  const factoryRecord = record(local.bridgeFactory, 'local bridge factory');
  const factory = Object.fromEntries(
    ['frozenNotesVerifier', 'frozenDepositsVerifier', 'unprocessedDepositVerifier'].map(name => [
      name,
      stringField(factoryRecord[name], `bridge factory ${name}`, address),
    ]),
  ) as Record<'frozenNotesVerifier' | 'frozenDepositsVerifier' | 'unprocessedDepositVerifier', string>;
  const keys = Object.keys(localBridges).sort();
  requireValue(keys.length > 0, 'local-bridges.json has no bridge');
  const owner = privateKeyToAddress(anvilKey);
  requireValue(
    stringField(local.owner, 'local bridges owner', address).toLowerCase() === owner.toLowerCase(),
    'the local bridges belong to another account than the first Anvil account',
  );
  const rpc = (process.env.ETH_RPC_URL ||= 'http://127.0.0.1:8545');
  const info = await deploymentAztecNode(process.env.AZTEC_NODE_URL || 'http://127.0.0.1:8080').getNodeInfo();
  requireValue(!info.realProofs, 'run_local_root needs a local Aztec network without real proofs');
  requireValue(
    info.l1ChainId === local.chainId &&
      run('cast', ['chain-id', '--rpc-url', rpc]).stdout.trim() === String(info.l1ChainId),
    'ETH_RPC_URL is not the L1 of the Aztec node and the local bridges',
  );
  const rollupVersion = String(info.rollupVersion);
  requireValue(rollupVersion === String(local.rollupVersion), 'the local bridges serve another L2 than the Aztec node');
  const registryAddress = info.l1ContractAddresses.registryAddress.toString();
  const chain = {
    chainId: info.l1ChainId,
    genesisHash: run('cast', ['block', '0', '--field', 'hash', '--rpc-url', rpc]).stdout.trim(),
    registryAddress,
    registryCodeHash: liveCodeHash(registryAddress, rpc),
  };
  const bridgeFacts = Object.fromEntries(
    keys.map(key => [
      key,
      { ...localBridges[key]!, underlyingCodeHash: liveCodeHash(localBridges[key]!.underlying, rpc) },
    ]),
  );
  // Each set of local bridges on each chain gets its own unit IDs and Etherplan workspace: a run again with the same
  // bridges reuses what the last one deployed, and a run with new bridges deploys a new set.
  const tag = localTag(bridgesBytes, chain.genesisHash, overrides);
  const workspace = `local-${tag}`;
  const ids: UnitIds = {
    bridgeFactory: 'bfc-local',
    channel: `chn-${tag}`,
    accounts: `acc-${tag}`,
    forwardingTable: `ftb-${tag}`,
    nameCore: `nc-${tag}`,
    fees: `fee-${tag}`,
  };
  const feeKey = keys.includes('dai') ? 'dai' : keys[0]!;
  const environments = path.join(out, 'environments');
  writeLocalEnvironment(environments, ids, chain, bridgeFacts, feeKey, overrides);
  process.env.ZKMONEY_ENVIRONMENTS_DIR = environments;
  process.env.TARGET_ENVIRONMENT = environment;

  const priceFeed = deployOnce(rpc, 'MockV3Aggregator', [8, priceFeedAnswer]);
  const pins = record(parseJson(readFileSync(contractPins), 'contract pins'), 'contract pins');
  const claimFpcPin = record(
    record(record(pins.claim_fpc, 'ClaimFPC pin').artifacts, 'ClaimFPC artifacts')['claim_fpc-ClaimFPC.json'],
    'ClaimFPC artifact',
  );
  // A ClaimFPC of the pinned class: the FPC funders pay its address on the L2.
  const claimFpc = {
    classId: stringField(claimFpcPin.classId, 'ClaimFPC class ID', bytes32),
    salt: `0x${'00'.repeat(31)}01`,
    passwordHash: await claimFpcPasswordHash('local'),
  };
  const l2 = registryL2(registryAddress, rollupVersion, rpc);
  const feeAsset = run('cast', ['call', l2.rollup, 'getFeeAsset()(address)', '--rpc-url', rpc]).stdout.trim().toLowerCase();
  const jarFactory = deployOnce(rpc, 'MockTokenJarFactory', []);
  writeLocalFees(
    environments,
    ids.fees,
    rollupVersion,
    claimFpc,
    { address: feeAsset, codeHash: liveCodeHash(feeAsset, rpc) },
    { address: jarFactory, codeHash: liveCodeHash(jarFactory, rpc) },
    { address: priceFeed, codeHash: liveCodeHash(priceFeed, rpc) },
  );
  const common: RootCommon = {
    chainId: chain.chainId,
    registryAddress,
    registryCodeHash: chain.registryCodeHash,
    rollupVersion,
    rollup: l2.rollup,
    portalOwner: owner,
  };
  const store = emptyStore();
  const { jar } = feesJar(environment, ids.fees, common);
  // The caps of Oxide's local bridges: those of the v6-prod bridges, for a token with 18 decimals.
  const txAmountCap = '5166000000000000000000';
  const bridges: Record<string, Awaited<ReturnType<typeof bridgeInputs>>> = {};
  for (const key of keys) {
    const fact = bridgeFacts[key]!;
    const symbol = key.toUpperCase();
    const id = `brg-${key}-${tag}`;
    const document = parseSeedDocument({
      deployment: {
        underlyingAddress: fact.underlying,
        underlyingCodeHash: fact.underlyingCodeHash,
        bridgeFactory: ids.bridgeFactory,
        rollupVersion,
        txAmountCap,
        rate: '1157407407407407407',
        globalLimit: '100000000000000000000000',
        withdrawalSubsidyEnabled: false,
        withdrawalPriceFeedAddress: priceFeed,
        withdrawalPriceFeedCodeHash: liveCodeHash(priceFeed, rpc),
        withdrawalFee: '0',
      },
      policies: {
        pricing: {
          withdrawalSubsidyStartPriceWei: '0',
          stablecoinWithdrawalSubsidyStartPriceWei: '0',
          refundSubsidyStartPriceWei: '0',
          maxSubsidyPerWithdrawal: '0',
          maxSubsidyPerStablecoinWithdrawal: '0',
          maxSubsidyPerRefund: '0',
          subsidyPerProverClaim: '0',
        },
      },
      token: { name: symbol, symbol, decimals: 18 },
    });
    // The bridge as Oxide's bridges file would list it. The local run gives no refund vk hashes.
    const oxide: OxideBridge = {
      key,
      bridgeId: id,
      deployedAtBlock: '0',
      underlying: fact.underlying,
      underlyingCodeHash: fact.underlyingCodeHash,
      portal: fact.portal,
      portalCodeHash: liveCodeHash(fact.portal, rpc),
      l2Token: fact.l2Token,
      l2TokenImmutables: { maxNoteAmount: txAmountCap },
      proverSubsidy: fact.proverSubsidy,
      firstProverProofSubmitter: fact.firstProverProofSubmitter,
      frozenNotesRefundVerifier: factory.frozenNotesVerifier,
      frozenDepositsRefundVerifier: factory.frozenDepositsVerifier,
      unprocessedDepositRefundVerifier: factory.unprocessedDepositVerifier,
      frozenNotesRefundVkSha256: '0'.repeat(64),
      frozenDepositsRefundVkSha256: '0'.repeat(64),
      unprocessedDepositRefundVkSha256: '0'.repeat(64),
      published: {},
    };
    bridges[key] = await bridgeInputs(
      environment,
      id,
      ids.bridgeFactory,
      common,
      oxide,
      store,
      jar,
      document,
      claimFpc,
    );
  }
  // A local run publishes nothing, so it may run from a checkout with changes.
  const head = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const accounts = await accountsInputsFor(
    store,
    environment,
    ids.accounts,
    owner,
    overrides.domainOwner ?? owner,
    head,
  );
  // The jar's releaser depends on the setter and the FeePool, so the first spec measures them.
  const unmeasuredFees = await feesInputs(environment, ids.fees, common, store, undefined);
  const table = forwardingTableInputs(
    environment,
    ids.forwardingTable,
    owner,
    rollupVersion,
    bridges,
    store,
    jar,
  );
  const rootVariables = (
    names: Awaited<ReturnType<typeof nameCoreInputs>>,
    fees: Awaited<ReturnType<typeof feesInputs>>,
  ): Record<string, unknown> => ({
    ...commonVariables(common),
    operationExecutorCodeHash: operationExecutorRuntimeHash(),
    bridges: Object.fromEntries(Object.entries(bridges).map(([key, bridge]) => [key, bridge.variables])),
    channels: { main: { mixer: etherplanMixer(environment, 'channel', ids.channel) } },
    accounts: accounts.variables.accounts,
    forwardingTables: { main: table.variables },
    forwardingRows: names.forwardingRows,
    nameCores: { main: names.variables },
    nameRows: names.nameRows,
    acrossFeatures: {},
    cctpFeatures: {},
    swapFeatures: {},
    migrationFeatures: {},
    multistepFeatures: {},
    relayFeatures: {},
    skyFeatures: {},
    fees: { main: fees.variables },
  });
  const vars = path.join(out, 'root.ethpvars');
  // The SIPA factories pin their runtimes, so a first spec measures them on a fork of the local chain. The rows that
  // name-core writes on the table name the factories at their pinned addresses.
  const unpinnedNames = await nameCoreInputs(environment, ids.nameCore, 'main', accounts, table, bridges, store, undefined);
  bridges[unpinnedNames.variables.feeTokenBridge]!.variables.fpcInputToken = unpinnedNames.variables.feeTokenAddress;
  writeFileSync(vars, ethpvars(rootVariables(unpinnedNames, unmeasuredFees)), { mode: 0o600 });
  const unpinned = await rootResources(vars);
  const fees = await feesInputs(environment, ids.fees, common, store, {
    thresholdSetter: moduleContractAddresses(unpinned.spec, unpinned.resources, 'fees', 'feeJarThresholdSetter').main!,
    feePool: moduleContractAddresses(unpinned.spec, unpinned.resources, 'fees', 'feePool').main!,
  });
  const rootPins = await withPinFork(rpc, fork => measureRootPins(unpinned.spec, unpinned.resources, owner, fork));
  const names = await nameCoreInputs(environment, ids.nameCore, 'main', accounts, table, bridges, store, {
    pins: rootPins.nameCores.main ?? {},
    forwardingTable: moduleContractAddresses(unpinned.spec, unpinned.resources, 'forwardingTable', 'forwardingTable')
      .main!,
    depositSubsidies: moduleContractAddresses(unpinned.spec, unpinned.resources, 'nameRow', 'depositSubsidy'),
  });
  const variables = rootVariables(names, fees);
  writeFileSync(vars, ethpvars(variables), { mode: 0o600 });
  const prepared = await rootResources(vars);
  await prepareOwnerCallInputs(
    variables,
    prepared.spec,
    prepared.resources,
    createPublicClient({ transport: http(rpc) }),
    null,
  );
  writeFileSync(vars, ethpvars(variables), { mode: 0o600 });

  // The local workspace has no backend; its state stays in etherplan/deployment/.etherplan/<workspace>.
  delete process.env.ETHERPLAN_REQUIRE_BACKEND;
  Object.assign(process.env, {
    ETHERPLAN_DEPLOYERS: owner,
    ETHERPLAN_MAX_SPEND_WEI: (10n ** 21n).toString(),
    ETHERPLAN_NAMED_SIGNERS: JSON.stringify({ portalOwner: owner, nameOwner: owner }),
    DEPLOYER_PRIVATE_KEY: anvilKey,
    NAMED_SIGNER_PRIVATE_KEYS: JSON.stringify({ portalOwner: anvilKey, nameOwner: anvilKey }),
  });
  run(
    'bash',
    ['bash/etherplan/run_etherplan.sh', 'all', 'etherplan/deployment', workspace, '--pipeline', '--var-file', vars],
    {
      inherit: true,
    },
  );

  const { spec, resources } = await rootResources(vars);
  const contracts = (module: string, key = 'main') => {
    const instance = spec.modules!.instances.find(
      item => item.path.length === 2 && item.path[0] === module && (item.path[1] as { key: string }).key === key,
    )!;
    return Object.fromEntries(
      Object.entries(instance.resources.contract ?? {}).flatMap(([name, id]) => {
        const resource = resources.find(item => item.id === id)!;
        const created = resource.kind === 'contract' ? resource.createdCode ?? [] : [];
        return [[name, resource.address], ...created.map(child => [`${name}.${child.getter}`, child.address])];
      }),
    );
  };
  const file = path.join(out, 'local-root.json');
  writeJson(file, {
    workspace,
    chainId: chain.chainId,
    rollupVersion,
    owner,
    priceFeed,
    bridges: Object.fromEntries(keys.map(key => [key, { ...localBridges[key], ...contracts('bridge', key) }])),
    channel: contracts('channel'),
    accounts: contracts('accounts'),
    forwardingTable: contracts('forwardingTable'),
    nameCore: { feeTokenBridge: names.variables.feeTokenBridge, ...contracts('nameCore') },
    fees: { jar: fees.variables.feeJar, releaser: fees.variables.feeJarReleaser, ...contracts('fees') },
  });
  console.log(JSON.stringify({ localRootFile: file }));
}
