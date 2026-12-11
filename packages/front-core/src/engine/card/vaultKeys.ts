/**
 * The secrets and hashes of a user's card Vault number `index`. Each secret derives from the account secret (MSK), so a
 * new device finds and controls the Vault from the MSK alone. The labels, the poseidon2 inputs and the message layouts
 * match `vault-client/src/{keys,hashes}.ts` of the card repository. `test/engine/card/vaultKeys.test.ts` checks them
 * against the shared vectors (`e2e/vectors/wallet.json`).
 */
import { Fr, GrumpkinScalar } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"

/** ASCII labels: each secret has its own domain. */
const LABEL = {
  vaultSecret: new Fr(0x7a6b6d2d7661756c742d736bn), // "zkm-vault-sk"
  deploySalt: new Fr(0x7a6b6d2d7661756c742d73616c74n), // "zkm-vault-salt"
  controllerSalt: new Fr(0x7a6b6d2d7661756c742d63746cn), // "zkm-vault-ctl"
  profileSalt: new Fr(0x7a6b6d2d7661756c742d70726fn), // "zkm-vault-pro"
  exitSalt: new Fr(0x7a6b6d2d7661756c742d657874n), // "zkm-vault-ext"
  recovery: new Fr(0x7a6b6d2d7661756c742d726563n), // "zkm-vault-rec"
}

/** Domain separators of the Vault contract's hashes. */
export const VAULT_DOMAIN = {
  controller: new Fr(0x6361726463746cn),
  withdraw: new Fr(0x636172647764n),
  exit: new Fr(0x63617264657874n),
  recover: new Fr(0x636172647263n),
  claim: new Fr(0x63617264636cn),
  profile: new Fr(0x6361726470726fn),
}

/** One cent in token base units: the token has 18 decimals, and 1 token is 1 USD. */
export const CENT = 10n ** 16n

/** The Vault's daily debit limit: 1,000,000 cents, in base units. */
export const DEBIT_LIMIT = 1_000_000n * CENT

export interface VaultSecrets {
  index: number
  secretKey: Fr
  deploySalt: Fr
  controllerSalt: Fr
  profileSalt: Fr
  exitSalt: Fr
  recoveryKey: GrumpkinScalar
}

export async function vaultSecrets(msk: Fr, index: number): Promise<VaultSecrets> {
  const derive = (label: Fr) => poseidon2Hash([label, msk, new Fr(index)])
  return {
    index,
    secretKey: await derive(LABEL.vaultSecret),
    deploySalt: await derive(LABEL.deploySalt),
    controllerSalt: await derive(LABEL.controllerSalt),
    profileSalt: await derive(LABEL.profileSalt),
    exitSalt: await derive(LABEL.exitSalt),
    recoveryKey: new GrumpkinScalar((await derive(LABEL.recovery)).toBigInt()),
  }
}

export async function recoveryPublicKey(secrets: VaultSecrets): Promise<{ x: Fr; y: Fr }> {
  const point = await new Schnorr().computePublicKey(secrets.recoveryKey)
  return { x: point.x, y: point.y }
}

/** A Schnorr signature in the 4 limbs that the contract reads. */
export async function signLimbs(message: Fr, key: GrumpkinScalar): Promise<Fr[]> {
  const signature = await new Schnorr().constructSignature(message, key)
  return signature.toLimbFields()
}

export function controllerCommitment(controller: AztecAddress | Fr, salt: Fr): Promise<Fr> {
  return poseidon2Hash([VAULT_DOMAIN.controller, controller, salt])
}

export function exitCommitment(amount: bigint, nonce: Fr, salt: Fr): Promise<Fr> {
  return poseidon2Hash([VAULT_DOMAIN.exit, new Fr(amount), nonce, salt])
}

export function withdrawMessage(
  vault: AztecAddress | Fr,
  to: AztecAddress | Fr,
  amount: bigint,
  expiry: bigint,
  nonce: Fr,
): Promise<Fr> {
  return poseidon2Hash([
    VAULT_DOMAIN.withdraw,
    vault,
    to,
    new Fr(amount),
    new Fr(expiry),
    nonce,
  ])
}

export function claimMessage(vault: AztecAddress | Fr, controller: Fr): Promise<Fr> {
  return poseidon2Hash([VAULT_DOMAIN.claim, vault, controller])
}

export function recoverMessage(vault: AztecAddress | Fr, controller: Fr, nonce: Fr): Promise<Fr> {
  return poseidon2Hash([VAULT_DOMAIN.recover, vault, controller, nonce])
}

/** The caps and the cards of a Vault. The Vault stores only the commitment. The Card System needs the opening. */
export interface VaultProfile {
  perTxnCents: bigint
  perDayCents: bigint
  /** Provider card ids, as the provider gives them. */
  cards: string[]
}

export async function cardHash(cardId: string): Promise<Fr> {
  const bytes = new TextEncoder().encode(cardId)
  const chunks: Fr[] = []
  for (let i = 0; i < bytes.length; i += 31) {
    const chunk = new Uint8Array(32)
    // One zero byte first, then up to 31 bytes of the id, then zero padding.
    chunk.set(bytes.subarray(i, i + 31), 1)
    chunks.push(Fr.fromBuffer(Buffer.from(chunk)))
  }
  return poseidon2Hash([new Fr(bytes.length), ...chunks])
}

export async function profileCommitment(profile: VaultProfile, salt: Fr): Promise<Fr> {
  const cards = await Promise.all(profile.cards.map(cardHash))
  return poseidon2Hash([
    VAULT_DOMAIN.profile,
    new Fr(profile.perTxnCents),
    new Fr(profile.perDayCents),
    new Fr(cards.length),
    ...cards,
    salt,
  ])
}
