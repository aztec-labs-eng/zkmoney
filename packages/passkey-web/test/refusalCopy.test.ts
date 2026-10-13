/** One refusal row per policy error, the two that offer no retry, and a consumer's own rows. */
import { describe, expect, it } from "vitest"
import * as errors from "../src/policy/passkeyErrors.js"
import { MAC_FIREFOX_FLOOR, MAC_SAFARI_FLOOR } from "../src/policy/passkeyCapabilities.js"
import {
  APPLE_FLOOR_COPY,
  CHROME_REFUSAL_COPY,
  EXTENSION_ADVICE_COPY,
  IN_APP_BROWSER_REFUSAL,
  IN_APP_BROWSER_ROWS,
  IN_APP_UP_FRONT_COPY,
  UPDATE_CHROME_COPY,
  upFrontCardCopy,
  IOS_FLOOR_COPY,
  LEFTOVER_PASSKEY_COPY,
  MAC_BROWSER_FLOOR_COPY,
  MISMATCH_COPY,
  PHONE_HELP_COPY,
  PHONE_STEPS_COPY,
  REFUSAL_FALLBACK,
  REFUSAL_ROWS,
  SAFARI_REFUSAL_COPY,
  SIGN_IN_SHEET_COPY,
  extensionLineFor,
  localNoteFor,
  refusalFor,
  repeatedRefusalLineFor,
  stepsCopyFor,
  supportedFor,
} from "../src/policy/refusalCopy.js"
import { IOS_PASSKEY_FLOOR } from "../src/policy/userAgentInfo.js"

const POLICY_ERRORS = [
  errors.PhoneRequiredError,
  errors.LocalPasskeyRequiredError,
  errors.DeviceBoundPasskeyError,
  errors.IncompleteCreationError,
  errors.NoPrfError,
  errors.SingleSaltProviderError,
  errors.NoWalletForPasskeyError,
  errors.PhoneUnreachableError,
  errors.RotatedCredentialError,
  errors.AmbiguousPasskeyError,
]

describe("refusalFor", () => {
  it("names every policy error with its own title", () => {
    const titles = new Set<string>()
    for (const Ctor of POLICY_ERRORS) {
      const row = refusalFor(new Ctor())
      expect(row.title).not.toBe(refusalFor({ name: "SomethingElse" }).title)
      titles.add(row.title)
    }
    expect(refusalFor(new errors.UnsupportedProviderError("manager")).title).toContain(
      "isn't supported",
    )
    // NoPrfError and SingleSaltProviderError share one title; every other error has its own.
    expect(titles.size).toBe(POLICY_ERRORS.length - 1)
  })

  it("has a row for every policy error name and nothing else", () => {
    const names = [
      ...POLICY_ERRORS.map((Ctor) => new Ctor().name),
      new errors.UnsupportedProviderError("manager").name,
      new errors.LaptopPasskeyRefusedError("apple").name,
      new errors.SecurityKeyNoPrfError().name,
      new errors.SecurityKeyRequiredError().name,
      new errors.RelatedOriginPasskeyError().name,
    ]
    expect(Object.keys(REFUSAL_ROWS).sort()).toEqual(names.sort())
  })

  it("offers no retry where another attempt cannot help", () => {
    expect(refusalFor(new errors.RotatedCredentialError()).retry).toBe(false)
    expect(refusalFor(new errors.AmbiguousPasskeyError()).retry).toBe(false)
    // The browser's version cannot change between attempts.
    expect(refusalFor(new errors.PhoneUnreachableError()).retry).toBe(false)
    expect(refusalFor(new errors.PhoneRequiredError()).retry).toBe(true)
    expect(refusalFor({ name: "error" })).toBe(REFUSAL_FALLBACK)
  })

  it("takes a consumer's rows for its own errors and lets them override shared ones", () => {
    const mismatch = { title: "This passkey opens a different account", retry: true }
    const noAccount = {
      title: "No campaign account for this passkey",
      retry: true,
      message: "Create an account first.",
    }
    const extra = { PasskeyMismatchError: mismatch, NoWalletForPasskeyError: noAccount }
    expect(refusalFor({ name: "PasskeyMismatchError" }, extra)).toBe(mismatch)
    expect(refusalFor(new errors.NoWalletForPasskeyError(), extra)).toBe(noAccount)
    expect(refusalFor(new errors.PhoneRequiredError(), extra)).toBe(REFUSAL_ROWS.PhoneRequiredError)
    expect(refusalFor({ name: "PasskeyMismatchError" })).toBe(REFUSAL_FALLBACK)
  })

  it("sends a browser that can't run passkeys to the phone's browser, retrying only where it can help", () => {
    const unsupported = refusalFor({ name: "NotSupportedError" }, IN_APP_BROWSER_ROWS)
    const inApp = refusalFor({ name: IN_APP_BROWSER_REFUSAL }, IN_APP_BROWSER_ROWS)
    expect(unsupported).toMatchObject({ retry: true, openInBrowser: true })
    expect(unsupported.message).toContain("open it in your phone's browser")
    expect(inApp).toEqual({ ...unsupported, retry: false })
    // Neither is a policy error, so the shared rows never answer for them.
    expect(refusalFor({ name: "NotSupportedError" })).toBe(REFUSAL_FALLBACK)
  })
})

describe("copy", () => {
  it("carries the two creation steps and a cancel, naming both routes", () => {
    expect(PHONE_STEPS_COPY.cancelLabel).toBe("Cancel")
    expect(PHONE_STEPS_COPY.createSteps).toHaveLength(2)
    // A laptop cannot tell where the passkey will live, so neither route may be the only one offered.
    const shown = PHONE_STEPS_COPY.createSteps.join(" ")
    expect(shown).toMatch(/phone/i)
    expect(shown).toMatch(/security key/i)
  })

  it("never asks a user who is signing up for the passkey they signed up with", () => {
    const { createSteps, noPhone } = PHONE_STEPS_COPY
    expect([...createSteps, ...noPhone.createSteps].join(" ")).not.toMatch(
      /signed up with|holds your passkey/i,
    )
  })

  it("offers one control per route a laptop may take: the button's hint opens the prompt, the link opens the key variant", () => {
    expect(PHONE_STEPS_COPY.routes).toEqual([
      { hint: "hybrid", label: "Show QR Code" },
      { hint: "security-key", label: "Have a security key? Use it instead" },
    ])
    // The browser that cannot reach a phone has one route, so it gets one button.
    expect(PHONE_STEPS_COPY.noPhone.routes).toEqual([
      { hint: "security-key", label: "Create account with my security key" },
    ])
  })

  it("says what to do with the QR code before the prompt opens, and links the docs", () => {
    expect(PHONE_STEPS_COPY.title).toBe("Scan QR code to save the key on your phone")
    expect(PHONE_STEPS_COPY.subtitle).toBe(
      "This creates your account. One-time setup, about 20 seconds.",
    )
    expect(PHONE_STEPS_COPY.docsLink).toBe("How passkeys work on zk.money")
    const { noPhone } = PHONE_STEPS_COPY
    expect(noPhone.title).toBe("Create account with your security key")
    expect(noPhone.subtitle).toBe("One-time setup. About 20 seconds.")
    expect(noPhone.note).toBe(
      "Your security key keeps the only copy of your passkey. A second key can't be added as a " +
        "backup, and there is no account recovery: lose the key, lose the wallet.",
    )
    expect(noPhone.models).toBe(
      "YubiKey 5 series keys are supported today (tested with a YubiKey 5 NFC). Another key may " +
        "fail only after it has saved a passkey, which you'd then need to remove yourself.",
    )
    // Nothing on the key-only sheet names a route this browser lacks, or promises a backup. The
    // way back to the phone is offered only where a phone route exists, so it is not in this list.
    const shown = [
      noPhone.title,
      noPhone.subtitle,
      noPhone.note,
      noPhone.models,
      noPhone.routes[0]!.label,
    ]
    expect(shown.join(" ")).not.toMatch(/scan|QR|phone|backed up/i)
    expect(noPhone.back).toBe("Use my phone instead")
  })

  it("says what a key means on the key sheet, and warns of nothing on the other variants", () => {
    const { note, models } = PHONE_STEPS_COPY.noPhone
    expect(note).toMatch(/only copy/)
    expect(note).toMatch(/second key/i)
    expect(note).toMatch(/no account recovery/)
    expect(note).toMatch(/lose the key/i)
    // A refusal names what it refuses, and a phone's passkey syncs with its account, so the phone
    // and local variants carry no warning before the prompt.
    const { title, subtitle, supported, local } = PHONE_STEPS_COPY
    const shown = [
      title,
      subtitle,
      local.title,
      supported.label,
      supported.title,
      ...supported.providers,
      supported.refused,
    ].join(" ")
    expect(shown).not.toMatch(/lose|recovery|refused|Bitwarden|Proton|LastPass|Windows Hello/i)
    // The allowlist admits the whole Yubico family and an unreported id, so another key is not
    // always refused; the line names the tested model and says "may".
    expect(models).toMatch(/YubiKey 5/)
    expect(models).toMatch(/may fail/)
    expect(models).toMatch(/remove/)
    expect(models).not.toMatch(/\bonly YubiKey/i)
  })

  it("lists the passkeys a creation admits, naming no refused manager", () => {
    expect(PHONE_STEPS_COPY.supported).toEqual({
      label: "Supported passkeys",
      title: "Works with",
      providers: [
        "iCloud Keychain",
        "Google Password Manager",
        "1Password",
        "YubiKey 5 security key",
      ],
      refused: "Other password managers aren't supported yet.",
    })
    // The key-only sheet names the one kind of key that works, and no manager it cannot use.
    expect(PHONE_STEPS_COPY.noPhone.models).toMatch(/YubiKey 5/)
    expect(PHONE_STEPS_COPY.noPhone.models).not.toMatch(/manager|iCloud|Google|1Password/i)
  })

  it("tells a laptop with a password manager's extension not to save there, on this computer only", () => {
    const { extension } = PHONE_STEPS_COPY
    expect(extension).toBe(
      "If a password manager pops up on this computer, don't save the passkey there. Choose " +
        "another device or hardware key if it offers one.",
    )
    // A password manager on the phone is accepted, so the line names this computer's.
    expect(extension).toMatch(/password manager.*this computer/)
    // "If": a manager that leaves the request to the browser shows nothing.
    expect(extension).toMatch(/^If /)
    // Closing a manager's window can end the whole sign-up.
    expect(extension).not.toMatch(/close/i)
    expect(PHONE_HELP_COPY.extensionTitle).not.toMatch(/phone|bluetooth/i)
  })

  it("the up-front in-app card names the problem and names no step", () => {
    const { title, line } = IN_APP_UP_FRONT_COPY
    expect(title).toBe("Passkeys don't work in this app's browser")
    expect(line).toBe("zk.money uses a passkey to create and open your account.")
    // The way-out block under the title says what to do; a title that said "open" would be wrong
    // where there is nothing to open.
    expect(title).not.toMatch(/open|tap|copy/i)
  })

  it("the update card says what zk.money supports, never what passkeys need, and a way out", () => {
    const { title, line, open, thenPage, thenLink, noUpdate, noUpdateLink } = UPDATE_CHROME_COPY
    expect(title).toBe("Update Chrome to continue")
    expect(line).toMatch(/doesn't support this version of Chrome\.$/)
    // The floor is a guess about web views, not a passkey floor: no claim that passkeys need it.
    expect(line).not.toMatch(/passkeys? (need|require)/i)
    expect(open).toBe("Update Chrome")
    expect(thenPage).toMatch(/open this page again/)
    expect(thenLink).toMatch(/the link you were sent again/)
    expect(noUpdate).toMatch(/open this page in another browser\.$/)
    expect(noUpdateLink).toMatch(/open the link you were sent in another browser\.$/)
    const { maybeBefore, maybeLink, maybeAfter } = UPDATE_CHROME_COPY
    const maybe = maybeBefore + maybeLink + maybeAfter
    expect(maybe).toBe(
      "If you're already in Chrome, update it from the Play Store and open this page again, or " +
        "use another browser.",
    )
    expect(upFrontCardCopy("update")).toBe(UPDATE_CHROME_COPY)
    for (const mode of ["leave", "leave-or-update"] as const) {
      expect(upFrontCardCopy(mode)).toBe(IN_APP_UP_FRONT_COPY)
    }
  })

  it("the laptop help card says what to check, and offers the key the steps sheet offers", () => {
    const { quick, slow, noPhone, windows, securityKey, link, question } = PHONE_HELP_COPY
    expect(quick.title).toBe("Create your passkey with your phone")
    expect(slow.title).toBe("Your phone didn't connect")
    // The laptop received nothing; whether the phone saved a passkey it cannot know.
    expect(slow.body).toMatch(/^Check that Bluetooth/)
    expect(slow.body).not.toMatch(/Nothing was saved/)
    expect(quick.body).not.toMatch(/Nothing was saved/)
    expect(quick.body).not.toMatch(/Bluetooth/)
    expect(noPhone.body).not.toMatch(/Bluetooth|QR/)
    expect(windows).toBe(
      'In the next prompt, choose "iPhone, iPad or Android device", not Windows Hello.',
    )
    expect(securityKey).toBe(PHONE_STEPS_COPY.routes.find((r) => r.hint === "security-key")!.label)
    expect(link.inviteKept).toBe("Your invite is kept.")
    expect(question.answers.map((a) => a.value)).toEqual([
      "no_phone",
      "no_bluetooth",
      "windows_hello",
      "phone_failed",
      "other",
    ])
    expect(question.answers.filter((a) => "windowsOnly" in a).map((a) => a.value)).toEqual([
      "windows_hello",
    ])
    // A drop-down's rows are read in one glance; none opens with "I" or "My".
    for (const { label } of question.answers) expect(label).not.toMatch(/^(I|My)\b/)
    expect(question.placeholder).toMatch(/optional/)
  })

  it("the sign-in sheet names one action and promises no device", () => {
    expect(SIGN_IN_SHEET_COPY.title).toBe("Sign in")
    expect(SIGN_IN_SHEET_COPY.continueLabel).toBe("Continue")
    expect(SIGN_IN_SHEET_COPY.cancelLabel).toBe("Cancel")
    // The browser's chooser lists whatever holds the passkey, so the sheet must not steer to one.
    expect(SIGN_IN_SHEET_COPY.subtitle).toMatch(/passkey/i)
    expect(SIGN_IN_SHEET_COPY.subtitle).not.toMatch(/phone|security key|this computer|QR/i)
  })

  it("the mismatch verdicts: the certain wrong key has no retry and points at Show passkeys; the weaker one keeps retry", () => {
    // The same copy would answer a retry; another device is picked in the browser's full chooser.
    expect(MISMATCH_COPY["wrong-key"].retry).toBe(false)
    expect(MISMATCH_COPY["wrong-key"].message).toMatch(/wrong key/i)
    expect(MISMATCH_COPY["wrong-key"].message).toMatch(/Show passkeys/)
    // The phone route is the QR code; the card says so, since the prompt's own labels do not.
    expect(MISMATCH_COPY["wrong-key"].message).toMatch(/phone \(scan the QR code with it\)/i)
    expect(MISMATCH_COPY["wrong-key"].message).toMatch(/security key/i)
    expect(MISMATCH_COPY["not-reproduced"].retry).toBe(true)
  })

  it("names the iOS floor and the two ways past it, and blames nothing else", () => {
    expect(IOS_FLOOR_COPY).toContain(`iOS ${IOS_PASSKEY_FLOOR} or later`)
    expect(IOS_FLOOR_COPY).toContain("Update iOS")
    expect(IOS_FLOOR_COPY).toContain("another device")
    expect(IOS_FLOOR_COPY).not.toMatch(/bug|extension|another browser/i)
  })

  it("names the Mac browser floors and the ways past them", () => {
    const message = new errors.PhoneUnreachableError().message
    expect(message).toBe(MAC_BROWSER_FLOOR_COPY)
    expect(message).toContain(`Safari ${MAC_SAFARI_FLOOR} or later`)
    expect(message).toContain(`Firefox ${MAC_FIREFOX_FLOOR} or later`)
    expect(message).toContain("Chrome")
    expect(message).toContain("Software Update")
    expect(REFUSAL_ROWS.PhoneUnreachableError!.title).toContain("Chrome")
  })

  it("offers security-key steps where no phone can be reached", () => {
    const { noPhone } = PHONE_STEPS_COPY
    expect(noPhone.createSteps).toHaveLength(2)
    // What the user is told to do may not name a route this browser lacks; the caption may still
    // explain why the phone is out.
    const todo = [
      noPhone.hero.title,
      ...noPhone.createSteps,
      ...noPhone.routes.map((route) => route.label),
    ].join(" ")
    expect(todo).toMatch(/security key/i)
    expect(todo).not.toMatch(/scan|QR|phone/i)
    expect(noPhone.caption).toMatch(/only copy/i)
    // Says what to do when the passkey is on a phone this computer cannot reach, rather than
    // claiming a key holds this wallet's key when it may not.
    expect(noPhone.caption).toMatch(/if a phone holds your passkey/i)
    expect(noPhone.hero.glyph).toBe("security-key")
  })

  it("names the device to fetch above the steps, for readers who skim", () => {
    expect(PHONE_STEPS_COPY.hero.glyph).toBe("phone")
    // The hero is the loudest line on the sheet, so it may not name one route when both are open.
    expect(PHONE_STEPS_COPY.hero.title).toMatch(/phone/i)
    expect(PHONE_STEPS_COPY.hero.title).toMatch(/security key/i)
  })

  it("picks the steps from what the browser said about reaching a phone", () => {
    expect(stepsCopyFor("no-hybrid")).toBe(PHONE_STEPS_COPY.noPhone)
    for (const reach of ["ok", "unknown", "below-floor"] as const) {
      expect(stepsCopyFor(reach)).toBe(PHONE_STEPS_COPY)
    }
    // A laptop that may not create on its own manager reads today's steps whatever it says.
    for (const creation of [
      { local: false, chromeTip: "apple" },
      { local: false, chromeTip: "gpm" },
      { local: false, chromeTip: false },
    ] as const) {
      expect(stepsCopyFor("ok", creation)).toBe(PHONE_STEPS_COPY)
      expect(stepsCopyFor("no-hybrid", creation)).toBe(PHONE_STEPS_COPY.noPhone)
    }
  })

  describe("the local variant", () => {
    // The rows as `laptopCreationFor` builds them.
    const macChrome = {
      local: true,
      os: "macos",
      row: "macChrome",
      managers: ["apple", "gpm"],
      withdrawn: [],
    } as const
    const edge = {
      local: true,
      os: "macos",
      row: "macEdgeBrave",
      managers: ["apple"],
      withdrawn: [],
    } as const
    const windows = {
      local: true,
      os: "windows",
      row: "windowsChrome",
      managers: ["gpm", "1password"],
      withdrawn: [],
    } as const
    const windowsEdge = {
      local: true,
      os: "windows",
      row: "windowsEdgeBrave",
      managers: ["1password"],
      withdrawn: [],
    } as const
    const safari = {
      local: true,
      os: "macos",
      row: "macSafari",
      managers: ["1password"],
      withdrawn: [],
      chromeTip: "apple",
    } as const

    it("offers its own manager first, then the phone, then the key, and drops the phone where none can be reached", () => {
      const copy = stepsCopyFor("ok", macChrome)
      expect(copy.routes.map((r) => r.hint)).toEqual(["client-device", "hybrid", "security-key"])
      expect(copy.routes[0]!.label).toBe("Continue")
      expect(copy.routes[1]!.label).toBe("Use my phone instead")
      expect(copy.title).toBe("Create your passkey")
      expect(copy).toBe(PHONE_STEPS_COPY.local)
      expect(stepsCopyFor("no-hybrid", macChrome).routes.map((r) => r.hint)).toEqual([
        "client-device",
        "security-key",
      ])
      expect(PHONE_STEPS_COPY.local.back).toBe("Back")
      expect(PHONE_STEPS_COPY.local.switchToLocal).toMatch(/this computer/)
      expect(PHONE_STEPS_COPY.local.switchToOnePassword).toBe("Have 1Password?")
      expect(PHONE_STEPS_COPY.local.unfinished).not.toMatch(/no passkey|wasn't saved/i)
    })

    it("tells a user without an extension where 1Password answers, by the row's system", () => {
      // On a Mac either surface returns key material: a word only where 1Password is alone.
      expect(localNoteFor(safari)).toBe(PHONE_STEPS_COPY.local.pickOnePassword)
      expect(
        localNoteFor({ ...macChrome, managers: ["apple", "gpm", "1password"] }),
      ).toBeUndefined()
      expect(localNoteFor(macChrome)).toBeUndefined()
      // On Windows and Linux only the extension does, so every row that lists 1Password says so.
      for (const creation of [windows, windowsEdge, { ...windows, os: "linux" } as const]) {
        expect(localNoteFor(creation)).toBe(PHONE_STEPS_COPY.local.installExtension)
      }
      expect(localNoteFor({ ...windows, managers: ["gpm"] })).toBeUndefined()
      expect(PHONE_STEPS_COPY.local.installExtension).toBe(
        "To use 1Password, install its browser extension and reload this page.",
      )
    })

    it("tells a user whose extension pops up where to save, in one short line that names no other manager", () => {
      // A row that lists 1Password, alone or beside others: save in its pop-up, dismiss the rest.
      for (const creation of [windows, windowsEdge, safari]) {
        expect(extensionLineFor(creation)).toBe(
          "If 1Password pops up, save the passkey there. Dismiss any other password manager.",
        )
      }
      // A row without it: dismiss the pop-up. The Supported passkeys tip names the managers.
      for (const creation of [macChrome, edge, { ...windows, managers: ["gpm"] } as const]) {
        const line = extensionLineFor(creation)
        expect(line).toBe(
          "If a password manager pops up, dismiss it and use your browser's own prompt.",
        )
        expect(line).not.toMatch(/1Password|Google|iCloud|refused/)
      }
    })

    it("after repeated refusals, points at the supported passkeys, or says why another route comes first", () => {
      // No row blames a pop-up: the browser's own prompt can have saved the refused passkey.
      for (const creation of [windows, macChrome]) {
        expect(repeatedRefusalLineFor(creation)).toBe(
          "A passkey zk.money can't use keeps being saved here. Pick one listed under Supported " +
            "passkeys.",
        )
      }
      // 1Password alone leaves no other manager to pick: the sheet opens elsewhere and says so.
      expect(repeatedRefusalLineFor(windowsEdge)).toBeUndefined()
      expect(PHONE_STEPS_COPY.local.steered.phone).toBe(
        "A passkey zk.money can't use keeps being saved here, so the phone comes first.",
      )
      expect(PHONE_STEPS_COPY.local.steered.key).toBe(
        "A passkey zk.money can't use keeps being saved here, so the security key comes first.",
      )
    })

    it("lists only the row's managers and the key as supported, and leaves the phone variant alone", () => {
      expect(supportedFor(windows).providers).toEqual([
        "Google Password Manager",
        "1Password",
        "YubiKey 5 security key",
      ])
      expect(supportedFor(windowsEdge).providers).toEqual(["1Password", "YubiKey 5 security key"])
      expect(supportedFor(safari).providers).toEqual(["1Password", "YubiKey 5 security key"])
      expect(supportedFor(edge).providers).toEqual(["iCloud Keychain", "YubiKey 5 security key"])
      expect(
        supportedFor({ ...macChrome, managers: ["apple"], withdrawn: ["gpm"] }).providers,
      ).not.toContain("Google Password Manager")
      expect(supportedFor({ local: false, chromeTip: "apple" })).toBe(PHONE_STEPS_COPY.supported)
      expect(supportedFor()).toBe(PHONE_STEPS_COPY.supported)
    })

    it("tips Safari and Firefox users with both ranges, bounded, behind a label", () => {
      expect(PHONE_STEPS_COPY.chromeTip.label).toBe("Chrome recommended")
      expect(PHONE_STEPS_COPY.chromeTip.title).toBe("Skip the QR code")
      expect(PHONE_STEPS_COPY.chromeTip.apple).toContain("macOS 15.7.5 or a later macOS 15")
      expect(PHONE_STEPS_COPY.chromeTip.apple).toContain("macOS 26.4.1 or later")
      expect(PHONE_STEPS_COPY.chromeTip.apple).toContain("no QR code")
    })

    it("tips another browser on Windows or Linux towards Chrome's own manager", () => {
      expect(PHONE_STEPS_COPY.chromeTip.gpm).toBe(
        "In Chrome, you can save the passkey in Google Password Manager with no QR code.",
      )
      expect(CHROME_REFUSAL_COPY).toBe(
        "Or sign up in Chrome and save it in Google Password Manager.",
      )
    })
  })

  it("names both routes when the wrong device answered", () => {
    expect(REFUSAL_ROWS.PhoneRequiredError!.title).toContain("security key")
    const unnamed = new errors.PhoneRequiredError()
    expect(unnamed.message).toBe(
      "Scan the QR code with the phone that holds your passkey, or plug in your security key.",
    )
    expect(unnamed.providerName).toBeUndefined()
  })

  it("tells an unnamed laptop sign-up where to create its passkey, since it has none yet", () => {
    const signUp = new errors.PhoneRequiredError({ ceremony: "create" })
    expect(signUp.name).toBe("PhoneRequiredError")
    expect(refusalFor(signUp)).toBe(REFUSAL_ROWS.PhoneRequiredError)
    expect(signUp.message).toBe(
      "To sign up on this computer, create your passkey on your phone or a security key. When you " +
        "try again, skip any offer from a password manager on this computer. If a QR code appears, " +
        "scan it with your phone. Or use your security key.",
    )
    // A password manager on the phone is accepted, so every one named is this computer's.
    for (const sentence of signUp.message.split(/(?<=\.) /)) {
      if (/password manager/.test(sentence)) expect(sentence).toMatch(/this computer/)
    }
    // A named provider keeps its own advice on a sign-up.
    expect(
      new errors.PhoneRequiredError({ ceremony: "create", providerName: "Bitwarden" }).message,
    ).toBe(new errors.PhoneRequiredError({ providerName: "Bitwarden" }).message)
  })

  it("tells a laptop sign-up which provider answered and how to get past it next time", () => {
    // 1Password is accepted on a phone, so the skip must be tied to this device and this attempt.
    const named = new errors.PhoneRequiredError({ providerName: "1Password" })
    expect(named.name).toBe("PhoneRequiredError")
    expect(named.providerName).toBe("1Password")
    expect(named.message).toMatch(/^1Password saved this passkey on this device/)
    expect(named.message).toContain(
      "a sign-up here needs a phone over a QR code, or a security key",
    )
    expect(named.message).toContain("When you try again, skip 1Password's offer on this device.")
    expect(named.message).toContain("If a QR code appears, scan it with your phone.")
    expect(named.message).not.toMatch(
      /must be on your phone|holds your passkey|Select|this computer/,
    )
    expect(refusalFor(named)).toBe(REFUSAL_ROWS.PhoneRequiredError)
  })

  it("points a Windows Hello answer at Windows' own prompt", () => {
    const windows = new errors.PhoneRequiredError({ providerName: "Windows Hello" })
    expect(windows.message).toMatch(/^Windows Hello saved this passkey on this computer/)
    expect(windows.message).toContain("choose another way to save it")
    expect(windows.message).toMatch(/phone/)
    expect(windows.message).toMatch(/security key/)
    expect(windows.message).not.toMatch(/holds your passkey|Select|skip/)
  })

  it("ties every skip or refusal in the named copy to this device", () => {
    for (const providerName of ["Bitwarden", "Windows Hello", "Google Password Manager"]) {
      const sentences = new errors.PhoneRequiredError({ providerName }).message.split(/(?<=\.) /)
      for (const sentence of sentences.filter((s) => /\bskip\b|\bnot\b/.test(s))) {
        expect(sentence).toMatch(/this device|this computer/)
      }
    }
  })

  it("tells an unsupported key from an unsupported manager", () => {
    // A key holder is told which keys work, a manager user which managers.
    const key = new errors.UnsupportedProviderError("security-key")
    expect(key.message).toMatch(/YubiKey 5/)
    expect(key.message).toMatch(/iCloud Keychain, Google Password Manager, or 1Password/)
    const manager = new errors.UnsupportedProviderError("manager", {
      providerName: "Bitwarden",
      keyOfferable: true,
    })
    expect(manager.message).toMatch(/^Bitwarden/)
    expect(manager.message).toMatch(/iCloud Keychain, Google Password Manager, or 1Password/)
    expect(manager.message).toMatch(/security key/)
    expect(manager.providerName).toBe("Bitwarden")
    // A caller that says a key cannot be offered gets no mention of one.
    const noKey = new errors.UnsupportedProviderError("manager", { keyOfferable: false })
    expect(noKey.message).toMatch(/^This passkey manager/)
    expect(noKey.message).not.toMatch(/security key/)
  })

  it("explains deletion nowhere in a message: the card's cleanup line does that", () => {
    const messages = [
      new errors.UnsupportedProviderError("security-key"),
      new errors.UnsupportedProviderError("manager", { providerName: "Bitwarden" }),
      new errors.SecurityKeyNoPrfError(),
      new errors.IncompleteCreationError(),
      new errors.LocalPasskeyRequiredError(),
    ].map((e) => e.message)
    for (const message of messages) {
      expect(message).not.toMatch(/delete|removed|YubiKey Manager|FIDO2|just made/i)
    }
    expect(new errors.LocalPasskeyRequiredError().message).toMatch(/this phone's own passkey/)
    expect(new errors.LocalPasskeyRequiredError().message).toMatch(/security key/)
  })

  it("the cleanup line names the fact, the link, and a bare anchor", () => {
    expect(LEFTOVER_PASSKEY_COPY).toEqual({
      line: "A passkey may have been saved.",
      link: "How to delete it",
      anchor: "leftover-passkey",
    })
    expect(LEFTOVER_PASSKEY_COPY.anchor).not.toMatch(/[#/]/)
  })

  it("the Apple floor link names the refusal and a bare anchor", () => {
    expect(APPLE_FLOOR_COPY).toEqual({
      link: "Why Apple Passwords is refused on this Mac",
      anchor: "save-somewhere-else",
    })
  })

  it("the Safari line blames the unread version, and names Chrome only where it still admits Apple", () => {
    expect(SAFARI_REFUSAL_COPY.version).toBe(
      "Safari doesn't report which macOS this Mac runs, so Apple Passwords can't be used here.",
    )
    expect(SAFARI_REFUSAL_COPY.chrome).toBe(
      `${SAFARI_REFUSAL_COPY.version} Chrome can use it on macOS 15.7.5 or a later macOS 15, ` +
        "or macOS 26.4.1 or later.",
    )
  })

  it("the extension advice sends a 1Password user from the Windows passkey window to the extension", () => {
    expect(EXTENSION_ADVICE_COPY.use).toBe(
      "If 1Password answered in the Windows passkey window, it can't give zk.money the key it " +
        "needs there. Use the 1Password browser extension's pop-up instead.",
    )
    expect(EXTENSION_ADVICE_COPY.install).toBe(
      "If 1Password answered in the Windows passkey window, it can't give zk.money the key it " +
        "needs there. Install or turn on the 1Password browser extension, reload this page, and " +
        "use its pop-up.",
    )
    // Advice, not a verdict: a refusal cannot always name what answered, so the line stays an "if".
    for (const line of Object.values(EXTENSION_ADVICE_COPY)) {
      expect(line).toMatch(/^If 1Password answered/)
      expect(line).not.toMatch(/system settings|autofill|accounts > passkeys/i)
    }
  })
})
