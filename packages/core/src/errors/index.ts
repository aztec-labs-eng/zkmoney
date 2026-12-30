/** Why something failed, as data. The words for each code live in wallet-features. */
export type ErrorCode =
  | "tx.interrupted"
  | "tx.failed"
  | "tx.overGasLimit"
  /** An L1 transaction would name the user's own account, which owns their tag; it was not sent. */
  | "tx.publishesAccount"
  /** The node did not answer a transaction's receipt read. */
  | "tx.receiptUnread"
  | "balance.unread"
  | "scan.incomplete"
  /** A scanned code's lookup or save failed, so the scanner shows it as unreadable. */
  | "scan.unresolved"
  | "refund.unchecked"
  | "withdrawal.interrupted"
  | "withdrawal.reorged"
  | "withdrawal.dropped"
  /** The node refused a send because this tab is not the active zk.money tab; `data.state` is its state. */
  | "withdrawal.inactiveTab"
  | "withdrawal.failed"
  /** One withdrawal's tracking step failed this pass; `detail` is its L2 hash. */
  | "withdrawal.stepUnfinished"
  | "operation.running"
  | "operation.sent"
  | "sponsorship.paused"
  | "sponsorship.feesTooHigh"
  | "sponsorship.allowanceExhausted"
  | "sponsorship.unconfirmed"
  /** A sponsored burn mined, but noting its subscription or its FPC's refuel failed. */
  | "sponsorship.unnoted"
  | "account.unlockFailed"
  | "account.creationCancelled"
  | "account.replaceUnconfirmed"
  | "account.locked"
  /** The account changed while a job ran, so the job stopped before it wrote. */
  | "account.changed"
  /** A security-key recovery returned no key to open the wallet with. */
  | "account.noRecoveryCandidate"
  /** A recovery has no stored address to verify its key against: its record has not synced. */
  | "account.recoveryUnsynced"
  /** The page runs an account the tag's record has moved past; a reload opens the current one. */
  | "account.outdated"
  | "account.noPasskeyCredential"
  /** The account has no passkey installed yet, so nothing signs with one. */
  | "account.passkeyUnset"
  /** The account's installed passkey is not unlocked in this session. */
  | "account.passkeyLocked"
  /** The passkey's signature over a user operation does not verify against its installed key. */
  | "account.assertionUnverified"
  /** Only the account's first passkey signs this change, and the session's is another. */
  | "account.firstPasskeyRequired"
  /** This device has no passkey session to unlock or sign with; the screen re-enters through `/enter`. */
  | "account.noPasskeySession"
  /**
   * The session changed while a passkey prompt was open or a flow ran on it (a commit or sign-out
   * here, a logout or account switch in another tab): the result is dropped, and whoever changed
   * it owns the tab.
   */
  | "account.sessionChanged"
  /** account-service refused a request: `data` has `status`, `error`, `reason`, `retryAfterSec`. */
  | "accountService.refused"
  /** account-service answered with a body the wallet cannot read; `detail` names the route. */
  | "accountService.malformed"
  /** The key owns more than one registered account; `detail` names them. */
  | "identity.ambiguous"
  /** This device cannot tell which account the key owns; `detail` says why. */
  | "identity.unavailable"
  /** The key holds a registered account this device cannot confirm; `detail` names it. */
  | "identity.unverified"
  /** A sign-out failed before the page left. */
  | "identity.logoutFailed"
  | "wallet.notReady"
  | "wallet.missing"
  /** The connected L1 wallet still holds an earlier request, so a new one is refused. */
  | "wallet.promptOpen"
  | "onboarding.signupUnsaved"
  | "onboarding.linkMissing"
  /** A payment link's saved signup does not parse, so its account cannot be read. */
  | "onboarding.signupUnreadable"
  /** A payment link's passkey creation began and never saved its account. */
  | "onboarding.passkeyUnfinished"
  /** A payment link already has a signup, so a second one cannot begin. */
  | "onboarding.signupExists"
  /** A signup attempt finished after it was restarted or replaced. */
  | "onboarding.attemptInactive"
  /** A signup restart found the attempt already bound to an account. */
  | "onboarding.signupHasAccount"
  /** A signup restart found another attempt, begun in another tab. */
  | "onboarding.attemptRestarted"
  /** The invite link's code was not credited to its inviter, and it stays for the next claim. */
  | "invite.unattributed"
  | "registration.ticketRefused"
  /** The connected wallet disconnected while it paid a registration. */
  | "registration.walletDisconnected"
  | "registration.replaceWaiting"
  /**
   * No rail can bill the account yet: `data.pending` is `message`, `import` or `read-error`,
   * and an `import` carries the hex `data.messageHash` to wait on.
   */
  | "registration.pending"
  | "contact.unavailable"
  | "contact.unregistered"
  /** The tag's account is still on a retired rollup, so a payment would not reach it. */
  | "contact.notUpgraded"
  | "contact.requestMismatch"
  | "contact.cannotReceive"
  /** The contact's tag is still on a retired rollup, so nothing reaches them yet; `data.tag` names it. */
  | "contact.notUpgraded"
  /** Another contact holds the address, tag, email or wallet. */
  | "contact.duplicate"
  | "contact.nameTaken"
  /** The contact book refused to save a contact, so nothing was added. */
  | "contact.unsaved"
  /** The Registry moved on since the search showed the tag, so its save added nothing. */
  | "contact.changed"
  /** The save's fresh Registry read failed, so nothing was added. */
  | "contact.unverified"
  /** A connect link or code that is malformed, tampered, or of an unknown version or kind. */
  | "connect.invalid"
  /**
   * The connect's tag is registered, but the registry doesn't back its claimed addresses: they don't
   * match, or the record is on another rollup, where nothing on this one confirms them. A tag the
   * registry doesn't know is not a mismatch.
   */
  | "connect.tagMismatch"
  /** A connect landing's preview failed to read its code. */
  | "connect.unreadable"
  /** The registry read of a connect's tag failed, so nothing was added and nothing was sent. */
  | "connect.unchecked"
  | "request.undelivered"
  /** A decline failed to read or write the request, so it is still open. */
  | "request.undeclined"
  /** A received request could not be read, so it did not open and nothing was sent. */
  | "request.unread"
  /** A request's amount does not parse to a positive amount. */
  | "request.invalidAmount"
  /** A request link declares other decimals than its token has; `detail` says both. */
  | "request.decimalsMismatch"
  /** A request link or code that is malformed, tampered, or of an unknown format. */
  | "request.linkInvalid"
  /** A request link's address could not be checked against the active deployment. */
  | "request.deploymentUnread"
  /** A pay-details record that is malformed, oversized, or of an unknown format. */
  | "payDetails.invalid"
  /** A split's record that is malformed, oversized, or of an unknown format. */
  | "split.invalid"
  /** No ready deposit address could be read for a receive code, so the code has none yet. */
  | "receive.addressUnread"
  /** The printable code's image couldn't be drawn or downloaded, so no file was saved. */
  | "receive.cardUnsaved"
  /** Neither the share sheet nor a copy took a link, so nothing was shared. */
  | "share.linkUncopied"
  /** A positive amount that rounds to zero at its token's decimals. */
  | "amount.belowUnit"
  /** The printed card did not draw to an image; `detail` says which step. */
  | "receive.cardUnrendered"
  | "messaging.unsupported"
  | "messaging.failed"
  | "passkey.unasked"
  /**
   * A passkey's answer does not parse, lacks a field the account's verifier needs, or has the wrong
   * size.
   */
  | "passkey.responseMalformed"
  /**
   * The browser has no `crypto.subtle`, which the PRF salt and a backup passkey's envelope need.
   */
  | "passkey.cryptoUnavailable"
  /** A recovery's hinted key is not one its signature recovers to, or not this browser's record's. */
  | "passkey.hintedKeyMismatch"
  /** The passkey signed, but not with the key this browser recorded for it. */
  | "passkey.signerKeyMismatch"
  /** The in-app gate before a passkey prompt was cancelled, so no prompt opened. */
  | "passkey.gateCancelled"
  /** The passkey's account holds more keys than the sign-in could read; the tag-first sign-in reads them all. */
  | "passkey.setUnread"
  /** The browser holds an earlier passkey request through every retry; a reload clears it. */
  | "passkey.tabWedged"
  /** The browser resolved a passkey request with no credential; `detail` names the request. */
  | "passkey.noCredential"
  /** A new passkey's key is not P-256; `detail` names the algorithm reported and the provider. */
  | "passkey.unsupportedAlgorithm"
  /** Two assertions do not recover one shared public key; `detail` counts the shared candidates. */
  | "passkey.keyUnrecovered"
  /** The browser's `getClientCapabilities` probe failed, so the phone-reach check reads none. */
  | "passkey.capabilitiesUnread"
  /** Client Hints refused the platform version and architecture, so the UA string answers alone. */
  | "passkey.clientHintsUnread"
  /** The passkey provider refused the signal that renames a passkey. */
  | "passkey.renameRefused"
  /**
   * The phone has no screen lock, which iOS and Android need before they create or use a passkey,
   * so no passkey sheet opened. The person sets one in Settings; it is no fault to report.
   */
  | "passkey.noScreenLock"
  /** A creation begun on a security key was answered by something else. */
  | "passkey.securityKeyRequired"
  /**
   * A laptop ceremony was answered by the laptop's own passkey. `data.variant` picks the words:
   * `local`, `windowsHello`, `named` (`data.provider`) or `create`; none is the sign-in's.
   */
  | "passkey.phoneRequired"
  /** A phone creation was handed to another phone over QR. */
  | "passkey.localPasskeyRequired"
  /** The passkey is device-bound, or its backup flag could not be read. */
  | "passkey.deviceBound"
  /**
   * The laptop's own route cannot keep this passkey; `data.kind` says why: `apple` (refused on this
   * computer), `apple-withdrawn`, `unnamed`, `windows-hello` or `not-local`.
   */
  | "passkey.laptopRefused"
  /** A security key answered but returned no key material. */
  | "passkey.securityKeyNoPrf"
  /** A creation could not be finished from what came back; `data.kind` says how. */
  | "passkey.creationIncomplete"
  /** The provider returned no key material; `data.manager` names the laptop manager that answered. */
  | "passkey.noPrf"
  /** The provider is outside the measured set; `data.kind` is `manager` or `security-key`. */
  | "passkey.providerUnsupported"
  /** The provider evaluated one salt only, and not the one this route binds to. */
  | "passkey.singleSalt"
  /** A passkey cannot be a backup passkey; `data.kind` is one of the backup refusal kinds. */
  | "passkey.backupRefused"
  /**
   * A backup passkey the account already has, picked to bring back, cannot be its backup;
   * `data.kind` is one of the existing-backup refusal kinds.
   */
  | "passkey.existingBackupRefused"
  /** No anchor named either candidate key: nothing was written. */
  | "passkey.noWallet"
  /** This browser is below the floor for creating a wallet passkey on a phone. */
  | "passkey.phoneUnreachable"
  /** This browser's record says the credential's key was rotated. */
  | "passkey.credentialRotated"
  /** More than one candidate key was anchored: nothing was written. */
  | "passkey.ambiguous"
  /**
   * The browser refused a request for a passkey that belongs to another zk.money site;
   * `data.bitwarden` is `"true"` where Bitwarden's extension sent it.
   */
  | "passkey.relatedOrigin"
  /** The passkey derives a different account than the one the claim was started with. */
  | "passkey.claimMismatch"
  /** A backup passkey answered, but its envelope did not open; `data.reason` says why. */
  | "passkey.envelopeUnopened"
  /**
   * The recovered key does not reproduce the account address this browser stored. `data.verdict`
   * is the auth service's reading, and `data.attachment` and `data.recordAaguid` what answered.
   */
  | "passkey.storedAddressMismatch"
  | "deposit.registrationMoved"
  /** A migration found no name claim of the account's to carry over. */
  | "migration.nameClaimMissing"
  /** The identity spent its first sponsored transaction, and a metadata change does not renew it. */
  | "migration.allowanceSpent"
  | "migration.noResolverRegistry"
  /** A direct migration batch's commitment does not derive from its coordinates. */
  | "migration.batchMismatch"
  /** The account's L1 metadata record could not be read. */
  | "migration.recordUnread"
  /** A retired version read as empty was not recorded as settled; `detail` is its portal. */
  | "migration.settledUnsaved"
  /** A historic source's migration feature is unusable, so the source has no route; `detail` is its portal. */
  | "migration.routeUnusable"
  /** An upgrade step failed; the run's record keeps this code, and the cause as `detail`. */
  | "migration.stepUnfinished"
  /** The migration subsidy pays no move yet: the old version is not closed. */
  | "migration.sourceOpen"
  /** The migration subsidy pays no move this small. */
  | "migration.amountBelowMinimum"
  /** The migration subsidy's price feed is out of date. */
  | "migration.priceStale"
  /** The migration subsidy's balance is too low to pay a move. */
  | "migration.subsidyLow"
  /** The migration subsidy pays nothing now. */
  | "migration.subsidyPaused"
  /** The migration subsidy refused a move for another reason. */
  | "migration.subsidyUnavailable"
  /** An upgrade run stopped for the user; its dialog and the bell say why. `detail` is the run's error. */
  | "migration.stopped"
  /** This build has no source generation bundle that reads the node's Aztec version; `detail` says why. */
  | "migration.generationUnsupported"
  /** The destination lists no migration route for the source's portal yet; `detail` names it. */
  | "migration.noRoute"
  /** A run this account saved on this deployment is unfinished, so the upgrade lock stays. */
  | "migration.runUnfinished"
  /** An upgrade pass holds the source's lock, so a flow that must not wait stops. */
  | "migration.sourceBusy"
  | "deposit.broadcastDropped"
  | "deposit.sendHeld"
  | "deposit.holdUnsaved"
  /** The wallet database does not outlive the page, so a hold saved before an approval would not. */
  | "deposit.holdNotDurable"
  | "deposit.broadcastFailed"
  /** One swept deposit's claim failed this run, and the next run claims it again; `detail` is its index. */
  | "deposit.claimUnfinished"
  | "deposit.addressRetired"
  | "deposit.addressUnpublished"
  /** Too many shown, unfunded addresses still wait on their broadcast for a fresh one to derive. */
  | "deposit.addressesPublishing"
  | "deposit.belowFee"
  /** The bridge refused an amount under its fees. */
  | "bridge.belowFee"
  | "bridge.quoteFailed"
  /** Across answered a deposit status without the transaction it reports; `detail` names which. */
  | "bridge.statusMalformed"
  /** A token's USD price could not be read, or its feed is stale. */
  | "price.unavailable"
  /** The screening service gave no attestation; `detail` holds its HTTP status. */
  | "screening.unavailable"
  /** A bridge-out under the least burn that pays its escrow; `data.floor` is that burn, atomic. */
  | "withdraw.bridgeBelowFloor"
  /** A bridge-out's fresh quote lands less than the one the person reviewed. */
  | "withdraw.bridgeRepriced"
  | "withdraw.escrowRan"
  /** This wallet's account does not open a payout's recovery commitment, so its `recover` would revert. */
  | "withdraw.recoveryAccountMismatch"
  /** A gas share would go to an address with code, which can refuse the ETH. */
  | "withdraw.gasShareToContract"
  /** A swapped payout has no fee quote, so nothing prices its swap. */
  | "withdraw.swapFeeUnavailable"
  /** An earlier withdrawal spends the same notes and is pending again; `data.txHash` names it. */
  | "withdraw.earlierPending"
  /** A pending transaction spends the same notes; `data.txHash` names it. */
  | "withdraw.notesHeld"
  /** A withdrawal record lacks the fields its exit needs; `detail` names the record. */
  | "withdraw.detailsUnstored"
  /** A withdrawal record lacks the escrow its exit runs or recovers; `detail` names the record. */
  | "withdraw.escrowUnstored"
  /** A withdrawal's update found no stored record; `detail` names the record. */
  | "withdraw.recordMissing"
  /** A frozen exit is refused while another runs: a second one would resend its unconfirmed batch. */
  | "withdraw.frozenExitRunning"
  /** A frozen exit reached a batch whose refund it sent, while the portal still lists it. */
  | "withdraw.frozenRefundUnconfirmed"
  /** A frozen exit's refund reverted; `data.hash` names it. */
  | "withdraw.frozenRefundReverted"
  /** A relayer ran an old-version refund before this wallet's own send; `detail` is its L2 hash. */
  | "withdraw.refundRan"
  /** The portal no longer lists an old-version refund's funds. */
  | "withdraw.refundUnavailable"
  /** An old-version refund this wallet sent reverted, and no relayer ran it; `data.hash` names it. */
  | "withdraw.refundReverted"
  /** An old-version refund's version is not published yet; `detail` names its portal. */
  | "withdraw.oldVersionUnloaded"
  /** A withdrawal has no burn hash, so nothing finalizes it; `detail` names the record. */
  | "withdraw.notSubmitted"
  /** The portal already released a withdrawal this wallet would finalize. */
  | "withdraw.alreadyReleased"
  /** A withdrawal's burn has no proven epoch yet, so it can't be finalized. */
  | "withdraw.notFinalizable"
  /** The enclave that signs a finalization could not be reached. */
  | "withdraw.enclaveUnreachable"
  /** L1 did not answer whether a withdrawal was released. */
  | "withdraw.releaseUnread"
  /**
   * A finalization this wallet sent reverted, or its gas estimate did, and no release shows;
   * `detail` names the sent one's hash or the estimate's revert reason.
   */
  | "withdraw.finalizeReverted"
  /** No portal on this network releases the withdrawal; `detail` names the record. */
  | "withdraw.finalizeUnavailable"
  /** A link's burn kept no finalization request, so only a relayer releases it. */
  | "withdraw.linkRelayerOnly"
  /** A withdrawal from before executor stamps was burned on another portal; `detail` names it. */
  | "withdraw.earlierDeployment"
  /** A link cash-out that committed its recovery to the recipient needs that wallet in a browser, not the helper page. */
  | "withdraw.linkRecoveryUnavailable"
  /** The connected wallet is not the address a link was claimed to; `data.signer` names that address. */
  | "withdraw.recoverySignerMismatch"
  /** The screener refused a withdrawal's recipient; `data.reason` is its words. */
  | "withdraw.addressRefused"
  /** The screener refused a withdrawal's recipient without a reason. */
  | "withdraw.addressBlocked"
  /** An old version's source is not frozen, so its funds don't refund yet. */
  | "withdraw.sourceNotFrozen"
  /** A withdrawal's token can't be valued against the public limit; `data.limit` is the limit. */
  | "withdraw.limitUnvalued"
  /** A withdrawal over the public limit, fees included; `data.limit` is the limit. */
  | "withdraw.overPublicLimit"
  /** A withdrawal over the network's maximum per withdrawal. */
  | "withdraw.overNetworkMax"
  /** The name claim's run on an old version stopped; `detail` is the run's stored error. */
  | "withdraw.oldVersionSetupFailed"
  /** An old-version withdrawal failed, and nothing moved; `detail` names the record. */
  | "withdraw.oldVersionFailed"
  /** An old-version withdrawal's refunds are sent, but Ethereum has not run them yet. */
  | "withdraw.oldVersionPending"
  /** Every refund of an old-version withdrawal is on its way or below its tip. */
  | "withdraw.nothingToSend"
  /** This browser's old-version withdrawals didn't read, so a run can't tell which refunds are on their way. */
  | "withdraw.recordsUnread"
  /** The chain reads that time proofs failed, so speed estimates use the fallback latencies. */
  | "withdraw.calibrationUnread"
  /** An old version's refund gas could not be estimated, so the screens show no figure. */
  | "withdraw.gasUnestimated"
  /** This wallet's account does not open an escrow's recovery commitment; `data.owner` names it. */
  | "escrow.recoveryAccountMismatch"
  | "deposit.overCap"
  | "deposit.fundingReverted"
  | "deposit.fundingFailed"
  | "deposit.switchNetwork"
  | "deposit.mintUnavailable"
  | "savings.feeUnsettled"
  | "deposit.alreadySwept"
  | "deposit.untrackedEmpty"
  /** The fee read for a send differs from the one the form showed; nothing was sent. */
  | "deposit.feeChanged"
  /** A new capacity read cannot take the deposit; nothing was sent. `detail` is the eligibility's kind. */
  | "deposit.capacityChanged"
  /** No reference L1 time bounds a capacity read; `data.reason` says why. */
  | "deposit.capacityUnbounded"
  /** zk.money Desktop's launcher predates the send check this transfer needs. */
  | "desktop.updateRequired"
  /** zk.money Desktop holds an earlier send whose wallet prompt may still send. */
  | "desktop.sendOpen"
  /** The launcher refused the transaction; `detail` holds its answer. */
  | "desktop.bridgeRefused"
  /** The launcher no longer knows the transaction request. */
  | "desktop.requestExpired"
  /** The helper page stopped the request without saying why. */
  | "desktop.requestStopped"
  /** The helper page ended the request and said why; `data.reason` is its own text. */
  | "desktop.helperStopped"
  /** A newer transaction request replaced this one. */
  | "desktop.requestReplaced"
  /** The helper page failed without saying why. */
  | "desktop.helperFailed"
  /** No transaction hash came from the helper page before the deadline. */
  | "desktop.requestTimedOut"
  /** The send check did not settle within its budget, so the send was refused. */
  | "desktop.recheckTimeout"
  /** An approved send reported no hash: its wallet prompt may still send. `cause` ended the wait. */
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
  /** A deposit address's token balance got no answer from the node, as opposed to `recovery.notErc20`. */
  | "recovery.tokenUnread"
  | "recovery.noDepositAnyVersion"
  /**
   * The previous version's resolver search stopped short of every nonce. `data.searched` is how
   * many nonces of each day it checked, and where it resumes.
   */
  | "recovery.searchIncomplete"
  /** The current version's resolver search stopped short of every nonce, as `recovery.searchIncomplete`. */
  | "recovery.currentSearchIncomplete"
  | "recovery.previousVersionUnreadable"
  /** The recovery signs with a passkey the recovery account has not installed. */
  | "recovery.passkeyNotInstalled"
  /** A deposit address with no code whose deployment cannot be rebuilt, so nothing recovers it. */
  | "recovery.deployUnknown"
  /** The deposit address holds none of the token a recovery would move. */
  | "recovery.depositEmpty"
  /** The node refused the recovery as it would revert, so nothing was sent; `cause` says why. */
  | "recovery.rejected"
  /** A recovery's read of a deposit address failed; its cause says why. */
  | "recovery.depositUnread"
  /** A previous version's deposit is looked up only while signed in. */
  | "recovery.signedOut"
  /** A sign-in's read of the account record under its master key got no answer from the node. */
  | "recovery.recordUnread"
  /** A sign-in could not rebuild the registration its account record names, so it restores none. */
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
  /** The registration fee schedule or sweep fee could not be read, so it stays unknown. */
  | "registration.feeUnread"
  /** A registration's deposit record could not be rebuilt, and the next heal tries again. */
  | "registration.depositUnseeded"
  /** A confirmed NameClaim was not cached, so a later subscribe scans the logs for it. */
  | "registration.nameClaimUncached"
  | "registration.depositShort"
  | "registration.sweepReverted"
  | "registration.sweepRevertedCapacity"
  | "registration.claimConflict"
  | "registration.claimInflight"
  | "registration.claimUnrefreshed"
  /** A lapsed quote's renewal left no unexpired terms on the record. */
  | "registration.quoteUnrenewed"
  | "registration.earnedUnconfirmed"
  | "registration.nameLocked"
  | "registration.nameConfirmed"
  | "registration.ticketBelowThreshold"
  | "registration.ticketCannotCover"
  /** The golden ticket circuit refused the proof; `data.assert` names the assert, or `unnamed`. */
  | "registration.ticketUnproven"
  /** The link was claimed or refunded, so its ticket can't waive the tag price. */
  | "registration.ticketLinkSpent"
  | "registration.restartWrongWallet"
  | "registration.earnedSameAddress"
  /** A link's claim can't fund the registration: the link holds less than it burns. */
  | "registration.fundingUncovered"
  /** A link's claim can't fund the registration: its reservation lapsed. */
  | "registration.fundingExpired"
  /** A link's claim can't fund the registration at its price. */
  | "registration.fundingBlocked"
  /** A link's claim can't fund the registration while its address is being published. */
  | "registration.fundingUnpublished"
  /**
   * A link's claim waited for the registration's address to be published, and the wait timed out; a
   * later try may find it landed.
   */
  | "registration.publishUnsettled"
  /** A link's claim can't fund the registration for another reason; `detail` names it. */
  | "registration.fundingRefused"
  | "onboarding.alreadyClaimed"
  | "onboarding.alreadyClaimedOther"
  | "onboarding.tagMismatch"
  | "name.invalid"
  | "name.statusUnread"
  /** The tag belongs to an account; `data.handle` names it. */
  | "name.registered"
  /** Another account's signup holds the tag; `data.handle` names it. */
  | "name.reserved"
  /** The tag can't be used; `data.handle` names it. */
  | "name.blocked"
  | "pastUser.unsigned"
  | "pastUser.unchecked"
  /** The wallet that signed is not on the past-user list. */
  | "pastUser.notListed"
  /** The past user's address already spent its proof. */
  | "pastUser.alreadyUsed"
  /** Another account took the tag a past user's grant asked for. */
  | "pastUser.nameTaken"
  /** The clipboard refused a pasted past-user address, so the field takes it typed. */
  | "pastUser.pasteUnread"
  /** The account service did not answer which paylink a past user's address holds. */
  | "pastUser.linkUnread"
  /** The screener did not answer for a past user's address, so the check stops before signing. */
  | "pastUser.unscreened"
  | "refund.registrationChanged"
  | "refund.depositUnavailable"
  | "refund.depositReached"
  | "refund.nothingHeld"
  | "refund.notRecovered"
  | "refund.incomplete"
  | "refund.receiptUnread"
  /** A Savings deposit's event lacks a field its refund needs. */
  | "refund.inputsIncomplete"
  /** A frozen deposit is refunded only while signed in. */
  | "refund.signedOut"
  /** A frozen deposit's refund found nothing left to send. */
  | "refund.nothingLeft"
  | "paylink.voucherUnread"
  | "paylink.termsMismatch"
  | "paylink.belowWithdrawalFee"
  /** The link's escrow class is none this wallet's contracts list: another app version made it. */
  | "paylink.otherVersion"
  /** Chain time has left the window a link's action needs, such as a cancel past its grace. */
  | "paylink.windowClosed"
  /** The escrow's time gate refused a claim whose window has yet to open. */
  | "paylink.windowNotOpen"
  /** A link's cancel or reclaim found its escrow already claimed or refunded. */
  | "paylink.alreadySpent"
  /** The link's note holds another amount than its withdrawal was planned for. */
  | "paylink.balanceChanged"
  /** No deployment this wallet knows holds the link's token. */
  | "paylink.deploymentUnavailable"
  /** Whether a deployment this wallet knows holds the link's token could not be read. */
  | "paylink.tokenUnread"
  /** No deployment this wallet knows holds the token a link's take-back refunds in. */
  | "paylink.refundTokenUnavailable"
  /** The link's voucher is spent, so it can't pay for the claimer's account. */
  | "paylink.voucherSpent"
  /** Only the account that made a link takes it back. */
  | "paylink.notCreator"
  /** An email-locked link, which this wallet no longer opens or claims. */
  | "paylink.emailUnsupported"
  /** A link's token can't be valued against the public withdrawal limit; `data.limit` is the limit. */
  | "paylink.limitUnvalued"
  /** A link holds more than the public withdrawal limit; `data.limit` is the limit. */
  | "paylink.overPublicLimit"
  /** A link holds more than the network takes in one withdrawal. */
  | "paylink.overNetworkMax"
  /** A link's status could not be read from the chain. */
  | "paylink.statusUnread"
  /** A link's escrow note could not be read, so its amount stays unknown; `detail` names the link. */
  | "paylink.noteUnread"
  /** A funding deposit parked for a link did not redeem, so it stays parked for the next create. */
  | "paylink.depositUnredeemed"
  /** A sponsored claim's preparation ran past its budget, so nothing was sent. */
  | "paylink.claimTimedOut"
  | "backupPasskey.changeMismatch"
  /** A backup passkey's rotation is moving the balance, so a sponsored spend waits. */
  | "backupPasskey.balanceMoving"
  /** A Savings move waits for the backup passkey being added. */
  | "backupPasskey.savingsWaits"
  /** A new paylink waits for the backup passkey being added. */
  | "backupPasskey.linkWaits"
  /** An upgrade run has yet to finish: a backup add would move the account out from under it. */
  | "backupPasskey.upgradeUnfinished"
  /** A Savings move has yet to land: the switch to the two-key account waits for it. */
  | "backupPasskey.savingsMoving"
  /** The device has yet to read the account's Savings moves: the switch waits for the read. */
  | "backupPasskey.savingsUnread"
  /** Only the account's first passkey signs on an older network, and the session's is a backup. */
  | "backupPasskey.firstPasskeyRequired"
  /** The approval given ahead no longer covers a move's send: its intent is used, or not one it signed. */
  | "backupPasskey.coverSpent"
  /**
   * A simulation refused a move send's envelope: a balance spent elsewhere since the run was
   * planned, or gas the envelope does not fit.
   */
  | "backupPasskey.envelopeRefused"
  /** The node refused a move's send for a reason no new proof clears; `detail` holds its reasons. */
  | "backupPasskey.sendRefused"
  /**
   * A move the backup add's pay would authorize could not be built: a paylink's escrow refund or a
   * transfer's intent. The move asks for its own approval later.
   */
  | "backupPasskey.moveIntentUnbuilt"
  /** The backup attempt a step ran on was replaced or removed. */
  | "backupPasskey.attemptGone"
  /** The backup attempt's record moved on under a step, which the store already shows. */
  | "backupPasskey.recordMoved"
  /** A funding of the backup attempt may still land, so the step waits for it. */
  | "backupPasskey.fundingOpen"
  /** The backup attempt can't be dropped: its phase, or money that may have reached its address. */
  | "backupPasskey.notCancellable"
  /** A backup funding's hash could not be saved, so its send stopped before the node took it. */
  | "backupPasskey.fundingUnsaved"
  /** The backup attempt's record no longer holds what its change needs; `detail` says what left. */
  | "backupPasskey.recordStripped"
  /** The account already holds a backup attempt, so a new one is refused. */
  | "backupPasskey.attemptPending"
  /** A backup add failed after its passkey was made: the passkey stays; `cause` is what failed. */
  | "backupPasskey.passkeyLeftover"
  /** The backup attempt's record holds no signed change for the step. */
  | "backupPasskey.changeUnsigned"
  /** The backup deposit address's sweeps and recoveries could not be read. */
  | "backupPasskey.depositUnread"
  /** No account factory predicts the account from this wallet's keys. */
  | "backupPasskey.noFactory"
  /** A write to the backup attempt's record failed, and the step went on without it. */
  | "backupPasskey.recordUnsaved"
  /** The backup attempts' records did not read, so they count as moving the balance. */
  | "backupPasskey.recordsUnread"
  /** A saved backup attempt fails its check; `detail` names its key. */
  | "backupPasskey.recordDamaged"
  | "config.invalid"
  /** The deployment manifest could not be fetched; `detail` holds the HTTP status. */
  | "config.unread"
  /**
   * The config profile's rollup version is not the one the wallet is pinned to; `data.profile` and
   * `data.pinned` name them.
   */
  | "config.rollupSkew"
  /** The node returned no L2 block, so chain time cannot be read. */
  | "node.blockUnread"
  /** The browser's lock query failed, so the boot takes it that no other tab runs the wallet. */
  | "boot.locksUnread"
  /** A holding feature binds no bridge in a role it needs; `detail` names the role. */
  | "holding.missingRole"
  /** A holding feature binds a bridge its deployment does not list. */
  | "holding.unknownBridge"
  /** A contract a holding feature needs is missing, malformed or zero; `detail` names it. */
  | "holding.unusableAddress"
  /**
   * The wallet reads no holding of the feature's kind or conversion, or no spot holding of the
   * entry's id, token or price; `detail` names it.
   */
  | "holding.unsupported"
  /** A vault feature's deployment has no one usable executor feature; `detail` names why. */
  | "holding.noExecutor"
  /** The deployment lists more than one executor feature, so a move cannot pick one. */
  | "holding.duplicateExecutor"
  /** A holding's yearly rate could not be read; its figures show without one. */
  | "holding.rateUnread"
  /** No port serves the holding's rail, or no holding has the id; `detail` names which. */
  | "holding.noRoute"
  /** The move cannot be recovered: its rail or front cannot, or its route already ran. */
  | "move.noRecovery"
  /** A move's burn is not proven on L1 yet, so neither its release nor its recovery can be built. */
  | "move.notProven"
  /** The wallet does not list the holding, so it takes no move in; its funds can still leave. */
  | "move.exitOnly"
  /** The two holdings are not on one rail that swaps between its holdings; Sky's does not. */
  | "move.noVaultSwap"
  /** A move route's escrow factory or executor serves other portals than its holding's bridges. */
  | "move.routeMismatch"
  /** A move's route makes its burn's recovery data longer than a withdrawal is budgeted for. */
  | "move.routeTooLong"
  /** L1 failed while a move's route was read or quoted, its simulated run included. */
  | "move.routeUnread"
  /**
   * A move's costs leave nothing of its amount. `data.tips` is the bridge fee plus both tips,
   * in the burned token.
   */
  | "move.tipsExceedAmount"
  /** The recovery keys do not open the move's escrow. */
  | "move.recoveryKeysMismatch"
  /** The move's escrow holds none of the token a recovery returns: unpaid yet, or emptied. */
  | "move.escrowEmpty"
  /** The move's escrow holds nothing to run: it has run. */
  | "move.escrowRan"
  /** Less would land than the move's review showed; nothing was sent. */
  | "move.quoteChanged"
  /** A move out burns more shares than the network takes in one withdrawal. */
  | "move.overNetworkLimit"
  /** The source holds less than the move burns. */
  | "move.overspent"
  /** The co-signer a burn out of Savings needs could not be reached. */
  | "move.signerUnreachable"
  /** The node disagrees with L1 on `data.field`; `data.expected` is L1's, `data.got` the node's. */
  | "node.identityMismatch"
  /** The prover's warm-up failed; the work that needs it starts it again. */
  | "prover.unwarmed"
  /** A circuit's assertion failed; `detail` holds the assertion it decoded. */
  | "prover.assertionFailed"
  /** The node did not answer a request; the transport error rides as `cause`. */
  | "node.unreachable"
  /** The published list of fixed bug reports could not be read, or did not parse. */
  | "bugReport.fixesUnread"
  /** Device storage (tab stash, `localStorage`, the wallet's key-value store) refused a read, write or close. */
  | "storage.unavailable"
  /** The browser refused the memory the page asked for. */
  | "browser.outOfMemory"
  /** The browser has no Web Locks, which the active-tab lock needs. */
  | "tab.locksUnavailable"
  | "timeout"
  | "aborted"
  /** A contract a call needs is not on-chain, or not in the PXE; `detail` names it. */
  | "contract.missing"
  /** A broken programmer assumption; `detail` names it. */
  | "invariant"
  | "unknown"

/** Why the ClaimFPC refused to sponsor a batch: the codes the sdk's wallet throws for one. */
export type SponsorshipRefusalCode = Extract<
  ErrorCode,
  "sponsorship.paused" | "sponsorship.feesTooHigh" | "sponsorship.allowanceExhausted"
>

const SPONSORSHIP_REFUSALS: ReadonlySet<ErrorCode> = new Set<SponsorshipRefusalCode>([
  "sponsorship.paused",
  "sponsorship.feesTooHigh",
  "sponsorship.allowanceExhausted",
])

/** Whether `code` is the ClaimFPC refusing to sponsor a batch. */
export function isSponsorshipRefusal(code: ErrorCode | undefined): code is SponsorshipRefusalCode {
  return code !== undefined && SPONSORSHIP_REFUSALS.has(code)
}

/** The passkey policy refusing a ceremony: the codes passkey-web throws, and the claim's mismatch. */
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

/** Whether `code` is the passkey policy refusing: nothing was signed, and the screen shows its card. */
export function isPasskeyRefusal(code: ErrorCode | undefined): code is PasskeyRefusalCode {
  return code !== undefined && PASSKEY_REFUSALS.has(code)
}

/** What a record keeps of a failure. `detail` is debug text and is never rendered. */
export interface Failure {
  code: ErrorCode
  detail?: string
}

export class WalletError extends Error {
  /** Values for the `{name}` placeholders in the code's copy. */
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

/**
 * The transaction reached the node but its outcome is unknown. Flows throw this in place of the
 * transport error so callers report the row as pending and let the chain settle it; reporting a
 * failure here is what invites a second payment.
 */
export class TxInFlightError extends Error {
  constructor(readonly txHash: string, cause: unknown) {
    super(diagnosticText(cause), { cause })
    this.name = "TxInFlightError"
  }
}

/**
 * `e` as a failure: a `WalletError` keeps its code, anything else takes `fallback`. With no
 * fallback, the browser's out-of-memory failure, which it gives no type, is `browser.outOfMemory`.
 */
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

/**
 * An error's own text, for a report, a log, or classifying a library's error at the call that threw
 * it. Never for a screen: a screen shows its code's words. It reads `field` when that holds text
 * (viem keeps the wrapped error's text in `details`), else `fallback`, else the value as a string.
 * A thrown object whose `field` getter throws has no text either.
 */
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

/** Work whose failure must not fail the caller: it is logged under `code`, never dropped silently. */
export async function bestEffort<T>(code: ErrorCode, work: Promise<T>): Promise<T | undefined> {
  try {
    return await work
  } catch (e) {
    console.warn(`[${code}]`, e)
    return undefined
  }
}

/** No rule's work grows past this much text, and nothing beyond it helps triage. */
const SCRUB_LIMIT = 4_096

const SCRUBS: readonly (readonly [RegExp, string])[] = [
  [/\bMozilla\/\d[^\n]*/g, "[user-agent]"],
  [/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]"],
  // No part crosses an `@`, so a run of them cannot make the match backtrack for seconds.
  [/[^\s@]+@[^\s@]+/g, "[email]"],
  [/@[\w.-]+/g, "[tag]"],
  // Shortened around an ellipsis, as the wallet shows an address, or longer than a selector. It
  // needs no word boundary: an id can hold an address.
  [/0x(?:[0-9a-f]+(?:…|\.{2,})[0-9a-f]+|[0-9a-f]{9,})/gi, "[hex]"],
]

/**
 * An amount: grouped or decimal digits, or six and more. Never the digits inside a word. The first
 * group is a long key, id or encoded token: it holds a letter, and it stays whole so that a report
 * can be traced by it.
 */
const AMOUNT = /((?=[\d_-]*[A-Za-z])[\w-]{32,})|\b(?:\d+(?:[.,]\d+)+|\d{6,})/g

/**
 * Error text fit to leave for a third party: user agents, URLs, emails, tags, `0x` addresses and
 * hashes, and amounts become labels. A 4-byte selector, a short code and a long key or id stay, and
 * a label survives a second scrub. Text past `SCRUB_LIMIT` characters is dropped.
 */
export function scrubErrorText(text: string): string {
  let kept = text
  if (text.length > SCRUB_LIMIT) {
    // A cut can split a secret into a shape no rule knows, so the cut-off word goes with it.
    kept = text.slice(0, Math.max(0, text.slice(0, SCRUB_LIMIT + 1).search(/\s\S*$/)))
    if (!kept.trim()) kept = "[truncated]"
  }
  return SCRUBS.reduce(
    (scrubbed, [pattern, label]) => scrubbed.replace(pattern, label),
    kept,
  ).replace(AMOUNT, (_match, token?: string) => token ?? "[number]")
}

/** `bestEffort` for synchronous work: a throw is logged under `code` and `fallback` returned. */
export function bestEffortSync<T>(code: ErrorCode, fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch (e) {
    console.warn(`[${code}]`, e)
    return fallback
  }
}
