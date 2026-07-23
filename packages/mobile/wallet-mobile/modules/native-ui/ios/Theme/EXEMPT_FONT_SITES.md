# EXEMPT_FONT_SITES

`.font(.system(...))` / `font: .system(...)` sites that are intentionally exempt from the
typography migration. Each entry is one line, format:

```
- packages/mobile/wallet-mobile/modules/native-ui/ios/path/to/File.swift:LINE (reason)
```

Recognised reasons:

- **SF Symbol**: `.system` sizes an SF Symbol glyph, not text.
- **computed size**: `.system(size: variable)`; can't map to a fixed-size vocabulary token.
- **monospaced digits**: `.system(..., design: .monospaced)`; tabular numeric alignment in amount displays.
- **single-use one-off**: pattern occurs in <3 sites total or has a non-vocabulary
  size; vocabulary token doesn't earn its keep.
- **preview-only**: inside a `#Preview` host, never user-visible.

The drift script (`scripts/check-theme-drift.sh`) treats any line in this file matching
`<path>:<line>` as exempt. Other content (headings, prose) is ignored. Line numbers are
exact: re-run `MODE=all scripts/check-theme-drift.sh` after editing an exempted file and
fix any drifted entries.

See the typography refactor plan (Unit 5) for the long-tail policy.

## Exemptions

- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Avatars/AvatarHeaderView.swift:57 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Avatars/AvatarHeaderView.swift:103 (single-use one-off)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Buttons/GlassCircleButton.swift:66 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Buttons/GlassCircleButton.swift:77 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Buttons/HomeQuickActions.swift:71 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Cards/AmountSourceCard.swift:264 (computed size)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Numpad/NumpadView.swift:62 (single-use one-off)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Numpad/NumpadView.swift:134 (preview-only)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Rows/PaymentMethodRow.swift:86 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Rows/PaymentMethodRow.swift:149 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Rows/SearchResultRow.swift:22 (single-use one-off)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Rows/SettingsRow.swift:56 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Shared/LiquidGlassPill.swift:50 (computed size)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Shared/LiquidGlassPill.swift:61 (computed size)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Shared/StoryRingAvatar.swift:39 (computed size)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Shared/TransactionKindChip.swift:34 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Components/Transactions/TxRaceTerminalPill.swift:148 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Activity/ActivityView.swift:184 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Activity/TransactionDetail/ActivityTransactionDetailSheet.swift:247 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Activity/TransactionDetail/ActivityTransactionDetailSheet.swift:488 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Activity/TransactionDetail/ActivityTxPaylinkShareSection.swift:42 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Deposits/ManualTransfer/ManualTransferContentView.swift:170 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/OnboardingV3/Welcome/OnboardingV3WelcomeContentView.swift:364 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/OnboardingV3/Welcome/OnboardingV3WelcomeContentView.swift:808 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ClaimPaylink/ClaimPaylinkContentView.swift:293 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ClaimPaylink/ClaimPaylinkContentView.swift:514 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ContactAmountFlow/SendSuccessView.swift:52 (single-use one-off)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ContactDetail/ContactChatBubble.swift:190 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ContactDetail/ContactChatBubble.swift:391 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ContactDetail/ContactChatBubble.swift:399 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ContactDetail/ContactChatDetailSheet.swift:323 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ContactDetail/ContactChatDetailSheet.swift:356 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ContactDetail/ContactChatDetailSheet.swift:365 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/Contacts/ContactsView.swift:460 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/NewPayment/NewPaymentContentView.swift:533 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ReceiveFromEth/ReceiveEthAddressContentView.swift:214 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ReceiveFromEth/ReceiveEthAddressContentView.swift:242 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ReceiveFromEth/ReceiveEthAddressContentView.swift:327 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/ReceiveMoneyLink/ReceiveMoneyLinkContentView.swift:584 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/RequestPay/RequestPayContentView.swift:104 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Payments/SendFundsLink/PaymentLinkSuccessStep.swift:197 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Profile/ProfileTabContentView.swift:115 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Profile/ProfileTabContentView.swift:211 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRCodeCard.swift:118 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRCodeView.swift:202 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRCodeView.swift:239 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRScannerView.swift:147 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRScannerView.swift:189 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/QRCode/QRScannerView.swift:223 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Settings/SecurityPrivacy/SecurityPrivacyContentView.swift:131 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/OnchainWithdrawContentView.swift:381 (SF Symbol)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/OnchainWithdrawContentView.swift:705 (monospaced digits)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/OnchainWithdrawContentView.swift:708 (monospaced digits)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/OnchainWithdrawContentView.swift:711 (monospaced digits)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/OnchainWithdrawContentView.swift:716 (monospaced digits)
- packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/Withdrawals/WithdrawFundsContentView.swift:668 (SF Symbol)
