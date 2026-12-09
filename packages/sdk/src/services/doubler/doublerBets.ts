/**
 * Bet accounts: the one-time address each bet is placed from, so a link holder never sees the main account. A bet
 * account is a never-deployed DoublerBet (packages/contracts/doubler/contracts/doubler_bet) that holds no signing
 * key. Its instance's immutables hash commits to its terms (the main account, the game, the token, the pot, the call
 * and a blinding), and it approves only the game's `play` for that pot and call, the stake to the game,
 * transfers back to the main account, the game paying a win straight to the main account, and a pot game's withdrawal of a pot it won to the main
 * account. Each approval reads a hint the wallet stores in its PXE before proving.
 *
 * Its keys and blinding derive from the main account's master secret, the game and the flip, so a wallet restored
 * from its master secret finds every bet account again from the game's notes.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import {
  computeInnerAuthWitHash,
  computeInnerAuthWitHashFromAction,
} from "@aztec-labs/aztec.js/authorization"
import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash, poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  CompleteAddress,
  type ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec-labs/stdlib/contract"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import { TRANSFER_META_LEN } from "@obsidion/core/constants"
import { type ContractService, DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { SpendMetadataResolver } from "../../oxide/index.js"

// Frozen 4-byte ASCII separators ("DBAC" / "DBBL"). Changing one moves every bet account, and any funds left on one
// would no longer be found.
const BET_SECRET_SEPARATOR = 0x44424143
const BET_BLINDING_SEPARATOR = 0x4442424c

/** DoublerBet's `PLAY`, `STAKE`, `SWEEP`, `PAYOUT` and `WITHDRAW`: what it approves. */
export const BET_PLAY = 1
export const BET_STAKE = 2
export const BET_SWEEP = 3
export const BET_PAYOUT = 4
export const BET_WITHDRAW = 5

// Doubler's frozen `PAYOUT_TAG` (ASCII "PAYOUT").
const PAYOUT_TAG = 0x5041594f5554n

/** Doubler's `payout_inner_hash`: what a player approves to have `settle` pay its win to `to`. */
export function payoutInnerHash(to: AztecAddress, nonce: Fr): Promise<Fr> {
  return computeInnerAuthWitHash([new Fr(PAYOUT_TAG), to.toField(), nonce])
}

/** DoublerBet's `Terms`: what the bet account's address commits to. */
export interface BetTerms {
  owner: AztecAddress
  game: AztecAddress
  token: AztecAddress
  pot: bigint
  heads: boolean
  blinding: Fr
}

/** DoublerBet's `Hint`: the parts of one approved call its terms leave free. */
export interface BetHint {
  kind:
    | typeof BET_PLAY
    | typeof BET_STAKE
    | typeof BET_SWEEP
    | typeof BET_PAYOUT
    | typeof BET_WITHDRAW
  caller: AztecAddress
  amount: bigint
  meta: Fr[]
  nonce: Fr
  transferNonce: Fr
}

export interface BetAccount {
  terms: BetTerms
  address: AztecAddress
  instance: ContractInstanceWithAddress
  /** Puts the bet account and its terms in this PXE: every read of its notes and every approval needs them. */
  register(): Promise<void>
  /** Stores the hint the bet account approves `action` from, when `hint.caller` makes it. */
  approve(action: ContractFunctionInteraction, hint: BetHint): Promise<void>
  /** Stores the hint that lets the game pay this bet's win to the main account, once, under `nonce`. */
  approvePayout(game: AztecAddress, nonce: Fr): Promise<void>
  makeSpendMetadataResolver(): Promise<SpendMetadataResolver>
}

/** The secret the bet account's keys derive from, and the blinding its terms hide the main account behind. */
export async function deriveBetSecrets(
  masterSecret: Fr,
  game: AztecAddress,
  flip: bigint,
): Promise<{ secret: Fr; blinding: Fr }> {
  const inputs = [masterSecret, game.toField(), new Fr(flip)]
  const [secret, blinding] = await Promise.all([
    poseidon2HashWithSeparator(inputs, BET_SECRET_SEPARATOR),
    poseidon2HashWithSeparator(inputs, BET_BLINDING_SEPARATOR),
  ])
  return { secret, blinding }
}

/** DoublerBet's `terms_hash`: a Poseidon2 hash of `Terms.pack()`, the instance's immutables hash. */
export function betTermsHash({ owner, game, token, pot, heads, blinding }: BetTerms): Promise<Fr> {
  return poseidon2Hash([
    owner.toField(),
    game.toField(),
    token.toField(),
    new Fr(pot),
    new Fr(heads ? 1n : 0n),
    blinding,
  ])
}

/** Spend metadata for notes owned by a keyed, never-deployed contract: its address preimage and nullifier key. */
export async function keyedSpendMetadata(
  secret: Fr,
  instance: ContractInstanceWithAddress,
): Promise<SpendMetadataResolver> {
  const [completeAddress, keys] = await Promise.all([
    CompleteAddress.fromSecretKeyAndInstance(secret, instance),
    deriveKeys(secret),
  ])
  return (nullified) =>
    Promise.resolve({
      creationTxHash: nullified.creationTxHash,
      ownerAddressPreimage: completeAddress,
      masterNullifierHidingKey: keys.masterNullifierHidingSecretKey,
    })
}

/** The bet account for flip `flip` of `terms.game`. Derivation only: `register` writes it to the PXE. */
export async function deriveBetAccount(
  deps: { wallet: ObsidionWallet; contractService: ContractService },
  masterSecret: Fr,
  flip: bigint,
  bet: Omit<BetTerms, "blinding">,
): Promise<BetAccount> {
  const { secret, blinding } = await deriveBetSecrets(masterSecret, bet.game, flip)
  const terms = { ...bet, blinding }
  // Never deployed and named by no deployment profile: the class is the one this wallet bundles.
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.doublerBet)
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt: Fr.ZERO,
    publicKeys: (await deriveKeys(secret)).publicKeys,
    immutablesHash: await betTermsHash(terms),
  })
  const { address } = instance
  const contract = Contract.at(address, artifact, deps.wallet)
  const utility = { from: NO_FROM, additionalScopes: [address] }
  const storeHint = async (innerHash: Fr, hint: BetHint) => {
    await contract.methods.store_hint!(innerHash, {
      kind: hint.kind,
      caller: hint.caller,
      amount: hint.amount,
      meta: hint.meta,
      nonce: hint.nonce,
      transfer_nonce: hint.transferNonce,
    }).simulate(utility)
  }
  return {
    terms,
    address,
    instance,
    register: async () => {
      await deps.contractService.registerUserAccount(
        instance,
        secret,
        DEFAULT_CONTRACTS.doublerBet,
        deps.wallet.pxe,
      )
      await contract.methods.store_terms!(terms).simulate(utility)
    },
    approve: async (action, hint) =>
      storeHint(await computeInnerAuthWitHashFromAction(hint.caller, action), hint),
    approvePayout: async (game, nonce) =>
      storeHint(await payoutInnerHash(terms.owner, nonce), {
        kind: BET_PAYOUT,
        caller: game,
        amount: 0n,
        meta: new Array<Fr>(TRANSFER_META_LEN).fill(Fr.ZERO),
        nonce,
        transferNonce: Fr.ZERO,
      }),
    makeSpendMetadataResolver: () => keyedSpendMetadata(secret, instance),
  }
}
