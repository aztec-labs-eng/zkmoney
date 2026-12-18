const RESERVATION_UNREFRESHED =
  "Couldn't refresh the reservation for this name. No money moved. Try again in a moment."

export default {
  "account.unlockFailed": "Your passkey didn't unlock your account. Try again.",
  "account.creationCancelled": "Wallet setup was cancelled.",
  "account.replaceUnconfirmed":
    "This device already has a wallet. Recovering a different security key here would replace it. Confirm 'replace this device's wallet' to continue.",
  "account.locked": "Your wallet is locked. Unlock it with your passkey to continue.",
  "account.recoveryUnsynced":
    "Cannot verify the recovered wallet: no stored account address (the recovery " +
    "record has not synced to this device yet). Retry once iCloud sync completes, " +
    "or recover on the original device.",
  "account.outdated":
    "This page is running an outdated account for your wallet. Refresh the page to continue.",
  "account.noPasskeyCredential": "We couldn't finish setting up your account. Try again.",
  "account.passkeyUnset": "Finish setting up your account's passkey, then try again",
  "account.passkeyLocked": "Unlock the installed account passkey to sign",
  "account.assertionUnverified": "The passkey's assertion did not verify",
  "account.firstPasskeyRequired": "Use your first passkey to approve this change",
  "passkey.signerKeyMismatch":
    "This passkey doesn't match the one this browser saved for it. Clear this site's data and sign in again.",
  "tx.overGasLimit": "The network can't process this payment, so nothing was sent.",
  "withdrawal.interrupted":
    "This withdrawal was interrupted before it finished. The amount is still in your balance.",
  "withdrawal.reorged": "Your withdrawal didn't go through. The network undid it.",
  "withdrawal.dropped": "Your withdrawal didn't go through. You can try again.",
  // Proposed: the error this replaces named the tab's state after the colon.
  "withdrawal.inactiveTab": "This tab is not the active zk.money tab.",
  "withdrawal.failed": "Withdrawal failed",
  "sponsorship.paused": "Nothing was sent. Try again later.",
  "sponsorship.feesTooHigh":
    "Nothing was sent. Aztec network fees are too high right now. Your money is safe, and you can try again when fees settle.",
  "sponsorship.allowanceExhausted":
    "Nothing was sent. Your account has used up its sponsored allowance for now. Settings shows when it renews.",
  "sponsorship.unconfirmed":
    "Money not sent. We couldn't cover the network fee, so try again in a moment.",
  "wallet.notReady": "The wallet is still starting. Try again in a moment.",
  "wallet.missing": "We couldn't find your wallet. Sign in again with your passkey.",
  "wallet.promptOpen":
    "Your wallet still has the previous request open. Approve or reject it there first.",
  "onboarding.signupUnsaved": "Your new account wasn't saved. Open your paylink again to continue.",
  "onboarding.linkMissing": "Open your paylink again to continue signing up.",
  "onboarding.signupUnreadable":
    "This payment already has a signup whose account could not be read. " +
    "Sign in to that account to continue.",
  "onboarding.passkeyUnfinished":
    "The previous passkey attempt did not finish saving. " +
    "Restart it explicitly to create another passkey.",
  "onboarding.signupExists": "This payment already has a signup. Continue that signup first.",
  "onboarding.attemptInactive": "This signup attempt is no longer active.",
  "onboarding.signupHasAccount": "This signup already has an account. Continue with its passkey.",
  "onboarding.attemptRestarted":
    "This signup attempt was restarted in another tab. Continue there.",
  "registration.ticketRefused": "We couldn't finish setting up your account. Try again.",
  // Proposed copy, pending review.
  "registration.replaceWaiting":
    "The original address is still being published. Try again in a few minutes.",
  "registration.walletDisconnected":
    "Your wallet disconnected during the payment. Connect it again to continue.",
  "contact.unavailable": "We couldn't look up this contact. Try again.",
  "contact.unregistered": "@{tag} is no longer registered",
  "contact.requestMismatch": "@{tag} no longer matches this request, so the payment was cancelled.",
  "contact.cannotReceive": "This contact can't receive requests yet",
  "contact.unsaved": "This contact wasn't saved. Try again.",
  "contact.changed": "Contact details changed. Check the result and try again.",
  "contact.unverified": "Couldn't verify this contact. Try adding it again.",
  "connect.invalid": "Invalid QR code",
  "connect.tagMismatch": "Couldn't verify this code — it may be unsafe",
  "connect.unreadable": "Couldn't read this code",
  "connect.unchecked": "We couldn't check this code right now.",
  "request.undelivered": "We couldn't deliver your request. Try again.",
  "request.undeclined": "We couldn't decline this request, so it's still open.",
  "request.unread": "We couldn't open this request, so no money was sent.",
  "share.linkUncopied": "Couldn't copy the link. Nothing was shared. Tap Share to try again.",
  "request.invalidAmount": "Enter a valid amount",
  "receive.cardUnsaved": "Couldn't save your printable code. Try again.",
  "messaging.unsupported": "Messaging isn't supported in this browser. Contacts still work.",
  "messaging.failed":
    "Requests are paused because we couldn't connect. We'll keep trying, and you can still send and receive money.",
  "passkey.unasked": "That's not the passkey this browser asked for. Try again with the right one.",
  "passkey.tabWedged":
    "Your browser is still holding an earlier passkey request. Close any open passkey dialog, reload this page, and try again.",
  "passkey.noScreenLock":
    "This phone has no screen lock, which a passkey needs. Set one in Settings, then try again.",
  "deposit.registrationMoved":
    "This deposit's registration has changed, so nothing was signed. Close and reopen the deposit to see its current options.",
  "migration.noResolverRegistry": "This upgrade can't read the old version. Try again later.",
  "migration.sourceOpen": "The old version is not closed yet.",
  "migration.amountBelowMinimum": "This amount is too small to move.",
  "migration.priceStale": "Price data is out of date. Try again later.",
  "migration.subsidyLow": "The fund that pays for moves is low. Try again later.",
  "migration.subsidyPaused": "Moves are paused. Try again later.",
  "migration.subsidyUnavailable": "Moves are not available now. Try again later.",
  "deposit.broadcastDropped": "The network didn't pick up your deposit. Try again.",
  "deposit.broadcastFailed": "The address was not published",
  "deposit.addressUnpublished": "This address is no longer published",
  "deposit.addressRetired": "This address is no longer in use",
  // Proposed copy, pending review.
  "deposit.addressesPublishing":
    "Your last addresses are still being published. A new one is ready once one lands.",
  "deposit.sendHeld": "Another deposit from your browser wallet may still be sent.",
  "deposit.holdUnsaved": "This browser couldn't save the deposit's progress.",
  "deposit.holdNotDurable":
    "Money not sent. This browser can't keep a record of the deposit, so it can't send from a wallet here. Send to the deposit address instead.",
  "deposit.belowFee": "Enter more than the {fee} {symbol} fee.",
  "deposit.overCap": "This amount is over the network's maximum per deposit",
  "deposit.fundingReverted": "Your deposit didn't go through, so the money stayed in your wallet.",
  "deposit.fundingFailed": "The payment from your wallet failed or was replaced. Try again.",
  "deposit.switchNetwork": "Switch to the registration network first.",
  "deposit.feeChanged": "The fee changed. Check the new amounts before sending.",
  "deposit.capacityChanged": "Network capacity changed. Review your deposit.",
  "desktop.updateRequired":
    "Update zk.money Desktop to send this payment from your browser wallet.",
  "desktop.sendOpen":
    "zk.money Desktop is still waiting on an earlier payment from your browser wallet. Finish or cancel it there. If your wallet no longer shows it, restart zk.money Desktop.",
  "desktop.requestExpired": "This transaction expired. Try again.",
  "desktop.requestStopped": "This request was stopped. Try again.",
  "desktop.helperStopped": "{reason}",
  "desktop.requestReplaced": "This request was replaced by a newer one.",
  "desktop.helperFailed": "The browser page reported an error",
  "desktop.requestTimedOut":
    "Timed out waiting for the transaction from your browser. If you have already approved it, the deposit will still be detected automatically and will appear in your wallet.",
  "desktop.recheckTimeout": "Checking this payment took too long.",
  "desktop.sendUnresolved":
    "Your browser wallet may still send this payment. If it does, zk.money detects it.",
  "deposit.mintUnavailable":
    "Minting test tokens isn't available through the browser bridge. Use a browser with an injected wallet.",
  "deposit.alreadySwept":
    "This deposit has already been added. It will appear in your balance shortly.",
  "deposit.untrackedEmpty":
    "This deposit looks already added, but it's older than token tracking. If it was made on an older version, report it from Settings before you assume the money moved.",
  "account.unlockWithPasskey": "Unlock your wallet with your passkey and try again.",
  "recovery.detailsPending":
    "This wallet is still looking up this deposit's details. Recovery becomes available once it has them.",
  "recovery.detailsPendingRetry":
    "This wallet is still looking up this deposit's details. Try again once it has them.",
  "recovery.strandedEmpty": "This deposit address no longer holds any {symbol}.",
  "recovery.noEth": "This deposit address holds no ETH. It may already have been recovered.",
  "recovery.ethUnsupported":
    "This deposit address can't recover ETH. The ETH stays at the address.",
  "recovery.wrongChain": "Switch to the deposit's original chain before recovery",
  "recovery.destinationMissing":
    "Enter the Ethereum address that should receive the recovered money.",
  "recovery.locked": "Unlock the wallet before recovery",
  "recovery.keysMismatch": "Wallet keys do not match this deposit's recovery account",
  "recovery.noDeposit":
    "This wallet has no deposit at that address. Open the wallet that made the address and try there.",
  "recovery.addressesUnchecked":
    "Couldn't check this wallet's registration addresses. Check your connection and try again.",
  "recovery.otherNetwork":
    "This deposit address is on another network. Switch networks and try again.",
  "recovery.notErc20": "That address is not an ERC-20 token on this network.",
  "recovery.tokenUnread":
    "Couldn't read this deposit address, so nothing moved. Check your connection and try again.",
  "recovery.noDepositAnyVersion": "This wallet has no deposit at that address on v6 or v5.",
  "recovery.searchIncomplete":
    "This wallet hasn't found that address in the first {searched} v5 deposit addresses of each day. Choose Continue to check more.",
  "recovery.currentSearchIncomplete":
    "This wallet hasn't found that address in the first {searched} deposit addresses of each day. Choose Continue to check more.",
  "recovery.previousVersionUnreadable":
    "Couldn't read v5. Check the old network node under Endpoints in Settings, then try again.",
  "recovery.passkeyNotInstalled": "This passkey is not installed on the recovery account",
  "recovery.deployUnknown":
    "This deposit's address has not been deployed yet, and its deployment details could not " +
    "be reconstructed. The funds are safe at the deposit address.",
  "recovery.depositEmpty": "This deposit address holds none of that token.",
  // Proposed copy, pending review.
  "recovery.rejected":
    "Ethereum refused this recovery. Nothing was sent and no money moved. Check the deposit and try again.",
  "recovery.signedOut": "Sign in to look up this deposit.",
  "sweep.detailsPending":
    "This wallet is still looking up this deposit's details. You can add it to your balance once it has them.",
  "sweep.addressMismatch":
    "These deposit details point to a different address, so nothing was signed.",
  "sweep.reverted":
    "We couldn't finish this deposit. It may already be on its way, so check your balance again in a few minutes.",
  "sweep.revertedCapacity":
    "We couldn't finish this deposit. It may already be on its way, so check your balance again in a few minutes. The network can't take this deposit right now.",
  "sweep.tipDestinationMissing": "Enter the Ethereum address that should receive the network tip.",
  "sweep.capacity":
    "The network can't take this deposit right now, so nothing was signed. Check again later, or recover the deposit.",
  "sweep.ceiling":
    "This deposit is larger than the network's total deposit capacity, so it can't be added to your balance. Recover it to an Ethereum address instead.",
  "sweep.operationCap":
    "This deposit is larger than the network can process in one deposit, so it can't be added to your balance. Recover it to an Ethereum address instead.",
  "sweep.belowFee":
    "This deposit is at or below the network's deposit fee, so it can't be moved into your private balance. Recover it to an Ethereum address instead.",
  "sweep.globalLimit":
    "The network can't take this deposit right now, so it wasn't added. Check again later, or recover the deposit.",
  "sweep.frozen":
    "The network isn't accepting deposits right now, so this one wasn't added. You can recover the deposit.",
  "sweep.noRoute":
    "The network has no route for {symbol}, so it can't be added to your balance. Recover it to an Ethereum address instead.",
  "sweep.noRouteUnnamed":
    "The network has no route for this token, so it can't be added to your balance. Recover it to an Ethereum address instead.",
  "sweep.addressBlocked": "This address can't be used here. Use a different one.",
  "sweep.addressRefused": "{reason}",
  "registration.addressRetired":
    "This address belongs to contracts zk.money has since replaced, so it can't register your name. Recover the deposit, then register again.",
  "registration.deploymentMoving":
    "zk.money is moving to new contracts. Try again in a few minutes.",
  "registration.priceCommitted":
    "This address is registered at a different price. Recover the deposit, then register again at the current price.",
  "registration.quoteUnusable":
    "This quote can't register this address yet. Try adding the deposit again in a moment.",
  "registration.capUnread":
    "This registration's deposit limit is not available yet. Try again in a moment.",
  "registration.depositShort":
    "The deposit does not yet cover this registration's fee and opening balance.",
  "registration.sweepReverted":
    "We couldn't finish this deposit. It may already be on its way, or it may be below the registration total. Check your balance again in a few minutes.",
  "registration.sweepRevertedCapacity":
    "We couldn't finish this deposit. It may already be on its way, or it may be below the registration total. The network can't take this deposit right now.",
  "registration.claimConflict":
    "This name is still reserved to another address on this device. That reservation clears by itself, so try adding the deposit again in a few minutes.",
  "registration.claimInflight":
    "A name claim for this device is still going through. Try adding the deposit again in a moment.",
  "registration.claimUnrefreshed": RESERVATION_UNREFRESHED,
  "registration.quoteUnrenewed": RESERVATION_UNREFRESHED,
  "registration.earnedUnconfirmed":
    "Your earned tag price has not been confirmed yet. Wait a few minutes, then try again.",
  "registration.nameLocked":
    "Your first deposit has reached your address, so your name cannot change here.",
  "registration.nameConfirmed": "Your name is confirmed and cannot change during registration.",
  "registration.ticketBelowThreshold": "This payment is below the amount that makes your tag free.",
  "registration.ticketCannotCover": "This payment doesn't cover the account deposit.",
  "registration.ticketLinkSpent":
    "This Paylink was already claimed or refunded, so it can't pay for your tag. Nothing was charged.",
  "registration.restartWrongWallet": "Use the original wallet to restart this registration.",
  "registration.earnedSameAddress":
    "The earned quote did not produce a new address for this wallet.",
  "registration.fundingUncovered": "This payment cannot cover the account deposit.",
  "registration.fundingExpired":
    "The reservation needs a fresh quote. Refresh it on the registration page first.",
  "registration.fundingBlocked": "This payment cannot fund the registration at its current price.",
  "registration.fundingUnpublished":
    "The registration's address is still being set up. Try again in a moment.",
  "registration.fundingRefused": "This payment cannot fund the registration right now.",
  "onboarding.alreadyClaimed": "This passkey already claimed {name}. Use Enter instead.",
  "onboarding.alreadyClaimedOther":
    "This passkey already claimed another tag. Use Enter to recover it.",
  "onboarding.tagMismatch": "@{handle} is not the tag this passkey claimed",
  "name.registered":
    "@{handle} already belongs to an account. Pick a different tag, or sign in with the passkey that holds it.",
  "name.reserved":
    "@{handle} is held by another account's signup. Check the spelling, or pick a different tag.",
  "name.blocked": "@{handle} can't be used. Pick a different tag.",
  "pastUser.unsigned": "The wallet did not sign the message. Try again.",
  "pastUser.unchecked": "The check did not finish. Try again.",
  "pastUser.nameTaken": "That tag was just taken. Choose another.",
  "pastUser.unscreened": "We couldn't verify this address. Check your connection and try again.",
  "refund.registrationChanged": "This registration changed. Reopen its status before continuing.",
  "refund.depositUnavailable":
    "The original deposit details are not available yet. Unlock this wallet and try again.",
  "refund.depositReached":
    "A deposit reached this address. Recover it before requesting a new address.",
  "refund.nothingHeld":
    "No money remains at this address. Check its recovery or registration status.",
  "refund.notRecovered": "Recover the original deposit before requesting a new address.",
  "refund.incomplete":
    "The original refund is not complete. Check it before requesting a new address.",
  "refund.receiptUnread": "A refund receipt could not be read. Try again.",
  "refund.nothingLeft": "This deposit has nothing left to refund. It may already be refunded.",
  "paylink.termsMismatch": "This paylink's details don't match, so it can't be used.",
  "paylink.belowWithdrawalFee": "This link holds too little to cover the withdrawal fee.",
  "paylink.otherVersion": "This link was made with another version of the app",
  "paylink.claimTimedOut":
    "The claim took too long to prepare. Nothing was sent, so you can try again.",
  "paylink.windowNotOpen": "This link isn't claimable yet. Try again in a moment.",
  "paylink.windowClosed":
    "The window for this action has closed. Refresh the link to see what it offers now.",
  "paylink.alreadySpent": "This paylink has already been claimed or refunded.",
  "paylink.balanceChanged": "The link balance changed; reopen the withdrawal",
  "paylink.deploymentUnavailable": "This link's token deployment is unavailable",
  "paylink.notCreator": "Only the account that made this link can take it back",
  "paylink.emailUnsupported": "Email-locked paylinks aren't supported in this wallet.",
  "paylink.limitUnvalued":
    "This link's token cannot be checked against the {limit} withdrawal limit, so it cannot be claimed to an Ethereum wallet.",
  "paylink.overPublicLimit":
    "This link holds more than the {limit} withdrawal limit, so it cannot be claimed to an Ethereum wallet.",
  "paylink.overNetworkMax":
    "This link holds more than the network allows in one withdrawal, so it cannot be claimed to an Ethereum wallet.",
  "withdraw.swapFeeUnavailable": "Swap fee unavailable. Withdraw DAI instead.",
  "withdraw.earlierPending":
    "An earlier withdrawal of this money is still pending. It is back in your Activity.",
  "withdraw.notesHeld":
    "This money is held by a payment that is still pending. Try again once it finishes.",
  // Proposed copy for the bridge refusals, pending review.
  "bridge.belowFee": "This amount is too small to cover the fee.",
  "bridge.quoteFailed": "Couldn't get a quote. Try again.",
  "withdraw.bridgeBelowFloor": "This amount is too small to withdraw.",
  "withdraw.escrowRan": "This withdrawal has already gone through. Activity will update shortly.",
  "withdraw.recoveryAccountMismatch": "This wallet can't recover this withdrawal.",
  "withdraw.gasShareToContract":
    "This address is a contract, which can't take ETH for network fees. Choose Continue without ETH.",
  "withdraw.detailsUnstored":
    "This withdrawal's details weren't stored, so this wallet can't act on it.",
  "withdraw.escrowUnstored":
    "This withdrawal's escrow details weren't stored, so this wallet can't act on it.",
  "withdraw.frozenExitRunning": "A withdrawal is already running. Wait for it to finish.",
  "withdraw.frozenRefundUnconfirmed":
    "A refund already sent is still unconfirmed. Wait a minute and try again.",
  "withdraw.frozenRefundReverted": "The refund didn't go through, so nothing moved. Try again.",
  "withdraw.refundRan":
    "A relayer sent this withdrawal first and the money has already reached the recipient.",
  "withdraw.refundUnavailable":
    "This withdrawal's money can't be refunded right now. Try again in a little while.",
  "withdraw.refundReverted":
    "It didn't go through, so nothing moved and the withdrawal can still be sent. Try again in a little while.",
  "withdraw.oldVersionUnloaded":
    "Your money on the old version isn't loaded yet. Try again in a little while.",
  "withdraw.notSubmitted":
    "This withdrawal hasn't been submitted to Aztec yet, so there is nothing to finalize.",
  "withdraw.alreadyReleased":
    "A relayer finalized this withdrawal first and the money has already reached the recipient. Refresh to see it complete.",
  "withdraw.notFinalizable": "This withdrawal can't be finalized yet. Try again in a little while.",
  "withdraw.enclaveUnreachable": "The signing service is unreachable. Try again in a little while.",
  "withdraw.finalizeReverted":
    "The money in this withdrawal hasn't moved. Try again in a little while.",
  "withdraw.finalizeUnavailable": "Finalizing by hand isn't available on this network.",
  "withdraw.linkRelayerOnly":
    "A relayer releases a link's withdrawal. Try again in a little while.",
  "withdraw.earlierDeployment":
    "This withdrawal was made on an earlier deployment, so it can't be finalized by hand here.",
  "withdraw.linkRecoveryUnavailable":
    "Open this link in a browser with the recipient's wallet to recover the money.",
  "withdraw.recoverySignerMismatch":
    "Connect {signer}, the address this link was claimed to, to sign the recovery.",
  "withdraw.addressRefused": "{reason}",
  "withdraw.addressBlocked": "This address can't receive withdrawals",
  "withdraw.sourceNotFrozen": "Money on this version can't be withdrawn yet",
  "withdraw.oldVersionSetupFailed": "Your account couldn't be set up on this version. Try again.",
  "withdraw.oldVersionFailed": "Your withdrawal didn't go through. Nothing moved.",
  "withdraw.oldVersionPending":
    "Your withdrawal is sent, but Ethereum has not run it yet. Activity shows it until it does.",
  "withdraw.nothingToSend": "Nothing is left to send. A withdrawal on its way shows in Activity.",
  "withdraw.recordsUnread":
    "Couldn't load your withdrawals from the old version, so nothing was sent. Try again.",
  "withdraw.limitUnvalued": "This token can't be checked against the {limit} withdrawal limit.",
  "withdraw.overPublicLimit": "This withdrawal is over the {limit} limit, fees included.",
  "withdraw.overNetworkMax": "This withdrawal is over the network's maximum per withdrawal.",
  "escrow.recoveryAccountMismatch":
    "This wallet's account is not the recovery account of this {owner}'s escrow",
  // Proposed copy for the Savings move refusals, pending review.
  "move.routeMismatch": "Savings changed on the network since this move was set up. Try again.",
  "move.tipsExceedAmount":
    "This amount doesn't cover the Ethereum network fees. Try a larger amount.",
  "move.recoveryKeysMismatch":
    "This move's recovery key doesn't match this account, so it can't be recovered here.",
  "move.quoteChanged": "Fees went up since your review. Nothing was sent.",
  "move.escrowRan": "This move has already gone through. Savings will update shortly.",
  "move.noRecovery": "This move has nothing left to recover. Savings will update shortly.",
  "move.escrowEmpty": "This move has nothing left to recover. Savings will update shortly.",
  "move.overNetworkLimit": "This withdrawal is over the network's maximum per withdrawal.",
  "move.overspent": "You don't have enough money for this. Enter a lower amount.",
  "move.signerUnreachable": "The Savings co-signer isn't reachable. Try again in a moment.",
  "move.exitOnly": "This vault no longer takes new money. You can still move money out.",
  "move.routeUnread": "Couldn't get a quote for this move. Try again.",
  "holding.noRoute": "The wallet can't move money for this vault.",
  // Proposed copy for the two operation refusals, pending review.
  "operation.running": "This payment is already in progress.",
  "operation.sent": "This payment was already sent.",
  // Proposed copy, pending review.
  "backupPasskey.firstPasskeyRequired":
    "Only your first passkey can approve this on the old network. Sign in with it, then try again.",
  "backupPasskey.balanceMoving":
    "Your balance is moving to your new account. Sending, withdrawing, Savings and paylinks open again once the move finishes.",
  // Proposed: new copy for a Savings move held while an add has yet to switch the account.
  "backupPasskey.savingsWaits":
    "Money moved in or out of Savings now couldn't reach your account once your backup passkey is added. Finish adding it in Settings first.",
  // Proposed copy, pending review: a buy or sale held while an add has yet to switch the account.
  "backupPasskey.tradeWaits":
    "A buy or sale made now couldn't reach your account once your backup passkey is added. Finish adding it in Settings first.",
  "backupPasskey.linkWaits":
    "A paylink made now couldn't be cancelled or reclaimed once your backup passkey is added. Finish adding it in Settings first.",
  "identity.logoutFailed": "Couldn't sign out. Try again.",
  "browser.outOfMemory":
    "The browser could not give zk.money the memory it needs. Wait a few seconds, then reload the page.",
  "unknown": "Something went wrong. Try again.",
} as const

/** The modal's title for a code that has its own. */
export const titles = {
  "sponsorship.paused": "Sponsored payments paused",
  "sponsorship.feesTooHigh": "Network fees are too high",
  "sponsorship.allowanceExhausted": "No sponsored payments left",
  "registration.walletDisconnected": "Wallet disconnected",
  "deposit.alreadySwept": "Deposit already added",
  "paylink.windowNotOpen": "Not claimable yet",
  "paylink.windowClosed": "Window closed",
  "paylink.alreadySpent": "Already claimed",
  "backupPasskey.balanceMoving": "Moving your balance",
  // Proposed: new copy for a Savings move held while an add has yet to switch the account.
  "backupPasskey.savingsWaits": "Finish adding your backup passkey",
  "backupPasskey.linkWaits": "Finish adding your backup passkey",
  // Proposed copy, pending review.
  "backupPasskey.tradeWaits": "Finish adding your backup passkey",
  "browser.outOfMemory": "Not enough memory",
  "passkey.tabWedged": "Passkey request still open",
  "connect.unchecked": "Contact not added",
} as const

/** A docs link's label, for a code whose docs page explains it. */
export const links = {
  "sponsorship.feesTooHigh": "How sponsored fees work",
} as const

/** The button a code whose `retry` is `reload` offers. */
export const reload = "Reload page"

/** A phone's Proton Pass app that gave no key, as one older than iOS's 1.23 does. */
// Proposed copy, pending review.
const PROTON_APP_UPDATE =
  "Update the Proton Pass app, then try again, or pick a different passkey provider."

/** How the laptop's own route ends a refusal: the managers its retry names, or the phone. */
const localTails = {
  local: "Try again and choose {managers}, or use your phone instead.",
  phone: "Use your phone instead.",
} as const

/** A line after a refusal: how to keep what answered out of the next attempt, or where it works. */
const advice = {
  by: "advice",
  cases: {
    // Bitwarden's excluded domains match the exact host, so the line names the page's own.
    bitwarden: "To stop Bitwarden popping up here, add {host} to Bitwarden's excluded domains.",
    samsungPass: "To use Samsung Pass, open zk.money on your phone and sign up there.",
    microsoftPasswordManager:
      "In Edge's prompt, choose Windows Hello, not Microsoft Password Manager.",
    // Proposed copy, pending review. Proton Pass for iOS returns the key from version 1.23.
    signInOnIos:
      "If this passkey is saved in Proton Pass, update the app to version 1.23 or later.",
  },
  else: "",
} as const

/** Shown before a ceremony, and as its refusal, where the browser claims an iOS below the floor. */
export const iosFloor =
  "zk.money needs iOS {iosFloor} or later to use passkeys. Update iOS in Settings, or use another device."

const CREATION_UNFINISHED =
  "This browser didn't return everything the wallet needs from your new passkey. Try again, or use your phone."

/**
 * The passkey refusals' words. A choice picks one piece by a data field, and pieces join with one
 * space. A version floor or a name is a slot the thrower fills.
 */
export const passkey = {
  "passkey.securityKeyRequired":
    "Something other than your security key answered. Try again with the key you started with, and keep it in place until it finishes.",
  "passkey.phoneRequired": [
    {
      by: "variant",
      cases: {
        local: "The browser didn't say where that passkey was saved.",
        windowsHello:
          "Windows Hello saved this passkey on this computer, but a sign-up here needs a phone over a QR code, or a security key. When you try again and Windows offers to save it with Windows Hello, choose another way to save it, then pick your phone or a security key.",
        // "This device", not "this computer": a phone in desktop mode also counts as a laptop.
        named:
          "{provider} saved this passkey on this device, but a sign-up here needs a phone over a QR code, or a security key. When you try again, skip {provider}'s offer on this device. If a QR code appears, scan it with your phone. Or use your security key.",
        create:
          "To sign up on this computer, your passkey has to be on your phone or a security key, and zk.money couldn't confirm this one is. When you try again, skip any offer from a password manager on this computer. If a QR code appears, scan it with your phone. Or use your security key.",
      },
      else: "On this computer, your passkey has to come from your phone or a security key, and zk.money couldn't confirm this one did. Try again, then scan the QR code with the phone that holds your passkey, or plug in your security key.",
    },
    { by: "tail", cases: localTails, else: "" },
    advice,
  ],
  "passkey.localPasskeyRequired":
    "That passkey came from another phone. Try again with this phone's own passkey, or a security key you can plug in or tap.",
  "passkey.deviceBound": [
    "This passkey can't be backed up, so it can't protect a wallet.",
    {
      by: "tail",
      cases: localTails,
      else: "Try again with a passkey manager that syncs, such as Apple Passwords or Google Password Manager.",
    },
  ],
  "passkey.laptopRefused": [
    {
      by: "kind",
      cases: {
        "apple":
          "Apple Passwords can't protect a wallet on macOS before {macosFloor}. Update macOS to use it.",
        "apple-withdrawn": "Apple Passwords isn't available for a wallet on this browser yet.",
        "unnamed":
          "zk.money couldn't tell which passkey manager saved this one, so it can't use it.",
        // Proposed: an id-less answer on a row admitting Windows Hello.
        "windows-hello":
          "This PC saved a passkey without the details zk.money needs, most likely in Windows Hello, so zk.money can't use it.",
        "not-local":
          "The passkey wasn't saved by a password manager on this computer, so zk.money can't use it from here.",
      },
      else: "zk.money couldn't tell which passkey manager saved this one, so it can't use it.",
    },
    { by: "tail", cases: localTails, else: localTails.phone },
  ],
  "passkey.securityKeyNoPrf":
    "Your security key answered, but this device couldn't get the key a wallet needs from it. On iPhone this needs iOS 26.4 or later, and fingerprint keys aren't supported yet.",
  "passkey.creationIncomplete": [
    {
      by: "kind",
      cases: {
        "mislabelled":
          "This browser didn't return everything the wallet needs from your phone. Update Safari or use Chrome, then try again.",
        "unverified":
          "This browser didn't return everything the wallet needs from your new passkey, and it can't finish the sign-up on this computer. Use your phone instead.",
        "other-credential": CREATION_UNFINISHED,
      },
      else: CREATION_UNFINISHED,
    },
  ],
  "passkey.noPrf": [
    {
      by: "manager",
      cases: {
        // By reports, Windows Hello gives key material only from Windows 11's February 2026 update.
        windows_hello:
          "Windows Hello on this PC didn't give the key a wallet needs. It needs Windows 11 with the February 2026 update or later.",
        // Proposed copy, pending review. "This device": the same branch answers a laptop's
        // extension and an Android phone's app.
        proton: "Proton Pass didn't give the key a wallet needs on this device.",
      },
      else: "This passkey didn't give the key a wallet needs.",
    },
    {
      by: "tail",
      cases: { ...localTails, protonApp: PROTON_APP_UPDATE },
      else: "Try again and pick a different passkey manager in the browser's prompt.",
    },
    advice,
  ],
  "passkey.providerUnsupported": [
    {
      by: "variant",
      cases: {
        securityKey:
          "Only YubiKey 5 series, Trezor and Ledger security keys can protect a wallet today.",
        // Proposed copy, pending review. The row names Proton Pass, but another option was picked.
        protonSheet:
          "Proton Pass answered, but only the Proton Pass option on this page can save a wallet passkey there.",
      },
      else: "{provider} can't protect a wallet yet.",
    },
    {
      by: "tail",
      cases: {
        ...localTails,
        managersOrKey:
          "Try again with Apple Passwords, Google Password Manager, or 1Password, or a YubiKey 5, Trezor or Ledger security key.",
      },
      else: "Try again with Apple Passwords, Google Password Manager, or 1Password.",
    },
    advice,
  ],
  "passkey.singleSalt": [
    "This passkey returned only part of the key a wallet needs.",
    { by: "tail", cases: localTails, else: "Try again with a different passkey manager." },
  ],
  // Proposed copy, pending review: picking the backup a restarted signup first added.
  "passkey.existingBackupRefused": [
    {
      by: "kind",
      cases: {
        "sign-up": "That's the passkey you signed up with. Pick your backup passkey instead.",
      },
      else: "That passkey can't be used as your backup. Pick the backup passkey you added when you signed up, and unlock it with your face, fingerprint, or PIN when asked.",
    },
  ],
  "passkey.noWallet": "Try the passkey you signed up with.",
  "passkey.phoneUnreachable": [
    {
      by: "variant",
      cases: {
        floors:
          "Signing up on a Mac needs Safari {safariFloor} or later, or Firefox {firefoxFloor} or later.",
      },
      // No floor at hand, as a failure record holds it.
      else: "Signing up on a Mac needs a newer version of this browser.",
    },
    // Safari updates apart from macOS.
    "Update this browser, or sign up in Chrome or on your phone. Safari updates are in System Settings > General > Software Update.",
  ],
  "passkey.credentialRotated":
    "This passkey's key changed, so it no longer opens the wallet. Sign in with the passkey you created the wallet with.",
  "passkey.ambiguous":
    "This passkey matches more than one wallet, so zk.money can't tell which one to open. Nothing was changed. Sign in with a different passkey.",
  "passkey.relatedOrigin": [
    {
      by: "variant",
      cases: { iosBelowFloor: iosFloor },
      else: "A browser extension, such as a password manager, may have blocked the passkey request on this site. Turn off the extension's passkey option for this site, or use another browser.",
    },
    advice,
  ],
  "passkey.claimMismatch":
    "That's not the passkey you started with. Try again with the one you signed up with.",
  "passkey.envelopeUnopened": "This passkey can't open the wallet on this device. Use another one.",
  "passkey.storedAddressMismatch":
    "That passkey didn't open your wallet this time. Try again, or open it with your phone or a security key.",
} as const

const WINDOWS_CLEANUP =
  "If Windows kept a zk.money passkey from this attempt, remove it in Settings > Accounts > Passkeys."

/**
 * A backup refusal's words by variant: `title` names what failed, `fix` what to do instead, and
 * `cleanup` where to delete the passkey the attempt left, in that device's own terms. keyNoPrf is
 * the designer's. Proposed copy, pending review: the others' split into title and fix.
 */
export const backupRefusals = {
  providerOverQr: {
    title: "{provider} can't hold a backup passkey from a phone over QR",
    fix: "Try again with Apple Passwords, Google Password Manager, or 1Password on your phone.",
  },
  provider: {
    title: "{provider} can't hold a backup passkey yet",
    fix: "Try again with Apple Passwords, Google Password Manager, 1Password, or a security key.",
  },
  noPrfWindows10: {
    title: "Windows Hello on Windows 10 can't make a backup passkey",
    fix: "Try again with a security key, Google Password Manager in Chrome, or 1Password.",
    cleanup: WINDOWS_CLEANUP,
  },
  // Windows Hello returns key material only on Windows 11 with the February 2026 update or later.
  noPrfWindowsHello: {
    title: "Windows Hello on this PC didn't give the key a backup needs",
    fix: "It needs Windows 11 with the February 2026 update or later. Open Settings > Windows Update, install updates, restart, and try again. Or use a security key, Google Password Manager in Chrome, or 1Password.",
    cleanup: WINDOWS_CLEANUP,
  },
  noPrf: {
    title: "{provider} can't make a backup passkey on this device",
    fix: "Try again with a different passkey manager, or a security key.",
  },
  noPrfProton: {
    title: "{provider} can't make a backup passkey on this device",
    fix: PROTON_APP_UPDATE,
  },
  keyNoPrf: {
    title: "Your security key can't hold a backup",
    fix: "It's missing a feature backups need. Most people use their phone instead.",
    cleanup:
      "There's now a passkey on your security key that isn't linked to this account. You can delete it in the key's settings.",
  },
  unverified: {
    title: "The passkey was saved without checking it was you",
    fix: "It can't be a backup. Try again and unlock with your face, fingerprint, or PIN when asked.",
  },
  otherCredential: {
    title: "The passkey that answered isn't the one you just made",
    fix: "Try again and pick the new one.",
  },
  sameManager: {
    title: "That's where your sign-up passkey already is",
    fix: "It adds no protection there. Pick somewhere else.",
    cleanup:
      "The backup passkey stays on your device but does not open this account. You can delete it from your passkey manager.",
  },
} as const

/** A backup refusal with no variant at hand, as a failure record holds it. */
export const backupRefusalDefault = {
  title: "Couldn't use this passkey",
  fix: "Try again with a different passkey manager, or a security key.",
}

/**
 * What a refusal calls each manager a laptop may create on, with what Google Password Manager needs
 * first and where Proton Pass can be reached: only the sheet's own option calls its extension.
 */
export const managerNames: Readonly<Record<string, string>> = {
  "apple": "Apple Passwords",
  "gpm": "Google Password Manager (sign in to Chrome first)",
  "windows_hello": "Windows Hello",
  "1password": "1Password",
  // Proposed copy, pending review.
  "proton": "Proton Pass (pick its option on this page)",
}

/** A provider that names none, at the start of a sentence. */
export const unnamedProvider = "This passkey manager"

// Proposed copy, pending review.
/** Labels the passkey snapshot's reference a report carries, so support can find it. */
export const reportReference = "Reference"

// Proposed copy, pending review.
/** What a report that carries a passkey snapshot sends, in place of the plain report's note. */
export const reportIncludesPasskey =
  "The report includes your device type, OS, browser and passkey provider. It also includes how this passkey attempt went: the text your browser sends to identify itself, what zk.money asked for, how it ended, the browser's error message, what your passkey provider answered and what your browser says it supports. It never includes your passkey, your keys or any secret."
