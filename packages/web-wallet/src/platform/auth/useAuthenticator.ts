import {
  bestEffort,
  compAddrToAztecAddrStr,
  valueOf,
  type AccountRecord,
  type Database,
  WalletError,
  type Page,
  type Service,
} from "@obsidion/front-core"
import { Network } from "@obsidion/core/constants"
import {
  BrowserPasskeyCeremony,
  CHROMIUM_VIRTUAL_AUTHENTICATOR_AAGUID,
  DEFAULT_CEREMONY_TIMING,
  type PasskeyCeremony,
  type TabRequestSink,
} from "@obsidion/passkey-web"
import { AUTH_TYPE, type ObsidionWallet } from "@obsidion/sdk"
import { writeDeviceKeys } from "../storage/deviceKeys"
import { ceremonyClock } from "./ceremonyClock"
import {
  WebAlphaAuthService,
  type StoredAccountSnapshot,
  type WebAlphaAuthServiceOptions,
} from "./WebAlphaAuthService"

function recordingCreateRequests(ceremony: PasskeyCeremony, db: Database): PasskeyCeremony {
  return {
    create: (request) => {
      void bestEffort(
        "unknown",
        writeDeviceKeys(db, {
          lastCreateRequest: JSON.stringify({
            authenticatorAttachment: request.authenticatorAttachment,
            hints: request.hints,
            timeoutMs: request.timeoutMs,
          }),
        }),
      )
      return ceremony.create(request)
    },
    assert: (request) => ceremony.assert(request),
  }
}

export type AuthConfig = { network: Network; rpId: string; rpName: string }

export function createAuthService(
  config: AuthConfig,
  {
    passkeyRequest,
    ...page
  }: Pick<
    WebAlphaAuthServiceOptions,
    "database" | "device" | "sessionLock" | "signing" | "analytics" | "now"
  > &
    Pick<Page, "seconds"> & { passkeyRequest: TabRequestSink },
  onSessionSaved: () => Promise<void>,
): WebAlphaAuthService {
  const virtualAuthenticators = import.meta.env.VITE_E2E_VIRTUAL_AUTHENTICATORS === "true"
  if (virtualAuthenticators && config.network === Network.MAINNET) {
    throw new WalletError(
      "config.invalid",
      "VITE_E2E_VIRTUAL_AUTHENTICATORS widens the passkey provider allowlist — not valid on mainnet",
    )
  }
  const { tracker } = page.analytics.passkeys
  const ceremony = tracker.wrap(
    new BrowserPasskeyCeremony(
      ceremonyClock(page),
      DEFAULT_CEREMONY_TIMING,
      tracker.requestHook,
      passkeyRequest,
    ),
  )
  return new WebAlphaAuthService({
    ...page,
    rpId: config.rpId,
    rpName: config.rpName,
    ceremony: virtualAuthenticators ? recordingCreateRequests(ceremony, page.database) : ceremony,
    laptopHints: virtualAuthenticators ? null : undefined,
    extraProviders: virtualAuthenticators ? [CHROMIUM_VIRTUAL_AUTHENTICATOR_AAGUID] : undefined,
    onSessionSaved,
  })
}

export type AccountsOf = () => Pick<AccountRecord, "get" | "apply"> | null

async function readStoredAccount(accounts: AccountsOf): Promise<StoredAccountSnapshot | null> {
  const account = await accounts()?.get()
  if (!account) return null
  const passkey =
    account.signKeyConfig.type === AUTH_TYPE.WEB_AUTHN ? account.signKeyConfig.webauthnData : null
  if (!passkey) return { kind: "other" }
  return {
    kind: "webauthn",
    credentialId: passkey.credentialId,
    pubkey: passkey.pubkey,
    address: await compAddrToAztecAddrStr(account.completeAddress),
  }
}

export function walletAuth(
  service: WebAlphaAuthService,
  wallet: ObsidionWallet,
  accounts: AccountsOf,
): WebAlphaAuthService {
  service.setAddressDeriver(async (msk, passkeys) =>
    (await wallet.deriveAccountAddress(msk, passkeys)).toString(),
  )
  service.setAccountReader(() => readStoredAccount(accounts))
  service.setSignerWriter(
    async (signer) => void (await accounts()?.apply({ type: "signerReplaced", signer })),
  )
  return service
}

export function bindWalletAuth(
  service: WebAlphaAuthService,
  wallet: Service<ObsidionWallet>,
  accounts: AccountsOf,
): void {
  const bind = () => {
    const ready = valueOf(wallet)
    if (!ready) return
    off()
    walletAuth(service, ready, accounts)
  }
  const off = wallet.subscribe(bind)
  bind()
}
