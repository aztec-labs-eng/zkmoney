import { address, bytes32, record, requireValue, stringField } from '../lib/commands.js';
import { create2Address, initcode } from '../lib/l1_artifact.js';
import { etherplanMixer } from '../lib/unit_id.js';
import { type Store, readCurrent } from '../lib/unit_record.js';
import { bridgeUnit } from './bridge_receipt.js';
import type { OxideBridge } from './bridges_file.js';
import { type BridgeGadgets, readBridgeGadgets } from './bridge_gadgets_seed.js';
import { type BridgeClaimFpc, findClaimFpcSeed } from './claim_fpc_seed.js';
import { deriveClaimFpcAddress } from './derive_claim_fpc_address.js';

// The values of the environment and the L2 that the gadgets of every bridge of a root share.
export type RootCommon = {
  chainId: number;
  registryAddress: string;
  registryCodeHash: string;
  rollupVersion: string;
  rollup: string;
  portalOwner: string;
};

// The inputs of the gadgets of one bridge: the bridge module's variables and the evidence that records them. Oxide's
// bridges file gives the bridge: its underlying token, Portal and L2 token. zk.money's seeds give the rest: the gadgets
// seed their settings, and the ClaimFPC seed the ClaimFPC that the FPC funder pays. A bridge without a ClaimFPC seed
// deploys no FPC funder, so its `fpcFunder` is null. A local run gives its own gadgets and ClaimFPC.
export async function bridgeInputs(
  environment: string,
  id: string,
  common: RootCommon,
  oxide: OxideBridge,
  store: Store,
  gadgets: BridgeGadgets = readBridgeGadgets(environment, id),
  claimFpc: BridgeClaimFpc | null = findClaimFpcSeed(environment, id),
) {
  const portal = stringField(oxide.portal, `${id} Portal`, address);
  const portalCodeHash = stringField(oxide.portalCodeHash, `${id} Portal code hash`, bytes32);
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
  const fpcBeneficiary = claimFpc ? await deriveClaimFpcAddress(claimFpc) : null;
  const funder = fpcBeneficiary && {
    chainId: common.chainId,
    registry: common.registryAddress,
    rollupVersion: common.rollupVersion,
    l2Beneficiary: fpcBeneficiary,
  };
  return {
    id,
    oxide,
    fpcFunder: funder && fpcFunderAddress(environment, id, oxide, gadgets, funder),
    variables: bridgeVariables(environment, id, oxide, gadgets, { portal, portalCodeHash, fpcBeneficiary }),
    evidence: {
      id,
      previous: current?.ref ?? null,
      oxide,
      gadgets,
      claimFpc,
      fpcFunder: funder,
    },
  };
}

// The address at which the bridge module deploys the FPC funder of a bridge.
function fpcFunderAddress(
  environment: string,
  id: string,
  oxide: OxideBridge,
  gadgets: BridgeGadgets,
  funder: { chainId: number; registry: string; rollupVersion: string; l2Beneficiary: string },
): string {
  const name = funder.chainId === 1 ? 'FPCFunderDAI' : 'FPCFunderTestnet';
  const code = initcode(`${name}.sol/${name}.json`, [
    funder.registry,
    BigInt(funder.rollupVersion),
    funder.l2Beneficiary,
    funder.chainId === 1 ? gadgets.withdrawalPriceFeedAddress : oxide.underlying,
  ]);
  return create2Address(etherplanMixer(environment, 'bridge', id), code);
}

// The root variables of one bridge: the inputs of its bridge module. `computed` gives the Portal and its runtime hash
// from the bridges file, and the ClaimFPC address of zk.money's ClaimFPC seed, null for a bridge without an FPC funder.
export function bridgeVariables(
  environment: string,
  id: string,
  oxide: OxideBridge,
  gadgets: BridgeGadgets,
  computed: { portal: string; portalCodeHash: string; fpcBeneficiary: string | null },
) {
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
