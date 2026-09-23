---
title: Architecture model (LikeC4)
---

# Architecture model (LikeC4)

A runnable [LikeC4](https://likec4.dev) model of zk.money and Oxide as one system: the wallet clients and SDK, the wallet backend and L2 contracts, the Oxide L1 and L2 contracts, the Nitro enclave fleet, the relayer and resolver services, and the Aztec and Ethereum pieces they depend on. It is written for humans and agents who need to know which component does what, what state it owns, which interfaces it provides and requires, and how funds and fees move end to end.

Everything in the model was traced from code. Where a design document or a Notion page disagrees with the code, the model follows the code and the disagreement is listed below.

## Sources of truth

| Repository | Revision | Role in the model |
| --- | --- | --- |
| `obsidion-wallet` | this branch | Wallet clients, `@obsidion/*` packages, backend services, wallet L2 contracts. Links are relative paths into this repository. |
| `oxide` (main) | [`3fab04e`](https://github.com/aztec-labs-eng/oxide/tree/3fab04e6cb6f87f922bb4bcf201d177f3c563f9b) | Oxide contracts, circuits, enclave, services. Links are pinned to this commit. |
| `oxide` (wallet vendor pin) | [`6c0dabcb`](https://github.com/aztec-labs-eng/oxide/tree/6c0dabcb6c22fce444b61b7eb0f342e1d27cdc16) | What `vendor/oxide` points at. Elements that exist only here are tagged `#walletPin`. |
| Notion | zk.money protocol docs, Team Oxide, Projects | Design intent and planned work only. Anything sourced from Notion and not found in code is tagged `#planned` or `#proposal`. |

Linear was not reachable from the session that produced this model; the Linear projects named on the Notion pages (Swap on Withdrawal, High yield savings, Vaults) were not checked.

## Preview

From the repository root, with Node 20 or newer:

```shell
npx likec4@1.59 start docs/architecture
```

This opens the interactive viewer at `http://localhost:5173`. Click an element to see its description, owned state, links to source and metadata. Dynamic views have a diagram and a sequence variant (toggle in the viewer). The VS Code extension `likec4.likec4-vscode` gives the same preview plus go-to-definition on `.c4` files.

Other commands:

```shell
npx likec4@1.59 validate docs/architecture            # syntax, references, layout
npx likec4@1.59 format docs/architecture              # canonical formatting
npx likec4@1.59 export png docs/architecture -o /tmp/zkmoney-renders --flat --theme light
npx likec4@1.59 export json docs/architecture -o /tmp/model.json   # machine-readable model for agents
npx likec4@1.59 mcp docs/architecture                 # MCP server over the model
```

PNG export needs Playwright's Chromium (`npx playwright install chromium-headless-shell`). Renders are not committed; regenerate them from the sources.

## Layout

```
docs/architecture/
  likec4.config.json     project name and default styles
  specification.c4       element kinds, relationship kinds, tags (the notation)
  model/
    actors.c4            people, organisations, the four top-level systems
    zkmoney.c4           web and iOS wallets, PXE, sdk, front-core, core, backend, wallet L2 contracts
    oxide-l1.c4          OxidePortal and every periphery contract (both protocol generations)
    oxide-l2.c4          OxideToken, Broadcaster, the refund and resolver circuits
    oxide-enclave.c4     Nitro enclave, tee-proxy, tee-router, tee-registrar
    oxide-services.c4    relayer, resolver service, observer, snapshot service, deploy tooling, manifest, oxide-client
    aztec.c4             Aztec Registry, Rollup, Inbox, Outbox, FeeJuicePortal, node, prover
    ethereum.c4          DAI, stablecoins, Curve, Uniswap, Chainlink, EntryPoint, Pimlico, Flashbots, ENS, OFAC, Predicate, AWS Nitro
    planned.c4           custom executors and extra portals that exist only in design
  flows/                 cross-system relationships plus one dynamic view per flow
    registration.c4      1. registration by deposit, 1b. golden ticket
    deposits.c4          2. self-generated SIPA deposit, 2b. CCIP-Read deposit, 2c. SIPA recovery
    withdrawals.c4       3. plain withdrawal (wallet pin), 3b. executor withdrawal (oxide main)
    withdraw-swap.c4     4. withdraw and swap, 4b. withdraw-and-X (design only)
    fees.c4              5. fee funding loop, 5b and 5c. who earns what
    migration.c4         6. frozen-portal exit, 6b. intra-rollup migration
    tee.c4               7. enclave registration and trust anchors
  views/static.c4        overview, layers, trust, generations, subsystem detail views
```

## Notation

Element kinds: `actor`, `system`, `subsystem`, `webapp`, `mobileApp`, `library`, `service`, `job`, `contract` (Solidity, amber), `l2contract` (Noir, indigo), `circuit`, `enclave` (red), `store`, `config`, `external` (grey).

Relationship kinds say how a connection behaves:

| Kind | Meaning | Line |
| --- | --- | --- |
| `calls` | synchronous call: RPC, HTTP, contract call | solid grey |
| `async` | event, log, poll or queue | dashed grey |
| `funds` | value transfer: ERC-20, fee juice, private note | solid green |
| `message` | Aztec L1 to L2 or L2 to L1 protocol message | dotted indigo |
| `sealed` | HPKE-sealed request to an enclave | solid red |
| `reads` | read-only query | dotted, open head |

Tags say where a component runs and how it is trusted: `#l1`, `#l2`, `#offchain`, `#onDevice`; `#privateExec`, `#publicExec`; `#trusted`, `#untrusted`, `#permissionless`, `#companyOperated`, `#custody` (holds user funds), `#feeSink`; `#sandboxOnly`, `#legacy`, `#planned`, `#proposal`, `#bindingsFree`; and the two generation tags `#walletPin` and `#oxideMain`.

Element descriptions follow one shape: what it owns (state), what it provides (entry points and who may call them), what it requires, and the constraints that matter (caps, replay keys, finality, failure behaviour). Metadata carries replay keys, test files and the wallet-pin difference where one exists.

## Views

| View | What it answers |
| --- | --- |
| Overview / System landscape | Who talks to whom at the system level. |
| Overview / L1, L2 and off-chain layers | Which components run on Ethereum, on Aztec, off chain, on the user device. |
| Overview / Trust and custody | Which components hold funds and which are trusted per the Oxide trust model. |
| Overview / Wallet pin vs oxide main | Exactly which contracts and paths differ between the two protocol generations. |
| Flows / 1 and 1b | Registration by deposit: NameClaim, registration SIPA, sweep, name and metadata writes, account deploy, remainder bridged. Golden ticket variant funded by a paylink. |
| Flows / 2, 2b, 2c | Deposits: self-generated address (web), CCIP-Read resolution (external senders, iOS), recovery of an unsweepable address. |
| Flows / 3 and 3b | Plain withdrawal as the wallet runs it today (Pool) and as oxide main runs it (executor). |
| Flows / 4 and 4b | Withdraw and swap through a SwapEscrow; the designed but unimplemented withdraw-and-X (savings, Aave, another L2). |
| Flows / 5, 5b, 5c | The fee loop from the portal cut to fee juice to sponsored batches; the complete ledger of who earns what in each generation. |
| Flows / 6 and 6b | Exit from a frozen portal (three refund flows plus pre-freeze withdrawals) and the live-portal intra-rollup migration. |
| Flows / 7 | Enclave registration and the trust anchors every client checks before sealing a request. |
| zk.money / ... | Clients, web feature modules, SDK and oxide-client, backend, L2 contracts. |
| Oxide / ... | L1 core, L1 SIPA family, L1 registries, L2 and circuits, enclave fleet, services, relayer internals, manifest consumers. |

## Two protocol generations

The wallet vendors oxide at `6c0dabcb`. Oxide main merged its `next` branch after that pin (`96e1f61`, "Merge next into main", plus follow-ups). The merge changed the protocol the wallet integrates with:

| Area | Wallet pin `6c0dabcb` (`#walletPin`) | Oxide main `3fab04e` (`#oxideMain`) |
| --- | --- | --- |
| SIPA sweep | `SIPA.sweep` calls `Pool.relayedDeposit`, the Pool pays the 0.25 DAI fee to the relayer and forwards the rest to the portal | `SIPA.sweep` pays the fee itself and calls `OxidePortal.deposit` directly; `DepositSubsidy.sweepForSubsidy` adds a gas subsidy |
| Withdrawal message | `withdraw(recipient, amount, processorTip, proverTip, randomness)`; L2 `withdraw(from, l1_recipient, amount, processor_tip, prover_tip, meta, nonce)` | `withdraw(executor, userPayloadHash, amount, proverTip, randomness)`; L2 `withdraw(from, executor, user_payload_hash, amount, prover_tip, meta, nonce)` |
| Finalization | relayer submits `Pool.processWithdrawals*`; the portal accepts only the Pool for tipped withdrawals and pays `processorTip` through the Pool and `WithdrawalSubsidyManager` | relayer submits `OxidePortal.withdraw` through `OperationExecutor`; the portal hands the net amount to `PlainWithdrawalExecutor`, which pays the recipient, the relayer tip and asks `WithdrawalSubsidy` |
| Prover tips | `Pool.processProverClaims` | `OxidePortal.claimProverTips` plus `ProverSubsidy` |
| SIPA discovery | `SIPABroadcaster.broadcast_sipa` creates a `SIPANote`; the wallet embeds a Balance-conditioned deploy-and-sweep L1 operation in the same call | `Broadcaster` carries L1 operations only; `OxideToken.notify_sipa_recipient` emits a `SIPA` event; the resolver watcher broadcasts an Immediate sweep after funding |
| Relayer | `@oxide/atlatl-oxide` withdrawal processor | Atlatl deleted; withdrawals are generic MessageInOutbox operations |

The manifest field `withdrawalProtocol: legacy | l1-operation` marks which generation an entry speaks. The wallet SDK still builds the pin-era shapes and must change to consume oxide main.

## Where documents and code disagree

Wallet documentation:

- `docs/fees/fpc.md` and `docs/deploy-runbook.md` describe an ERC-4337 paymaster and bundler in account-service; account-service now serves only `/domain/*` (NameClaim, SignedTerms, golden ticket). The account deploy and passkey install happen inside the relayer-paid registration sweep.
- `docs/bridge/withdrawals.md` says the swap escrow args ride `Withdraw.meta`; the sponsored withdrawal path drops `meta`, so a chain-only rebuild of a swap record has no args.
- `docs/bridge/withdrawals.md` and `docs/bridge/sipa-deposits.md` cite oxide `af3f5e9` and `5e839cd` as the committed pin; the pin is `6c0dabcb`.
- `docs/mobile/*` describe onboarding through account-service; the iOS wallet refuses to start a registration and its address-update path calls routes that no longer exist.
- `CLAUDE.md` says the sandbox relayer runner sweeps SIPAs; `packages/backend/oxide-relayer/run.sh` says the resolver service does.

Oxide design documents (checked against oxide main):

- `withdraw_and_execute.md` describes a thin `relay()` wrapper and an executor with `target`, `callData`, fallback redeposit and `minGas`; the code has `OperationExecutor.execute` and only `PlainWithdrawalExecutor`.
- `oxide.md` says the owner renounces PCR0 approval after bootstrap; no such function exists (only OZ `renounceOwnership`, which would also remove the owner force-freeze).
- `l1_user_account_management.md` says the version deploy allowlists the FPCFunder as registration beneficiary and the manifest publish refuses otherwise; no deploy step calls `addBeneficiary`.
- `l1_user_account_management.md` describes an UpdateMetadata SIPA and a `depositFeeStore` on resolver operators; neither exists in `src`.
- `relayer.md` says Balance-conditioned operations relay unfunded SIPAs; the resolver watcher on main broadcasts Immediate after funding (the wallet at the pin does use Balance).
- `fpc_funding.md` says the withdrawal cut is taken after the processor tip; the portal on main has no processor tip.
- `multi_token_enclave.md` is marked not implemented, and the enclave image still bakes one portal and one token.
- Notion "zk.money System Components" describes TRM screening and a `fees` backend; the code screens against the OFAC SDN list and optionally Predicate, and there is no `fees` service.

## Unresolved questions

1. When does the wallet re-pin to the executor-based protocol, and which staging and production manifest entries are `legacy` versus `l1-operation` today?
2. Where does the registration fee go on staging and production? The wallet asks for beneficiary id 1 (intended to be the FPCFunder) and falls back to the newest allowlisted id, but no deploy step adds the FPCFunder to the allowlist.
3. What is the live `FPC_FUNDING_CUT` per environment? The wallet docs say 0.25 DAI on funded tiers, the forge default is 0.10 DAI, and the deploy reads it from the env profile.
4. Is the dropped swap-on-withdraw `Withdraw.meta` a known gap? Without it a device restored from chain data cannot recover or re-run a swap escrow.
5. The golden-ticket burn attaches no withdrawal broadcast. Under `withdrawalProtocol: l1-operation`, which relayer finalizes it?
6. How long does an old enclave fleet stay online after a new portal label, and is that recorded anywhere clients can read? Old portals cannot be exited without their own fleet.
7. The web wallet has no frozen-portal exit and `packages/recovery-kit-web` is a scaffold. Is the recovery kit expected before the first inter-rollup migration on web?
8. Is the relayer `epoch-proofs` mode deployed anywhere? Prover tips are zero on plain withdrawals and 1 DAI on golden tickets, but no default relayer claims them.
9. Is `TeeRegistry.sol` (unused, undeployed) the intended home of TEE state for the multi-token enclave, or dead code?
10. USDS deposits and withdrawals (Notion "DAI / USDS SIPA to Portal") are not in code; the SIPA swaps only USDC and USDT through Curve. Is USDS still planned?
11. Which withdraw-and-X target comes first (savings, Aave, another L2), and does it need the multi-asset portal and enclave work described in "Multi-token and Vault deposits"?
12. Is the iOS wallet still a supported client for these flows? It cannot register, has no production fee payer, and calls removed backend routes during migration.

## Out of scope

XMTP messaging, paylink internals other than the L1 claim path, analytics, the design system, mobile UI and native module internals, and the launch campaign sites. The `docs/` index links the documents that cover them.

## Maintenance

- When the vendor pin moves, update the `6c0dabcb` links and re-tag or delete the `#walletPin` elements and relationships.
- When oxide main moves, update the `3fab04e` links; the model describes behaviour, so only conceptual changes need edits.
- Run `validate` and `format` before committing. Keep one dynamic view per end-to-end flow and one static view per subsystem.
