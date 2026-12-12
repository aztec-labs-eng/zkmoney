/**
 * Writes `card-vectors.json`: the keys, hashes and signature that the wallet and the Card System services must agree
 * on. Run `pnpm exec tsx test/card/generateCardVectors.ts` from `packages/sdk`. A Python check of the secp256k1 parts
 * (`verifyVectorsWithPython.py`) runs after it.
 */
import { writeFileSync } from "node:fs"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  applicationHash,
  applicationMessage,
  cardHash,
  claimMessage,
  sessionMessage,
  cardMessage,
  deriveRecoverySecretKey,
  deriveVaultNullifierSalt,
  deriveVaultSalt,
  deriveVaultSecretKey,
  k1KeyHash,
  k1PublicKey,
  k1PublicKeyHex,
  providerIdField,
  recordMessage,
  recoveryMessage,
  signK1,
  txnHash,
  withdrawMessage,
} from "../../src/card/cardCrypto.js"

const hex = (f: Fr) => f.toString()
const dec = (v: bigint) => v.toString()
const msk = new Fr(0x1234567890abcdefn)
const vault = new Fr(0x2a2a2a2an)
const controller = new Fr(0x3b3b3b3bn)

const vaults = []
for (const index of [0, 1, 7]) {
  vaults.push({
    index,
    secretKey: hex(await deriveVaultSecretKey(msk, index)),
    salt: hex(await deriveVaultSalt(msk, index)),
    nullifierSalt: hex(await deriveVaultNullifierSalt(msk, index)),
  })
}

const recoverySecret = await deriveRecoverySecretKey(msk)
const recoveryPublic = k1PublicKey(recoverySecret)
const cardId = "card_0a1b2c3d"
const txnId = "txn_9f8e7d6c"
const cardH = await cardHash(1n, cardId)
const txnH = await txnHash(1n, txnId)
const record = {
  seq: 1_760_000_000_123n,
  authTime: 1_760_000_000n,
  debitTotal: 12_340_000_000_000_000_000n,
  creditTotal: 0n,
}
const withdraw = { amount: 5_000_000_000_000_000_000n, nonce: new Fr(77), expiry: 1_760_000_600n }
const card = { at: 1_760_000_000n, expiry: 1_760_000_600n }
const recovery = { newController: new Fr(0x4c4c4c4cn), expiry: 1_760_000_600n }

const claim = { controller: new Fr(0x5d5d5d5dn), expiry: 1_760_001_800n }
const sessionChallenge = "00ff.1760000300000.abcd"
const sessionVault = {
  vaultAddress: "0x2a2a2a2a",
  controller: "0x5d5d5d5d",
  vaultIndex: 0,
  encryptedKeys: "AAAA",
  instance: '{"address":"0x2a2a2a2a"}',
}
const applicant = {
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  birthDate: "1815-12-10",
  country: "GB",
}
const applicantHash = applicationHash(applicant)

const signingKey = 0xc0ffee0123456789n
const signingMessage = await withdrawMessage({ vault, controller, ...withdraw })
const sig = signK1(signingKey, signingMessage)
const signingPublic = k1PublicKey(signingKey)

const out = {
  note: "Computed by packages/sdk/test/card/generateCardVectors.ts. The secp256k1 parts are verified by Python `cryptography` (verifyVectorsWithPython.py). Poseidon2 values come from @aztec-labs/foundation and agree with Noir's poseidon2_hash.",
  checkedWith: "python3 cryptography (secp256k1 public key and signature)",
  msk: hex(msk),
  vaults,
  recovery: {
    secretKey: `0x${recoverySecret.toString(16).padStart(64, "0")}`,
    publicKey: k1PublicKeyHex(recoveryPublic),
    keyHash: hex(await k1KeyHash(recoveryPublic)),
  },
  ids: {
    card: cardId,
    txn: txnId,
    cardField: hex(providerIdField(cardId)),
    cardHash: hex(cardH),
    txnHash: hex(txnH),
  },
  messages: {
    vault: hex(vault),
    controller: hex(controller),
    record: {
      seq: dec(record.seq),
      authTime: dec(record.authTime),
      debitTotal: dec(record.debitTotal),
      creditTotal: dec(record.creditTotal),
      hash: hex(await recordMessage({ cardHash: cardH, txnHash: txnH, ...record })),
    },
    withdraw: {
      amount: dec(withdraw.amount),
      nonce: hex(withdraw.nonce),
      expiry: dec(withdraw.expiry),
      hash: hex(signingMessage),
    },
    card: {
      at: dec(card.at),
      expiry: dec(card.expiry),
      add: hex(await cardMessage("add", { vault, cardHash: cardH, ...card })),
      end: hex(await cardMessage("end", { vault, cardHash: cardH, ...card })),
    },
    claim: {
      controller: hex(claim.controller),
      expiry: dec(claim.expiry),
      hash: hex(await claimMessage({ vault, ...claim })),
    },
    session: {
      challenge: sessionChallenge,
      vault: sessionVault,
      withVault: hex(await sessionMessage(sessionChallenge, sessionVault)),
      challengeOnly: hex(await sessionMessage(sessionChallenge)),
    },
    application: {
      applicant,
      hash: hex(applicantHash),
      message: hex(await applicationMessage(applicantHash)),
    },
    recovery: {
      newController: hex(recovery.newController),
      expiry: dec(recovery.expiry),
      hash: hex(await recoveryMessage({ vault, ...recovery })),
    },
  },
  signature: {
    secretKey: dec(signingKey),
    publicKey: k1PublicKeyHex(signingPublic),
    message: hex(signingMessage),
    r_hi: dec(sig.r_hi),
    r_lo: dec(sig.r_lo),
    s_hi: dec(sig.s_hi),
    s_lo: dec(sig.s_lo),
  },
}
writeFileSync(new URL("./card-vectors.json", import.meta.url), `${JSON.stringify(out, null, 2)}\n`)
console.log("wrote card-vectors.json")
