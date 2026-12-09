import { address, bytes32, record, requireValue, run, stringField } from '../lib/commands.js';
import { l1Rpc } from '../lib/l2.js';
import { etherplanMixer } from '../lib/unit_id.js';
import { type Store, readCurrent } from '../lib/unit_record.js';
import { bridgeUnit } from './bridge_receipt.js';
import type { OxideBridge } from './bridges_file.js';
import { type BridgeGadgets, readBridgeGadgets } from './bridge_gadgets_seed.js';
import { type BridgeClaimFpc, findClaimFpcSeed } from './claim_fpc_seed.js';
import { deriveClaimFpcAddress } from './derive_claim_fpc_address.js';
import {
  type BridgeWithdrawalExecutorInputs,
  computeWithdrawalExecutorPins,
  fpcFunderAddress,
  resolveWithdrawalExecutorInputs,
} from './withdrawal_executor_pins.js';

// The values of the environment and the L2 that the gadgets of every bridge of a root share.
export type RootCommon = {
  chainId: number;
  registryAddress: string;
  registryCodeHash: string;
  rollupVersion: string;
  rollup: string;
  portalOwner: string;
};

export type SubsidyPricing = { startPriceWei: string; maxSubsidy: string };

// The pricing set after root apply on each withdrawal subsidy of a bridge, from its gadgets seed. The plain withdrawal
// executor's subsidy has a pricing for each flow, in IExecutor.Flow order: the withdrawal, then the three refunds. The
// stablecoin withdrawal executor's subsidy pays only withdrawals, and it has its own withdrawal pricing in the seed. A
// bridge without the withdrawal subsidy keeps zero pricing, so the subsidies pay nothing.
export function withdrawalSubsidyPricing(gadgets: BridgeGadgets): {
  withdrawalFlowPricing: SubsidyPricing[];
  stablecoinWithdrawalPricing: SubsidyPricing;
} {
  const { pricing } = gadgets;
  const priced = (startPriceWei: string, maxSubsidy: string): SubsidyPricing =>
    gadgets.withdrawalSubsidyEnabled ? { startPriceWei, maxSubsidy } : { startPriceWei: '0', maxSubsidy: '0' };
  const withdrawal = priced(pricing.withdrawalSubsidyStartPriceWei, pricing.maxSubsidyPerWithdrawal);
  const refund = priced(pricing.refundSubsidyStartPriceWei, pricing.maxSubsidyPerRefund);
  return {
    withdrawalFlowPricing: [withdrawal, refund, refund, refund],
    stablecoinWithdrawalPricing: priced(
      pricing.stablecoinWithdrawalSubsidyStartPriceWei,
      pricing.maxSubsidyPerStablecoinWithdrawal,
    ),
  };
}

// The inputs of the gadgets of one bridge: the bridge module's variables and the evidence that records them. Oxide's
// bridges file gives the bridge: its underlying token, Portal and L2 token. zk.money's seeds give the rest: the gadgets
// seed their settings, and the ClaimFPC seed the ClaimFPC that the FPC funder pays. The withdrawal executors pay
// `feesJar`, the jar of the run's fees. The fee beneficiary is an immutable of each executor, so it decides their
// pinned runtimes. A bridge without a ClaimFPC seed deploys no FPC funder, so its `fpcFunder` is null. A local run
// gives its own gadgets and ClaimFPC.
export async function bridgeInputs(
  environment: string,
  id: string,
  common: RootCommon,
  oxide: OxideBridge,
  store: Store,
  feesJar: string,
  gadgets: BridgeGadgets = readBridgeGadgets(environment, id),
  claimFpc: BridgeClaimFpc | null = findClaimFpcSeed(environment, id),
) {
  const portal = stringField(oxide.portal, `${id} Portal`, address);
  const portalCodeHash = stringField(oxide.portalCodeHash, `${id} Portal code hash`, bytes32);
  const pricing = withdrawalSubsidyPricing(gadgets);
  const current = readCurrent(store, bridgeUnit, id);
  if (current) {
    requireValue(current.record.portal.toLowerCase() === portal.toLowerCase(), `Portal is fixed for bridge ${id}`);
    requireValue(
      current.record.token.toLowerCase() === oxide.l2Token.toLowerCase(),
      `L2 token is fixed for bridge ${id}`,
    );
    requireValue(
      current.record.rollup.toLowerCase() === common.rollup.toLowerCase(),
      `Rollup is fixed for bridge ${id}`,
    );
  }
  const mixer = etherplanMixer(environment, 'bridge', id);
  const fpcBeneficiary = claimFpc ? await deriveClaimFpcAddress(claimFpc) : null;
  const assetDecimals = Number(
    run('cast', ['call', oxide.underlying, 'decimals()(uint8)', '--rpc-url', l1Rpc()]).stdout.trim().split(' ')[0],
  );
  const withdrawalExecutor: BridgeWithdrawalExecutorInputs = {
    mixer,
    portal,
    owner: common.portalOwner,
    priceFeed: gadgets.withdrawalPriceFeedAddress,
    asset: oxide.underlying,
    assetDecimals,
    fee: gadgets.withdrawalFee,
  };
  const funder = fpcBeneficiary && {
    chainId: common.chainId,
    registry: common.registryAddress,
    rollupVersion: common.rollupVersion,
    l2Beneficiary: fpcBeneficiary,
  };
  const fpcFunder = funder && fpcFunderAddress(withdrawalExecutor, funder);
  const pins = computeWithdrawalExecutorPins(resolveWithdrawalExecutorInputs(withdrawalExecutor, feesJar));
  return {
    id,
    oxide,
    gadgets,
    fpcFunder,
    variables: bridgeVariables(environment, id, oxide, gadgets, {
      portal,
      portalCodeHash,
      fpcBeneficiary,
      withdrawalExecutorCodeHash: pins.executorCodeHash,
      withdrawalSubsidyCodeHash: pins.subsidyCodeHash,
    }),
    evidence: {
      id,
      previous: current?.ref ?? null,
      oxide,
      gadgets,
      claimFpc,
      withdrawalExecutor,
      fpcFunder: funder,
      withdrawalFeeBeneficiary: feesJar,
      pins,
      ...pricing,
    },
  };
}

// The root variables of one bridge: the inputs of its bridge module. `computed` gives the Portal and its runtime hash
// from the bridges file, the ClaimFPC address of zk.money's ClaimFPC seed, null for a bridge without an FPC funder,
// and the runtime pins of the withdrawal executor.
export function bridgeVariables(
  environment: string,
  id: string,
  oxide: OxideBridge,
  gadgets: BridgeGadgets,
  computed: {
    portal: string;
    portalCodeHash: string;
    fpcBeneficiary: string | null;
    withdrawalExecutorCodeHash: string;
    withdrawalSubsidyCodeHash: string;
  },
) {
  const pricing = withdrawalSubsidyPricing(gadgets);
  return {
    mixer: etherplanMixer(environment, 'bridge', id),
    underlyingAddress: oxide.underlying,
    underlyingCodeHash: oxide.underlyingCodeHash,
    withdrawalPriceFeedAddress: gadgets.withdrawalPriceFeedAddress,
    withdrawalPriceFeedCodeHash: gadgets.withdrawalPriceFeedCodeHash,
    portal: computed.portal,
    portalCodeHash: computed.portalCodeHash,
    plainWithdrawalExecutorFee: gadgets.withdrawalFee,
    fpcBeneficiary: computed.fpcBeneficiary,
    fpcInputToken: null as string | null,
    flowPricing: Object.fromEntries(
      pricing.withdrawalFlowPricing.map((value, index) => [
        `flow${index}`,
        { pricing: [value.startPriceWei, value.maxSubsidy], previous: ['0', '0'] },
      ]),
    ),
    stablecoinPricing: [
      pricing.stablecoinWithdrawalPricing.startPriceWei,
      pricing.stablecoinWithdrawalPricing.maxSubsidy,
    ],
    previousStablecoinPricing: ['0', '0'],
    withdrawalExecutorCodeHash: computed.withdrawalExecutorCodeHash,
    withdrawalSubsidyCodeHash: computed.withdrawalSubsidyCodeHash,
  };
}

// The Portal bindings that a root takes from the bridges file, by bridge key.
export function portalBindings(bridges: Record<string, OxideBridge>) {
  return Object.fromEntries(
    Object.entries(bridges).map(([key, bridge]) => [
      key,
      record({ portal: bridge.portal, portalCodeHash: bridge.portalCodeHash, l2Token: bridge.l2Token }, key),
    ]),
  );
}
