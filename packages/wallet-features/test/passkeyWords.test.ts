import type { ErrorCode } from "@obsidion/core/errors"
import { describe, expect, it } from "vitest"
import { codeCopy } from "../src/errorCatalog"

type Shown = readonly [ErrorCode, Readonly<Record<string, string>>, string]
type Parts = readonly [Readonly<Record<string, string>>, Readonly<Record<string, string>>]

/** Each passkey refusal's words for the data its thrower sets: every lead, tail and advice. */
const SHOWN: readonly Shown[] = [
  [
    "passkey.securityKeyRequired",
    {},
    "Something other than your security key answered. Try again with the key you started with, and keep it in place until it finishes.",
  ],
  [
    "passkey.phoneRequired",
    { variant: "local", tail: "local", managers: "gpm,1password" },
    "The browser didn't say where that passkey was saved. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.phoneRequired",
    { variant: "local", tail: "phone" },
    "The browser didn't say where that passkey was saved. Use your phone instead.",
  ],
  [
    "passkey.phoneRequired",
    { variant: "windowsHello" },
    "Windows Hello saved this passkey on this computer, but a sign-up here needs a phone over a QR code, or a security key. When you try again and Windows offers to save it with Windows Hello, choose another way to save it, then pick your phone or a security key.",
  ],
  [
    "passkey.phoneRequired",
    { variant: "windowsHello", advice: "bitwarden", host: "wallet.test.zk.money" },
    "Windows Hello saved this passkey on this computer, but a sign-up here needs a phone over a QR code, or a security key. When you try again and Windows offers to save it with Windows Hello, choose another way to save it, then pick your phone or a security key. To stop Bitwarden popping up here, add wallet.test.zk.money to Bitwarden's excluded domains.",
  ],
  [
    "passkey.phoneRequired",
    { variant: "named", provider: "Bitwarden" },
    "Bitwarden saved this passkey on this device, but a sign-up here needs a phone over a QR code, or a security key. When you try again, skip Bitwarden's offer on this device. If a QR code appears, scan it with your phone. Or use your security key.",
  ],
  [
    "passkey.phoneRequired",
    { variant: "named", provider: "Bitwarden", advice: "bitwarden", host: "wallet.test.zk.money" },
    "Bitwarden saved this passkey on this device, but a sign-up here needs a phone over a QR code, or a security key. When you try again, skip Bitwarden's offer on this device. If a QR code appears, scan it with your phone. Or use your security key. To stop Bitwarden popping up here, add wallet.test.zk.money to Bitwarden's excluded domains.",
  ],
  [
    "passkey.phoneRequired",
    { variant: "create" },
    "To sign up on this computer, your passkey has to be on your phone or a security key, and zk.money couldn't confirm this one is. When you try again, skip any offer from a password manager on this computer. If a QR code appears, scan it with your phone. Or use your security key.",
  ],
  [
    "passkey.phoneRequired",
    { variant: "create", advice: "bitwarden", host: "wallet.test.zk.money" },
    "To sign up on this computer, your passkey has to be on your phone or a security key, and zk.money couldn't confirm this one is. When you try again, skip any offer from a password manager on this computer. If a QR code appears, scan it with your phone. Or use your security key. To stop Bitwarden popping up here, add wallet.test.zk.money to Bitwarden's excluded domains.",
  ],
  [
    "passkey.phoneRequired",
    {},
    "On this computer, your passkey has to come from your phone or a security key, and zk.money couldn't confirm this one did. Try again, then scan the QR code with the phone that holds your passkey, or plug in your security key.",
  ],
  [
    "passkey.localPasskeyRequired",
    {},
    "That passkey came from another phone. Try again with this phone's own passkey, or a security key you can plug in or tap.",
  ],
  [
    "passkey.deviceBound",
    { tail: "local", managers: "gpm,1password" },
    "This passkey can't be backed up, so it can't protect a wallet. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.deviceBound",
    { tail: "phone" },
    "This passkey can't be backed up, so it can't protect a wallet. Use your phone instead.",
  ],
  [
    "passkey.deviceBound",
    {},
    "This passkey can't be backed up, so it can't protect a wallet. Try again with a passkey manager that syncs, such as iCloud Keychain or Google Password Manager.",
  ],
  [
    "passkey.laptopRefused",
    { kind: "apple", tail: "local", managers: "gpm,1password", macosFloor: "15" },
    "Apple Passwords can't protect a wallet on macOS before 15. Update macOS to use it. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.laptopRefused",
    { kind: "apple", tail: "phone", macosFloor: "15" },
    "Apple Passwords can't protect a wallet on macOS before 15. Update macOS to use it. Use your phone instead.",
  ],
  [
    "passkey.laptopRefused",
    { kind: "unnamed", tail: "local", managers: "gpm,1password" },
    "zk.money couldn't tell which passkey manager saved this one, so it can't use it. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.laptopRefused",
    { kind: "unnamed", tail: "phone" },
    "zk.money couldn't tell which passkey manager saved this one, so it can't use it. Use your phone instead.",
  ],
  [
    "passkey.laptopRefused",
    { kind: "windows-hello", tail: "local", managers: "gpm,1password" },
    "This PC saved a passkey without the details zk.money needs, most likely in Windows Hello, so zk.money can't use it. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.laptopRefused",
    { kind: "windows-hello", tail: "phone" },
    "This PC saved a passkey without the details zk.money needs, most likely in Windows Hello, so zk.money can't use it. Use your phone instead.",
  ],
  [
    "passkey.laptopRefused",
    { kind: "not-local", tail: "local", managers: "gpm,1password" },
    "The passkey wasn't saved by a password manager on this computer, so zk.money can't use it from here. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.laptopRefused",
    { kind: "not-local", tail: "phone" },
    "The passkey wasn't saved by a password manager on this computer, so zk.money can't use it from here. Use your phone instead.",
  ],
  [
    "passkey.laptopRefused",
    { kind: "apple-withdrawn", tail: "local", managers: "gpm,1password" },
    "Apple Passwords isn't available for a wallet on this browser yet. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.laptopRefused",
    { kind: "apple-withdrawn", tail: "phone" },
    "Apple Passwords isn't available for a wallet on this browser yet. Use your phone instead.",
  ],
  [
    "passkey.securityKeyNoPrf",
    {},
    "Your security key answered, but this device couldn't get the key a wallet needs from it. On iPhone this needs iOS 26.4 or later, and fingerprint keys aren't supported yet.",
  ],
  [
    "passkey.creationIncomplete",
    { kind: "mislabelled" },
    "This browser didn't return everything the wallet needs from your phone. Update Safari or use Chrome, then try again.",
  ],
  [
    "passkey.creationIncomplete",
    { kind: "unverified" },
    "This browser didn't return everything the wallet needs from your new passkey, and it can't finish the sign-up on this computer. Use your phone instead.",
  ],
  [
    "passkey.creationIncomplete",
    { kind: "other-credential" },
    "This browser didn't return everything the wallet needs from your new passkey. Try again, or use your phone.",
  ],
  [
    "passkey.noPrf",
    { tail: "local", managers: "gpm,1password" },
    "This passkey didn't give the key a wallet needs. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.noPrf",
    { tail: "phone" },
    "This passkey didn't give the key a wallet needs. Use your phone instead.",
  ],
  [
    "passkey.noPrf",
    {},
    "This passkey didn't give the key a wallet needs. Try again and pick a different passkey manager in the browser's prompt.",
  ],
  [
    "passkey.noPrf",
    { manager: "windows_hello", tail: "local", managers: "gpm,1password" },
    "Windows Hello on this PC didn't give the key a wallet needs. It needs Windows 11 with the February 2026 update or later. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.noPrf",
    { manager: "windows_hello", tail: "phone" },
    "Windows Hello on this PC didn't give the key a wallet needs. It needs Windows 11 with the February 2026 update or later. Use your phone instead.",
  ],
  [
    "passkey.noPrf",
    { manager: "windows_hello" },
    "Windows Hello on this PC didn't give the key a wallet needs. It needs Windows 11 with the February 2026 update or later. Try again and pick a different passkey manager in the browser's prompt.",
  ],
  [
    "passkey.noPrf",
    { manager: "proton", tail: "local", managers: "gpm,1password" },
    "Proton Pass didn't give the key a wallet needs on this device. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.noPrf",
    { manager: "proton", tail: "phone" },
    "Proton Pass didn't give the key a wallet needs on this device. Use your phone instead.",
  ],
  [
    "passkey.noPrf",
    { manager: "proton" },
    "Proton Pass didn't give the key a wallet needs on this device. Try again and pick a different passkey manager in the browser's prompt.",
  ],
  [
    "passkey.noPrf",
    { manager: "gpm", tail: "local", managers: "gpm,1password" },
    "This passkey didn't give the key a wallet needs. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.noPrf",
    { manager: "gpm", tail: "phone" },
    "This passkey didn't give the key a wallet needs. Use your phone instead.",
  ],
  [
    "passkey.noPrf",
    { manager: "gpm" },
    "This passkey didn't give the key a wallet needs. Try again and pick a different passkey manager in the browser's prompt.",
  ],
  [
    "passkey.noPrf",
    { advice: "signInOnIos" },
    "This passkey didn't give the key a wallet needs. Try again and pick a different passkey manager in the browser's prompt. If this passkey is saved in Proton Pass, it can't open the wallet on an iPhone. Sign in on the computer or Android phone that made it.",
  ],
  [
    "passkey.providerUnsupported",
    { kind: "security-key", variant: "securityKey", tail: "local", managers: "gpm,1password" },
    "Only YubiKey 5 series, Trezor and Ledger security keys can protect a wallet today. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.providerUnsupported",
    { kind: "security-key", variant: "securityKey", tail: "phone" },
    "Only YubiKey 5 series, Trezor and Ledger security keys can protect a wallet today. Use your phone instead.",
  ],
  [
    "passkey.providerUnsupported",
    { kind: "security-key", variant: "securityKey" },
    "Only YubiKey 5 series, Trezor and Ledger security keys can protect a wallet today. Try again with iCloud Keychain, Google Password Manager, or 1Password.",
  ],
  [
    "passkey.providerUnsupported",
    { kind: "manager", variant: "protonIos", provider: "Proton Pass", tail: "protonIos" },
    "Proton Pass's iPhone app can't protect a wallet: it doesn't return the key a wallet needs. Try again with iCloud Keychain or 1Password. If Proton Pass kept a zk.money passkey from this attempt, delete it in the app.",
  ],
  [
    "passkey.providerUnsupported",
    {
      kind: "manager",
      variant: "protonSheet",
      provider: "Proton Pass",
      tail: "local",
      managers: "gpm,proton",
    },
    "Proton Pass answered, but only the Proton Pass option on this page can save a wallet passkey there. Try again and choose Google Password Manager (sign in to Chrome first) or Proton Pass (pick its option on this page), or use your phone instead.",
  ],
  [
    "passkey.providerUnsupported",
    { kind: "manager", provider: "Bitwarden", tail: "local", managers: "gpm,1password" },
    "Bitwarden can't protect a wallet yet. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.providerUnsupported",
    { kind: "manager", provider: "Bitwarden", tail: "phone" },
    "Bitwarden can't protect a wallet yet. Use your phone instead.",
  ],
  [
    "passkey.providerUnsupported",
    { kind: "manager", provider: "Bitwarden", tail: "managersOrKey" },
    "Bitwarden can't protect a wallet yet. Try again with iCloud Keychain, Google Password Manager, or 1Password, or a YubiKey 5, Trezor or Ledger security key.",
  ],
  [
    "passkey.providerUnsupported",
    { kind: "manager", tail: "managersOrKey" },
    "This passkey manager can't protect a wallet yet. Try again with iCloud Keychain, Google Password Manager, or 1Password, or a YubiKey 5, Trezor or Ledger security key.",
  ],
  [
    "passkey.providerUnsupported",
    {
      kind: "manager",
      provider: "Bitwarden",
      tail: "managersOrKey",
      advice: "bitwarden",
      host: "wallet.test.zk.money",
    },
    "Bitwarden can't protect a wallet yet. Try again with iCloud Keychain, Google Password Manager, or 1Password, or a YubiKey 5, Trezor or Ledger security key. To stop Bitwarden popping up here, add wallet.test.zk.money to Bitwarden's excluded domains.",
  ],
  [
    "passkey.providerUnsupported",
    {
      kind: "manager",
      provider: "Bitwarden",
      tail: "local",
      managers: "gpm,1password",
      advice: "bitwarden",
      host: "wallet.test.zk.money",
    },
    "Bitwarden can't protect a wallet yet. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead. To stop Bitwarden popping up here, add wallet.test.zk.money to Bitwarden's excluded domains.",
  ],
  [
    "passkey.providerUnsupported",
    { kind: "manager", provider: "Samsung Pass", tail: "managersOrKey", advice: "samsungPass" },
    "Samsung Pass can't protect a wallet yet. Try again with iCloud Keychain, Google Password Manager, or 1Password, or a YubiKey 5, Trezor or Ledger security key. To use Samsung Pass, open zk.money on your phone and sign up there.",
  ],
  [
    "passkey.singleSalt",
    { tail: "local", managers: "gpm,1password" },
    "This passkey returned only part of the key a wallet needs. Try again and choose Google Password Manager (sign in to Chrome first) or 1Password, or use your phone instead.",
  ],
  [
    "passkey.singleSalt",
    { tail: "phone" },
    "This passkey returned only part of the key a wallet needs. Use your phone instead.",
  ],
  [
    "passkey.singleSalt",
    {},
    "This passkey returned only part of the key a wallet needs. Try again with a different passkey manager.",
  ],
  [
    "passkey.backupRefused",
    { kind: "provider", variant: "providerProtonIos", provider: "Proton Pass" },
    "Proton Pass's iPhone app can't make a backup passkey. It doesn't return the key a backup needs. Try again with iCloud Keychain or 1Password. If Proton Pass kept a zk.money passkey from this attempt, delete it in the app.",
  ],
  [
    "passkey.backupRefused",
    { kind: "provider", variant: "providerOverQr", provider: "Bitwarden" },
    "Bitwarden can't hold a backup passkey from a phone over QR. Try again with iCloud Keychain, Google Password Manager, or 1Password on your phone.",
  ],
  [
    "passkey.backupRefused",
    { kind: "provider", variant: "provider", provider: "Bitwarden" },
    "Bitwarden can't hold a backup passkey yet. Try again with iCloud Keychain, Google Password Manager, 1Password, or a security key.",
  ],
  [
    "passkey.backupRefused",
    { kind: "provider", variant: "provider" },
    "This passkey manager can't hold a backup passkey yet. Try again with iCloud Keychain, Google Password Manager, 1Password, or a security key.",
  ],
  [
    "passkey.backupRefused",
    { kind: "no-prf", variant: "noPrfWindows10", provider: "Windows Hello" },
    "Windows Hello on Windows 10 can't make a backup passkey. Try again with a security key, Google Password Manager in Chrome, or 1Password. If Windows kept a zk.money passkey from this attempt, remove it in Settings > Accounts > Passkeys.",
  ],
  [
    "passkey.backupRefused",
    { kind: "no-prf", variant: "noPrfWindowsHello", provider: "Windows Hello" },
    "Windows Hello on this PC didn't give the key a backup needs. It needs Windows 11 with the February 2026 update or later. Open Settings > Windows Update, install updates, restart, and try again. Or use a security key, Google Password Manager in Chrome, or 1Password. If Windows kept a zk.money passkey from this attempt, remove it in Settings > Accounts > Passkeys.",
  ],
  [
    "passkey.backupRefused",
    { kind: "no-prf", variant: "noPrf", provider: "Bitwarden" },
    "Bitwarden can't make a backup passkey on this device. Try again with a different passkey manager, or a security key.",
  ],
  [
    "passkey.backupRefused",
    { kind: "key-no-prf", variant: "keyNoPrf" },
    "Your security key can't hold a backup. It's missing a feature backups need. Most people use their phone instead. There's now a passkey on your security key that isn't linked to this account. You can delete it in the key's settings.",
  ],
  [
    "passkey.backupRefused",
    { kind: "unverified", variant: "unverified" },
    "The passkey was saved without checking it was you. It can't be a backup. Try again and unlock with your face, fingerprint, or PIN when asked.",
  ],
  [
    "passkey.backupRefused",
    { kind: "other-credential", variant: "otherCredential" },
    "The passkey that answered isn't the one you just made. Try again and pick the new one.",
  ],
  [
    "passkey.backupRefused",
    { kind: "same-manager", variant: "sameManager" },
    "That's where your sign-up passkey already is. It adds no protection there. Pick somewhere else. The backup passkey stays on your device but does not open this account. You can delete it from your passkey manager.",
  ],
  ["passkey.noWallet", {}, "Try the passkey you signed up with."],
  [
    "passkey.phoneUnreachable",
    { variant: "floors", safariFloor: "26", firefoxFloor: "139" },
    "Signing up on a Mac needs Safari 26 or later, or Firefox 139 or later. Update this browser, or sign up in Chrome or on your phone. Safari updates are in System Settings > General > Software Update.",
  ],
  [
    "passkey.credentialRotated",
    {},
    "This passkey's key changed, so it no longer opens the wallet. Sign in with the passkey you created the wallet with.",
  ],
  [
    "passkey.ambiguous",
    {},
    "This passkey matches more than one wallet, so zk.money can't tell which one to open. Nothing was changed. Sign in with a different passkey.",
  ],
  [
    "passkey.relatedOrigin",
    { variant: "iosBelowFloor", iosFloor: "18.4" },
    "zk.money needs iOS 18.4 or later to use passkeys. Update iOS in Settings, or use another device.",
  ],
  [
    "passkey.relatedOrigin",
    {},
    "A browser extension, such as a password manager, may have blocked the passkey request on this site. Turn off the extension's passkey option for this site, or use another browser.",
  ],
  [
    "passkey.relatedOrigin",
    { bitwarden: "true", advice: "bitwarden", host: "wallet.test.zk.money" },
    "A browser extension, such as a password manager, may have blocked the passkey request on this site. Turn off the extension's passkey option for this site, or use another browser. To stop Bitwarden popping up here, add wallet.test.zk.money to Bitwarden's excluded domains.",
  ],
  [
    "passkey.claimMismatch",
    {},
    "That's not the passkey you started with. Try again with the one you signed up with.",
  ],
  [
    "passkey.envelopeUnopened",
    { reason: "unverified" },
    "This passkey can't open the wallet on this device. Use another one.",
  ],
  [
    "passkey.storedAddressMismatch",
    {},
    "That passkey didn't open your wallet this time. Try again, or open it with your phone or a security key.",
  ],
]

const BACKUP_PARTS: readonly Parts[] = [
  [
    { kind: "provider", variant: "providerProtonIos", provider: "Proton Pass" },
    {
      title: "Proton Pass's iPhone app can't make a backup passkey",
      fix: "It doesn't return the key a backup needs. Try again with iCloud Keychain or 1Password.",
      cleanup: "If Proton Pass kept a zk.money passkey from this attempt, delete it in the app.",
      body: "It doesn't return the key a backup needs. Try again with iCloud Keychain or 1Password. If Proton Pass kept a zk.money passkey from this attempt, delete it in the app.",
    },
  ],
  [
    { kind: "provider", variant: "providerOverQr", provider: "Bitwarden" },
    {
      title: "Bitwarden can't hold a backup passkey from a phone over QR",
      fix: "Try again with iCloud Keychain, Google Password Manager, or 1Password on your phone.",
      body: "Try again with iCloud Keychain, Google Password Manager, or 1Password on your phone.",
    },
  ],
  [
    { kind: "provider", variant: "provider", provider: "Bitwarden" },
    {
      title: "Bitwarden can't hold a backup passkey yet",
      fix: "Try again with iCloud Keychain, Google Password Manager, 1Password, or a security key.",
      body: "Try again with iCloud Keychain, Google Password Manager, 1Password, or a security key.",
    },
  ],
  [
    { kind: "provider", variant: "provider" },
    {
      title: "This passkey manager can't hold a backup passkey yet",
      fix: "Try again with iCloud Keychain, Google Password Manager, 1Password, or a security key.",
      body: "Try again with iCloud Keychain, Google Password Manager, 1Password, or a security key.",
    },
  ],
  [
    { kind: "no-prf", variant: "noPrfWindows10", provider: "Windows Hello" },
    {
      title: "Windows Hello on Windows 10 can't make a backup passkey",
      fix: "Try again with a security key, Google Password Manager in Chrome, or 1Password.",
      cleanup:
        "If Windows kept a zk.money passkey from this attempt, remove it in Settings > Accounts > Passkeys.",
      body: "Try again with a security key, Google Password Manager in Chrome, or 1Password. If Windows kept a zk.money passkey from this attempt, remove it in Settings > Accounts > Passkeys.",
    },
  ],
  [
    { kind: "no-prf", variant: "noPrfWindowsHello", provider: "Windows Hello" },
    {
      title: "Windows Hello on this PC didn't give the key a backup needs",
      fix: "It needs Windows 11 with the February 2026 update or later. Open Settings > Windows Update, install updates, restart, and try again. Or use a security key, Google Password Manager in Chrome, or 1Password.",
      cleanup:
        "If Windows kept a zk.money passkey from this attempt, remove it in Settings > Accounts > Passkeys.",
      body: "It needs Windows 11 with the February 2026 update or later. Open Settings > Windows Update, install updates, restart, and try again. Or use a security key, Google Password Manager in Chrome, or 1Password. If Windows kept a zk.money passkey from this attempt, remove it in Settings > Accounts > Passkeys.",
    },
  ],
  [
    { kind: "no-prf", variant: "noPrf", provider: "Bitwarden" },
    {
      title: "Bitwarden can't make a backup passkey on this device",
      fix: "Try again with a different passkey manager, or a security key.",
      body: "Try again with a different passkey manager, or a security key.",
    },
  ],
  [
    { kind: "key-no-prf", variant: "keyNoPrf" },
    {
      title: "Your security key can't hold a backup",
      fix: "It's missing a feature backups need. Most people use their phone instead.",
      cleanup:
        "There's now a passkey on your security key that isn't linked to this account. You can delete it in the key's settings.",
      body: "It's missing a feature backups need. Most people use their phone instead. There's now a passkey on your security key that isn't linked to this account. You can delete it in the key's settings.",
    },
  ],
  [
    { kind: "unverified", variant: "unverified" },
    {
      title: "The passkey was saved without checking it was you",
      fix: "It can't be a backup. Try again and unlock with your face, fingerprint, or PIN when asked.",
      body: "It can't be a backup. Try again and unlock with your face, fingerprint, or PIN when asked.",
    },
  ],
  [
    { kind: "other-credential", variant: "otherCredential" },
    {
      title: "The passkey that answered isn't the one you just made",
      fix: "Try again and pick the new one.",
      body: "Try again and pick the new one.",
    },
  ],
  [
    { kind: "same-manager", variant: "sameManager" },
    {
      title: "That's where your sign-up passkey already is",
      fix: "It adds no protection there. Pick somewhere else.",
      cleanup:
        "The backup passkey stays on your device but does not open this account. You can delete it from your passkey manager.",
      body: "It adds no protection there. Pick somewhere else. The backup passkey stays on your device but does not open this account. You can delete it from your passkey manager.",
    },
  ],
]

/** The codes a passkey refusal throws. */
const PASSKEY_CODES = [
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
  "passkey.noWallet",
  "passkey.phoneUnreachable",
  "passkey.credentialRotated",
  "passkey.ambiguous",
  "passkey.relatedOrigin",
  "passkey.claimMismatch",
  "passkey.envelopeUnopened",
  "passkey.storedAddressMismatch",
] as const satisfies readonly ErrorCode[]

describe("passkey refusal words", () => {
  it.each(SHOWN)("%s reads its words for %j", (code, data, words) => {
    expect(codeCopy({ code, data })).toBe(words)
  })

  it.each(BACKUP_PARTS)("a backup refusal for %j reads each part apart", (data, parts) => {
    for (const part of ["title", "fix", "cleanup", "body"])
      expect(codeCopy({ code: "passkey.backupRefused", data }, part), part).toBe(parts[part])
  })

  // A failure record keeps no data, so each code reads whole on its default words.
  it.each(PASSKEY_CODES)("%s reads as whole words with no data", (code) => {
    const words = codeCopy({ code }) ?? ""
    expect(words).not.toBe("")
    expect(words).not.toMatch(/\{\w+\}/)
  })

  it.each(PASSKEY_CODES)("%s ends its words with a full stop with no data", (code) => {
    expect(codeCopy({ code })?.endsWith(".")).toBe(true)
  })
})
