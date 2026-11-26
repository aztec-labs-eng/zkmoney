import type { ErrorCode } from "@obsidion/front-core"

export default {
  "account.unlockFailed": "Your passkey didn't unlock your account. Try again.",
  "account.creationCancelled": "Wallet setup was cancelled.",
  "account.replaceUnconfirmed":
    "This device already has a wallet. Recovering a different security key here would replace it. " +
    "Confirm 'replace this device's wallet' to continue.",
  "account.locked": "Your wallet is locked. Unlock it with your passkey to continue.",
  "account.outdated":
    "This page is running an outdated account for your wallet. Refresh the page to continue.",
  "account.noPasskeyCredential": "We couldn't finish setting up your account. Try again.",
  "tx.overGasLimit": "The network can't process this payment, so nothing was sent.",
  "sponsorship.unconfirmed":
    "Money not sent. We couldn't cover the network fee, so try again in a moment.",
  "wallet.notReady": "The wallet is still starting. Try again in a moment.",
  "wallet.missing": "We couldn't find your wallet. Sign in again with your passkey.",
  "onboarding.signupUnsaved": "Your new account wasn't saved. Open your paylink again to continue.",
  "onboarding.linkMissing": "Open your paylink again to continue signing up.",
  "registration.ticketRefused": "We couldn't finish setting up your account. Try again.",
  // Proposed copy, pending review.
  "registration.replaceWaiting":
    "The original address is still being published. Try again in a few minutes.",
  "contact.unavailable": "This contact isn't available right now. Try again later.",
  "contact.unregistered": "@{tag} is no longer registered",
  "contact.requestMismatch": "@{tag} no longer matches this request, so the payment was cancelled.",
  "contact.cannotReceive": "This contact can't receive requests yet",
  "request.undelivered": "Your request wasn't delivered: {reason}",
  "messaging.anotherTab": "Your wallet is open in another tab, so messages are paused here.",
  "messaging.unsupported": "Messaging isn't supported in this browser. Contacts still work.",
  "messaging.failed": "Messaging couldn't start. It will try again when you come back to this tab.",
  "messaging.starting": "Messaging is still starting. Try again in a moment.",
  "passkey.unasked": "That's not the passkey this browser asked for. Try again with the right one.",
  "deposit.registrationMoved":
    "This deposit's registration has changed, so nothing was signed. Close and reopen the deposit to see its current options.",
  "migration.noResolverRegistry": "This upgrade can't read the old version. Try again later.",
  "deposit.broadcastDropped": "The network didn't pick up your deposit. Try again.",
  "deposit.broadcastFailed": "The address was not published",
  "deposit.addressUnpublished": "This address is no longer published",
  "deposit.addressRetired": "This address is no longer in use",
  "deposit.sendHeld": "Another deposit from your browser wallet may still be sent.",
  "deposit.holdUnsaved": "This browser couldn't save the deposit's progress.",
  "deposit.belowFee": "Enter more than the {fee} {symbol} fee.",
  "deposit.overCap": "This amount is over the network's maximum per deposit",
  "deposit.fundingReverted": "Your deposit didn't go through, so the money stayed in your wallet.",
  "deposit.fundingFailed": "The payment from your wallet failed or was replaced. Try again.",
  "deposit.switchNetwork": "Switch to the registration network first.",
  "deposit.feeChanged": "The fee changed. Check the new amounts before sending.",
  "deposit.capacityChanged": "Network capacity changed. Review your deposit.",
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
  "recovery.noDepositAnyVersion": "This wallet has no deposit at that address on v6 or v5.",
  "recovery.previousVersionUnreadable":
    "Couldn't read v5. Check the old network node under Endpoints in Settings, then try again.",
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
  "registration.sweepAddressMismatch":
    "This claim's details point to a different deposit address, so nothing was signed.",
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
  "registration.claimUnrefreshed": "Couldn't refresh the reservation for this name: {reason}",
  "registration.earnedUnconfirmed":
    "Your earned tag price has not been confirmed yet. Wait a few minutes, then try again.",
  "registration.nameLocked":
    "Your first deposit has reached your address, so your name cannot change here.",
  "registration.nameConfirmed": "Your name is confirmed and cannot change during registration.",
  "registration.noBeneficiary": "We couldn't finish setting up your account. Try again.",
  "registration.ticketBelowThreshold": "This payment is below the amount that makes your tag free.",
  "registration.ticketCannotCover": "This payment doesn't cover the account deposit.",
  "registration.restartWrongWallet": "Use the original wallet to restart this registration.",
  "registration.earnedSameAddress":
    "The earned quote did not produce a new address for this wallet.",
  "onboarding.alreadyClaimed": "This passkey already claimed {name}. Use Enter instead.",
  "onboarding.alreadyClaimedOther":
    "This passkey already claimed another tag. Use Enter to recover it.",
  "onboarding.tagMismatch": "@{handle} is not the tag this passkey claimed",
  "pastUser.unsigned": "The wallet did not sign the message. Try again.",
  "pastUser.unchecked": "The check did not finish. Try again.",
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
  "paylink.termsMismatch": "This paylink's details don't match, so it can't be used.",
  "paylink.belowWithdrawalFee": "This link holds too little to cover the withdrawal fee.",
  "withdraw.swapFeeUnavailable": "Swap fee unavailable. Withdraw DAI instead.",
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
  "unknown": "Something went wrong. Try again.",
} as const satisfies Partial<Record<ErrorCode, string>>
