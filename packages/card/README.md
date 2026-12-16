# @obsidion/card

The wallet's side of the Card System: the Vault calls, the card auth key, and the Card API client. It has no React and no DOM. The web wallet loads it when the user opens the card tab, and a node script loads it through `@obsidion/card/node`.

## Parts

| File | Job |
| --- | --- |
| `derive.ts` | Vault keys, salt, recovery secret and address from the account secret and an index. |
| `vault.ts` | `VaultService`: create and fund, deposit, add card, withdraw, request and finish exit, caps, cardholder, views. |
| `auth.ts`, `p256.ts` | Card auth key, bind challenge, request signature. |
| `api.ts` | `CardApi` (api.md) and `SandboxApi` (fake provider events only). |
| `client.ts` | `CardClient`: every wallet flow, built on the three parts above. |
| `words.ts` | Plain-words copy for decline reasons, blockers and statuses, and money formatting. |
| `artifacts/` | The Vault, Partner Collateral and card registry artifacts. They load with `loadCardArtifacts()`. |

## Token spends

A Vault call that spends tokens (`withdraw`, `finish_exit`) and the create-and-fund transaction use the wallet's two-pass Oxide send: `buildTeeOperation` with an `outerCall` operation, as the paylink does. The spend metadata of the Vault's notes comes from `vaultSpendResolver`.

The account entrypoint holds 5 calls. The create transaction holds the deploy call, at most 2 transfers, `publish_da` and the fee call. A larger first amount goes in with further `deposit` transactions of up to 3 transfers each.

## Wire formats (decisions where api.md is silent)

- Card auth key: `int(sha256("zkmoney-card-auth" || secret_32be || salt_bytes)) mod (n - 1) + 1`. `salt_bytes` is the hex value of `serverSalt` when it is hex, else its UTF-8 bytes.
- Request signature: ECDSA P-256 over the 32-byte digest itself (no second hash), `r || s`, low `s`, base64url.
- Bind challenge: `sha256("zkmoney-card-bind" || account_32be || pub.x || pub.y || nonce_bytes (hex))`. The WebAuthn assertion signs `authData || sha256(clientDataJSON)` with ES256, as a passkey does.
- Bind body: keys, the instance preimage fields and the WebAuthn parts are `0x` hex strings.
- Bind and register bodies: `instance` is the contract instance as JSON by `jsonStringify`, and `privacyKeys` is `{ nhk, ivsk, ovsk, tsk, mspk, fbpk }` as hex (`wire.ts` of the card repo). The secret key is never sent.

## Use from node (the e2e run)

Build the package, then import the built entry. The aztec objects that you pass in must come from the wallet repo's own `node_modules`, so run the script from a folder of the wallet repo, or import the wallet's `@obsidion/sdk` by the same path.

```bash
cd /data/worktrees/obsidion-wallet/c6-record-3
pnpm build:sdk && pnpm --filter @obsidion/card build
```

```js
import { CardClient, SoftwarePasskey } from "/data/worktrees/obsidion-wallet/c6-record-3/packages/card/dist/node.js"

const card = new CardClient({
  chain, // { wallet: ObsidionWallet, account: ObsidionAccount, tokenContract, teeSigner, program }
  baseUrl: "http://127.0.0.1:23151", // the Card API
  accountSecret, // Fr
  passkey: new SoftwarePasskey(0x1234n), // a real passkey signer, or a software one on a dev account
})
await card.bind()
await card.apply({ kycProof: "dev-test-proof", phone: "+520000000000", email: "a@b.c", disclosuresAccepted: true })
const vault = await card.createAndFundVault(0, units)
const { cardId } = await card.issue(vault, vault.txHash)
await card.waitForActiveCard(cardId)
await card.addCard(vault, cardId)
await card.register(vault, false)
await card.withdraw(vault, units)
await card.requestExit(vault, units) // after the exit delay: card.finishExit(vault, units)
```

`program` is `{ token, registry, pca, unitsPerCent, maxTransferUnits, cardSystemSender? }` with `AztecAddress` values and `bigint` amounts. `cardSystemSender` is the Card System's L2 account. The client registers it as a note sender, so that the user's PXE sees the Vault's change notes.

## Tests

`pnpm test` runs the unit tests: derivation vectors against the card repo, card auth against Python vectors, request signing, the API client, the bind message and the words.
