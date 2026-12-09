/**
 * The web's part of a session: wallet-features' `sessionFront` over the page, with what only the
 * web has and the parts it types itself. `openSession` takes it through its deps, so `session/`
 * imports no feature.
 */
import { WalletError } from "@obsidion/core/errors"
import { claimSponsorContext, createDoublerGames, sponsorDeps } from "@obsidion/front-core"
import { RAIL_REGISTERED } from "@obsidion/sdk"
import { resolveAssetConstants } from "@obsidion/front-core/assets"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import type { MessagingPort } from "@obsidion/wallet-features/flows/contacts/inbox"
import { sessionFront, type FrontPorts } from "@obsidion/wallet-features/flows/sessionFront"
import type { SessionFront } from "@obsidion/wallet-features/flows/sessionTasks"
import { sessionDoubler } from "../ui/doubler/doublerReads"
import type { DemoMode } from "../dev/demoFlag"
import { contractAddresses } from "../session/contractAddresses"
import { signedInAccount } from "../session/session"
import { reloadIfSessionSwitched } from "../session/sessionReload"
import { markWalletOpened } from "../platform/storage/deviceKeys"
import { messagingCapability } from "../platform/xmtp/messagingCapability"
import { WebXmtpClient } from "../platform/xmtp/WebXmtpClient"
import { buildBackupAddDeps, buildBackupFlowDeps } from "./backupPasskeyRuntime"
import type { Page } from "./sessionDeps"
import { signInDeps } from "./signInDeps"

/** What only the web has, which the shared front reads: the web runs every Task group. */
export const webPorts = (demo: Pick<DemoMode, "active">): FrontPorts => ({
  catchUp: {
    signInDeps,
    applySnapshot: (session, snapshot) => signedInAccount(session).apply(snapshot),
    reload: reloadIfSessionSwitched,
  },
  demo,
  markWalletOpened,
})

/**
 * The account's XMTP client over the page's keys, network and settings. Demo mode has no network
 * identity to register, so it runs no messaging and its views show the seeded stores as they are.
 */
function webMessaging({
  auth,
  config,
  device,
  demo,
  now,
  seconds,
}: Page): MessagingPort | undefined {
  if (demo.active()) return undefined
  return {
    supported: messagingCapability() === "ok",
    deriveDbKey: () => auth.getDerivedKey("xmtp-store"),
    async createClient(dbEncryptionKey, inbox, signal) {
      const msk = await auth.getSecretKey()
      if (!msk) throw new WalletError("invariant", "no secret key to derive the xmtp identity")
      return WebXmtpClient.create({
        msk,
        dbEncryptionKey,
        env: config.xmtpEnv,
        inbox,
        clock: { now, seconds },
        signal,
      })
    },
    // No history server on `local`.
    deviceSync: config.xmtpEnv !== "local",
    allowNonContactRequests: () => device.get().allowNonContactRequests,
  }
}

/** Builds the web's part of each session over `page`, with `ports`, and adds the parts the web types. */
export function webFront(page: Page, ports: FrontPorts = webPorts(page.demo)): SessionFront {
  return (core, account, shared) => {
    const front = { messaging: webMessaging(page), ...ports }
    const work = sessionFront(page, front, core, account, shared)
    const { wallet, contractService } = core.deps
    const doublerGames = core.deps.signIn ? createDoublerGames({ db: core.db }) : null
    const sponsorSession = {
      ...core,
      page,
      auth: page.auth,
      device: page.device,
      sessionLock: page.sessionLock,
      subscriptionChecks: work.parts.subscriptionChecks,
      oweFpcRefuel: shared.fees.oweFpcRefuel,
      sipaDiscovery: work.parts.sipaDiscovery,
    }
    return {
      ...work,
      // Assigned, not spread: a spread would read every part the shared front builds on its first read.
      parts: Object.assign(work.parts, {
        auth: page.auth,
        device: page.device,
        sessionLock: page.sessionLock,
        signup: page.signup,
        pastUser: page.pastUser,
        claims: page.claims,
        onboardingMock: page.onboardingMock,
        demoDepositAddress: page.demoDepositAddress,
        /** The backup passkey's add and rotation deps, over the web's passkey and links. */
        backupPasskeyDeps: { add: buildBackupAddDeps, flow: buildBackupFlowDeps },
        /** The contracts the settings list, read while a view subscribes. */
        contractAddresses: contractAddresses(page.query, { contractService, wallet }),
        /** The doubler games this account opened; a visitor opens none. */
        doublerGames,
        /** Each doubler link's client and game, and opening new games; a visitor cannot play. */
        doubler: sessionDoubler({
          query: page.query,
          read: async () => ({
            wallet: await wallet.ready(),
            contractService: await contractService.ready(),
          }),
          signer:
            core.account &&
            (async () => {
              const kit = await sponsorDeps(sponsorSession)
              const [sponsor, teeSigner, masterSecret] = await Promise.all([
                claimSponsorContext(kit, RAIL_REGISTERED),
                core.teeSigner.ready(),
                page.auth.getSecretKey(),
              ])
              if (!masterSecret) throw new WalletError("account.unlockWithPasskey")
              return {
                wallet: kit.wallet,
                contractService: kit.contractService,
                account: kit.account,
                masterSecret,
                sponsor,
                teeSigner,
              }
            }),
          games: doublerGames,
          now: page.now,
          seconds: page.seconds,
          operator: core.token && {
            operations: core.operations,
            prover: page.prover,
            cancelled: flowCancelled(page.platform),
            rowBase:
              page.loaders.doublerRowBase ??
              (async () => {
                const [w, info] = await Promise.all([
                  wallet.ready(),
                  core.token!.ready().then((t) => t.fetchTokenInformation()),
                ])
                const asset = resolveAssetConstants(page.config.network).DAI
                return {
                  networkId: w.networkId.toLowerCase(),
                  token: { ...info, logo: asset.logo, price: asset.price, amount: 0 },
                }
              }),
          },
          fakes: page.loaders,
        }),
      }),
    }
  }
}
