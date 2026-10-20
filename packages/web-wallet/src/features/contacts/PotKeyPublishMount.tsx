/**
 * Publishes this account's pot key beside its name, so anyone can seat it in a pot before it joins
 * anything. A self-signed POST, never a tx or a passkey prompt, and it rides the first tap of a
 * session: a locked wallet waits for the next tap, a failure waits for the next session.
 */
import { useEffect } from "react"
import { AccountServiceClient, deriveBootstrapKey, signPotKeyRecord } from "@obsidion/front-core"
import { derivePotSigningPubkey, encodePotPubkey } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { bootstrapKeyProvider } from "../onboarding/recoveryProbes"

/** What was last published, as `service|chain|pubkey`. */
export const POT_KEY_PUBLISHED_KEY = "potKey.published"

export type PotKeyPublishOutcome = "published" | "already" | "locked"

export async function publishOwnPotKey(): Promise<PotKeyPublishOutcome> {
  const masterSecret = await getAuthService().getSecretKey()
  if (!masterSecret) return "locked"
  const config = getConfig()
  const pubkey = encodePotPubkey(await derivePotSigningPubkey(masterSecret))
  const mark = `${config.accountServiceUrl}|${config.l1ChainId}|${pubkey}`
  if (accountLocalStorage.getItem(POT_KEY_PUBLISHED_KEY) === mark) return "already"
  const record = await signPotKeyRecord(masterSecret, config.l1ChainId)
  await new AccountServiceClient(config.accountServiceUrl, {
    bootstrapProvider: bootstrapKeyProvider(deriveBootstrapKey(masterSecret)),
  }).publishPotKey(record)
  accountLocalStorage.setItem(POT_KEY_PUBLISHED_KEY, mark)
  return "published"
}

export function PotKeyPublishMount() {
  useEffect(() => {
    if (!getConfig().splitLinksEnabled) return
    let busy = false
    const stop = () => window.removeEventListener("pointerdown", onTap, true)
    function onTap() {
      if (busy) return
      busy = true
      publishOwnPotKey().then(
        (outcome) => {
          if (outcome === "locked") busy = false
          else stop()
        },
        (err) => {
          console.warn("[pots] pot key publish failed", err)
          stop()
        },
      )
    }
    window.addEventListener("pointerdown", onTap, true)
    return stop
  }, [])
  return null
}
