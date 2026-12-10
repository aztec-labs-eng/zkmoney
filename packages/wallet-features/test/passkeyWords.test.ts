import type { ErrorCode } from "@obsidion/core/errors"
import { describe, expect, it } from "vitest"
import { codeCopy } from "../src/errorCatalog"
import { backupRefusals, managerNames, passkey, unnamedProvider } from "../src/errorCatalog.copy"
import { fmt } from "../src/fmt"

type Shown = readonly [ErrorCode, Readonly<Record<string, string>>, string]
type Parts = readonly [
  Readonly<Record<string, string>>,
  Readonly<Record<string, string | undefined>>,
]

/** Pieces join with one space, and a piece with no words drops out. */
const join = (...pieces: (string | undefined)[]) => pieces.filter(Boolean).join(" ")

const HOST = "wallet.test.zk.money"
const { gpm, proton, "1password": onePassword } = managerNames
/** The `managers` slot names each id's manager, the last after "or". */
const GPM_OR_1PASSWORD = [gpm, onePassword].join(" or ")
const GPM_OR_PROTON = [gpm, proton].join(" or ")

const [phoneLead, { cases: tails }, advice] = passkey["passkey.phoneRequired"]
const [deviceBound, deviceBoundTail] = passkey["passkey.deviceBound"]
const [laptop] = passkey["passkey.laptopRefused"]
const [creation] = passkey["passkey.creationIncomplete"]
const [noPrf, noPrfTail] = passkey["passkey.noPrf"]
const [provider, providerTail] = passkey["passkey.providerUnsupported"]
const [singleSalt, singleSaltTail] = passkey["passkey.singleSalt"]
const [phoneUnreachable, update] = passkey["passkey.phoneUnreachable"]
const [relatedOrigin] = passkey["passkey.relatedOrigin"]
const [existingBackup] = passkey["passkey.existingBackupRefused"]

const toManagers = fmt(tails.local, { managers: GPM_OR_1PASSWORD })
const bitwarden = fmt(advice.cases.bitwarden, { host: HOST })
const apple = fmt(laptop.cases.apple, { macosFloor: "15" })
const namedBitwarden = fmt(phoneLead.cases.named, { provider: "Bitwarden" })
const bitwardenUnsupported = fmt(provider.else, { provider: "Bitwarden" })

/** A backup refusal's parts as its screen reads them: the body is the fix, then the cleanup. */
const backupParts = (words: { title: string; fix: string; cleanup?: string }) => ({
  ...words,
  body: join(words.fix, words.cleanup),
})

const BACKUP_PARTS: readonly Parts[] = [
  [
    { kind: "provider", variant: "providerOverQr", provider: "Bitwarden" },
    backupParts({
      ...backupRefusals.providerOverQr,
      title: fmt(backupRefusals.providerOverQr.title, { provider: "Bitwarden" }),
    }),
  ],
  [
    { kind: "provider", variant: "provider", provider: "Bitwarden" },
    backupParts({
      ...backupRefusals.provider,
      title: fmt(backupRefusals.provider.title, { provider: "Bitwarden" }),
    }),
  ],
  [
    { kind: "provider", variant: "provider" },
    backupParts({
      ...backupRefusals.provider,
      title: fmt(backupRefusals.provider.title, { provider: unnamedProvider }),
    }),
  ],
  [
    { kind: "no-prf", variant: "noPrfWindows10", provider: "Windows Hello" },
    backupParts(backupRefusals.noPrfWindows10),
  ],
  [
    { kind: "no-prf", variant: "noPrfWindowsHello", provider: "Windows Hello" },
    backupParts(backupRefusals.noPrfWindowsHello),
  ],
  [
    { kind: "no-prf", variant: "noPrf", provider: "Bitwarden" },
    backupParts({
      ...backupRefusals.noPrf,
      title: fmt(backupRefusals.noPrf.title, { provider: "Bitwarden" }),
    }),
  ],
  [
    { kind: "no-prf", variant: "noPrfProton", provider: "Proton Pass" },
    backupParts({
      ...backupRefusals.noPrfProton,
      title: fmt(backupRefusals.noPrfProton.title, { provider: "Proton Pass" }),
    }),
  ],
  [{ kind: "key-no-prf", variant: "keyNoPrf" }, backupParts(backupRefusals.keyNoPrf)],
  [{ kind: "unverified", variant: "unverified" }, backupParts(backupRefusals.unverified)],
  [
    { kind: "other-credential", variant: "otherCredential" },
    backupParts(backupRefusals.otherCredential),
  ],
  [{ kind: "same-manager", variant: "sameManager" }, backupParts(backupRefusals.sameManager)],
]

/** Each passkey refusal's words for the data its thrower sets: every lead, tail and advice. */
const SHOWN: readonly Shown[] = [
  ["passkey.securityKeyRequired", {}, passkey["passkey.securityKeyRequired"]],
  [
    "passkey.phoneRequired",
    { variant: "local", tail: "local", managers: "gpm,1password" },
    join(phoneLead.cases.local, toManagers),
  ],
  [
    "passkey.phoneRequired",
    { variant: "local", tail: "phone" },
    join(phoneLead.cases.local, tails.phone),
  ],
  ["passkey.phoneRequired", { variant: "windowsHello" }, phoneLead.cases.windowsHello],
  [
    "passkey.phoneRequired",
    { variant: "windowsHello", advice: "bitwarden", host: HOST },
    join(phoneLead.cases.windowsHello, bitwarden),
  ],
  ["passkey.phoneRequired", { variant: "named", provider: "Bitwarden" }, namedBitwarden],
  [
    "passkey.phoneRequired",
    { variant: "named", provider: "Bitwarden", advice: "bitwarden", host: HOST },
    join(namedBitwarden, bitwarden),
  ],
  ["passkey.phoneRequired", { variant: "create" }, phoneLead.cases.create],
  [
    "passkey.phoneRequired",
    { variant: "create", advice: "bitwarden", host: HOST },
    join(phoneLead.cases.create, bitwarden),
  ],
  ["passkey.phoneRequired", {}, phoneLead.else],
  ["passkey.localPasskeyRequired", {}, passkey["passkey.localPasskeyRequired"]],
  [
    "passkey.deviceBound",
    { tail: "local", managers: "gpm,1password" },
    join(deviceBound, toManagers),
  ],
  ["passkey.deviceBound", { tail: "phone" }, join(deviceBound, tails.phone)],
  ["passkey.deviceBound", {}, join(deviceBound, deviceBoundTail.else)],
  [
    "passkey.laptopRefused",
    { kind: "apple", tail: "local", managers: "gpm,1password", macosFloor: "15" },
    join(apple, toManagers),
  ],
  [
    "passkey.laptopRefused",
    { kind: "apple", tail: "phone", macosFloor: "15" },
    join(apple, tails.phone),
  ],
  ...(["unnamed", "windows-hello", "not-local", "apple-withdrawn"] as const).flatMap(
    (kind): Shown[] => [
      [
        "passkey.laptopRefused",
        { kind, tail: "local", managers: "gpm,1password" },
        join(laptop.cases[kind], toManagers),
      ],
      ["passkey.laptopRefused", { kind, tail: "phone" }, join(laptop.cases[kind], tails.phone)],
    ],
  ),
  ["passkey.securityKeyNoPrf", {}, passkey["passkey.securityKeyNoPrf"]],
  ["passkey.creationIncomplete", { kind: "mislabelled" }, creation.cases.mislabelled],
  ["passkey.creationIncomplete", { kind: "unverified" }, creation.cases.unverified],
  ["passkey.creationIncomplete", { kind: "other-credential" }, creation.cases["other-credential"]],
  ["passkey.noPrf", { tail: "local", managers: "gpm,1password" }, join(noPrf.else, toManagers)],
  ["passkey.noPrf", { tail: "phone" }, join(noPrf.else, tails.phone)],
  ["passkey.noPrf", {}, join(noPrf.else, noPrfTail.else)],
  [
    "passkey.noPrf",
    { manager: "windows_hello", tail: "local", managers: "gpm,1password" },
    join(noPrf.cases.windows_hello, toManagers),
  ],
  [
    "passkey.noPrf",
    { manager: "windows_hello", tail: "phone" },
    join(noPrf.cases.windows_hello, tails.phone),
  ],
  ["passkey.noPrf", { manager: "windows_hello" }, join(noPrf.cases.windows_hello, noPrfTail.else)],
  [
    "passkey.noPrf",
    { manager: "proton", tail: "local", managers: "gpm,1password" },
    join(noPrf.cases.proton, toManagers),
  ],
  ["passkey.noPrf", { manager: "proton", tail: "phone" }, join(noPrf.cases.proton, tails.phone)],
  [
    "passkey.noPrf",
    { manager: "proton", tail: "protonApp" },
    join(noPrf.cases.proton, noPrfTail.cases.protonApp),
  ],
  // Google Password Manager has no lead of its own, so it reads the generic one.
  [
    "passkey.noPrf",
    { manager: "gpm", tail: "local", managers: "gpm,1password" },
    join(noPrf.else, toManagers),
  ],
  ["passkey.noPrf", { manager: "gpm", tail: "phone" }, join(noPrf.else, tails.phone)],
  ["passkey.noPrf", { manager: "gpm" }, join(noPrf.else, noPrfTail.else)],
  [
    "passkey.noPrf",
    { advice: "signInOnIos" },
    join(noPrf.else, noPrfTail.else, advice.cases.signInOnIos),
  ],
  [
    "passkey.providerUnsupported",
    { kind: "security-key", variant: "securityKey", tail: "local", managers: "gpm,1password" },
    join(provider.cases.securityKey, toManagers),
  ],
  [
    "passkey.providerUnsupported",
    { kind: "security-key", variant: "securityKey", tail: "phone" },
    join(provider.cases.securityKey, tails.phone),
  ],
  [
    "passkey.providerUnsupported",
    { kind: "security-key", variant: "securityKey" },
    join(provider.cases.securityKey, providerTail.else),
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
    join(provider.cases.protonSheet, fmt(tails.local, { managers: GPM_OR_PROTON })),
  ],
  [
    "passkey.providerUnsupported",
    { kind: "manager", provider: "Bitwarden", tail: "local", managers: "gpm,1password" },
    join(bitwardenUnsupported, toManagers),
  ],
  [
    "passkey.providerUnsupported",
    { kind: "manager", provider: "Bitwarden", tail: "phone" },
    join(bitwardenUnsupported, tails.phone),
  ],
  [
    "passkey.providerUnsupported",
    { kind: "manager", provider: "Bitwarden", tail: "managersOrKey" },
    join(bitwardenUnsupported, providerTail.cases.managersOrKey),
  ],
  [
    "passkey.providerUnsupported",
    { kind: "manager", tail: "managersOrKey" },
    join(fmt(provider.else, { provider: unnamedProvider }), providerTail.cases.managersOrKey),
  ],
  [
    "passkey.providerUnsupported",
    {
      kind: "manager",
      provider: "Bitwarden",
      tail: "managersOrKey",
      advice: "bitwarden",
      host: HOST,
    },
    join(bitwardenUnsupported, providerTail.cases.managersOrKey, bitwarden),
  ],
  [
    "passkey.providerUnsupported",
    {
      kind: "manager",
      provider: "Bitwarden",
      tail: "local",
      managers: "gpm,1password",
      advice: "bitwarden",
      host: HOST,
    },
    join(bitwardenUnsupported, toManagers, bitwarden),
  ],
  [
    "passkey.providerUnsupported",
    { kind: "manager", provider: "Samsung Pass", tail: "managersOrKey", advice: "samsungPass" },
    join(
      fmt(provider.else, { provider: "Samsung Pass" }),
      providerTail.cases.managersOrKey,
      advice.cases.samsungPass,
    ),
  ],
  [
    "passkey.providerUnsupported",
    {
      kind: "manager",
      provider: "Microsoft Password Manager",
      tail: "local",
      managers: "gpm,1password",
      advice: "microsoftPasswordManager",
    },
    join(
      fmt(provider.else, { provider: "Microsoft Password Manager" }),
      toManagers,
      advice.cases.microsoftPasswordManager,
    ),
  ],
  [
    "passkey.singleSalt",
    { tail: "local", managers: "gpm,1password" },
    join(singleSalt, toManagers),
  ],
  ["passkey.singleSalt", { tail: "phone" }, join(singleSalt, tails.phone)],
  ["passkey.singleSalt", {}, join(singleSalt, singleSaltTail.else)],
  // The whole words close the title with a full stop, then read the body.
  ...BACKUP_PARTS.map(
    ([data, parts]): Shown => [
      "passkey.backupRefused",
      data,
      join(`${parts["title"]}.`, parts["body"]),
    ],
  ),
  ["passkey.noWallet", {}, passkey["passkey.noWallet"]],
  [
    "passkey.phoneUnreachable",
    { variant: "floors", safariFloor: "26", firefoxFloor: "139" },
    join(fmt(phoneUnreachable.cases.floors, { safariFloor: "26", firefoxFloor: "139" }), update),
  ],
  ["passkey.credentialRotated", {}, passkey["passkey.credentialRotated"]],
  ["passkey.ambiguous", {}, passkey["passkey.ambiguous"]],
  [
    "passkey.relatedOrigin",
    { variant: "iosBelowFloor", iosFloor: "18.4" },
    fmt(relatedOrigin.cases.iosBelowFloor, { iosFloor: "18.4" }),
  ],
  ["passkey.relatedOrigin", {}, relatedOrigin.else],
  [
    "passkey.relatedOrigin",
    { bitwarden: "true", advice: "bitwarden", host: HOST },
    join(relatedOrigin.else, bitwarden),
  ],
  ["passkey.claimMismatch", {}, passkey["passkey.claimMismatch"]],
  ["passkey.envelopeUnopened", { reason: "unverified" }, passkey["passkey.envelopeUnopened"]],
  ["passkey.storedAddressMismatch", {}, passkey["passkey.storedAddressMismatch"]],
  ["passkey.existingBackupRefused", { kind: "sign-up" }, existingBackup.cases["sign-up"]],
  ["passkey.existingBackupRefused", { kind: "other-account" }, existingBackup.else],
  ["passkey.existingBackupRefused", { kind: "no-prf" }, existingBackup.else],
  ["passkey.existingBackupRefused", { kind: "unverified" }, existingBackup.else],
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
  "passkey.existingBackupRefused",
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

  it("asks a Proton Pass backup with no key for the app update the sign-up refusal asks for", () => {
    expect(backupRefusals.noPrfProton.fix).toBe(noPrfTail.cases.protonApp)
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
