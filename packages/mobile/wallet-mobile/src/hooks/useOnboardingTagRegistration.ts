import { useCallback } from "react"
import assert from "assert"
import { TagService, useAccountContext, useAztecContext } from "@obsidion/front-core"
import {
  deriveResolverKeys,
  deriveBaseRecoveryKeys,
  extractResolverKeyNode,
} from "@obsidion/l1-bridge/stealth"

import { ENS_GATEWAY_URL, IS_SIMULATOR } from "../config"
import { XmtpIdentityService } from "../backend/xmtp/XmtpIdentityService"
import { recordCurrentWalletIdentityTag } from "../profile/currentWalletIdentity"
import { computeRegisterMessage, signTagRegistration } from "../utils/tagAuth"
import { TagAttestService } from "../platform/TagAttestService"
import { computeRegistrationMessageHash, signWithSecp256k1 } from "@/utils/stealthAuth"

export type OnboardingTagRegistrationResult =
  | { status: "registered"; tag: string }
  | { status: "taken" }

export function useOnboardingTagRegistration() {
  const { obsidionAccount, getSecretKey } = useAccountContext()
  const { rollupAddress } = useAztecContext()

  return useCallback(
    async (tag: string): Promise<OnboardingTagRegistrationResult> => {
      const tagService = new TagService(ENS_GATEWAY_URL)
      const lookup = await tagService.lookupTag(tag)
      if (lookup.exists) {
        return { status: "taken" }
      }

      const secretKey = await getSecretKey()
      if (!secretKey) throw new Error("Secret key not available")

      const l2Address = obsidionAccount?.getAddress().toString() ?? ""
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

      const resolver = deriveResolverKeys(secretKey.toBigInt())
      const baseRecovery = deriveBaseRecoveryKeys(secretKey.toBigInt())
      const resolverKeyNode = extractResolverKeyNode(resolver.resolverPrivateKey)
      const xpriv = resolverKeyNode.privateExtendedKey
      const msgHashStealth = computeRegistrationMessageHash(
        tag,
        resolver.resolverPublicKey,
        l2Address,
        xpriv,
        baseRecovery.baseRecoveryPublicKey,
      )
      const stealthSig = signWithSecp256k1(
        resolver.resolverPrivateKey,
        msgHashStealth,
        resolver.resolverPublicKey,
      )
      const stealthKeys = {
        resolverPublicKey: resolver.resolverPublicKey,
        resolverKeyNodeXpriv: xpriv,
        baseRecoveryPublicKey: baseRecovery.baseRecoveryPublicKey,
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

      return { status: "registered", tag }
    },
    [getSecretKey, obsidionAccount, rollupAddress],
  )
}
