export type ErrorCode =
  | "tx.interrupted"
  | "tx.failed"
  | "tx.overGasLimit"
  | "tx.receiptUnread"
  | "balance.unread"
  | "scan.incomplete"
  | "scan.unresolved"
  | "refund.unchecked"
  | "withdrawal.interrupted"
  | "withdrawal.reorged"
  | "withdrawal.dropped"
  | "withdrawal.inactiveTab"
  | "withdrawal.failed"
  | "withdrawal.stepUnfinished"
  | "operation.running"
  | "operation.sent"
  | "sponsorship.paused"
  | "sponsorship.feesTooHigh"
  | "sponsorship.allowanceExhausted"
  | "sponsorship.unconfirmed"
  | "sponsorship.unnoted"
  | "account.unlockFailed"
  | "account.creationCancelled"
  | "account.replaceUnconfirmed"
  | "account.locked"
  | "account.changed"
  | "account.noRecoveryCandidate"
  | "account.recoveryUnsynced"
  | "account.outdated"
  | "account.noPasskeyCredential"
  | "account.passkeyUnset"
  | "account.passkeyLocked"
  | "account.assertionUnverified"
  | "account.firstPasskeyRequired"
  | "account.noPasskeySession"
  | "account.sessionChanged"
  | "accountService.refused"
  | "accountService.malformed"
  | "identity.ambiguous"
  | "identity.unavailable"
  | "identity.unverified"
  | "identity.logoutFailed"
  | "wallet.notReady"
  | "wallet.missing"
  | "wallet.promptOpen"
  | "onboarding.signupUnsaved"
  | "onboarding.linkMissing"
  | "onboarding.signupUnreadable"
  | "onboarding.passkeyUnfinished"
  | "onboarding.signupExists"
  | "onboarding.attemptInactive"
  | "onboarding.signupHasAccount"
  | "onboarding.attemptRestarted"
  | "invite.unattributed"
  | "registration.ticketRefused"
  | "registration.walletDisconnected"
  | "registration.replaceWaiting"
  | "registration.pending"
  | "contact.unavailable"
  | "contact.unregistered"
  | "contact.requestMismatch"
  | "contact.cannotReceive"
  | "contact.notUpgraded"
  | "contact.duplicate"
  | "contact.nameTaken"
  | "contact.unsaved"
  | "contact.changed"
  | "contact.unverified"
  | "connect.invalid"
  | "connect.tagMismatch"
  | "connect.unreadable"
  | "connect.unchecked"
  | "request.undelivered"
  | "request.undeclined"
  | "request.unread"
  | "request.invalidAmount"
  | "request.decimalsMismatch"
  | "request.linkInvalid"
  | "request.deploymentUnread"
  | "payDetails.invalid"
  | "split.invalid"
  | "receive.addressUnread"
  | "receive.cardUnsaved"
  | "share.linkUncopied"
  | "amount.belowUnit"
  | "receive.cardUnrendered"
  | "messaging.unsupported"
  | "messaging.failed"
  | "passkey.unasked"
  | "passkey.responseMalformed"
  | "passkey.cryptoUnavailable"
  | "passkey.hintedKeyMismatch"
  | "passkey.signerKeyMismatch"
  | "passkey.gateCancelled"
  | "passkey.setUnread"
  | "passkey.tabWedged"
  | "passkey.noCredential"
  | "passkey.unsupportedAlgorithm"
  | "passkey.keyUnrecovered"
  | "passkey.capabilitiesUnread"
  | "passkey.clientHintsUnread"
  | "passkey.renameRefused"
  | "passkey.noScreenLock"
  | "passkey.securityKeyRequired"
  | "passkey.phoneRequired"
  | "passkey.localPasskeyRequired"
  | "passkey.deviceBound"
  | "passkey.laptopRefused"
  | "passkey.securityKeyNoPrf"
  | "passkey.creationIncomplete"
  | "passkey.noPrf"
  | "passkey.providerUnsupported"
  | "passkey.singleSalt"
  | "passkey.backupRefused"
  | "passkey.existingBackupRefused"
  | "passkey.noWallet"
  | "passkey.phoneUnreachable"
  | "passkey.credentialRotated"
  | "passkey.ambiguous"
  | "passkey.relatedOrigin"
  | "passkey.claimMismatch"
  | "passkey.envelopeUnopened"
  | "passkey.storedAddressMismatch"
  | "deposit.registrationMoved"
  | "migration.nameClaimMissing"
  | "migration.allowanceSpent"
  | "migration.noResolverRegistry"
  | "migration.batchMismatch"
  | "migration.recordUnread"
  | "migration.settledUnsaved"
  | "migration.routeUnusable"
  | "migration.stepUnfinished"
  | "migration.sourceOpen"
  | "migration.amountBelowMinimum"
  | "migration.priceStale"
  | "migration.subsidyLow"
  | "migration.subsidyPaused"
  | "migration.subsidyUnavailable"
  | "migration.stopped"
  | "migration.generationUnsupported"
  | "migration.noRoute"
  | "migration.runUnfinished"
  | "migration.sourceBusy"
  | "deposit.broadcastDropped"
  | "deposit.sendHeld"
  | "deposit.holdUnsaved"
  | "deposit.holdNotDurable"
  | "deposit.broadcastFailed"
  | "deposit.claimUnfinished"
  | "deposit.addressRetired"
  | "deposit.addressUnpublished"
  | "deposit.addressesPublishing"
  | "deposit.belowFee"
  | "bridge.belowFee"
  | "bridge.quoteFailed"
  | "bridge.statusMalformed"
  | "price.unavailable"
  | "screening.unavailable"
  | "withdraw.bridgeBelowFloor"
  | "withdraw.escrowRan"
  | "withdraw.recoveryAccountMismatch"
  | "withdraw.gasShareToContract"
  | "withdraw.swapFeeUnavailable"
  | "withdraw.earlierPending"
  | "withdraw.notesHeld"
  | "withdraw.detailsUnstored"
  | "withdraw.escrowUnstored"
  | "withdraw.recordMissing"
  | "withdraw.frozenExitRunning"
  | "withdraw.frozenRefundUnconfirmed"
  | "withdraw.frozenRefundReverted"
  | "withdraw.refundRan"
  | "withdraw.refundUnavailable"
  | "withdraw.refundReverted"
  | "withdraw.oldVersionUnloaded"
  | "withdraw.notSubmitted"
  | "withdraw.alreadyReleased"
  | "withdraw.notFinalizable"
  | "withdraw.enclaveUnreachable"
  | "withdraw.releaseUnread"
  | "withdraw.finalizeReverted"
  | "withdraw.finalizeUnavailable"
  | "withdraw.linkRelayerOnly"
  | "withdraw.earlierDeployment"
  | "withdraw.linkRecoveryUnavailable"
  | "withdraw.recoverySignerMismatch"
  | "withdraw.addressRefused"
  | "withdraw.addressBlocked"
  | "withdraw.sourceNotFrozen"
  | "withdraw.limitUnvalued"
  | "withdraw.overPublicLimit"
  | "withdraw.overNetworkMax"
  | "withdraw.oldVersionSetupFailed"
  | "withdraw.oldVersionFailed"
  | "withdraw.oldVersionPending"
  | "withdraw.nothingToSend"
  | "withdraw.recordsUnread"
  | "withdraw.calibrationUnread"
  | "withdraw.gasUnestimated"
  | "escrow.recoveryAccountMismatch"
  | "deposit.overCap"
  | "deposit.fundingReverted"
  | "deposit.fundingFailed"
  | "deposit.switchNetwork"
  | "deposit.mintUnavailable"
  | "savings.feeUnsettled"
  | "deposit.alreadySwept"
  | "deposit.untrackedEmpty"
  | "deposit.feeChanged"
  | "deposit.capacityChanged"
  | "deposit.capacityUnbounded"
  | "desktop.updateRequired"
  | "desktop.sendOpen"
  | "desktop.bridgeRefused"
  | "desktop.requestExpired"
  | "desktop.requestStopped"
  | "desktop.helperStopped"
  | "desktop.requestReplaced"
  | "desktop.helperFailed"
  | "desktop.requestTimedOut"
  | "desktop.recheckTimeout"
  | "desktop.sendUnresolved"
  | "account.unlockWithPasskey"
  | "recovery.detailsPending"
  | "recovery.detailsPendingRetry"
  | "recovery.strandedEmpty"
  | "recovery.noEth"
  | "recovery.ethUnsupported"
  | "recovery.wrongChain"
  | "recovery.destinationMissing"
  | "recovery.locked"
  | "recovery.keysMismatch"
  | "recovery.noDeposit"
  | "recovery.addressesUnchecked"
  | "recovery.otherNetwork"
  | "recovery.notErc20"
  | "recovery.tokenUnread"
  | "recovery.noDepositAnyVersion"
  | "recovery.searchIncomplete"
  | "recovery.currentSearchIncomplete"
  | "recovery.previousVersionUnreadable"
  | "recovery.passkeyNotInstalled"
  | "recovery.deployUnknown"
  | "recovery.depositEmpty"
  | "recovery.rejected"
  | "recovery.depositUnread"
  | "recovery.signedOut"
  | "recovery.recordUnread"
  | "recovery.restoreUnread"
  | "sweep.detailsPending"
  | "sweep.addressMismatch"
  | "sweep.reverted"
  | "sweep.revertedCapacity"
  | "sweep.tipDestinationMissing"
  | "sweep.capacity"
  | "sweep.ceiling"
  | "sweep.operationCap"
  | "sweep.belowFee"
  | "sweep.globalLimit"
  | "sweep.frozen"
  | "sweep.noRoute"
  | "sweep.noRouteUnnamed"
  | "sweep.addressBlocked"
  | "sweep.addressRefused"
  | "registration.addressRetired"
  | "registration.deploymentMoving"
  | "registration.priceCommitted"
  | "registration.quoteUnusable"
  | "registration.capUnread"
  | "registration.feeUnread"
  | "registration.depositUnseeded"
  | "registration.nameClaimUncached"
  | "registration.depositShort"
  | "registration.sweepReverted"
  | "registration.sweepRevertedCapacity"
  | "registration.claimConflict"
  | "registration.claimInflight"
  | "registration.claimUnrefreshed"
  | "registration.quoteUnrenewed"
  | "registration.earnedUnconfirmed"
  | "registration.nameLocked"
  | "registration.nameConfirmed"
  | "registration.ticketBelowThreshold"
  | "registration.ticketCannotCover"
  | "registration.ticketUnproven"
  | "registration.ticketLinkSpent"
  | "registration.restartWrongWallet"
  | "registration.earnedSameAddress"
  | "registration.fundingUncovered"
  | "registration.fundingExpired"
  | "registration.fundingBlocked"
  | "registration.fundingUnpublished"
  | "registration.publishUnsettled"
  | "registration.fundingRefused"
  | "onboarding.alreadyClaimed"
  | "onboarding.alreadyClaimedOther"
  | "onboarding.tagMismatch"
  | "name.invalid"
  | "name.statusUnread"
  | "name.registered"
  | "name.reserved"
  | "name.blocked"
  | "pastUser.unsigned"
  | "pastUser.unchecked"
  | "pastUser.notListed"
  | "pastUser.alreadyUsed"
  | "pastUser.nameTaken"
  | "pastUser.pasteUnread"
  | "pastUser.linkUnread"
  | "pastUser.unscreened"
  | "refund.registrationChanged"
  | "refund.depositUnavailable"
  | "refund.depositReached"
  | "refund.nothingHeld"
  | "refund.notRecovered"
  | "refund.incomplete"
  | "refund.receiptUnread"
  | "refund.inputsIncomplete"
  | "refund.signedOut"
  | "refund.nothingLeft"
  | "paylink.voucherUnread"
  | "paylink.termsMismatch"
  | "paylink.belowWithdrawalFee"
  | "paylink.otherVersion"
  | "paylink.windowClosed"
  | "paylink.windowNotOpen"
  | "paylink.alreadySpent"
  | "paylink.balanceChanged"
  | "paylink.deploymentUnavailable"
  | "paylink.tokenUnread"
  | "paylink.refundTokenUnavailable"
  | "paylink.voucherSpent"
  | "paylink.notCreator"
  | "paylink.emailUnsupported"
  | "paylink.limitUnvalued"
  | "paylink.overPublicLimit"
  | "paylink.overNetworkMax"
  | "paylink.statusUnread"
  | "paylink.noteUnread"
  | "paylink.depositUnredeemed"
  | "paylink.claimTimedOut"
  | "backupPasskey.changeMismatch"
  | "backupPasskey.balanceMoving"
  | "backupPasskey.savingsWaits"
  | "backupPasskey.linkWaits"
  | "backupPasskey.upgradeUnfinished"
  | "backupPasskey.savingsMoving"
  | "backupPasskey.savingsUnread"
  | "backupPasskey.firstPasskeyRequired"
  | "backupPasskey.coverSpent"
  | "backupPasskey.envelopeRefused"
  | "backupPasskey.sendRefused"
  | "backupPasskey.moveIntentUnbuilt"
  | "backupPasskey.attemptGone"
  | "backupPasskey.recordMoved"
  | "backupPasskey.fundingOpen"
  | "backupPasskey.notCancellable"
  | "backupPasskey.fundingUnsaved"
  | "backupPasskey.recordStripped"
  | "backupPasskey.attemptPending"
  | "backupPasskey.passkeyLeftover"
  | "backupPasskey.changeUnsigned"
  | "backupPasskey.depositUnread"
  | "backupPasskey.noFactory"
  | "backupPasskey.recordUnsaved"
  | "backupPasskey.recordsUnread"
  | "backupPasskey.recordDamaged"
  | "config.invalid"
  | "config.unread"
  | "config.rollupSkew"
  | "node.blockUnread"
  | "boot.locksUnread"
  | "holding.missingRole"
  | "holding.unknownBridge"
  | "holding.unusableAddress"
  | "holding.unsupported"
  | "holding.noExecutor"
  | "holding.duplicateExecutor"
  | "holding.rateUnread"
  | "holding.noRoute"
  | "move.noRecovery"
  | "move.notProven"
  | "move.exitOnly"
  | "move.noVaultSwap"
  | "move.routeMismatch"
  | "move.routeTooLong"
  | "move.routeUnread"
  | "move.tipsExceedAmount"
  | "move.recoveryKeysMismatch"
  | "move.escrowEmpty"
  | "move.escrowRan"
  | "move.quoteChanged"
  | "move.overNetworkLimit"
  | "move.overspent"
  | "move.signerUnreachable"
  | "node.identityMismatch"
  | "prover.unwarmed"
  | "prover.assertionFailed"
  | "node.unreachable"
  | "bugReport.fixesUnread"
  | "storage.unavailable"
  | "browser.outOfMemory"
  | "tab.locksUnavailable"
  | "timeout"
  | "aborted"
  | "contract.missing"
  | "invariant"
  | "unknown"

export type SponsorshipRefusalCode = Extract<
  ErrorCode,
  "sponsorship.paused" | "sponsorship.feesTooHigh" | "sponsorship.allowanceExhausted"
>

const SPONSORSHIP_REFUSALS: ReadonlySet<ErrorCode> = new Set<SponsorshipRefusalCode>([
  "sponsorship.paused",
  "sponsorship.feesTooHigh",
  "sponsorship.allowanceExhausted",
])

export function isSponsorshipRefusal(code: ErrorCode | undefined): code is SponsorshipRefusalCode {
  return code !== undefined && SPONSORSHIP_REFUSALS.has(code)
}

export type PasskeyRefusalCode = Extract<
  ErrorCode,
  | "passkey.securityKeyRequired"
  | "passkey.phoneRequired"
  | "passkey.localPasskeyRequired"
  | "passkey.deviceBound"
  | "passkey.laptopRefused"
  | "passkey.securityKeyNoPrf"
  | "passkey.creationIncomplete"
  | "passkey.noPrf"
  | "passkey.providerUnsupported"
  | "passkey.singleSalt"
  | "passkey.backupRefused"
  | "passkey.existingBackupRefused"
  | "passkey.noWallet"
  | "passkey.phoneUnreachable"
  | "passkey.credentialRotated"
  | "passkey.ambiguous"
  | "passkey.relatedOrigin"
  | "passkey.claimMismatch"
>

const PASSKEY_REFUSALS: ReadonlySet<ErrorCode> = new Set<PasskeyRefusalCode>([
  "passkey.securityKeyRequired",
  "passkey.phoneRequired",
  "passkey.localPasskeyRequired",
  "passkey.deviceBound",
  "passkey.laptopRefused",
  "passkey.securityKeyNoPrf",
  "passkey.creationIncomplete",
  "passkey.noPrf",
  "passkey.providerUnsupported",
  "passkey.singleSalt",
  "passkey.backupRefused",
  "passkey.existingBackupRefused",
  "passkey.noWallet",
  "passkey.phoneUnreachable",
  "passkey.credentialRotated",
  "passkey.ambiguous",
  "passkey.relatedOrigin",
  "passkey.claimMismatch",
])

export function isPasskeyRefusal(code: ErrorCode | undefined): code is PasskeyRefusalCode {
  return code !== undefined && PASSKEY_REFUSALS.has(code)
}

export interface Failure {
  code: ErrorCode
  detail?: string
}

export class WalletError extends Error {
  readonly data?: Readonly<Record<string, string>>
  constructor(
    readonly code: ErrorCode,
    readonly detail?: string,
    options?: { cause?: unknown; data?: Record<string, string> },
  ) {
    super(detail ?? code, options)
    this.name = "WalletError"
    this.data = options?.data
  }
}

export class TxInFlightError extends Error {
  constructor(readonly txHash: string, cause: unknown) {
    super(diagnosticText(cause), { cause })
    this.name = "TxInFlightError"
  }
}

export function toFailure(e: unknown, fallback?: ErrorCode): Failure {
  if (e instanceof WalletError)
    return e.detail ? { code: e.code, detail: e.detail } : { code: e.code }
  const code = fallback ?? (isOutOfMemory(e) ? "browser.outOfMemory" : "unknown")
  return { code, detail: diagnosticText(e) }
}

function isOutOfMemory(e: unknown): boolean {
  if (e instanceof AggregateError) return e.errors.length > 0 && e.errors.every(isOutOfMemory)
  return e instanceof Error && diagnosticText(e) === "Out of memory"
}

export function diagnosticText(
  e: unknown,
  field: "message" | "details" = "message",
  fallback?: string,
): string {
  const text =
    typeof e === "object" && e !== null
      ? bestEffortSync("unknown", () => (e as Record<string, unknown>)[field], undefined)
      : undefined
  return typeof text === "string" ? text : fallback ?? String(e)
}

export async function bestEffort<T>(code: ErrorCode, work: Promise<T>): Promise<T | undefined> {
  try {
    return await work
  } catch (e) {
    console.warn(`[${code}]`, e)
    return undefined
  }
}

const SCRUB_LIMIT = 4_096

const SCRUBS: readonly (readonly [RegExp, string])[] = [
  [/\bMozilla\/\d[^\n]*/g, "[user-agent]"],
  [/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]"],
  [/[^\s@]+@[^\s@]+/g, "[email]"],
  [/@[\w.-]+/g, "[tag]"],
  [/0x(?:[0-9a-f]+(?:…|\.{2,})[0-9a-f]+|[0-9a-f]{9,})/gi, "[hex]"],
]

const AMOUNT = /((?=[\d_-]*[A-Za-z])[\w-]{32,})|\b(?:\d+(?:[.,]\d+)+|\d{6,})/g

export function scrubErrorText(text: string): string {
  let kept = text
  if (text.length > SCRUB_LIMIT) {
    kept = text.slice(0, Math.max(0, text.slice(0, SCRUB_LIMIT + 1).search(/\s\S*$/)))
    if (!kept.trim()) kept = "[truncated]"
  }
  return SCRUBS.reduce(
    (scrubbed, [pattern, label]) => scrubbed.replace(pattern, label),
    kept,
  ).replace(AMOUNT, (_match, token?: string) => token ?? "[number]")
}

export function bestEffortSync<T>(code: ErrorCode, fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch (e) {
    console.warn(`[${code}]`, e)
    return fallback
  }
}
