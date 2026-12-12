# Card integration notes (c4-settlement-1)

This file records each guess made while building the wallet side of the settlement-approach Card System. Nobody was available to answer, so each guess names what was chosen and why. Check the ones marked "check first" before the e2e.

## Guesses

### Chain and Vault

1. **Registration body has `constructorArgs`.** The brief lists `{vault, account, instance, keys, apiPk}`. The Card System's `registrationVerifier` also needs the twelve constructor values as `constructorArgs` (hex fields) to recompute the address. The wallet sends them. Check first.
2. **Decision (coordinator, replaces the earlier guess): the Vault deploys with `universalDeploy`, deployer zero.** Before the deploy transaction only the wallet knows the instance preimage (public keys and salt come from the MSK), so no other account can run the constructor first. The Card System gets the instance at registration, after the deploy, and reads `instance.deployer` from the body, so zero is fine there. The address depends on the MSK and the program values only, so a new account finds the old Vault from the MSK alone, and recovery keeps working. `deploy` sends from the account, which becomes the controller.
2a. **Recovery needs no previous account.** `recoverVault(newController)` finds the Vault from the MSK, keeps it for the session, and sends `recover` with the recovery key. The recovery form is on the set-up screen too, and in the screen that shows when the Card System is down.
2b. **Program versions.** `cardProgram.previous` is an optional list of earlier versions (registry, settlement account, rate cap, delays, caps), newest first. The top-level values are the current version. `find()` tries every version and every index 0 to 3, and a new Vault deploys under the current version. A change to any constructor value therefore does not hide an older Vault.
2c. **The Card System being down does not hide the Vault's controls.** The status and the chain limits load apart. With no status, the screen shows a notice, the independent withdrawal and recovery; both work on chain only.
2d. **Interrupted set-up.** `status()` answers a 401 by registering the Vault (idempotent) and asking again, so a deployed but unregistered Vault is registered on the next load.
2e. **One operation per transaction.** A withdrawal or exit of more than 3 chunks writes one operation for each batch of 3, in order. A failure part-way leaves the earlier batches sent and stops.
3. **Key derivation.** Each key is `keccak256(MSK ‖ utf8(label)) mod group`, the scheme of `oxideAccountKeys.ts`. Labels: `zkmoney-card/vault/<i>` (Vault secret key), `.../salt`, `.../api` (API Schnorr key), `.../recovery` (recovery Schnorr key). The card commitment salt uses `.../card/<cardId>`, so a new device derives it again. The brief's `<i>` labels name the Vault and the two Schnorr keys. The salt label is mine.
4. **Card provider name is `"rain"`.** `cardCommitment` hashes `provider:cardId`. The Card System sets `providerName: "rain"`. It is a constant in `cardWiring.ts`.
5. **Request signature path.** The wallet signs the route path (`/v1/me`), as the server reads it. A Card System behind a path prefix that the proxy strips works. One that keeps the prefix does not. `cardApiUrl` has its trailing slash trimmed.
6. **Vault token.** The Vault's token constructor value is the wallet's own token (`tokenService.tokenAddress`). The `cardProgram` config does not name a token.
7. **Units.** One token is one dollar, and one cent is `10^(decimals-2)` base units, with `decimals` from the token information. The Card System's `UNITS_PER_CENT` is `10^16` for 18 decimals, which matches.
8. **Exit chunks and withdrawal chunks.** The chunk limit for `exit` is `page.chain.currentTxAmountCap`, the cap of the active deployment. The co-signed chunks come from the Card System.
9. **Transaction batching.** One transaction holds at most `ACCOUNT_MAX_CALLS - 2 = 3` Vault calls (`publish_da` and the fee call take the other two). A withdrawal of more chunks goes in several transactions under one operation.
10. **Vault spend metadata.** The enclave resolver for the Vault's notes copies the paylink escrow's resolver: owner address preimage from the instance, nullifier hiding key from the Vault secret key. It does not refuse a zero `creationTxHash`, as the escrow's does. Check first: this path is not proven against a real enclave.
11. **PXE registration of the Vault** reuses `registerPaylinkContractWithKeys` (it patches the key store for one more contract with its own keys) and `registerSender` for the Vault and the operator account.
12. **Chain time and wall time.** `limits()` and `exit()` compare the Vault's `apply_at` values to the chain's latest block time. The HTTP `x-time` header uses the page clock.
13. **Artifact is slimmer.** `card_vault-CardVault.json` has no `file_map`, and each function has `debug_symbols: ""` (the loader needs a string). That makes it 3.2 MB, not 6.3 MB. Error messages from Noir asserts have no source lines.
13a. **"Is the Vault deployed" reads the node.** The wallet's `getContractMetadata` answers `unknown` for a private instance the PXE does not hold. So `isDeployed` computes the private initialization nullifier from the plan's instance and asks the node for its membership witness. A failed read throws, so the screen shows a retry, not a set-up.
14. **Fund and `onTxHash`.** `fund` passes `onTxHash` through `sendToken`'s `sendOptions`. It is not checked that `sendToken`'s path forwards it to `wallet.sendTx`. If it does not, the operation saves the hash after the send returns, not before.

### Config and screens

15. **`cardProgram` is a feature of the features document** (`config-client` `FEATURES`), not a profile field, so `page.config.features.cardProgram` carries it. Fields: `cardApiUrl, registry, settlementAccount, operatorAccount, rateCap, userChangeDelay, exitDelay, perTxnCap, perDayCap`. `operatorAccount` is the note sender to register. Amounts are decimal strings of base units, delays are seconds. The brief's `registry`, `settlementAccount`, `rateCap`, `userChangeDelay`, `exitDelay` and default caps are there. Check first: the config service that publishes features may need the same entry.
16. **The Card tab shows only where the profile has `cardProgram`.** The route `/card` always exists. Without a program it shows an "unavailable" notice. That is the profile's choice, not a stub.
17. **The identity proof is a test proof.** `testIdentityProof` returns `{valid: true, applicationHash, lastName: "Holder"}`, which the Card System's test double accepts. zkPassport is not built.
18. **The application hash** is `sha256(account:vault:termsAcceptedAt)` in hex, the formula in `card_api.ts`. The wallet passes it to the identity provider.
19. **Operation flow `card`.** Each card write is a user operation with flow `card` and `kind: "send"` for `wallet.sendTx` and the operation id. `OriginalFlowKind` has no card kind, and `send` was the least wrong. The new `card` flow has its own copy lines.
20. **The tab loads once and refreshes after each action.** There is no background poll of the application status or the Card System. The user presses Refresh. A Task with a Query would poll, but it was not built.
21. **Time in the screen.** `exit.ready` is computed in the client from chain time, so the screen does not read the clock.
22. **New phone icon `card.svg`.** The Card tab needs one. It is a simple card outline.

### Build and tests

23. **`origin/next` does not build `@obsidion/l1-contracts`.** Forge fails on missing test fixtures (`test/mocks/MintableToken.sol`, `test/fixtures/MockOutbox.sol`, more). Local workaround, none of it committed:
    - an untracked stub `packages/l1-contracts/solidity/test/mocks/MintableToken.sol` (does not fix the build);
    - stub ABI modules in the gitignored `packages/l1-contracts/src/abis/` (generated by a script in the scratchpad that reads `src/artifacts.ts`), so tests that import the L1 barrel load.
    Typechecks of other packages still print errors from `l1-contracts` and `app-client`. No error is in a card file.
24. **The integration test needs a fixture module.** See "Integration test" below.

## Not built

- Card number display (`POST /v1/card/secrets`): the client method exists and has no screen, because the provider's secure display needs the provider's key.
- Polling of the application status and the card status (see guess 20).
- Dispute forwarding: the Card System records the claim and does not forward it either.
- 3-D Secure notifications.
- A card-tab test with a real PXE and node. None ran here: no local Aztec network was started.

## Integration test

`packages/wallet-features/test/e2e/cardClient.e2e.ts`, run with `pnpm test:e2e` in `packages/wallet-features`. It is skipped unless `CARD_E2E_API_URL` and `AZTEC_NODE_URL` are set. When they are set it also needs `CARD_E2E_FIXTURE`, the path of an ES module that exports `setup(): Promise<CardE2eFixture>` (the type is in the test file). The fixture owns what the test cannot make: the account with a funded balance on the program's token, the enclave signer registered on that token, the master secret, the program values, a way to step the Card System, and a way to move chain time.
