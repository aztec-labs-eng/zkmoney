import { useEffect, useState } from "react"
import { GradientText } from "@obsidion/web-ds"
import type { ContractService, ObsidionWallet } from "@obsidion/sdk"
import {
  MAX_PASSKEY_CANDIDATES,
  authKeyPubkeyHex,
  createOxideL1Reader,
  deriveBootstrapKey,
  envelopeSlot,
  parseKeyMetadata,
  resolveOxideIdentity,
  useAztecContext,
  useContractServiceContext,
  type ParsedKeyMetadata,
} from "@obsidion/front-core"
import { getConfig } from "../config/env"
import { l1PublicClient } from "../config/oxideTuple"
import { loadWalletIdentity } from "../features/identity/walletIdentity"
import { generationAddresses } from "../features/onboarding/generationAddresses"
import { loadOxideGenerations } from "../features/onboarding/oxideGenerations"
import { getAuthService } from "../platform/auth/useAuthenticator"
import { Modal } from "./Modal"

type KeyLabel = "Sign-up passkey" | "Backup passkey" | "Unknown key"

type Row = { pubkeyHex: string; label: KeyLabel; signsHere: boolean }

type AccountKeys = { rows: Row[]; authKeyCount: number }

/** The sign-up passkey keeps its raw credential id; a backup passkey carries an envelope the opener accepts. */
export function keyLabel(parsed: ParsedKeyMetadata): KeyLabel {
  if (parsed.kind === "credential-id") return "Sign-up passkey"
  if (parsed.kind !== "envelope-prefixed") return "Unknown key"
  try {
    envelopeSlot(parsed.payload)
    return "Backup passkey"
  } catch {
    return "Unknown key"
  }
}

async function readAccountKeys(
  wallet: ObsidionWallet,
  contractService: ContractService,
): Promise<AccountKeys> {
  const keys = await getAuthService().sessionKeys()
  const address = loadWalletIdentity()?.address
  if (!keys || !address) throw new Error("wallet locked")
  const config = getConfig()
  const generations = await loadOxideGenerations(wallet, contractService, config)
  const bootstrap = deriveBootstrapKey(keys.secretKey).address
  const session = (await keys.authProvider.getPubkeys())
    .map((part) => part.toString("hex"))
    .join("")
  const identity = await resolveOxideIdentity(
    generations,
    bootstrap,
    address,
    generationAddresses(config, `0x${session}`)(keys.secretKey, address),
  )
  if (identity.kind !== "verified") throw new Error(`account ${identity.kind}`)
  const { entries, authKeyCount } = await createOxideL1Reader(
    l1PublicClient(config),
  ).readAuthKeysCounted(identity.identity.account, MAX_PASSKEY_CANDIDATES)
  const rows = entries.map((entry): Row => {
    const pubkeyHex = authKeyPubkeyHex(entry) ?? `${entry.key.qx.slice(2)}${entry.key.qy.slice(2)}`
    return {
      pubkeyHex,
      label: keyLabel(parseKeyMetadata(entry.metadata)),
      signsHere: pubkeyHex === session,
    }
  })
  return { rows, authKeyCount }
}

/** The passkeys installed on the account, read from L1, with the one signing this session marked. */
export function PasskeysModal({ onClose }: { onClose: () => void }) {
  const { contractService } = useContractServiceContext()
  const { obsidionWallet } = useAztecContext()
  const [keys, setKeys] = useState<AccountKeys | "unreadable">()

  useEffect(() => {
    if (!contractService || !obsidionWallet) {
      setKeys("unreadable")
      return
    }
    let cancelled = false
    readAccountKeys(obsidionWallet, contractService).then(
      (read) => {
        if (!cancelled) setKeys(read)
      },
      () => {
        if (!cancelled) setKeys("unreadable")
      },
    )
    return () => {
      cancelled = true
    }
  }, [contractService, obsidionWallet])

  return (
    <Modal variant="create" label="Passkeys" onClose={onClose} className="ww-feedback">
      <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
        Passkeys
      </GradientText>
      <div className="ww-addresses">
        {keys === undefined && <p className="ww-supportid__note">Loading…</p>}
        {keys === "unreadable" && (
          <p className="ww-supportid__note">Couldn't read the account's keys.</p>
        )}
        {typeof keys === "object" && (
          <section className="ww-contacts__section">
            <span className="ww-contacts__label">Keys on the account</span>
            <div className="ww-contacts__group ww-addresses__group">
              {keys.rows.map((row, i) => (
                <div key={i} className="ww-addresses__row">
                  <span className="ww-addresses__head">
                    <span className="ww-addresses__label">{row.label}</span>
                    {row.signsHere && (
                      <span className="ww-addresses__chain">Signs on this device</span>
                    )}
                  </span>
                  <code className="ww-addresses__value">{row.pubkeyHex.slice(0, 8)}</code>
                </div>
              ))}
            </div>
            {keys.authKeyCount > keys.rows.length && (
              <p className="ww-supportid__note">
                The account has {keys.authKeyCount} keys; this version shows {keys.rows.length}.
              </p>
            )}
          </section>
        )}
      </div>
    </Modal>
  )
}
