/**
 * The account a plugin instance acts for: a zk.money account, or any Aztec account contract. A
 * zk.money account's address commits to its master secret and a set of P-256 keys, and it verifies a
 * WebAuthn envelope, so any holder of such a key and the master secret can act for it. Another
 * account, such as Schnorr or ECDSA, brings its contract and secret key, and the plugin deploys it
 * on first use. Neither needs a zk.money name: an account without one receives on its own deposit
 * addresses, which need no resolver. The plugin takes the source as a parameter, so a wallet can
 * bring a passkey, a key from the Kohaku keystore, or its own account.
 */
import { NO_FROM, type Account, type AccountContract } from "@aztec-labs/aztec.js/account"
import { Fq, Fr } from "@aztec-labs/aztec.js/fields"
import { AccountManager, ContractInitializationStatus } from "@aztec-labs/aztec.js/wallet"
import { SchnorrAccountContract } from "@aztec-labs/accounts/schnorr/lazy"
import type { Keystore } from "@kohaku-eth/plugins"
import { p256 } from "@noble/curves/p256"
import {
  WebAuthnAlphaAuthProvider,
  accountSpendMetadataResolvers,
  type ObsidionAccount,
  type ObsidionWallet,
  type WebAuthnSignResult,
} from "@obsidion/sdk"
import { Buffer } from "buffer"
import type { ZkMoneySponsorship } from "./sponsorship"

/** A zk.money account. */
export interface ZkMoneyAccountKeys {
  /** The root every key of the account derives from. */
  masterSecret: Fr
  /** Signs the account's batches with a P-256 key in its passkey set. */
  signer: WebAuthnAlphaAuthProvider
}

/** Any Aztec account contract, with its signer inside `contract`. */
export interface AztecAccountKeys {
  contract: AccountContract
  /** The account's Aztec secret key: its address and its note keys derive from it. */
  secretKey: Fr
  salt: Fr
  /** The stub the wallet simulates the account's entrypoint with. */
  simulateAs: "schnorr" | "ecdsasecp256k1" | "ecdsasecp256r1"
  /**
   * The secret the account's deposit keys derive from: its stealth key, its own deposit addresses
   * and its L1 recovery account. Keep it stable, or its earlier deposit addresses stop deriving.
   */
  depositSecret: Fr
}

export interface ZkMoneyAccountSource<
  K extends ZkMoneyAccountKeys | AztecAccountKeys = ZkMoneyAccountKeys | AztecAccountKeys,
> {
  /** Opens the account; the plugin calls it once per session. */
  open(): Promise<K>
}

/** The account as the plugin drives it: an Aztec account that resolves its own spend metadata. */
export type ActingAccount = Account &
  Pick<ObsidionAccount, "makeSpendMetadataResolver" | "makeDepositSpendMetadataResolver">

/**
 * Hosts `keys`' account in the wallet: registers its contract and secret key in the PXE, then
 * deploys it on first use, paid by `sponsorship`. ClaimFPC admits only zk.money accounts, so the
 * sponsorship must be a fee payment method.
 */
export async function hostAztecAccount(
  wallet: ObsidionWallet,
  keys: AztecAccountKeys,
  sponsorship: ZkMoneySponsorship,
): Promise<ActingAccount> {
  if (sponsorship.kind !== "feePayment") {
    throw new Error("ClaimFPC sponsors zk.money accounts only; pass a fee payment method")
  }
  const manager = await AccountManager.create(wallet, keys.secretKey, keys.contract, {
    salt: keys.salt,
  })
  await wallet.registerContract(
    manager.getInstance(),
    await keys.contract.getContractArtifact(),
    keys.secretKey,
  )
  const completeAddress = await manager.getCompleteAddress()
  const account = keys.contract.getAccount(completeAddress)
  wallet.registerAccount(account, keys.simulateAs)
  const { initializationStatus } = await wallet.getContractMetadata(completeAddress.address)
  if (initializationStatus !== ContractInitializationStatus.INITIALIZED) {
    await (
      await manager.getDeployMethod()
    ).send({
      from: NO_FROM,
      fee: { paymentMethod: await sponsorship.paymentMethod(wallet) },
    })
  }
  const { spend, deposit } = await accountSpendMetadataResolvers(keys.secretKey, completeAddress)
  return Object.assign(account, {
    makeSpendMetadataResolver: async () => spend,
    makeDepositSpendMetadataResolver: async () => deposit,
  })
}

/** zk.money's purpose: `0x7a6b`, "zk". */
export const ZKMONEY_PURPOSE = 31339

const bytesOf = (hex: string) => Buffer.from(hex.slice(2), "hex")

/**
 * A Schnorr account from the host's keystore under `m/31339'/2'/{index}'`: the Aztec secret key at
 * `/0'`, the Schnorr signing key at `/1'` and the deposit secret at `/2'`. It signs with no prompt
 * and is portable with the mnemonic.
 */
export function schnorrKeystoreAccount(
  keystore: Keystore,
  { index = 0 }: { index?: number } = {},
): ZkMoneyAccountSource<AztecAccountKeys> {
  const base = `m/${ZKMONEY_PURPOSE}'/2'/${index}'`
  return {
    async open() {
      const [secret, signing, deposit] = await Promise.all(
        ["0'", "1'", "2'"].map((leaf) => keystore.deriveAt(`${base}/${leaf}`)),
      )
      return {
        contract: new SchnorrAccountContract(Fq.fromBufferReduce(bytesOf(signing!))),
        secretKey: Fr.fromBufferReduce(bytesOf(secret!)),
        salt: Fr.ZERO,
        simulateAs: "schnorr",
        depositSecret: Fr.fromBufferReduce(bytesOf(deposit!)),
      }
    },
  }
}

/** The browser's `Buffer` polyfill has no `base64url` encoding. */
const base64Url = (bytes: Buffer) =>
  bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")

const sha256 = async (data: Uint8Array) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", data))

/**
 * An account whose two keys come from the host's keystore under `m/31339'/1'/{index}'`: the P-256
 * signing key at `/0'` and the master secret at `/1'`. It signs WebAuthn envelopes itself with
 * `rpId`, which the account contract does not check. The account is portable with the mnemonic but
 * has no user verification of its own.
 */
export function keystoreAccount(
  keystore: Keystore,
  { index = 0, rpId = "kohaku.zk.money" }: { index?: number; rpId?: string } = {},
): ZkMoneyAccountSource<ZkMoneyAccountKeys> {
  const base = `m/${ZKMONEY_PURPOSE}'/1'/${index}'`
  return {
    async open() {
      const key = BigInt(await keystore.deriveAt(`${base}/0'`)) % p256.CURVE.n
      if (key === 0n) throw new Error(`the keystore derived no P-256 key at ${base}/0'`)
      const point = p256.getPublicKey(key, false)
      const authenticatorData = new Uint8Array(37)
      authenticatorData.set(await sha256(new TextEncoder().encode(rpId)), 0)
      authenticatorData[32] = 0x05
      const sign = async (challenge: Buffer): Promise<WebAuthnSignResult> => {
        const clientDataJSON = new TextEncoder().encode(
          `{"type":"webauthn.get","challenge":"${base64Url(
            challenge,
          )}","origin":"https://${rpId}"}`,
        )
        const signed = new Uint8Array(37 + 32)
        signed.set(authenticatorData, 0)
        signed.set(await sha256(clientDataJSON), 37)
        const signature = p256.sign(await sha256(signed), key, { lowS: true }).toCompactRawBytes()
        return { signature, authenticatorData, clientDataJSON }
      }
      const secret = await keystore.deriveAt(`${base}/1'`)
      return {
        masterSecret: Fr.fromBufferReduce(Buffer.from(secret.slice(2), "hex")),
        signer: new WebAuthnAlphaAuthProvider(
          Buffer.from(point.subarray(1, 33)),
          Buffer.from(point.subarray(33)),
          sign,
        ),
      }
    },
  }
}
