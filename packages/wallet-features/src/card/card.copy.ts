/** Proposed product copy. Cached Paper defines the visual source, not approval of these added flow messages. */
export const cardCopy = {
  title: "Card",
  activeCard: "Card active",
  closedCard: "Card closed",
  cardStatusPending: "Card status is not confirmed.",
  backToCard: "Back to Card",
  manageCard: "Manage your card",
  controlsDetail: "Locks and spending caps",
  accountAccess: "Account access",
  applicationsDetail: "Application review and status",
  reportsDetail: "Saved reports and case updates",
  newApplication: "New application",
  newReport: "New report",

  applications: "Your applications",
  disputes: "Your reports",
  recordsLoading: "Loading saved updates…",
  recordsUnavailable:
    "We cannot load your saved updates. Try again before you start another request.",
  recordsStale: "These saved updates may be out of date.",
  noApplications: "No saved applications.",
  noDisputes: "No saved reports.",
  refreshRecords: "Refresh status",
  updated: "Last update",
  reference: "Reference",
  correctionUnavailable:
    "The sponsor needs more information. Correction details and secure submission are not available here yet.",
  applicationApproved: "Your application is approved. Card setup remains a separate step.",
  reportAccepted:
    "Your report is saved. This does not confirm a refund or a decision from the provider.",
  lifecycleUnknown: "Status unavailable",

  applicationUnavailable:
    "New applications and corrections require the identity check and sponsor documents. These are not available here yet.",
  fundingUnavailable:
    "Deposits are not available in this wallet yet. Credential verification and the contract connection are required.",
  withdrawalUnavailable:
    "Fast withdrawals are not available in this wallet yet. The approval and contract connection are required.",
  independentUnavailable:
    "Independent withdrawals are not available in this wallet yet. Request recovery and collection need the contract connection.",
  disputeUnavailable:
    "New reports require a secure evidence connection. This is not available here yet.",
  recoveryUnavailable:
    "Controller recovery is not available in this wallet yet. Each account and Vault transition requires confirmation.",
  migrationUnavailable:
    "Network migration and frozen-fund recovery are not available in this wallet yet.",
  reconnect:
    "Card access closes when you leave this screen. Return with your passkey to reconnect.",
  localCaps: "Locally enforced caps",
  confirmedCaps: "Last provider-confirmed caps",
  requestedCaps: "Latest cap request",
  capPurchase: "Per purchase",
  capDay: "Per day",
  staleValues: "These saved figures may be out of date.",
  unavailable: "Card service unavailable",
  unavailableDetail: "Card applications and controls are unavailable for this wallet network.",
  balance: "Available to spend",
  unknownBalance: "Balance unavailable",
  finalized: "Finalized funds",
  arriving: "Arriving credits",
  activity: "Card activity",
  noActivity: "No card transactions yet",
  retry: "Retry",
  independent: "Withdraw without zk.money",
  independentDetail:
    "An independent withdrawal requires at least 35 days. Your wallet uses the collection time recorded on the chain.",
  frozen: "Network frozen",
  frozenDetail:
    "Frozen recovery uses your current L1 account authority. It releases the actual funds without a new delay.",
  pending: "Request pending",
  unknown: "Outcome not confirmed",
  unknownDetail: "Check the original request before you submit another request.",
  locked: "Card locked",
  lockPending: "Locked locally. Provider lock is not confirmed.",
  paused: "Card spending paused",
  pausedDetail: "Complete migration and registration before card spending resumes.",
} as const

export const cardPanels = {
  overview: "Overview",
  application: "Get a card",
  fund: "Add funds",
  withdraw: "Withdraw",
  independent: "Independent withdrawal",
  controls: "Card controls",
  dispute: "Report a problem",
  recovery: "Account recovery",
  migration: "Network migration",
} as const

export const cardUI = {
  activityRecorded: "Card account activity",
  declinedPurchase: "Declined purchase",
  finalizedPosting: "Finalized {paid} of {amount}",
  zkMoney: "zk.money",
  card: "Card",
  yourCardAccount: "Your card account",
  connectingYourCardAccount: "Connecting your card account",
  connectYourCardAccount: "Connect your card account",
  useACurrentAccountPasskeyTo:
    "Use a current account passkey to connect. Your first connection registers card access.",
  connectWithPasskey: "Connect with passkey",
  loadingCardBalancesAndActivity: "Loading card balances and activity.",
  cardValuesAreUnavailableRefreshBefore:
    "Card values are unavailable. Refresh before you change your controls.",
  unavailable: "Unavailable",
  cardActions: "Card actions",
  requestCompleted: "Request completed",
  requestUnavailable: "Request unavailable",
  theOperationStatusIsSeparateFrom: "We show updated funds after the network confirms them.",
  checkRequest: "Check request",
  valuesNeedAFreshCheckpoint: "We cannot confirm your available funds right now.",
  cardRestricted: " · Card restricted",
  activityUnavailable: "Activity unavailable.",
  refundOrCredit: "Refund or credit",
  cardPurchase: "Card purchase",
  purchaseRecordedPostingPending: "Purchase recorded. Posting pending.",
  getACard: "Get a card",
  countryOfResidence: "Country of residence",
  identityEvidenceIsEncryptedForThe:
    "Identity evidence is encrypted for the sponsor's authorized recipient. The gateway does not receive plaintext identity evidence.",
  continueWithTheSupportedIdentityCheck:
    "Continue with the supported identity check on your device.",
  iReviewedTheSponsorSAgreements: "I reviewed the sponsor's agreements and fee schedule.",
  verifyIdentityAndApply: "Verify identity and apply",
  reviewCorrectionRefusalAndIssuanceRemain:
    "Review, correction, refusal, and issuance remain separate application states.",
  addFunds: "Add funds",
  onlyAdmittedDepositsBecomeCardFunds:
    "Only admitted deposits become card funds. Included deposits remain pending until finality.",
  amount: "Amount",
  verifyDepositEligibility: "Verify deposit eligibility",
  aVerifiedCredentialAndTheDeployed:
    "A verified credential and the deployed L2 verifier are required before submission.",
  withdrawFunds: "Withdraw funds",
  requestWithdrawalApproval: "Request withdrawal approval",
  aCoSignatureApprovesTheExact:
    "A co-signature approves the exact withdrawal. Funds remain reserved while its outcome is unknown.",
  amountToWithdraw: "Amount to withdraw",
  requestIndependentWithdrawal: "Request independent withdrawal",
  yourWalletRecoversTheCurrentWithdrawal:
    "The independent route is designed to use your account authority without support approval.",
  partialCollectionPreservesTheOriginalMaturity:
    "Collecting part of your withdrawal keeps its original collection time. Check an unconfirmed request before you submit another.",
  cardControls: "Card controls",
  aLockBlocksNewApprovalsLocally:
    "A lock blocks new approvals locally. Provider confirmation and existing obligations remain separate.",
  lockCard: "Lock card",
  unlockCard: "Unlock card",
  perPurchaseCap: "Per purchase cap",
  dailyCap: "Daily cap",
  updateSpendingCaps: "Update spending caps",
  capDecreasesApplyToNewRequests:
    "Cap decreases apply to new requests. Increases wait for required provider confirmation.",
  reportAProblem: "Report a problem",
  transaction: "Transaction",
  reasonCode: "What went wrong?",
  describeTheProblem: "Describe the problem",
  submitReport: "Submit report",
  aSubmittedCaseDoesNotCreate:
    "A submitted case does not create a refund. Credits appear separately when delivered and finalized.",
  recoverYourAccount: "Recover your account",
  recoverTheVerifiedMasterSecretThrough:
    "Recover the verified master secret through an authorized passkey. Restore the Vault derivation version and index from chain discovery.",
  confirmTheAccountTransition: "Confirm the account transition.",
  confirmEachVaultControllerChange: "Confirm each Vault controller change.",
  confirmGatewayAuthenticationRotation: "Confirm gateway authentication rotation.",
  vaultKeysAndAddressesStayUnchanged:
    "Vault keys and addresses stay unchanged. Removed devices can retain copied viewing keys.",
  continueAccountRecovery: "Continue account recovery",
  networkMigration: "Network migration",
  chooseASupportedExitOrMigration:
    "Choose a supported exit or migration destination. Registration on the destination rollup is required before card spending resumes.",
  recoverFrozenFunds: "Recover frozen funds",
} as const

export const cardDisputeReasons = {
  unauthorized: "I did not authorize this purchase",
  goods_or_services_not_received: "I did not receive the goods or services",
  duplicate: "The merchant charged me twice",
  incorrect_amount: "The charged amount is incorrect",
  refund_not_received: "I did not receive a promised refund",
  other: "Another problem",
} as const

/** These labels describe safe gateway snapshots. They do not promise provider deadlines or outcomes. */
export const cardApplicationStatuses: Record<string, string> = {
  pending: "Application pending",
  submitted: "Application under review",
  unknown: "Application outcome not confirmed",
  correction: "More information needed",
  approved: "Application approved",
  rejected: "Application not approved",
}
export const cardDisputeStatuses: Record<string, string> = {
  requested: "Report saved",
  submitted: "Report submitted",
  unknown: "Report outcome not confirmed",
  open: "Case open",
  resolved: "Case resolved",
  rejected: "Report not accepted",
}
