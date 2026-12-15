import assert from "node:assert/strict"
import { test } from "node:test"
import { isPasskeyRefusal } from "../../dist/errors/index.js"

test("the policy's refusals and the claim's mismatch are passkey refusals", () => {
  for (const code of [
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
  ])
    assert.equal(isPasskeyRefusal(code), true, code)
})

test("the sign-in's own failures and other passkey codes are not", () => {
  for (const code of [
    "passkey.envelopeUnopened",
    "passkey.storedAddressMismatch",
    "passkey.tabWedged",
    "passkey.setUnread",
    "unknown",
    undefined,
  ])
    assert.equal(isPasskeyRefusal(code), false, code)
})
