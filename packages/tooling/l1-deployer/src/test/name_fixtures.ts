import { type ForwardingTableBody, forwardingTableUnit } from '../forwarding_table/forwarding_table.js';
import type { Requires } from '../lib/unit_record.js';
import { accountsUnit } from '../names/accounts.js';
import { nameCoreUnit } from '../names/name_core.js';
import {
  addBridge,
  addChannel,
  chain,
  dependsOn,
  forwardingTableCandidate,
  hex,
  memoryStore,
  sipaContracts,
  sipaFactories,
  tableRowsOf,
} from './fixtures.js';

type Json = Record<string, unknown>;

// The name owner and the name-core seed terms of the tests.
export const owner = hex('0', 39) + 'b';
export const fees = {
  feeTokenAddress: hex('5', 40),
  feeTokenCodeHash: hex('6', 64),
  registrationMin: '100',
  registrationFee: '20',
};
export const sweepGasCeilings = { deposit: '290000', registration: '810000', add_passkey: '820000' };
export const tip = (sweepTip: string, beneficiaryFee = '0') => ({ sweepTip, beneficiaryFee });
export const sweepFees = { deposit: { dai: tip('1') }, registration: { dai: tip('2') } };
export const depositConfig = (maxSubsidyPerOperation: string) => ({
  targetRelayerProfit: '3',
  maxSubsidyPerOperation,
  minCreditedAmount: '4',
});
export const depositConfigs = { dai: depositConfig('5') };

// Accounts, a DAI bridge, a channel, a forwarding table and a name-core on them, each with a current revision.
export function units() {
  const store = memoryStore();
  const accountsCandidate = (values: Json = {}) => ({
    stage: 'deployed',
    requires: {},
    owner,
    domainOwner: owner,
    l1ChainId: chain.chainId,
    l1GenesisHash: chain.genesisHash,
    contracts: {
      nameRegistry: hex('D', 40),
      accountMetadataRegistry: hex('E', 40),
      accountFactory: hex('0', 39) + '8',
      accountImplementation: hex('0', 39) + 'c',
    },
    ...values,
  });
  const accountsRef = store.addRecord(accountsUnit, 'acc-v1', accountsCandidate());
  const bridge = addBridge(store, 'brg-dai-v1');
  const channelRef = addChannel(store, 'chn-v1');
  type BridgeRefs = Record<string, typeof bridge.ref>;
  // The table deploys before name-core, whose SIPA factories pin it.
  const tableCandidate = (values: Json = {}) =>
    forwardingTableCandidate(store, { key: 'dai', ref: bridge.ref }, values) as never as ForwardingTableBody & {
      stage: string;
      requires: Requires;
    };
  const tableRef = store.addRecord(forwardingTableUnit, 'ftb-v1', tableCandidate());
  const nameCoreCandidate = (
    accounts = accountsRef,
    values: Json = {},
    bridges: BridgeRefs = { dai: bridge.ref },
    table = tableRef,
  ) => ({
    stage: 'deployed',
    requires: {
      accounts: dependsOn(store, 'identity', accounts),
      forwardingTable: dependsOn(store, 'identity', table),
      ...Object.fromEntries(
        Object.entries(bridges).map(([key, ref]) => [`bridge:${key}`, dependsOn(store, 'identity', ref)]),
      ),
      channel: dependsOn(store, 'identity', channelRef),
    },
    owner,
    depositSubsidies: {},
    tableRows: tableRowsOf(Object.fromEntries(Object.keys(bridges).map(key => [key, { id: `brg-${key}-v1` }]))),
    seed: { ...fees, sweepGasCeilings, sweepFees },
    registrationFactories: [sipaFactories.registration],
    contracts: {
      ...sipaContracts,
      namePortal: hex('0', 39) + '1',
      registrationController: hex('F', 40),
      entryPoint: hex('0', 39) + 'e',
      resolver: hex('0', 39) + '5',
      resolverVerifier: hex('0', 39) + '6',
      resolverTranscript: hex('0', 39) + '7',
    },
    calls: {},
    ...values,
  });
  const nameCoreRef = store.addRecord(nameCoreUnit, 'nc-v1', nameCoreCandidate());
  return {
    store,
    accountsCandidate,
    accountsRef,
    bridge,
    channelRef,
    nameCoreCandidate,
    nameCoreRef,
    tableCandidate,
    tableRef,
  };
}
