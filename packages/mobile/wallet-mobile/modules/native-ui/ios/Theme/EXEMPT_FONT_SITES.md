# EXEMPT_FONT_SITES

`.font(.system(...))` call sites that are intentionally exempt from the typography
migration. Each entry is one line, format:

```
- packages/mobile/wallet-mobile/modules/native-ui/ios/path/to/File.swift:LINE — reason
```

Recognised reasons:

- **computed size** — `.system(size: variable)`; can't map to a fixed-size vocabulary token.
- **monospaced digits** — `.system(..., design: .monospaced)`; tabular numeric alignment in amount displays.
- **rounded design** — `.system(..., design: .rounded)`; specific shape for branding.
- **single-use one-off** — pattern occurs in <3 sites total or has a non-vocabulary
  size (e.g. 16/regular, 26/semibold, 36/bold, 48/semibold, etc.); vocabulary token
  doesn't earn its keep.
- **ternary weight** — `.system(size: N, weight: cond ? .a : .b)`; Swift expression
  in the weight argument prevents direct token substitution.

The drift script (`scripts/check-theme-drift.sh`) treats any line in this file matching
`<path>:<line>` as exempt. Other content (headings, prose) is ignored.

See the typography refactor plan (Unit 5) for the long-tail policy.

## Exemptions

- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Settings/EditTagSheet/EditTagSheetContentView.swift:78 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/StoryOnboarding/StoryReelView.swift:121 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Home/HomeTransactionsCard.swift:117 — ternary weight
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Home/HomeTransactionsCard.swift:159 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ContactDetail/ContactChatDetailSheet.swift:95 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ClaimPaylink/ClaimPaylinkContentView.swift:288 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ClaimPaylink/ClaimPaylinkContentView.swift:329 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ContactDetail/ContactChatBubble.swift:210 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ContactDetail/ContactChatBubble.swift:218 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ContactAmountFlow/SendSuccessView.swift:52 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/AddressEntrySheet/AddressEntrySheetContentView.swift:210 — monospaced digits
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/AddressEntrySheet/AddressEntrySheetContentView.swift:231 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/AddressEntrySheet/AddressEntrySheetContentView.swift:293 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/SendFundsLink/SendFundsLinkContentView.swift:248 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/SendFundsLink/SendFundsLinkContentView.swift:315 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/SendFundsLink/SendFundsLinkContentView.swift:360 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/SendFundsLink/SendFundsLinkContentView.swift:423 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/SendFundsLink/SendFundsLinkContentView.swift:519 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/SendFundsLink/SendFundsLinkContentView.swift:576 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Activity/ActivityView.swift:126 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Activity/TransactionDetail/ActivityTransactionDetailSheet.swift:164 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Activity/TransactionDetail/ActivityTxInfoTable.swift:43 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/OnboardingV2/OnboardingV2VerifyPasskeyView.swift:33 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/OnboardingV2/StoryOnboard.swift:113 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/OnboardingV2/OnboardingV2WelcomeView.swift:29 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRScannerView.swift:102 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRScannerView.swift:144 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRScannerView.swift:149 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRScannerView.swift:153 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRScannerView.swift:178 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRScannerView.swift:182 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRCodeView.swift:38 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRCodeCard.swift:39 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Deposits/ManualTransfer/ManualTransferContentView.swift:89 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Deposits/ManualTransfer/ManualTransferContentView.swift:112 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Deposits/ManualTransfer/ManualTransferContentView.swift:142 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Profile/ReferralCardView.swift:16 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/OnchainWithdrawContentView.swift:111 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/OnchainWithdrawContentView.swift:460 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/OnchainWithdrawContentView.swift:475 — monospaced digits
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/OnchainWithdrawContentView.swift:478 — monospaced digits
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/OnchainWithdrawContentView.swift:481 — monospaced digits
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/OnchainWithdrawContentView.swift:486 — monospaced digits
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/WithdrawFundsContentView.swift:120 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/WithdrawFundsContentView.swift:126 — monospaced digits
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/WithdrawFundsContentView.swift:136 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/WithdrawFundsContentView.swift:231 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/WithdrawFundsContentView.swift:539 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/WithdrawFundsContentView.swift:599 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/WithdrawFundsContentView.swift:602 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Wallets/WalletDetail/WalletDetailContentView.swift:156 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Wallets/WalletDetail/WalletDetailContentView.swift:253 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Onboarding/AccountCreation/AccountCreationContentView.swift:26 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Onboarding/AccountCreation/AccountCreationContentView.swift:37 — rounded design
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Onboarding/Onboarding/OnboardingContentView.swift:60 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Onboarding/Onboarding/OnboardingContentView.swift:205 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Buttons/HomeQuickActions.swift:71 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Cards/AmountSourceCard.swift:264 — computed size
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Numpad/NumpadView.swift:62 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Shared/StoryRingAvatar.swift:35 — computed size
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Shared/LiquidGlassPill.swift:46 — computed size
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Shared/LiquidGlassPill.swift:53 — computed size
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Shared/TransactionKindChip.swift:31 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Rows/SearchResultRow.swift:22 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Rows/PaymentMethodRow.swift:72 — computed size
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Rows/ContactRowView.swift:11 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Rows/SettingsRow.swift:50 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Rows/SettingsRow.swift:59 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Transactions/TransactionBubble.swift:141 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Transactions/TransactionBubble.swift:185 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Transactions/TransactionBubble.swift:193 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Transactions/TransactionBubble.swift:206 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Transactions/TransactionBubble.swift:281 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Transactions/TransactionBubble.swift:498 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Avatars/AvatarHeaderView.swift:57 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Avatars/AvatarHeaderView.swift:103 — single-use one-off
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Avatars/GradientInitialAvatar.swift:32 — computed size
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Effects/StatusIcons.swift:13 — computed size
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Effects/StatusIcons.swift:17 — computed size
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Effects/StatusIcons.swift:36 — computed size
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Transactions/TxRaceTerminalPill.swift:147 — single-use one-off (SF Symbol pill icon)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Transactions/TxRaceTerminalPill.swift:151 — single-use one-off (SF Symbol pill icon)
