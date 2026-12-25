import path from "node:path"

// These replacements exist only in the server started by pnpm ui:capture.
export function flowFixturePlugin(walletDir) {
  const fixtures = path.join(walletDir, "scripts/ui-capture/fixtures")
  const modules = new Map(
    [
      ["dev/seedDemo.ts", "seed.ts"],
      ["dev/demoDeposit.ts", "demo-deposit.ts"],
      ["../../wallet-features/src/flows/contacts/contactPay.ts", "contact-pay.ts"],
      ["../../wallet-features/src/flows/paylink/sponsoredPaylink.ts", "paylinks.ts"],
      ["../../wallet-features/src/flows/paylink/linkStatus.ts", "link-status.ts"],
      ["../../wallet-features/src/flows/paylink/useClaimCountdown.ts", "claim-countdown.ts"],
      ["../../wallet-features/src/flows/paylink/paylinkExit.ts", "paylink-exit.ts"],
      ["../../wallet-features/src/flows/withdraw/withdrawGateway.ts", "withdraw.ts"],
      ["../../wallet-features/src/flows/withdraw/directWithdrawal.ts", "direct-withdrawal.ts"],
      ["../../wallet-features/src/flows/deposit/fundDeposit.ts", "deposits.ts"],
      ["../../wallet-features/src/flows/deposit/sipaAddresses.ts", "deposit-addresses.ts"],
      ["../../wallet-features/src/flows/broadcasts/slotExecutor.ts", "slot-executor.ts"],
      ["../../wallet-features/src/flows/paylink/usePolledChainSeconds.ts", "chain-time.ts"],
      ["session/useL1Wallet.ts", "l1-wallet.ts"],
      ["../../front-core/src/engine/deposits/l1DepositTokenBalance.ts", "deposit-balance.ts"],
      ["app/depositProcessing.ts", "deposit-processing.ts"],
      ["../../front-core/src/engine/sponsorship/readAllowance.ts", "allowance.ts"],
      ["../../front-core/src/engine/sponsorship/sponsoredRail.ts", "sponsored-rail.ts"],
      ["../../front-core/src/engine/sponsorship/withdrawalCapacity.ts", "withdrawal-capacity.ts"],
      ["ui/withdraw/withdrawQuote.tsx", "swap-simulation.ts"],
      ["../../wallet-features/src/flows/withdraw/useFasterWithdrawal.ts", "faster-withdrawal.ts"],
      ["../../wallet-features/src/flows/useEtherfiAddressVerdict.ts", "etherfi-check.ts"],
      ["../../wallet-features/src/flows/requests/accountlessRequest.ts", "request-landing.ts"],
      ["lib/feedback.ts", "feedback.ts"],
      ["../../wallet-features/src/flows/registration/registrationFront.ts", "registration.ts"],
      [
        "../../wallet-features/src/flows/registration/registrationDetection.ts",
        "registration-detection.ts",
      ],
      ["../../wallet-features/src/flows/sipa/useDepositWatch.ts", "registration-deposit.ts"],
      ["../../wallet-features/src/flows/onboarding/tagClaim.ts", "registration-account.ts"],
      ["../../wallet-features/src/flows/identity/passkeyAccount.ts", "passkey-account.ts"],
      ["../../front-core/src/engine/registration/nameAvailability.ts", "name-availability.ts"],
      ["../../wallet-features/src/flows/invite/useInvite.ts", "invite.ts"],
      ["../../wallet-features/src/flows/backupPasskey/backupScreen.ts", "backup-screen.ts"],
      ["../../wallet-features/src/flows/backupPasskey/accountKeys.ts", "account-keys.ts"],
      ["../../wallet-features/src/flows/backupPasskey/useAccountKeys.ts", "use-account-keys.ts"],
      ["../../wallet-features/src/flows/backupPasskey/accountHistory.ts", "account-history.ts"],
      ["../../front-core/src/engine/page/oxideGenerations.ts", "oxide-generations.ts"],
      ["../../front-core/src/engine/balances/savingsLine.ts", "savings.ts"],
      ["../../front-core/src/engine/verified/verifiedCredential.ts", "credential.ts"],
      ["../../wallet-features/src/flows/verified/credentialIssue.ts", "credential-issue.ts"],
      ["platform/zkPassport.ts", "zk-passport.ts"],
      ["../../front-core/src/engine/paylinks/ticketOffer.ts", "golden-ticket-offer.ts"],
      ["ui/portfolio/accountTotals.ts", "account-totals.ts"],
    ].map(([source, fixture]) => [
      path.join(walletDir, "src", source),
      path.join(fixtures, fixture),
    ]),
  )
  const contextConsumers = new Set(
    [
      "ui/contacts/ContactPayScreen/ContactPayScreen.tsx",
      "ui/onboarding/OnboardingScreen/OnboardingScreen.tsx",
      "../../wallet-features/src/flows/paylink/usePaylinkDeps.ts",
      "ui/paylink/LinkViewScreen/LinkViewScreen.tsx",
      "ui/withdraw/WithdrawFlow/WithdrawFlow.tsx",
      "ui/deposit/DepositScreen/DepositScreen.tsx",
      "ui/deposit/DepositFromWalletModal/DepositFromWalletModal.tsx",
      "ui/backupPasskey/BackupPasskeyHost/BackupPasskeyHost.tsx",
      "ui/backupPasskey/PasskeysModal.tsx",
    ].map((file) => path.join(walletDir, "src", file)),
  )
  // The screens and the page read capacity stores and keys through the capacity fixture.
  const capacityReaders = new Set(
    [
      "../../wallet-features/src/flows/pageChain.ts",
      "../../wallet-features/src/flows/deposit/useTargetCapacity.ts",
      "../../wallet-features/src/flows/deposit/useFundingCapacity.ts",
      "../../wallet-features/src/flows/limits/useAboutLimitsCapacity.ts",
    ].map((file) => path.join(walletDir, "src", file)),
  )
  const chainClockReaders = new Set(
    [
      "ui/paylink/ClaimLinkSheet/ClaimLinkSheet.tsx",
      "ui/activity/TxDetailModal/TxDetailModal.tsx",
    ].map((file) => path.join(walletDir, "src", file)),
  )
  const rotationReaders = new Set(
    ["ui/backupPasskey/PasskeysModal.tsx"].map((file) => path.join(walletDir, "src", file)),
  )
  const verifyFlowPorts = path.join(
    walletDir,
    "../wallet-features/src/flows/verified/verifyFlowPorts.ts",
  )
  return {
    name: "wallet-ui-flow-fixtures",
    enforce: "pre",
    async resolveId(source, importer) {
      if (!importer || source.includes("capture-original")) return null
      if (importer.startsWith(fixtures + path.sep)) {
        const resolved = await this.resolve(source, importer, { skipSelf: true })
        return resolved && modules.has(resolved.id) ? `${resolved.id}?capture-original` : null
      }
      const owner = importer.split("?")[0]
      if (source === "@obsidion/front-core/react" && contextConsumers.has(owner)) {
        return path.join(fixtures, "contexts.ts")
      }
      // The Passkeys sheet reads its keys through the backup fixture.
      if (
        source === "@obsidion/front-core/headless" &&
        owner === path.join(walletDir, "../wallet-features/src/flows/backupPasskey/accountKeys.ts")
      ) {
        return path.join(fixtures, "passkey-keys.ts")
      }
      // The credential Query and the verify flow's request read the chain through the credential
      // fixture's reads, and the request gets its signer from the signer kit fixture.
      if (
        source === "@obsidion/sdk" &&
        (owner ===
          path.join(walletDir, "../front-core/src/engine/verified/verifiedCredential.ts") ||
          owner === verifyFlowPorts)
      ) {
        return path.join(fixtures, "credential-read.ts")
      }
      if (source === "@obsidion/front-core/headless" && owner === verifyFlowPorts) {
        return path.join(fixtures, "signer-kit.ts")
      }
      // A deposit quote on the verified rail reads its factory's row through the verified terms
      // fixture: the demo's L1 serves the intent rows alone.
      if (
        source === "@obsidion/sdk" &&
        owner === path.join(walletDir, "../front-core/src/engine/deposits/depositTokens.ts")
      ) {
        return path.join(fixtures, "verified-terms.ts")
      }
      // The session's front prices a move and a swap through the savings fixture, and the bell reads
      // the backup fixture's saved attempt through the account's rotation records.
      if (
        source === "@obsidion/front-core/headless" &&
        owner === path.join(walletDir, "../wallet-features/src/flows/sessionFront.ts")
      ) {
        return path.join(fixtures, "session-front.ts")
      }
      // The page prices a swap-on-withdraw through the withdraw quote fixture, which carries the
      // capacity fixture's reads too.
      if (
        source === "@obsidion/front-core/headless" &&
        owner === path.join(walletDir, "../wallet-features/src/flows/pageChain.ts")
      ) {
        return path.join(fixtures, "withdraw-quote.ts")
      }
      if (/^@obsidion\/front-core(\/headless)?$/.test(source) && capacityReaders.has(owner)) {
        return path.join(fixtures, "capacity.ts")
      }
      const resolved = await this.resolve(source, importer, { skipSelf: true })
      // The Passkeys sheet and Home's card read the backup fixture's saved attempt.
      if (
        rotationReaders.has(owner) &&
        resolved?.id ===
          path.join(walletDir, "../wallet-features/src/flows/backupPasskey/useBackupRotations.ts")
      ) {
        return path.join(fixtures, "backup-rotations.ts")
      }
      // The pay page reads its rollup through the boot's identity check.
      if (
        owner ===
          path.join(walletDir, "src/ui/requests/RequestLandingScreen/RequestLandingScreen.tsx") &&
        resolved?.id === path.join(walletDir, "src/session/chainIdentity.ts")
      ) {
        return path.join(fixtures, "request-identity.ts")
      }
      // The claim sheet and a paylink's details read the chain's time through the claim fixture: no
      // capture node answers the page's clock.
      if (
        chainClockReaders.has(owner) &&
        resolved?.id ===
          path.join(walletDir, "../wallet-features/src/flows/paylink/usePolledChainSeconds.ts")
      ) {
        return path.join(fixtures, "claim-chain-seconds.ts")
      }
      return resolved ? modules.get(resolved.id.split("?")[0]) ?? null : null
    },
  }
}
