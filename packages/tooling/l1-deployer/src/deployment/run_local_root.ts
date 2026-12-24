import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type Hex, concat } from 'viem';
import { privateKeyToAddress, publicKeyToAddress } from 'viem/accounts';

import type { BridgeGadgets } from '../bridge/bridge_gadgets_seed.js';
import type { OxideBridge } from '../bridge/bridges_file.js';
import { type ClaimFpcSeed, parseClaimFpcSeed } from '../bridge/claim_fpc_seed.js';
import { type ClaimFpcContracts, type DeriveClaimFpc, claimFpcDeriver } from '../bridge/derive_claim_fpc_address.js';
import { type RootCommon, bridgeInputs } from '../bridge/prepare_bridge_inputs.js';
import { withPinFork } from '../feature/feature_pins.js';
import { feesInputs, feesJar } from '../fees/fees.js';
import { type RelaySeed, parseRelaySeed, relaySeedFile } from '../fees/relay_seed.js';
import { forwardingTableInputs } from '../forwarding_table/forwarding_table.js';
import { deploymentAztecNode } from '../lib/aztec_node.js';
import {
  address,
  bytes32,
  parseJson,
  record,
  requireIgnoredOutput,
  requireValue,
  root,
  run,
  stringField,
} from '../lib/commands.js';
import { create2Address, create2Factory, create2Salt, initcode } from '../lib/l1_artifact.js';
import { registryL2 } from '../lib/l2.js';
import { etherplanMixer } from '../lib/unit_id.js';
import type { Store } from '../lib/unit_record.js';
import { accountsInputsFor } from '../names/accounts.js';
import { ethpvars, liveCodeHash, writeJson } from '../names/common.js';
import { nameCoreInputs } from '../names/name_core.js';
import { anvilKey, measureRootPins } from './prepare_root_bindings.js';
import {
  commonVariables,
  moduleContractAddresses,
  operationExecutorRuntimeHash,
  rootClaimFpcContracts,
  rootResources,
} from './prepare_root_inputs.js';

const environment = 'local';
// The local ETH/USD feed, which the fees read: $3,000 with 8 decimals.
const priceFeedAnswer = 3_000n * 10n ** 8n;

type UnitIds = {
  channel: string;
  accounts: string;
  forwardingTable: string;
  nameCore: string;
  fees: string;
};

// The local name core's terms. Each one left out keeps that of v6-dev's seed.
export type LocalNameOverrides = { registrationFee?: string; registrationMin?: string };

const usage =
  'usage: run_local_root OUTPUT_DIR LOCAL_BRIDGES_JSON LOCAL_RELAY_JSON LOCAL_CLAIM_FPC_JSON ' +
  '[--registration-fee WEI] [--registration-min WEI]';

export function parseLocalRootArgs(args: string[]): {
  directory: string;
  bridgesFile: string;
  relayFile: string;
  claimFpcFile: string;
  overrides: LocalNameOverrides;
} {
  const [directory, bridgesFile, relayFile, claimFpcFile, ...options] = args;
  requireValue(
    directory &&
      bridgesFile &&
      relayFile &&
      claimFpcFile &&
      [directory, bridgesFile, relayFile, claimFpcFile].every(file => !file.startsWith('--')),
    usage,
  );
  const overrides: LocalNameOverrides = {};
  const names = {
    '--registration-fee': 'registrationFee',
    '--registration-min': 'registrationMin',
  } as const;
  while (options.length) {
    const [flag, value] = options.splice(0, 2);
    const name = names[flag as keyof typeof names];
    requireValue(name && value !== undefined && overrides[name] === undefined, usage);
    const amount = stringField(value, name, /^(0|[1-9][0-9]*)$/);
    requireValue(BigInt(amount) > 0n, `${name} must be positive`);
    overrides[name] = amount;
  }
  return { directory, bridgesFile, relayFile, claimFpcFile, overrides };
}

// The tag of the local bridges, relay deployment and ClaimFPC on a chain. Overrides change it, so each set of terms gets
// its own units and workspace.
export function localTag(
  bridgesBytes: Uint8Array,
  genesisHash: string,
  relay: RelaySeed,
  claimFpc: ClaimFpcSeed,
  overrides: LocalNameOverrides,
): string {
  const hash = createHash('sha256')
    .update(bridgesBytes)
    .update(genesisHash)
    .update(JSON.stringify([relay, claimFpc]));
  if (Object.keys(overrides).length > 0) {
    hash.update(JSON.stringify([overrides.registrationFee, overrides.registrationMin]));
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
  const code = initcode(`${name}.sol/${name}.json`, args);
  const mixer = `oxide/${environment}/${name}`;
  const at = create2Address(mixer, code).toLowerCase();
  if (run('cast', ['code', at, '--rpc-url', rpc]).stdout.trim() === '0x') {
    const data = concat([create2Salt(mixer), code]);
    run('cast', ['send', create2Factory, data, '--private-key', anvilKey, '--rpc-url', rpc]);
  }
  requireValue(run('cast', ['code', at, '--rpc-url', rpc]).stdout.trim() !== '0x', `${name} was not deployed`);
  return at;
}

// The local environment of the chain: a profile with its L1 and Registry, and the app seeds of its bridges. The name
// core lists every bridge on the forwarding table, and the bridge `feeKey` pays name fees. The name-core seed takes
// v6-dev's terms, unless the overrides give them, and fees for tokens with 18 decimals, and it takes that bridge's token
// as its fee token.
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
  const kinds = ['forwarding-tables', 'name-cores', 'fees', 'relays'];
  for (const dir of [profiles, ...kinds.map(kind => path.join(seeds, kind))]) {
    mkdirSync(dir, { recursive: true });
  }
  writeJson(path.join(profiles, `${environment}.json`), {
    accountId: '000000000000',
    region: 'eu-west-2',
    domain: 'localhost',
    catalogPrefix: 'local/',
    chain,
    oxide: { site: 'https://localhost/' },
  });
  writeJson(path.join(seeds, 'forwarding-tables', `${ids.forwardingTable}.json`), { beneficiaryRow: feeKey });
  // A row pays its whole fee to the beneficiary. A registration pays the fee of its terms and nothing on top.
  const fees = (beneficiaryFee: string) => ({ sweepTip: '0', beneficiaryFee });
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
        registration: { [feeKey]: fees('0') },
        add_passkey: { [feeKey]: fees('350000000000000000') },
      },
      ...(overrides.registrationMin && { registrationMin: overrides.registrationMin }),
      ...(overrides.registrationFee && { registrationFee: overrides.registrationFee }),
    },
  });
}

// The terms of each local funder: 100,000 AZTEC a day above a minimum of 1,000, a reserve of 100,000 and a year of
// idle time, until 2100.
const localPoolTerms = {
  minFundableBalance: '1000000000000000000000',
  amountPerPeriod: '100000000000000000000000',
  period: '86400',
  idleTimeout: '31536000',
  activeUntil: '4102444800',
  reserve: '100000000000000000000000',
};

// The local fees: they pool the rollup's fee asset and fund the local ClaimFPC and its relay balance. The stand-in jar
// factory creates their jar, and the setter reads the local ETH/USD feed with the release value of v6-dev.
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
    pool: localPoolTerms,
    relayPool: localPoolTerms,
    converter: {
      factoryAddress: factory.address,
      factoryCodeHash: factory.codeHash,
      ethUsdFeedAddress: feed.address,
      ethUsdFeedCodeHash: feed.codeHash,
      targetUsd: record(template.converter, 'v6-dev fee converter').targetUsd,
    },
  });
}

// run_local_root OUTPUT_DIR LOCAL_BRIDGES_JSON LOCAL_RELAY_JSON LOCAL_CLAIM_FPC_JSON: deploys zk.money's Etherplan root
// on the L1 of a local Aztec network, for the bridges that Oxide's run_local_bridges deployed there (its
// local-bridges.json): the gadgets of each bridge, the channel, the accounts, the fees, a forwarding table that lists
// every bridge, and a name core. LOCAL_RELAY_JSON is a relay seed: it names aztec-relay's contracts on that L1 and its
// ledger on the L2. The root verifies the L1 contracts, and the run does not read the ledger, so the L2 can deploy it
// later. LOCAL_CLAIM_FPC_JSON is a ClaimFPC seed. The holder of its domainOwnerPubKey is the NameRegistry's domain owner,
// and the funders pay the ClaimFPC, which the L2 deploys later. The first Anvil account deploys the contracts and owns
// them, as in Oxide's local run. ETH_RPC_URL and AZTEC_NODE_URL default to the ports of `aztec start --local-network`.
// It uses no AWS account, no catalog and no Etherplan backend. A run again with the same files on the same chain deploys
// nothing new. It writes the local environment it derived and root.ethpvars to OUTPUT_DIR, and local-root.json with the
// address of each contract and of the ClaimFPC. --registration-fee and --registration-min set the name core's terms in
// the fee token's base units.
export async function runLocalRoot(args: string[]): Promise<void> {
  const { directory, bridgesFile, relayFile, claimFpcFile, overrides } = parseLocalRootArgs(args);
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
  // Each set of local bridges, relay deployment and ClaimFPC on each chain gets its own unit IDs and Etherplan workspace:
  // a run again with the same ones reuses what the last one deployed, and a run with new ones deploys a new set.
  const relay = parseRelaySeed(parseJson(readFileSync(relayFile), 'local relay seed'));
  const claimFpc = parseClaimFpcSeed(parseJson(readFileSync(claimFpcFile), 'local ClaimFPC seed'));
  const tag = localTag(bridgesBytes, chain.genesisHash, relay, claimFpc, overrides);
  const workspace = `local-${tag}`;
  const ids: UnitIds = {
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
  // The local fees read the relay seed as an environment's fees read a checked-in one.
  writeJson(relaySeedFile(environment, ids.fees), relay);

  const priceFeed = deployOnce(rpc, 'MockV3Aggregator', [8, priceFeedAnswer]);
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
  // The transaction cap of Oxide's local bridges: that of the v6-prod bridges, for a token with 18 decimals.
  const txAmountCap = '5166000000000000000000';
  const gadgets: BridgeGadgets = {
    withdrawalPriceFeedAddress: priceFeed,
    withdrawalPriceFeedCodeHash: liveCodeHash(priceFeed, rpc),
  };
  const inputsOfBridges = async (deriveClaimFpc: DeriveClaimFpc) => {
    const bridges: Record<string, Awaited<ReturnType<typeof bridgeInputs>>> = {};
    for (const key of keys) {
      const fact = bridgeFacts[key]!;
      const id = `brg-${key}-${tag}`;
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
        txAmountCap,
        proverSubsidy: fact.proverSubsidy,
        firstProverProofSubmitter: fact.firstProverProofSubmitter,
        frozenNotesRefundVerifier: factory.frozenNotesVerifier,
        frozenDepositsRefundVerifier: factory.frozenDepositsVerifier,
        unprocessedDepositRefundVerifier: factory.unprocessedDepositVerifier,
        frozenNotesRefundVkSha256: '0'.repeat(64),
        frozenDepositsRefundVkSha256: '0'.repeat(64),
        unprocessedDepositRefundVkSha256: '0'.repeat(64),
      };
      bridges[key] = await bridgeInputs(environment, id, common, oxide, store, deriveClaimFpc, gadgets, claimFpc);
    }
    return bridges;
  };
  // A local run publishes nothing, so it may run from a checkout with changes.
  const head = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const domainOwner = publicKeyToAddress(claimFpc.domainOwnerPubKey as Hex);
  const accounts = await accountsInputsFor(store, environment, ids.accounts, owner, domainOwner, head);
  // A first spec measures the addresses that inputs of the root depend on: the jar's releaser depends on the setter and
  // the FeePool, and the ClaimFPC's address on the contracts that its config names.
  const deriverWith = (contracts: ClaimFpcContracts | undefined) =>
    claimFpcDeriver({ chainId: common.chainId, domainOwner, contracts });
  const unmeasured = deriverWith(undefined);
  const unmeasuredBridges = await inputsOfBridges(unmeasured);
  const unmeasuredFees = await feesInputs(environment, ids.fees, common, store, unmeasured, undefined);
  const table = forwardingTableInputs(
    environment,
    ids.forwardingTable,
    owner,
    rollupVersion,
    unmeasuredBridges,
    store,
    jar,
  );
  const rootVariables = (
    bridges: Awaited<ReturnType<typeof inputsOfBridges>>,
    names: Awaited<ReturnType<typeof nameCoreInputs>>,
    fees: Awaited<ReturnType<typeof feesInputs>>,
  ): Record<string, unknown> => ({
    ...commonVariables(common),
    operationExecutorCodeHash: operationExecutorRuntimeHash(),
    bridges: Object.fromEntries(
      Object.entries(bridges).map(([key, { variables }]) => [
        key,
        key === names.variables.feeTokenBridge
          ? { ...variables, fpcInputToken: names.variables.feeTokenAddress }
          : variables,
      ]),
    ),
    channels: { main: { mixer: etherplanMixer(environment, 'channel', ids.channel) } },
    accounts: accounts.variables.accounts,
    forwardingTables: { main: table.variables },
    forwardingRows: names.forwardingRows,
    nameCores: { main: names.variables },
    migrationFeatures: {},
    multistepFeatures: {},
    fees: { main: fees.variables },
  });
  const vars = path.join(out, 'root.ethpvars');
  // The SIPA factories pin their runtimes, so the first spec measures them too, on a fork of the local chain. The rows
  // that name-core writes on the table name the factories at their pinned addresses.
  const unpinnedNames = await nameCoreInputs(
    environment,
    ids.nameCore,
    'main',
    accounts,
    table,
    unmeasuredBridges,
    store,
    undefined,
  );
  writeFileSync(vars, ethpvars(rootVariables(unmeasuredBridges, unpinnedNames, unmeasuredFees)), { mode: 0o600 });
  const unpinned = await rootResources(vars);
  const claimFpcContracts = rootClaimFpcContracts(unpinned.spec, unpinned.resources, accounts, relay.ledger);
  const deriveClaimFpc = deriverWith(claimFpcContracts);
  const bridges = await inputsOfBridges(deriveClaimFpc);
  const fees = await feesInputs(environment, ids.fees, common, store, deriveClaimFpc, {
    thresholdSetter: moduleContractAddresses(unpinned.spec, unpinned.resources, 'fees', 'feeJarThresholdSetter').main!,
    feePool: moduleContractAddresses(unpinned.spec, unpinned.resources, 'fees', 'feePool').main!,
  });
  const rootPins = await withPinFork(rpc, fork => measureRootPins(unpinned.spec, unpinned.resources, owner, fork));
  const names = await nameCoreInputs(environment, ids.nameCore, 'main', accounts, table, bridges, store, {
    pins: rootPins.nameCores.main ?? {},
    forwardingTable: moduleContractAddresses(unpinned.spec, unpinned.resources, 'forwardingTable', 'forwardingTable')
      .main!,
  });
  writeFileSync(vars, ethpvars(rootVariables(bridges, names, fees)), { mode: 0o600 });
  const { spec, resources } = await rootResources(vars);
  requireValue(
    isDeepStrictEqual(rootClaimFpcContracts(spec, resources, accounts, relay.ledger), claimFpcContracts),
    'the FPC funders pay a ClaimFPC whose config names other contracts than the root deploys',
  );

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
    claimFpc: { address: fees.fpcBeneficiary, salt: claimFpc.salt },
  });
  console.log(JSON.stringify({ localRootFile: file }));
}
