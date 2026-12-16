import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import copy, {
  backupRefusalDefault,
  backupRefusals,
  links,
  managerNames,
  passkey,
  titles,
  unnamedProvider,
} from "./errorCatalog.copy"
import type { FailureCode } from "./failureCode"

/** Words that `data[by]` picks: its case, else `else`. */
export interface Choice {
  readonly by: string
  readonly cases: Readonly<Record<string, string>>
  readonly else: string
}

/** A code's words: one sentence, or pieces joined by single spaces. */
export type Words = string | readonly (string | Choice)[]

/** A backup refusal's words, which its screen lays out apart. */
export type BackupWords = {
  readonly title: string
  readonly fix: string
  readonly cleanup?: string
}

/** What the wallet does with one error code. */
export interface ErrorEntry {
  /** What the person reads, `{slot}`s filled from the error's data. None: the generic words. */
  readonly words?: Words
  /** Parts of the words a screen lays out apart, each read with `codeCopy(e, part)`. */
  readonly parts?: Readonly<Record<string, Words>>
  /** The modal's title, where the code has its own. Such a code shows its title and words over the call site's. */
  readonly title?: string
  /** notice: a known refusal, shown in its words with nothing to send. failure: shown with Copy and Report. */
  readonly severity: "notice" | "failure"
  /** step: the call site's way to try the failed step again, when it has one. reload: Reload page. none: no button. */
  readonly retry: "step" | "reload" | "none"
  /** The label of a link to the front's docs page on sponsored-fee limits. */
  readonly link?: string
  /** The label `action_failed` counts it under. null: the person stopped or chose, so nothing failed. */
  readonly report: FailureCode | null
}

/** Shown with Copy and Report, and the call site's Try again when it has one. */
const failure = { severity: "failure", retry: "step", report: "unknown" } as const

/** A known refusal: its words alone, with no button. */
const notice = { severity: "notice", retry: "none", report: "unknown" } as const

/** One part of every backup refusal's words, picked by `data.variant`; `end` closes each. */
const backup = (part: keyof BackupWords, end = ""): Choice => ({
  by: "variant",
  cases: Object.fromEntries(
    Object.entries(backupRefusals).flatMap(([variant, words]: [string, BackupWords]) =>
      words[part] === undefined ? [] : [[variant, words[part] + end]],
    ),
  ),
  else: part === "cleanup" ? "" : backupRefusalDefault[part] + end,
})

/** One entry per code, so a code without an entry, or an entry naming no code, fails the typecheck. */
export const errorCatalog = {
  "tx.interrupted": failure,
  "tx.failed": failure,
  "tx.overGasLimit": { ...failure, words: copy["tx.overGasLimit"] },
  "tx.receiptUnread": failure,
  "balance.unread": failure,
  "scan.incomplete": failure,
  "scan.unresolved": failure,
  "refund.unchecked": failure,
  "withdrawal.interrupted": { ...failure, words: copy["withdrawal.interrupted"] },
  "withdrawal.reorged": { ...failure, words: copy["withdrawal.reorged"] },
  "withdrawal.dropped": { ...failure, words: copy["withdrawal.dropped"] },
  "withdrawal.inactiveTab": { ...failure, words: copy["withdrawal.inactiveTab"] },
  "withdrawal.failed": { ...failure, words: copy["withdrawal.failed"] },
  "withdrawal.stepUnfinished": failure,
  "card.unavailable": { ...notice, words: copy["card.unavailable"] },
  "card.refused": { ...notice, words: copy["card.refused"] },
  "card.unbound": { ...failure, words: copy["card.unbound"] },
  "card.apiFailed": { ...failure, words: copy["card.apiFailed"] },
  "card.vaultUnavailable": { ...failure, words: copy["card.vaultUnavailable"] },
  "operation.running": { ...failure, words: copy["operation.running"] },
  "operation.sent": { ...failure, words: copy["operation.sent"] },
  "sponsorship.paused": {
    ...notice,
    title: titles["sponsorship.paused"],
    words: copy["sponsorship.paused"],
  },
  "sponsorship.feesTooHigh": {
    ...notice,
    title: titles["sponsorship.feesTooHigh"],
    link: links["sponsorship.feesTooHigh"],
    words: copy["sponsorship.feesTooHigh"],
  },
  "sponsorship.allowanceExhausted": {
    ...notice,
    title: titles["sponsorship.allowanceExhausted"],
    words: copy["sponsorship.allowanceExhausted"],
  },
  "sponsorship.unconfirmed": { ...failure, words: copy["sponsorship.unconfirmed"] },
  "sponsorship.unnoted": failure,
  "account.unlockFailed": { ...failure, words: copy["account.unlockFailed"] },
  "account.creationCancelled": {
    ...failure,
    words: copy["account.creationCancelled"],
    report: null,
  },
  "account.replaceUnconfirmed": { ...failure, words: copy["account.replaceUnconfirmed"] },
  "account.locked": { ...failure, words: copy["account.locked"], report: "wallet_locked" },
  "account.changed": failure,
  "account.noRecoveryCandidate": failure,
  "account.recoveryUnsynced": { ...failure, words: copy["account.recoveryUnsynced"] },
  "account.outdated": { ...failure, words: copy["account.outdated"] },
  "account.noPasskeyCredential": { ...failure, words: copy["account.noPasskeyCredential"] },
  "account.passkeyUnset": { ...failure, words: copy["account.passkeyUnset"] },
  "account.passkeyLocked": { ...failure, words: copy["account.passkeyLocked"] },
  "account.assertionUnverified": { ...failure, words: copy["account.assertionUnverified"] },
  "account.firstPasskeyRequired": { ...failure, words: copy["account.firstPasskeyRequired"] },
  "account.noPasskeySession": { ...failure, report: null },
  "account.sessionChanged": { ...failure, report: null },
  "accountService.refused": failure,
  "accountService.malformed": failure,
  "identity.ambiguous": failure,
  "identity.unavailable": failure,
  "identity.unverified": failure,
  "identity.logoutFailed": { ...failure, words: copy["identity.logoutFailed"] },
  "wallet.notReady": { ...failure, words: copy["wallet.notReady"] },
  "wallet.missing": { ...failure, words: copy["wallet.missing"] },
  "wallet.promptOpen": { ...failure, words: copy["wallet.promptOpen"], report: null },
  "onboarding.signupUnsaved": { ...failure, words: copy["onboarding.signupUnsaved"] },
  "onboarding.linkMissing": { ...failure, words: copy["onboarding.linkMissing"] },
  "onboarding.signupUnreadable": { ...failure, words: copy["onboarding.signupUnreadable"] },
  "onboarding.passkeyUnfinished": { ...failure, words: copy["onboarding.passkeyUnfinished"] },
  "onboarding.signupExists": { ...failure, words: copy["onboarding.signupExists"] },
  "onboarding.attemptInactive": { ...failure, words: copy["onboarding.attemptInactive"] },
  "onboarding.signupHasAccount": { ...failure, words: copy["onboarding.signupHasAccount"] },
  "onboarding.attemptRestarted": { ...failure, words: copy["onboarding.attemptRestarted"] },
  "invite.unattributed": failure,
  "registration.ticketRefused": { ...failure, words: copy["registration.ticketRefused"] },
  "registration.walletDisconnected": {
    ...notice,
    title: titles["registration.walletDisconnected"],
    words: copy["registration.walletDisconnected"],
  },
  "registration.replaceWaiting": { ...failure, words: copy["registration.replaceWaiting"] },
  "registration.pending": failure,
  "contact.unavailable": { ...failure, words: copy["contact.unavailable"] },
  "contact.unregistered": {
    ...failure,
    words: copy["contact.unregistered"],
    report: "user_not_registered",
  },
  "contact.requestMismatch": { ...failure, words: copy["contact.requestMismatch"] },
  "contact.cannotReceive": { ...failure, words: copy["contact.cannotReceive"] },
  "contact.notUpgraded": { ...failure, report: null },
  "contact.duplicate": failure,
  "contact.nameTaken": failure,
  "contact.unsaved": { ...failure, words: copy["contact.unsaved"] },
  "contact.changed": { ...failure, words: copy["contact.changed"] },
  "contact.unverified": { ...failure, words: copy["contact.unverified"] },
  "connect.invalid": { ...failure, words: copy["connect.invalid"] },
  "connect.tagMismatch": { ...failure, words: copy["connect.tagMismatch"] },
  "connect.unreadable": { ...failure, words: copy["connect.unreadable"] },
  "connect.unchecked": {
    ...failure,
    title: titles["connect.unchecked"],
    words: copy["connect.unchecked"],
  },
  "request.undelivered": { ...failure, words: copy["request.undelivered"] },
  "request.undeclined": { ...failure, words: copy["request.undeclined"] },
  "request.unread": { ...failure, words: copy["request.unread"] },
  "request.invalidAmount": { ...failure, words: copy["request.invalidAmount"] },
  "request.decimalsMismatch": failure,
  "request.linkInvalid": failure,
  "request.deploymentUnread": failure,
  "payDetails.invalid": failure,
  "split.invalid": failure,
  "receive.addressUnread": failure,
  "receive.cardUnsaved": { ...failure, words: copy["receive.cardUnsaved"] },
  "share.linkUncopied": { ...failure, words: copy["share.linkUncopied"] },
  "amount.belowUnit": failure,
  "receive.cardUnrendered": failure,
  "messaging.unsupported": { ...failure, words: copy["messaging.unsupported"] },
  "messaging.failed": { ...failure, words: copy["messaging.failed"] },
  "passkey.unasked": { ...failure, words: copy["passkey.unasked"] },
  "passkey.responseMalformed": failure,
  "passkey.cryptoUnavailable": failure,
  "passkey.hintedKeyMismatch": failure,
  "passkey.signerKeyMismatch": { ...failure, words: copy["passkey.signerKeyMismatch"] },
  "passkey.gateCancelled": { ...failure, report: null },
  "passkey.setUnread": failure,
  "passkey.tabWedged": {
    ...notice,
    retry: "reload",
    title: titles["passkey.tabWedged"],
    words: copy["passkey.tabWedged"],
  },
  "passkey.noCredential": failure,
  "passkey.unsupportedAlgorithm": failure,
  "passkey.keyUnrecovered": failure,
  "passkey.capabilitiesUnread": failure,
  "passkey.clientHintsUnread": failure,
  "passkey.renameRefused": failure,
  "passkey.noScreenLock": { ...notice, words: copy["passkey.noScreenLock"] },
  "passkey.securityKeyRequired": {
    ...failure,
    words: passkey["passkey.securityKeyRequired"],
    report: "passkey_wrong_device",
  },
  "passkey.phoneRequired": {
    ...failure,
    words: passkey["passkey.phoneRequired"],
    report: "passkey_wrong_device",
  },
  "passkey.localPasskeyRequired": {
    ...failure,
    words: passkey["passkey.localPasskeyRequired"],
    report: "passkey_wrong_device",
  },
  "passkey.deviceBound": {
    ...failure,
    words: passkey["passkey.deviceBound"],
    report: "passkey_device_bound",
  },
  "passkey.laptopRefused": {
    ...failure,
    words: passkey["passkey.laptopRefused"],
    report: "passkey_unsupported_provider",
  },
  "passkey.securityKeyNoPrf": {
    ...failure,
    words: passkey["passkey.securityKeyNoPrf"],
    report: "passkey_no_key_material",
  },
  "passkey.creationIncomplete": {
    ...failure,
    words: passkey["passkey.creationIncomplete"],
    report: "passkey_incomplete_creation",
  },
  "passkey.noPrf": {
    ...failure,
    words: passkey["passkey.noPrf"],
    report: "passkey_no_key_material",
  },
  "passkey.providerUnsupported": {
    ...failure,
    words: passkey["passkey.providerUnsupported"],
    report: "passkey_unsupported_provider",
  },
  "passkey.singleSalt": {
    ...failure,
    words: passkey["passkey.singleSalt"],
    report: "passkey_no_key_material",
  },
  "passkey.backupRefused": {
    ...failure,
    words: [backup("title", "."), backup("fix"), backup("cleanup")],
    parts: {
      title: [backup("title")],
      fix: [backup("fix")],
      cleanup: [backup("cleanup")],
      body: [backup("fix"), backup("cleanup")],
    },
  },
  "passkey.existingBackupRefused": { ...failure, words: passkey["passkey.existingBackupRefused"] },
  "passkey.noWallet": {
    ...failure,
    words: passkey["passkey.noWallet"],
    report: "passkey_no_wallet",
  },
  "passkey.phoneUnreachable": {
    ...failure,
    words: passkey["passkey.phoneUnreachable"],
    report: "passkey_phone_unreachable",
  },
  "passkey.credentialRotated": {
    ...failure,
    words: passkey["passkey.credentialRotated"],
    report: "passkey_no_wallet",
  },
  "passkey.ambiguous": {
    ...failure,
    words: passkey["passkey.ambiguous"],
    report: "passkey_no_wallet",
  },
  "passkey.relatedOrigin": { ...failure, words: passkey["passkey.relatedOrigin"] },
  "passkey.claimMismatch": {
    ...failure,
    words: passkey["passkey.claimMismatch"],
    report: "passkey_no_wallet",
  },
  "passkey.envelopeUnopened": {
    ...failure,
    words: passkey["passkey.envelopeUnopened"],
    report: "backup_envelope_failed",
  },
  "passkey.storedAddressMismatch": { ...failure, words: passkey["passkey.storedAddressMismatch"] },
  "deposit.registrationMoved": { ...failure, words: copy["deposit.registrationMoved"] },
  "migration.nameClaimMissing": failure,
  "migration.allowanceSpent": failure,
  "migration.noResolverRegistry": { ...failure, words: copy["migration.noResolverRegistry"] },
  "migration.batchMismatch": failure,
  "migration.recordUnread": failure,
  "migration.settledUnsaved": failure,
  "migration.routeUnusable": failure,
  "migration.stepUnfinished": failure,
  "migration.sourceOpen": { ...notice, words: copy["migration.sourceOpen"] },
  "migration.amountBelowMinimum": { ...notice, words: copy["migration.amountBelowMinimum"] },
  "migration.priceStale": { ...notice, words: copy["migration.priceStale"] },
  "migration.subsidyLow": { ...notice, words: copy["migration.subsidyLow"] },
  "migration.subsidyPaused": { ...notice, words: copy["migration.subsidyPaused"] },
  "migration.subsidyUnavailable": { ...notice, words: copy["migration.subsidyUnavailable"] },
  "migration.stopped": failure,
  "migration.generationUnsupported": failure,
  "migration.noRoute": failure,
  "migration.runUnfinished": failure,
  "migration.sourceBusy": failure,
  "deposit.broadcastDropped": { ...failure, words: copy["deposit.broadcastDropped"] },
  "deposit.sendHeld": { ...failure, words: copy["deposit.sendHeld"] },
  "deposit.holdUnsaved": { ...failure, words: copy["deposit.holdUnsaved"] },
  "deposit.holdNotDurable": { ...notice, words: copy["deposit.holdNotDurable"] },
  "deposit.broadcastFailed": { ...failure, words: copy["deposit.broadcastFailed"] },
  "deposit.claimUnfinished": failure,
  "deposit.addressRetired": { ...failure, words: copy["deposit.addressRetired"] },
  "deposit.addressUnpublished": { ...failure, words: copy["deposit.addressUnpublished"] },
  "deposit.addressesPublishing": { ...failure, words: copy["deposit.addressesPublishing"] },
  "deposit.belowFee": { ...failure, words: copy["deposit.belowFee"] },
  "bridge.belowFee": { ...failure, words: copy["bridge.belowFee"] },
  "bridge.quoteFailed": { ...failure, words: copy["bridge.quoteFailed"] },
  "bridge.statusMalformed": failure,
  "price.unavailable": failure,
  "screening.unavailable": failure,
  "withdraw.bridgeBelowFloor": { ...failure, words: copy["withdraw.bridgeBelowFloor"] },
  "withdraw.escrowRan": { ...notice, words: copy["withdraw.escrowRan"] },
  "withdraw.recoveryAccountMismatch": {
    ...failure,
    words: copy["withdraw.recoveryAccountMismatch"],
  },
  "withdraw.gasShareToContract": { ...failure, words: copy["withdraw.gasShareToContract"] },
  "withdraw.swapFeeUnavailable": { ...failure, words: copy["withdraw.swapFeeUnavailable"] },
  "withdraw.earlierPending": { ...failure, words: copy["withdraw.earlierPending"] },
  "withdraw.notesHeld": { ...failure, words: copy["withdraw.notesHeld"] },
  "withdraw.detailsUnstored": { ...failure, words: copy["withdraw.detailsUnstored"] },
  "withdraw.escrowUnstored": { ...failure, words: copy["withdraw.escrowUnstored"] },
  "withdraw.recordMissing": failure,
  "withdraw.frozenExitRunning": { ...failure, words: copy["withdraw.frozenExitRunning"] },
  "withdraw.frozenRefundUnconfirmed": {
    ...failure,
    words: copy["withdraw.frozenRefundUnconfirmed"],
  },
  "withdraw.frozenRefundReverted": { ...failure, words: copy["withdraw.frozenRefundReverted"] },
  "withdraw.refundRan": { ...failure, words: copy["withdraw.refundRan"] },
  "withdraw.refundUnavailable": { ...failure, words: copy["withdraw.refundUnavailable"] },
  "withdraw.refundReverted": { ...failure, words: copy["withdraw.refundReverted"] },
  "withdraw.oldVersionUnloaded": { ...failure, words: copy["withdraw.oldVersionUnloaded"] },
  "withdraw.notSubmitted": { ...failure, words: copy["withdraw.notSubmitted"] },
  "withdraw.alreadyReleased": { ...failure, words: copy["withdraw.alreadyReleased"] },
  "withdraw.notFinalizable": { ...failure, words: copy["withdraw.notFinalizable"] },
  "withdraw.enclaveUnreachable": { ...failure, words: copy["withdraw.enclaveUnreachable"] },
  "withdraw.releaseUnread": failure,
  "withdraw.finalizeReverted": { ...failure, words: copy["withdraw.finalizeReverted"] },
  "withdraw.finalizeUnavailable": { ...failure, words: copy["withdraw.finalizeUnavailable"] },
  "withdraw.linkRelayerOnly": { ...failure, words: copy["withdraw.linkRelayerOnly"] },
  "withdraw.earlierDeployment": { ...failure, words: copy["withdraw.earlierDeployment"] },
  "withdraw.linkRecoveryUnavailable": {
    ...failure,
    words: copy["withdraw.linkRecoveryUnavailable"],
  },
  "withdraw.recoverySignerMismatch": { ...failure, words: copy["withdraw.recoverySignerMismatch"] },
  "withdraw.addressRefused": { ...failure, words: copy["withdraw.addressRefused"] },
  "withdraw.addressBlocked": { ...failure, words: copy["withdraw.addressBlocked"] },
  "withdraw.sourceNotFrozen": { ...failure, words: copy["withdraw.sourceNotFrozen"] },
  "withdraw.oldVersionSetupFailed": { ...failure, words: copy["withdraw.oldVersionSetupFailed"] },
  "withdraw.oldVersionFailed": { ...failure, words: copy["withdraw.oldVersionFailed"] },
  "withdraw.oldVersionPending": { ...failure, words: copy["withdraw.oldVersionPending"] },
  "withdraw.nothingToSend": { ...failure, words: copy["withdraw.nothingToSend"] },
  "withdraw.recordsUnread": { ...failure, words: copy["withdraw.recordsUnread"] },
  "withdraw.calibrationUnread": failure,
  "withdraw.gasUnestimated": failure,
  "withdraw.limitUnvalued": { ...failure, words: copy["withdraw.limitUnvalued"] },
  "withdraw.overPublicLimit": { ...failure, words: copy["withdraw.overPublicLimit"] },
  "withdraw.overNetworkMax": { ...failure, words: copy["withdraw.overNetworkMax"] },
  "escrow.recoveryAccountMismatch": { ...failure, words: copy["escrow.recoveryAccountMismatch"] },
  "deposit.overCap": { ...failure, words: copy["deposit.overCap"] },
  "deposit.fundingReverted": { ...failure, words: copy["deposit.fundingReverted"] },
  "deposit.fundingFailed": { ...failure, words: copy["deposit.fundingFailed"] },
  "deposit.switchNetwork": { ...failure, words: copy["deposit.switchNetwork"] },
  "deposit.mintUnavailable": { ...failure, words: copy["deposit.mintUnavailable"] },
  "savings.feeUnsettled": failure,
  "deposit.alreadySwept": {
    ...notice,
    title: titles["deposit.alreadySwept"],
    words: copy["deposit.alreadySwept"],
  },
  "deposit.untrackedEmpty": { ...failure, words: copy["deposit.untrackedEmpty"] },
  "deposit.feeChanged": { ...failure, words: copy["deposit.feeChanged"] },
  "deposit.capacityChanged": { ...failure, words: copy["deposit.capacityChanged"] },
  "deposit.capacityUnbounded": failure,
  "desktop.updateRequired": { ...failure, words: copy["desktop.updateRequired"] },
  "desktop.sendOpen": { ...failure, words: copy["desktop.sendOpen"] },
  "desktop.bridgeRefused": failure,
  "desktop.requestExpired": { ...failure, words: copy["desktop.requestExpired"] },
  "desktop.requestStopped": { ...failure, words: copy["desktop.requestStopped"] },
  "desktop.helperStopped": { ...failure, words: copy["desktop.helperStopped"] },
  "desktop.requestReplaced": { ...failure, words: copy["desktop.requestReplaced"] },
  "desktop.helperFailed": { ...failure, words: copy["desktop.helperFailed"] },
  "desktop.requestTimedOut": { ...failure, words: copy["desktop.requestTimedOut"] },
  "desktop.recheckTimeout": { ...failure, words: copy["desktop.recheckTimeout"] },
  "desktop.sendUnresolved": { ...failure, words: copy["desktop.sendUnresolved"] },
  "account.unlockWithPasskey": { ...failure, words: copy["account.unlockWithPasskey"] },
  "recovery.detailsPending": { ...failure, words: copy["recovery.detailsPending"] },
  "recovery.detailsPendingRetry": { ...failure, words: copy["recovery.detailsPendingRetry"] },
  "recovery.strandedEmpty": { ...failure, words: copy["recovery.strandedEmpty"] },
  "recovery.noEth": { ...failure, words: copy["recovery.noEth"] },
  "recovery.ethUnsupported": { ...failure, words: copy["recovery.ethUnsupported"] },
  "recovery.wrongChain": { ...failure, words: copy["recovery.wrongChain"] },
  "recovery.destinationMissing": { ...failure, words: copy["recovery.destinationMissing"] },
  "recovery.locked": { ...failure, words: copy["recovery.locked"] },
  "recovery.keysMismatch": { ...failure, words: copy["recovery.keysMismatch"] },
  "recovery.noDeposit": { ...failure, words: copy["recovery.noDeposit"] },
  "recovery.addressesUnchecked": { ...failure, words: copy["recovery.addressesUnchecked"] },
  "recovery.otherNetwork": { ...failure, words: copy["recovery.otherNetwork"] },
  "recovery.notErc20": { ...failure, words: copy["recovery.notErc20"] },
  "recovery.tokenUnread": { ...failure, words: copy["recovery.tokenUnread"] },
  "recovery.noDepositAnyVersion": { ...failure, words: copy["recovery.noDepositAnyVersion"] },
  "recovery.searchIncomplete": {
    ...notice,
    retry: "step",
    report: null,
    words: copy["recovery.searchIncomplete"],
  },
  "recovery.currentSearchIncomplete": {
    ...notice,
    retry: "step",
    report: null,
    words: copy["recovery.currentSearchIncomplete"],
  },
  "recovery.previousVersionUnreadable": {
    ...failure,
    words: copy["recovery.previousVersionUnreadable"],
  },
  "recovery.passkeyNotInstalled": { ...failure, words: copy["recovery.passkeyNotInstalled"] },
  "recovery.deployUnknown": { ...failure, words: copy["recovery.deployUnknown"] },
  "recovery.depositEmpty": { ...failure, words: copy["recovery.depositEmpty"] },
  "recovery.depositUnread": failure,
  "recovery.signedOut": { ...failure, words: copy["recovery.signedOut"] },
  "recovery.recordUnread": failure,
  "recovery.restoreUnread": failure,
  "sweep.detailsPending": { ...failure, words: copy["sweep.detailsPending"] },
  "sweep.addressMismatch": { ...failure, words: copy["sweep.addressMismatch"] },
  "sweep.reverted": { ...failure, words: copy["sweep.reverted"] },
  "sweep.revertedCapacity": { ...failure, words: copy["sweep.revertedCapacity"] },
  "sweep.tipDestinationMissing": { ...failure, words: copy["sweep.tipDestinationMissing"] },
  "sweep.capacity": { ...failure, words: copy["sweep.capacity"] },
  "sweep.ceiling": { ...failure, words: copy["sweep.ceiling"] },
  "sweep.operationCap": { ...failure, words: copy["sweep.operationCap"] },
  "sweep.belowFee": { ...failure, words: copy["sweep.belowFee"] },
  "sweep.globalLimit": { ...failure, words: copy["sweep.globalLimit"] },
  "sweep.frozen": { ...failure, words: copy["sweep.frozen"] },
  "sweep.noRoute": { ...failure, words: copy["sweep.noRoute"] },
  "sweep.noRouteUnnamed": { ...failure, words: copy["sweep.noRouteUnnamed"] },
  "sweep.addressBlocked": { ...failure, words: copy["sweep.addressBlocked"] },
  "sweep.addressRefused": { ...failure, words: copy["sweep.addressRefused"] },
  "registration.addressRetired": { ...failure, words: copy["registration.addressRetired"] },
  "registration.deploymentMoving": { ...failure, words: copy["registration.deploymentMoving"] },
  "registration.priceCommitted": { ...failure, words: copy["registration.priceCommitted"] },
  "registration.quoteUnusable": { ...failure, words: copy["registration.quoteUnusable"] },
  "registration.capUnread": { ...failure, words: copy["registration.capUnread"] },
  "registration.feeUnread": failure,
  "registration.depositUnseeded": failure,
  "registration.nameClaimUncached": failure,
  "registration.depositShort": { ...failure, words: copy["registration.depositShort"] },
  "registration.sweepReverted": { ...failure, words: copy["registration.sweepReverted"] },
  "registration.sweepRevertedCapacity": {
    ...failure,
    words: copy["registration.sweepRevertedCapacity"],
  },
  "registration.claimConflict": { ...failure, words: copy["registration.claimConflict"] },
  "registration.claimInflight": { ...failure, words: copy["registration.claimInflight"] },
  "registration.claimUnrefreshed": { ...failure, words: copy["registration.claimUnrefreshed"] },
  "registration.quoteUnrenewed": { ...failure, words: copy["registration.quoteUnrenewed"] },
  "registration.earnedUnconfirmed": { ...failure, words: copy["registration.earnedUnconfirmed"] },
  "registration.nameLocked": { ...failure, words: copy["registration.nameLocked"] },
  "registration.nameConfirmed": { ...failure, words: copy["registration.nameConfirmed"] },
  "registration.ticketBelowThreshold": {
    ...failure,
    words: copy["registration.ticketBelowThreshold"],
  },
  "registration.ticketCannotCover": { ...failure, words: copy["registration.ticketCannotCover"] },
  "registration.ticketUnproven": failure,
  "registration.ticketLinkSpent": { ...notice, words: copy["registration.ticketLinkSpent"] },
  "registration.restartWrongWallet": { ...failure, words: copy["registration.restartWrongWallet"] },
  "registration.earnedSameAddress": { ...failure, words: copy["registration.earnedSameAddress"] },
  "registration.fundingUncovered": { ...failure, words: copy["registration.fundingUncovered"] },
  "registration.fundingExpired": {
    ...failure,
    words: copy["registration.fundingExpired"],
    report: "reservation_lapsed",
  },
  "registration.fundingBlocked": { ...failure, words: copy["registration.fundingBlocked"] },
  "registration.fundingUnpublished": { ...failure, words: copy["registration.fundingUnpublished"] },
  "registration.publishUnsettled": { ...failure, words: copy["registration.fundingUnpublished"] },
  "registration.fundingRefused": { ...failure, words: copy["registration.fundingRefused"] },
  "onboarding.alreadyClaimed": { ...failure, words: copy["onboarding.alreadyClaimed"] },
  "onboarding.alreadyClaimedOther": { ...failure, words: copy["onboarding.alreadyClaimedOther"] },
  "onboarding.tagMismatch": {
    ...failure,
    words: copy["onboarding.tagMismatch"],
    report: "tag_mismatch",
  },
  "name.invalid": failure,
  "name.statusUnread": failure,
  "name.registered": { ...failure, words: copy["name.registered"], report: "tag_taken" },
  "name.reserved": { ...failure, words: copy["name.reserved"], report: "tag_taken" },
  "name.blocked": { ...failure, words: copy["name.blocked"], report: "tag_taken" },
  "pastUser.unsigned": { ...failure, words: copy["pastUser.unsigned"] },
  "pastUser.unchecked": { ...failure, words: copy["pastUser.unchecked"] },
  "pastUser.notListed": failure,
  "pastUser.alreadyUsed": failure,
  "pastUser.nameTaken": { ...failure, words: copy["pastUser.nameTaken"] },
  "pastUser.pasteUnread": failure,
  "pastUser.linkUnread": failure,
  "pastUser.unscreened": { ...failure, words: copy["pastUser.unscreened"] },
  "refund.registrationChanged": { ...failure, words: copy["refund.registrationChanged"] },
  "refund.depositUnavailable": { ...failure, words: copy["refund.depositUnavailable"] },
  "refund.depositReached": { ...failure, words: copy["refund.depositReached"] },
  "refund.nothingHeld": { ...failure, words: copy["refund.nothingHeld"] },
  "refund.notRecovered": { ...failure, words: copy["refund.notRecovered"] },
  "refund.incomplete": { ...failure, words: copy["refund.incomplete"] },
  "refund.receiptUnread": { ...failure, words: copy["refund.receiptUnread"] },
  "refund.inputsIncomplete": failure,
  "refund.signedOut": failure,
  "refund.nothingLeft": { ...failure, words: copy["refund.nothingLeft"] },
  "paylink.voucherUnread": failure,
  "paylink.termsMismatch": { ...failure, words: copy["paylink.termsMismatch"] },
  "paylink.belowWithdrawalFee": { ...failure, words: copy["paylink.belowWithdrawalFee"] },
  "paylink.otherVersion": { ...failure, words: copy["paylink.otherVersion"] },
  "paylink.windowClosed": {
    ...notice,
    title: titles["paylink.windowClosed"],
    words: copy["paylink.windowClosed"],
  },
  "paylink.statusUnread": failure,
  "paylink.noteUnread": failure,
  "paylink.depositUnredeemed": failure,
  "paylink.claimTimedOut": { ...failure, words: copy["paylink.claimTimedOut"] },
  "paylink.windowNotOpen": {
    ...notice,
    title: titles["paylink.windowNotOpen"],
    words: copy["paylink.windowNotOpen"],
  },
  "paylink.balanceChanged": { ...failure, words: copy["paylink.balanceChanged"] },
  "paylink.deploymentUnavailable": { ...failure, words: copy["paylink.deploymentUnavailable"] },
  "paylink.tokenUnread": failure,
  "paylink.refundTokenUnavailable": failure,
  "paylink.voucherSpent": failure,
  "paylink.notCreator": { ...failure, words: copy["paylink.notCreator"] },
  "paylink.emailUnsupported": { ...failure, words: copy["paylink.emailUnsupported"] },
  "paylink.limitUnvalued": { ...failure, words: copy["paylink.limitUnvalued"] },
  "paylink.overPublicLimit": { ...failure, words: copy["paylink.overPublicLimit"] },
  "paylink.overNetworkMax": { ...failure, words: copy["paylink.overNetworkMax"] },
  "paylink.alreadySpent": {
    ...notice,
    title: titles["paylink.alreadySpent"],
    words: copy["paylink.alreadySpent"],
  },
  "backupPasskey.changeMismatch": failure,
  "backupPasskey.balanceMoving": {
    ...notice,
    title: titles["backupPasskey.balanceMoving"],
    words: copy["backupPasskey.balanceMoving"],
  },
  "backupPasskey.savingsWaits": {
    ...notice,
    title: titles["backupPasskey.savingsWaits"],
    words: copy["backupPasskey.savingsWaits"],
  },
  "backupPasskey.linkWaits": {
    ...notice,
    title: titles["backupPasskey.linkWaits"],
    words: copy["backupPasskey.linkWaits"],
  },
  "backupPasskey.upgradeUnfinished": failure,
  "backupPasskey.savingsMoving": failure,
  "backupPasskey.savingsUnread": failure,
  "backupPasskey.firstPasskeyRequired": {
    ...failure,
    words: copy["backupPasskey.firstPasskeyRequired"],
  },
  "backupPasskey.coverSpent": failure,
  "backupPasskey.envelopeRefused": failure,
  "backupPasskey.sendRefused": failure,
  "backupPasskey.moveIntentUnbuilt": failure,
  "backupPasskey.attemptGone": failure,
  "backupPasskey.recordMoved": failure,
  "backupPasskey.fundingOpen": failure,
  "backupPasskey.notCancellable": failure,
  "backupPasskey.fundingUnsaved": failure,
  "backupPasskey.recordStripped": failure,
  "backupPasskey.attemptPending": failure,
  "backupPasskey.passkeyLeftover": failure,
  "backupPasskey.changeUnsigned": failure,
  "backupPasskey.depositUnread": failure,
  "backupPasskey.noFactory": failure,
  "backupPasskey.recordUnsaved": failure,
  "backupPasskey.recordsUnread": failure,
  "backupPasskey.recordDamaged": failure,
  "config.invalid": failure,
  "config.unread": failure,
  "config.rollupSkew": failure,
  "node.blockUnread": failure,
  "boot.locksUnread": failure,
  "holding.missingRole": failure,
  "holding.unknownBridge": failure,
  "holding.unusableAddress": failure,
  "holding.unsupported": failure,
  "holding.noExecutor": failure,
  "holding.duplicateExecutor": failure,
  "holding.rateUnread": failure,
  "holding.noRoute": { ...failure, words: copy["holding.noRoute"] },
  "move.noRecovery": { ...failure, words: copy["move.noRecovery"] },
  "move.exitOnly": { ...failure, words: copy["move.exitOnly"] },
  "move.noVaultSwap": failure,
  "move.routeMismatch": { ...failure, words: copy["move.routeMismatch"] },
  "move.routeTooLong": failure,
  "move.routeUnread": { ...failure, words: copy["move.routeUnread"] },
  "move.tipsExceedAmount": { ...failure, words: copy["move.tipsExceedAmount"] },
  "move.recoveryKeysMismatch": { ...failure, words: copy["move.recoveryKeysMismatch"] },
  "move.escrowEmpty": { ...failure, words: copy["move.escrowEmpty"] },
  "move.escrowRan": { ...failure, words: copy["move.escrowRan"] },
  "move.quoteChanged": { ...failure, words: copy["move.quoteChanged"] },
  "move.overNetworkLimit": { ...failure, words: copy["move.overNetworkLimit"] },
  "move.overspent": { ...failure, words: copy["move.overspent"] },
  "move.signerUnreachable": { ...failure, words: copy["move.signerUnreachable"] },
  "node.identityMismatch": failure,
  "prover.unwarmed": failure,
  "prover.assertionFailed": failure,
  "node.unreachable": failure,
  "bugReport.fixesUnread": failure,
  "storage.unavailable": failure,
  "tab.locksUnavailable": failure,
  "browser.outOfMemory": {
    severity: "failure",
    retry: "reload",
    report: "unknown",
    title: titles["browser.outOfMemory"],
    words: copy["browser.outOfMemory"],
  },
  "timeout": failure,
  "aborted": { ...failure, report: null },
  "contract.missing": { ...failure, report: "contract_missing" },
  "invariant": failure,
  "unknown": { ...failure, words: copy["unknown"] },
} as const satisfies Record<ErrorCode, ErrorEntry>

type Data = Readonly<Record<string, string>>

const orList = (names: readonly string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`

/**
 * Slots whose data is not shown as it is: manager ids, a provider that may be unnamed, and a count
 * of searched addresses.
 */
const SLOTS: Readonly<Record<string, (value: string | undefined) => string | undefined>> = {
  managers: (ids) => ids && orList(ids.split(",").map((id) => managerNames[id] ?? id)),
  provider: (name) => name ?? unnamedProvider,
  searched: (count) =>
    count && /^\d+$/.test(count) ? Number(count).toLocaleString("en-US") : count,
}

const pick = (piece: string | Choice, data: Data): string => {
  if (typeof piece === "string") return piece
  const value = data[piece.by]
  return value !== undefined && Object.hasOwn(piece.cases, value) ? piece.cases[value]! : piece.else
}

/** A code's words, or one part of them, its data filled in; undefined where it has none. */
export function codeCopy(
  { code, data = {} }: { code: ErrorCode; data?: Data },
  part?: string,
): string | undefined {
  const entry: ErrorEntry = errorCatalog[code]
  const words = part === undefined ? entry.words : entry.parts?.[part]
  const text =
    typeof words === "string"
      ? words
      : words
          ?.map((piece) => pick(piece, data))
          .filter(Boolean)
          .join(" ")
  return text
    ? text.replace(
        /\{(\w+)\}/g,
        (slot, name: string) => SLOTS[name]?.(data[name]) ?? data[name] ?? slot,
      )
    : undefined
}

/** A `WalletError`'s words, or one part, its data filled in; undefined for any other error and a code with none. */
export function errorCopy(e: unknown, part?: string): string | undefined {
  return e instanceof WalletError ? codeCopy(e, part) : undefined
}
