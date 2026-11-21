/**
 * Bet accounts: the one-time address each bet is placed from, so a link holder never sees the main account. A bet
 * account is a never-deployed LongShotBet (packages/contracts/long_shot/contracts/long_shot_bet) that holds no signing
 * key. Its instance's immutables hash commits to its terms (the main account, the game, the token, the pot, the stake
 * and a blinding), and it approves only the game's `play` of that stake against that pot, the stake to the game,
 * transfers back to the main account, and the game paying a win straight to the main account. Each approval reads a
 * hint the wallet stores in its PXE before proving.
 *
 * Its keys and blinding derive from the main account's master secret, the game and the bet number, so a wallet
 * restored from its master secret finds every bet account again from the game's notes.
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
  type ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec-labs/stdlib/contract"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import { TRANSFER_META_LEN } from "@obsidion/core/constants"
import { type ContractService, DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { SpendMetadataResolver } from "../../oxide/index.js"
import { keyedSpendMetadata } from "../doubler/doublerBets.js"

// Frozen 4-byte ASCII separators ("LBAC" / "LBBL"). Changing one moves every bet account, and any funds left on one
// would no longer be found.
const BET_SECRET_SEPARATOR = 0x4c424143
const BET_BLINDING_SEPARATOR = 0x4c42424c

/** LongShotBet's `PLAY`, `STAKE`, `SWEEP` and `PAYOUT`: what it approves. */
export const BET_PLAY = 1
export const BET_STAKE = 2
export const BET_SWEEP = 3
export const BET_PAYOUT = 4

// LongShot's frozen `PAYOUT_TAG` (ASCII "PAYOUT").
const PAYOUT_TAG = 0x5041594f5554n

/** LongShot's `payout_inner_hash`: what a player approves to have `settle` pay its win to `to`. */
export function payoutInnerHash(to: AztecAddress, nonce: Fr): Promise<Fr> {
  return computeInnerAuthWitHash([new Fr(PAYOUT_TAG), to.toField(), nonce])
}

/** LongShotBet's `Terms`: what the bet account's address commits to. */
export interface LongShotBetTerms {
  owner: AztecAddress
  game: AztecAddress
  token: AztecAddress
  pot: bigint
  stake: bigint
  prize: bigint
  blinding: Fr
}

/** LongShotBet's `Hint`: the parts of one approved call its terms leave free. */
export interface LongShotBetHint {
  kind: typeof BET_PLAY | typeof BET_STAKE | typeof BET_SWEEP | typeof BET_PAYOUT
  caller: AztecAddress
  amount: bigint
  meta: Fr[]
  nonce: Fr
  transferNonce: Fr
}

export interface LongShotBetAccount {
  terms: LongShotBetTerms
  address: AztecAddress
  instance: ContractInstanceWithAddress
  /** Puts the bet account and its terms in this PXE: every read of its notes and every approval needs them. */
  register(): Promise<void>
  /** Stores the hint the bet account approves `action` from, when `hint.caller` makes it. */
  approve(action: ContractFunctionInteraction, hint: LongShotBetHint): Promise<void>
  /** Stores the hint that lets the game pay this bet's win to the main account, once, under `nonce`. */
  approvePayout(game: AztecAddress, nonce: Fr): Promise<void>
  makeSpendMetadataResolver(): Promise<SpendMetadataResolver>
}

/** The secret the bet account's keys derive from, and the blinding its terms hide the main account behind. */
export async function deriveLongShotBetSecrets(
  masterSecret: Fr,
  game: AztecAddress,
  bet: bigint,
): Promise<{ secret: Fr; blinding: Fr }> {
  const inputs = [masterSecret, game.toField(), new Fr(bet)]
  const [secret, blinding] = await Promise.all([
    poseidon2HashWithSeparator(inputs, BET_SECRET_SEPARATOR),
    poseidon2HashWithSeparator(inputs, BET_BLINDING_SEPARATOR),
  ])
  return { secret, blinding }
}

/** LongShotBet's `terms_hash`: a Poseidon2 hash of `Terms.pack()`, the instance's immutables hash. */
export function longShotBetTermsHash({
  owner,
  game,
  token,
  pot,
  stake,
  prize,
  blinding,
}: LongShotBetTerms): Promise<Fr> {
  return poseidon2Hash([
    owner.toField(),
    game.toField(),
    token.toField(),
    new Fr(pot),
    new Fr(stake),
    new Fr(prize),
    blinding,
  ])
}

/** The bet account for bet `bet` of `terms.game`. Derivation only: `register` writes it to the PXE. */
export async function deriveLongShotBetAccount(
  deps: { wallet: ObsidionWallet; contractService: ContractService },
  masterSecret: Fr,
  bet: bigint,
  terms: Omit<LongShotBetTerms, "blinding">,
): Promise<LongShotBetAccount> {
  const { secret, blinding } = await deriveLongShotBetSecrets(masterSecret, terms.game, bet)
  const full = { ...terms, blinding }
  // Never deployed and named by no deployment profile: the class is the one this wallet bundles.
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.longShotBet)
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt: Fr.ZERO,
    publicKeys: (await deriveKeys(secret)).publicKeys,
    immutablesHash: await longShotBetTermsHash(full),
  })
  const { address } = instance
  const contract = Contract.at(address, artifact, deps.wallet)
  const utility = { from: NO_FROM, additionalScopes: [address] }
  const storeHint = async (innerHash: Fr, hint: LongShotBetHint) => {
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
    terms: full,
    address,
    instance,
    register: async () => {
      await deps.contractService.registerUserAccount(
        instance,
        secret,
        DEFAULT_CONTRACTS.longShotBet,
        deps.wallet.pxe,
      )
      await contract.methods.store_terms!(full).simulate(utility)
    },
    approve: async (action, hint) =>
      storeHint(await computeInnerAuthWitHashFromAction(hint.caller, action), hint),
    approvePayout: async (game, nonce) =>
      storeHint(await payoutInnerHash(full.owner, nonce), {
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
