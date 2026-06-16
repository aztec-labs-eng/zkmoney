import { useCallback } from "react"
import assert from "assert"
import { TagService, normalizeTag, useAccountContext, useAztecContext } from "@obsidion/front-core"
import {
  deriveStealthKeys,
  deriveRefundBaseKeys,
  extractViewingKeyNode,
} from "@obsidion/l1-bridge/stealth"

import { ENS_GATEWAY_URL, IS_SIMULATOR } from "../config"
import { XmtpIdentityService } from "../backend/xmtp/XmtpIdentityService"
import { recordCurrentWalletIdentityTag } from "../profile/currentWalletIdentity"
import { recordPasskeyIdentityMapping } from "../platform/passkey/passkeyIdentityMapping"
import { computeRegisterMessage, signTagRegistration } from "../utils/tagAuth"
import { TagAttestService } from "../platform/TagAttestService"
import { computeRegistrationMessageHash, signWithSecp256k1 } from "@/utils/stealthAuth"

export type OnboardingTagRegistrationResult =
  | { status: "registered"; tag: string }
  | { status: "taken" }

/** Minimal account shape needed for registration — lets callers pass a freshly
 * created account before the context state has propagated to this closure. */
interface RegistrationAccount {
  getAddress(): { toString(): string }
}

export function useOnboardingTagRegistration() {
  const { obsidionAccount, getSecretKey } = useAccountContext()
  const { rollupAddress } = useAztecContext()

  return useCallback(
    async (
      tag: string,
      accountOverride?: RegistrationAccount,
    ): Promise<OnboardingTagRegistrationResult> => {
      const tagService = new TagService(ENS_GATEWAY_URL)
      const lookup = await tagService.lookupTag(tag)
      if (lookup.exists) {
        return { status: "taken" }
      }

      const secretKey = await getSecretKey()
      if (!secretKey) throw new Error("Secret key not available")

      const account: RegistrationAccount | undefined = accountOverride ?? obsidionAccount
      const l2Address = account?.getAddress().toString() ?? ""
      if (!l2Address) throw new Error("Account address not available")

      const xmtpIdentityService = new XmtpIdentityService()
      const xmtpIdentityResult = await xmtpIdentityService.prepareXmtpIdentity(secretKey)
      if (xmtpIdentityResult.status === "failed") {
        throw new Error(xmtpIdentityResult.reason)
      }
      const { xmtpAddress } = xmtpIdentityResult.identity

      const { signature, taggingPubKey } = await signTagRegistration(
        secretKey,
        tag,
        l2Address,
        xmtpAddress,
      )

      const tagAttestService = new TagAttestService()
      const msgHash = computeRegisterMessage(tag, l2Address, taggingPubKey, xmtpAddress)

      // TODO: there is a race condition here, attest assertion is not always avaialble
      const { attestAssertion, attestKeyId } = await tagAttestService
        .generateTagAssertion(Buffer.from(msgHash))
        .catch(() => ({} as { attestAssertion?: string; attestKeyId?: string }))

      const stealth = deriveStealthKeys(secretKey.toBigInt())
      const refundBase = deriveRefundBaseKeys(secretKey.toBigInt())
      const viewingKeyNode = extractViewingKeyNode(stealth.viewingPrivateKey)
      const xpriv = viewingKeyNode.privateExtendedKey
      const msgHashStealth = computeRegistrationMessageHash(
        tag,
        stealth.spendingPublicKey,
        l2Address,
        xpriv,
        refundBase.refundBasePublicKey,
      )
      const stealthSig = signWithSecp256k1(
        stealth.spendingPrivateKey,
        msgHashStealth,
        stealth.spendingPublicKey,
      )
      const stealthKeys = {
        spendingPublicKey: stealth.spendingPublicKey,
        viewingKeyNodeXpriv: xpriv,
        refundBasePublicKey: refundBase.refundBasePublicKey,
        stealthSignature: stealthSig,
      }
      assert(stealthKeys, "Stealth keys not derived")
      if (!IS_SIMULATOR) {
        assert(attestAssertion, "Tagging public key not derived")
      }

      await tagService.registerTag(
        tag,
        l2Address,
        taggingPubKey,
        rollupAddress ?? "",
        signature,
        xmtpAddress,
        attestAssertion,
        attestKeyId,
        stealthKeys,
      )
      await recordCurrentWalletIdentityTag({ l2Address, tag })
      await recordPasskeyIdentityMapping({ l2Address, usertag: normalizeTag(tag) })

      return { status: "registered", tag }
    },
    [getSecretKey, obsidionAccount, rollupAddress],
  )
}
