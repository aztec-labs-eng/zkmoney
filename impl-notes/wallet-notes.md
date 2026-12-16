# Wallet notes (c6-record-1)

## Decisions
- The card engine sits in front-core `engine/card/` (record bytes, card auth, Card API client, card session with Queries, recovery key, co-sign checks). The Vault calls sit in sdk `services/card/CardVaultService.ts`, the one module that names the Vault functions. Commands and views sit in wallet-features (`card/`, `flows/card/`) and web-wallet (`ui/card/`).
- The card part is a lazy getter on the session (`session.card`), built when the card tab reads it. The tab is a lazy route (`/card`). A Card nav entry is added to the side nav and the phone tab bar (not designed; proposed).
- Replace keeps the Vault, as design.md and the final contracts do (`add_card_cosigned` with `retire`). The Paper copy says "a new vault"; the copy here says "same vault".
- The card contracts' artifacts are fetched at run time from `VITE_CARD_ARTIFACTS_URL` (default `/card-artifacts`), not bundled (11 MB). Copy `vault-Vault.json`, `pca-PartnerCollateral.json`, `key_registry-KeyRegistry.json` there.
- `VITE_CARD_API_URL` sets the Card API (`PageConfig.cardApiUrl`). Without it the tab says cards are not available. `VITE_CARD_SIM_URL` shows the test panel; it posts only to `<sim>/sim/{purchase,settle,refund,attach-card}` (paths assumed).
- Recovery key: `HKDF-SHA256(msk, no salt, info "zkmoney-vault-recovery/v1")` mod n, per account. Vault seed domains are the ASCII of "vault-secret" and "vault-salt" (as card-contracts).
- Card auth: HKDF(msk, server salt, "zkmoney-card-auth/v1"); bind digest = sha256("zkmoney-card-bind/v1" || account32 || authPubKey65 || salt || nonce); the bind body also carries `nonce` (hex). Header signature is compact r||s, low-s, base64url.

## Assumptions about Card API shapes (services must match)
- Amounts: Vault amounts in token base units, transaction amounts in cents, decimal strings.
- /config adds optional `cardSystem` (note sender to register). `defaultCaps` in base units.
- Co-sign answers carry `keySlot` (default 1), add-card also `retire` (hex). Summary adds optional `exit {amount,payoutAt,paidOut}` and `pendingDeposits[{amount,availableAt}]`, `reasons` codes buffer, open_transactions, pending_deposit, shortfall, exit_requested, withdrawal_open.
- /notifications items: `{id, at, kind, cardId, data}`; kinds in `cardNotifications.copy.ts`.
- Decline reason codes: see `declines` in `card.copy.ts`.
- Shortfall items: `signedRecord {record, sig, keySlot}`.

## Platform workaround
- `origin/next` fails to build `@obsidion/l1-contracts` (missing Solidity test mocks). I copied the fixtures from `vendor/oxide/l1-contracts/test/` into `packages/l1-contracts/solidity/test/` and excluded them through `.git/info/exclude`. Nothing of it is committed.

## Not wired / limits
- Never run against the real Vault artifact or a local network: the sdk calls follow the final signatures and the e2e spike but are untested end to end.
- Passkey-change `set_cardholder` from the old account: the command and service exist (`setCardholder`), but the previous-account handle is not plumbed in. The recovery path (`recover`) is wired and shown in a banner when the cardholder is another account.
- The bell Task polls only after the card tab opened the card in this page load, so the wallet does not call the Card System for users who never open the tab.
- Tier 2 routes: the client has `tier2()` returning `card.unavailable`; the sheets show "not available" for disputes. Card number, phone wallet, documents and zkPassport have no screen beyond the KYC note.
- Phone and email change, fraud report: wired to the API.

## Headless e2e needs
Status: no headless runner exists yet. I built the card code to take its dependencies as ports, so a runner can drive it, but I did not write or run one.

What the wallet code calls, and what serve.ts must expose:
- `CardSession` (front-core `openCardSession`): needs `apiUrl` (CARD_API_URL), `fetch`, the account address, the account secret as 32 bytes (`userSecretKey`), a `PasskeySigner` (a P-256 key that signs a 32-byte challenge into `{signature, authenticatorData, clientDataJSON}`), the account instance JSON for bind, and a `QueryFactory` (`queries()` from front-core with `createPace()`).
- `CardVaultService` (sdk): needs an `ObsidionWallet` (PXE + node client), the user `ObsidionAccount`, a `TokenService` over the program token, the three artifacts (`vault-Vault`, `pca-PartnerCollateral`, `key_registry-KeyRegistry`), the constants `{token, pca, recordRegistry, cosignerRegistry, rateCap}`, and a `RegisteredTeeSigner`.
- Oxide two-pass signing: the wallet connects its signer with `loadTeeSigner(enclaveUrl, portal, l1Client)` (sdk `services/tee/teeOperation.ts`), which uses oxide-client `FleetSigner`: an HTTP endpoint `<enclaveUrl>/rpc`, the attestation it returns, and the portal's `TeeRegistry` on L1 (read over `l1RpcUrl`) that must list the enclave key. So serve.ts needs to expose the in-process LocalTeeSigner over HTTP at `enclaveUrl` with an attestation that the local `TeeRegistry` accepts (the oxide `MockNitroValidator` path), and give the portal address and L1 RPC URL. If that is too heavy, the alternative is a `RegisteredTeeSigner` object built in the runner from the same LocalTeeSigner: then serve.ts must run in the runner's process (the runner is imported by serve.ts, not the other way).
- Token: the wallet's Oxide pin differs from the repo's. The token artifact and its immutables (`portal`, `teeRegistry`, `maxNoteAmount`, name, symbol, decimals) must come from one build. `ObsidionWallet` reads them through its `tokenImmutables` source; give them in the JSON (`tokenImmutables`, `tokenArtifactPath`).
- Spend metadata: the user's notes need `ObsidionAccount.makeSpendMetadataResolver()`, so the account must be built through the wallet's account manager from `userSecretKey`, `userSalt` and `userSigningKey` (the JSON fields you listed fit).
- PXE: each PXE needs the Card System account as a note sender (`cardSystem` in /config) and the user registered in the Card System's PXE; both are your side. The wallet registers PCA and registries from the node (`node.getContract`), so they must be published instances.
- Node clock: the wallet reads L2 time for co-signature expiry (`latestChainSeconds`); keep mining a block about every 10 s.
- Runner outline (calls are in `flows/card/cardCommands.ts`; build a `CardFeature` with `openCard(host, artifactSource)` and `cardCommands(feature)` with a fake `host` for the page parts): unlock, apply, createVault, issueCard, addCard (publishes the instance first), then the sim purchase and clear, then withdraw.
