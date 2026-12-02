/**
 * The account's passkey, prompted in the host's window. One ceremony returns the PRF output the
 * account's master secret derives from, so an existing zk.money account opens without onboarding;
 * each unshield prompts again to sign. The ceremony itself is the host's: Kohaku's `Host` has no
 * signer or prompt capability, so it comes in through the plugin's params.
 */
import { p256 } from "@noble/curves/p256"
import { MSK_PRF_SALT } from "@obsidion/core/constants"
import {
  WebAuthnAlphaAuthProvider,
  contextualize,
  deriveMskFromPrfOutput,
  type PrfSlot,
  type WebAuthnSignResult,
} from "@obsidion/sdk"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { Buffer } from "buffer"
import type { ZkMoneyAccountKeys, ZkMoneyAccountSource } from "./account"

export interface PasskeyAssertionRequest {
  /** 32 bytes. */
  challenge: Uint8Array
  /** base64url. */
  credentialId: string
  /** PRF `eval` inputs; absent when the ceremony only signs. */
  prf?: { first: Uint8Array; second: Uint8Array }
}

export interface PasskeyAssertion {
  /** DER-encoded P-256 signature, as WebAuthn returns it. */
  signatureDer: Uint8Array
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
  prfFirst?: Uint8Array
  prfSecond?: Uint8Array
}

/** Runs one WebAuthn `get` ceremony. A browser host prompts in its window with {@link windowPasskeyPrompt}. */
export type PasskeyPrompt = (request: PasskeyAssertionRequest) => Promise<PasskeyAssertion>

/** The zk.money passkey an account signs with. */
export interface ZkMoneyPasskey {
  /** base64url. */
  credentialId: string
  /** Uncompressed P-256 point, 0x-hex. */
  publicKey: { x: string; y: string }
  /** The PRF slot the wallet bound the master secret to when it created the passkey. */
  prfSlot: PrfSlot
  /** Every passkey of the account (x‖y hex), which its address commits to; the passkey alone when absent. */
  passkeySet?: readonly string[]
}

const fromHex = (hex: string) => Buffer.from(hex.replace(/^0x/, ""), "hex")
/** The browser's `Buffer` polyfill has no `base64url` encoding. */
const fromBase64Url = (text: string) =>
  Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64")

/** `navigator.credentials.get` with the PRF extension, in the current window. */
export function windowPasskeyPrompt(rpId: string): PasskeyPrompt {
  return async ({ challenge, credentialId, prf }) => {
    const credential = (await navigator.credentials.get({
      publicKey: {
        rpId,
        challenge: challenge as BufferSource,
        userVerification: "required",
        allowCredentials: [{ type: "public-key", id: fromBase64Url(credentialId) as BufferSource }],
        ...(prf
          ? {
              extensions: {
                prf: {
                  eval: { first: prf.first as BufferSource, second: prf.second as BufferSource },
                },
              } as AuthenticationExtensionsClientInputs,
            }
          : {}),
      },
    })) as PublicKeyCredential | null
    if (!credential) throw new Error("the passkey prompt was dismissed")
    const response = credential.response as AuthenticatorAssertionResponse
    const results = (
      credential.getClientExtensionResults() as {
        prf?: { results?: { first?: BufferSource; second?: BufferSource } }
      }
    ).prf?.results
    const bytes = (value?: BufferSource) =>
      value ? new Uint8Array(value instanceof ArrayBuffer ? value : value.buffer) : undefined
    return {
      signatureDer: new Uint8Array(response.signature),
      authenticatorData: new Uint8Array(response.authenticatorData),
      clientDataJSON: new Uint8Array(response.clientDataJSON),
      prfFirst: bytes(results?.first),
      prfSecond: bytes(results?.second),
    }
  }
}

/** The witness's raw low-s `r ‖ s` from a WebAuthn DER signature. */
export function rawSignature(der: Uint8Array): Uint8Array {
  return p256.Signature.fromDER(der).normalizeS().toCompactRawBytes()
}

/** The account's master secret, from one PRF ceremony. */
export async function unlockMasterSecret(
  prompt: PasskeyPrompt,
  passkey: ZkMoneyPasskey,
): Promise<Fr> {
  const assertion = await prompt({
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    credentialId: passkey.credentialId,
    prf: { first: MSK_PRF_SALT, second: await contextualize(MSK_PRF_SALT) },
  })
  const output = passkey.prfSlot === "second" ? assertion.prfSecond : assertion.prfFirst
  if (!output)
    throw new Error("the passkey returned no PRF output; it cannot open a zk.money account")
  return deriveMskFromPrfOutput(output)
}

/** The account's signer: each signature prompts the passkey. */
export function passkeySigner(
  prompt: PasskeyPrompt,
  passkey: ZkMoneyPasskey,
): WebAuthnAlphaAuthProvider {
  return new WebAuthnAlphaAuthProvider(
    fromHex(passkey.publicKey.x),
    fromHex(passkey.publicKey.y),
    async (challenge): Promise<WebAuthnSignResult> => {
      const assertion = await prompt({ challenge, credentialId: passkey.credentialId })
      return {
        signature: rawSignature(assertion.signatureDer),
        authenticatorData: assertion.authenticatorData,
        clientDataJSON: assertion.clientDataJSON,
      }
    },
    passkey.passkeySet,
  )
}

/** An existing zk.money account, opened by its passkey: one PRF prompt, then one prompt per signature. */
export function passkeyAccount(
  prompt: PasskeyPrompt,
  passkey: ZkMoneyPasskey,
): ZkMoneyAccountSource<ZkMoneyAccountKeys> {
  return {
    open: async () => ({
      masterSecret: await unlockMasterSecret(prompt, passkey),
      signer: passkeySigner(prompt, passkey),
    }),
  }
}
