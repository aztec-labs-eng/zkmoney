// The link SIPA: an address a funder pays before anyone knows who claims it. The holder of the link key signs where the
// balance goes, and a relayer runs that claim through the factory.
import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  getAbiItem,
  keccak256,
  zeroHash,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { LinkSIPAAbi, LinkSIPAFactoryAbi, LinkSIPAFactoryBytecode } from './artifacts.js';
import { deployContract } from './deploy/deploy_contract.js';
import { predictEscrowAddressLocally } from './escrow.js';

export { LinkSIPAAbi, LinkSIPAFactoryAbi, LinkSIPAFactoryBytecode } from './artifacts.js';

/** Mirror of `LinkSIPA.Args`: the values a link SIPA's address commits to, in struct order. */
export interface LinkSipaArgs {
  /** The address of the link key. Its holder signs the claim. */
  linkKey: Address;
  /** Gets the balance back after the expiry, and whatever arrives after the claim. */
  funder: Address;
  /** Unix seconds. A claim runs only before it. */
  expiry: bigint;
}

/** Mirror of `LinkSIPA.Action`. */
export enum LinkSipaAction {
  /** Send the balance to `target`, such as the claimer's registration SIPA. */
  Transfer = 0,
  /** Deposit the balance in the portal `target` for `recipientCommitment`. */
  PortalDeposit = 1,
}

/** Mirror of `LinkSIPA.Claim`: what the link key signs, in struct order. */
export interface LinkSipaClaim {
  token: Address;
  action: LinkSipaAction;
  target: Address;
  /** The L2 recipient commitment of a portal deposit. Zero for a transfer. */
  recipientCommitment: Hex;
  /** Paid to the relayer that runs the claim, in `token`. */
  relayerTip: bigint;
}

/** A claim that sends the link's balance of `token` to `target`. */
export function linkSipaTransferClaim(token: Address, target: Address, relayerTip: bigint): LinkSipaClaim {
  return { token, action: LinkSipaAction.Transfer, target, recipientCommitment: zeroHash, relayerTip };
}

/** A claim that deposits the link's balance of `token` in `portal` for the L2 recipient behind `recipientCommitment`. */
export function linkSipaPortalDepositClaim(
  token: Address,
  portal: Address,
  recipientCommitment: Hex,
  relayerTip: bigint,
): LinkSipaClaim {
  return { token, action: LinkSipaAction.PortalDeposit, target: portal, recipientCommitment, relayerTip };
}

const ARGS_INPUTS = getAbiItem({ abi: LinkSIPAFactoryAbi, name: 'predictLinkSIPA' }).inputs;
const CLAIM_INPUT = getAbiItem({ abi: LinkSIPAAbi, name: 'claimDigest' }).inputs[0];

/** Must match `abi.encode(_args)` in `LinkSIPAFactory` exactly: it is the CREATE2 commitment. */
export function encodeLinkSipaArgs(args: LinkSipaArgs): Hex {
  return encodeAbiParameters(ARGS_INPUTS, [args]);
}

/** The address of the link SIPA of `args`, computed without RPC. */
export function predictLinkSipaAddressLocally(factory: Address, args: LinkSipaArgs): Address {
  return predictEscrowAddressLocally(factory, encodeLinkSipaArgs(args));
}

/** What the link key signs, as `LinkSIPA.claimDigest` computes it for the link SIPA at `sipa`. */
export function linkSipaClaimDigest(sipa: Address, chainId: bigint, claim: LinkSipaClaim): Hex {
  return keccak256(
    encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, CLAIM_INPUT], [sipa, chainId, claim]),
  );
}

/** The link key's signature over `claim`, as `LinkSIPA.claim` checks it. */
export function signLinkSipaClaim(linkKey: Hex, sipa: Address, chainId: bigint, claim: LinkSipaClaim): Promise<Hex> {
  return privateKeyToAccount(linkKey).signMessage({ message: { raw: linkSipaClaimDigest(sipa, chainId, claim) } });
}

/** The call a relayer sends to the factory: deploy the link SIPA if needed and run the signed claim. The factory pays
 *  the tip to its caller. */
export function encodeLinkSipaDeployAndClaim(args: LinkSipaArgs, claim: LinkSipaClaim, signature: Hex): Hex {
  return encodeFunctionData({ abi: LinkSIPAFactoryAbi, functionName: 'deployAndClaim', args: [args, claim, signature] });
}

/** The call that runs a claim the funder signed, after the expiry: the balance goes where the funder says, on L1 or
 *  to an L2 account. */
export function encodeLinkSipaDeployAndReclaim(args: LinkSipaArgs, claim: LinkSipaClaim, signature: Hex): Hex {
  return encodeFunctionData({
    abi: LinkSIPAFactoryAbi,
    functionName: 'deployAndReclaim',
    args: [args, claim, signature],
  });
}

/** The call that sends the link SIPA's balance of `token` to the funder's own address, after the expiry or the claim. */
export function encodeLinkSipaDeployAndRefund(args: LinkSipaArgs, token: Address): Hex {
  return encodeFunctionData({ abi: LinkSIPAFactoryAbi, functionName: 'deployAndRefund', args: [args, token] });
}

/** A link SIPA as the chain has it. */
export interface LinkSipaState {
  address: Address;
  /** Its balance of the token asked for. */
  balance: bigint;
  /** A claim ran. What the address holds now goes back to the funder. */
  claimed: boolean;
}

/** Reads the link SIPA of `args`: its address, its balance of `token` and whether its claim ran. */
export async function readLinkSipaState(
  publicClient: PublicClient,
  factory: Address,
  args: LinkSipaArgs,
  token: Address,
): Promise<LinkSipaState> {
  const address = predictLinkSipaAddressLocally(factory, args);
  const [balance, code] = await Promise.all([
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
    publicClient.getCode({ address }),
  ]);
  const claimed =
    code !== undefined && code !== '0x'
      ? await publicClient.readContract({ address, abi: LinkSIPAAbi, functionName: 'claimed' })
      : false;
  return { address, balance, claimed };
}

/** The link SIPA factory. It deploys its implementation in its constructor and has no owner. */
export function deployLinkSipaFactory(walletClient: WalletClient, publicClient: PublicClient): Promise<Address> {
  return deployContract(walletClient, publicClient, LinkSIPAFactoryAbi, LinkSIPAFactoryBytecode);
}
