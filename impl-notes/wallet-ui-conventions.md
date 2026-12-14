# Wallet UI conventions for the card feature

Paths are relative to `packages/`. Read from `origin/next` at 3c3167e28e. `wallet-architecture.md` (in `internal-docs/conventions/`) wins over this file. Agents must not edit it.

## Layering and rules to obey

- Chain: core -> contracts -> sdk -> front-core -> wallet-features -> web-wallet. Import only downward.
- Contract calls and on-chain types go in `sdk` (`sdk/src/card/`, the no-React "core" module). Stores, Services, Queries, HTTP clients go in `front-core`. Screen flows, selectors, copy, `use*.ts` hooks go in `wallet-features`. Views go in `web-wallet`.
- No module-level state, no singletons, no event emitters, no timers in components (use a live Store or Task). Time comes from `page.now`.
- Amounts are `bigint` base units end to end; format only in a view. Never `parseFloat`/`toFixed`.
- A component folder holds `X.tsx`, optional `X.module.css`, `X.copy.ts`. No user-facing text inside a component. No barrel `index.ts`. Feature words go in `wallet-features/src/<feature>/*.copy.ts` and are filled with `fmt`.
- Copy: US spelling; "funds", not "money"; copy default-exports a literal object; placeholders are `{name}`; mark new strings `// Proposed copy, pending review.`
- Prettier: double quotes, no semicolons, trailing commas, 100 columns. Markdown is not hard-wrapped.
- Sdk imports use `.js` suffixes (`"../../obsidion/ObsidionWallet.js"`). front-core and wallet-features import without suffix.
- Persistent data uses the `Database` (SQLite/OPFS) through `persistentStore`; never `localStorage`. Secrets must not be stored.

## Export maps (how a new file becomes importable)

- `wallet-features/package.json`: `"./*": { source: "./src/*.ts" }`. Any `src/card/foo.ts` imports as `@obsidion/wallet-features/card/foo`. Copy files import as `.../foo.copy` (the `.ts` is implied).
- `sdk/package.json` exports only `.`, `./donation`, `./test`, `./backend`. To keep the card code out of the main bundle (NFR 39) add a subpath, same shape as `./donation`:
  `"./card": { "source": "./src/card.ts", "types": "./dist/card.d.ts", "import": "./dist/card.js", "require": "./dist/card.js" }` plus `src/card.ts` re-exporting `./card/index.js`.
- front-core exposes `@obsidion/front-core`, `/react`, `/headless`, `/opfs`, `/noir`.

## Routes, shell, lazy loading

- Route table: `web-wallet/src/App.tsx`. Authenticated routes sit inside `<Route element={<WalletGate />}>` (starts line ~609; `index` = `PortfolioScreen`, then `wallet`, `payments`, `savings` at line 623, `settings`, `activity`). Action-gated routes use `<Route element={<ActionGate action="..." />}>` (line 278; actions are listed in `wallet-features/src/actionGate.ts` `WalletAction`; add `"card"` there with a rule in the table at line 85 only if the gate needs name/claim/rail checks).
- Add: `<Route path="card/*" element={<Suspense fallback={null}><CardRoutes /></Suspense>} />` next to `savings`.
- Lazy pattern in `App.tsx` (lines 95-110): `const CardRoutes = lazy(() => import("./ui/card/CardRoutes").then((m) => ({ default: m.CardRoutes })))`. Dev-only chunks fold behind `import.meta.env.DEV ? lazy(...) : null`.
- Nav paths: `web-wallet/src/ui/shell/navPaths.ts` (`SAVINGS_PATH = "/savings"` ...). Add `CARD_PATH = "/card"`.
- Nav entries: `web-wallet/src/ui/shell/AppShell/AppShell.tsx`: `NAV` map at lines 129-138 (`{ label, icon, path }`, label from `AppShell.copy.ts` `copy.nav.*`), phone tab bar `NAV_TABS` at line 140 (5 items today: portfolio, wallet, savings, invest, activity), desktop `SideNav` built from `navItem(NAV.x)` at line ~408. Add `card` to `NAV`, show it in both only when the flag is on. Icons are names from `@obsidion/web-ds` `IconName` (e.g. `"wallet"`, `"coins-line"`); check `design-system/src/components/Icon.tsx` for a card icon.
- Feature flag: `web-wallet/src/config/features.ts` pattern: `export const cardEnabled = import.meta.env.VITE_CARD === "true"`. Card env (`test`/`prod`) and the three service URLs: `VITE_CARD_ENV`, `VITE_CARD_API_URL`, `VITE_CARD_LEDGER_URL`, `VITE_CARD_SETTLER_URL`, `VITE_CARD_SIM_URL` (sim only when env is `test`). Typings: `web-wallet/src/vite-env.d.ts` if present.
- Dev-only panels: `web-wallet/src/app/devRoutes.tsx` (`DevMock area=...`, route `dev/mock/<area>/:name?` registered under `{DevMock && ...}` in App.tsx, e.g. line 612). A card test panel (provider-simulator routes only) fits as a component rendered inside the card tab when `cardEnv === "test"`, not as a dev mock, because it needs the real session.

## Reaching the real session (MSK, signer, PXE, token, chain)

- In a view: `import { useSession } from "../../session/session"` (`web-wallet/src/session/session.ts:182`) returns `Session`. Take what is needed: `const { account, token, wallet, teeSigner, contractService, page, operations } = useSession()`. Views never use a Service directly; they read its status with `useStore(session.wallet, serviceStatus)`.
- Master secret (MSK): `await session.page.auth.getSecretKey()` returns `Fr | undefined` (used in `wallet-features/src/flows/sessionFront.ts:833`). The type is `AlphaAuthService` (`sdk/src/obsidion/alpha/auth`); `getAuthProvider()` gives the passkey provider. Never log or store it.
- Services in a flow command (code outside React): `const kit = await accountKitOf(session, signal)` from `front-core` (`engine/session/session.ts`, near line 540) gives `{ wallet, contractService, account, tokenService }`. Add the TEE signer with `await session.teeSigner.ready(signal)`; for a specific token use `session.page.chain.teeSignerOfToken(l2Token)` (`wallet-features/src/flows/pageChain.ts:339`).
- Wallet: `ObsidionWallet` (`sdk/src/obsidion/ObsidionWallet.ts`) has `.pxe`, `.node`, `.sendTx`, `getDefaultSendOptions(from)`. The signing passkey is the `account` (`ObsidionAccount`): every `sendTx` prompts the passkey itself.
- Token transfer (fund the Vault): `tokenService.sendToken(recipient: AztecAddress, amount: string, { useRawAmount: true, resolveSpendMetadata, operationId, kind, memo })` (`sdk/src/services/token/TokenService.ts:406`). `resolveSpendMetadata` comes from `account.accountManager.makeSpendMetadataResolver()`; copy the call from `wallet-features/src/flows/contacts/contactPayFlow.ts` or `sharePayFlow.ts`.
- Vault calls that move tokens (withdraw, complete_exit): use the `outerCall` operation of `buildTeeOperation` (`sdk/src/services/tee/teeOperation.ts:~445`, `Operation` type in `sdk/src/oxide/token/l2_operations.ts`). The template is `sdk/src/services/paylink/create/paylinkDepositSubmit.ts` (`prepareDepositSubmit`): `buildTeeOperation(ctx, sender, { tokenContract, signer, operations: [{ kind: "outerCall", interaction, authwits, additionalScopes: [vault.address] }], buildOperationCall, resolveSpendMetadata })` returns `{ batchCall, sendOpts }`; send through `ServiceBase.sendAndWait(initFn, mapResult, { sendOptions, operationId, kind })` (`sdk/src/services/ServiceBase.ts`). Max 5 entrypoint calls per tx (`ACCOUNT_MAX_CALLS`).
- Vault calls that move no tokens (set_caps, add_card, request_exit): plain `contract.methods.x().send(...)` through `wallet.sendTx` still needs `additionalScopes: [vault.address]`.
- Every user transaction must be an `Operation` (durable record, `session.operations`, `useOperations`); screens use `useCurrentOperation`, `OperationHandOff`, `useProvingOutcome` (see `web-wallet/src/ui/savings/MoveFundsSheet/MoveFundsSheet.tsx` imports at the top).
- Register the Vault contract in the PXE: `ensureContractRegisteredInPXE(wallet.pxe, wallet.node, address, async () => artifact)` (`@obsidion/sdk`, example in `front-core/src/oxide/oxideTokenContract.ts`); a Vault with keys from the MSK must be registered with its secret key (see `registerContractWithKeys` in the card repo's `pool/wallet.ts`; check `ObsidionWallet` for the equivalent).
- Database access for card state (cached card ids, cursors): `session.db` (a scoped `Database`), `persistentStore<T>(db, { prefix, version, id, load: "all" })` in `front-core/src/engine/store/persistentStore.ts`. Pending-caps timers read `page.now`.

## Screen flow convention

- `web-wallet/src/ui/parts/useScreenFlow.ts`: `useScreenFlow<I, F extends ScreenFlow>(inputs: I, open: (latest: () => I) => F): F`. `ScreenFlow = { start(signal: AbortSignal): void }`. `openedFlow(fire)` makes a one-shot flow.
- A flow lives in `wallet-features/src/card/*Flow.ts`: `memoryStore<State>(init)` + a pure `transition(state, event)` + commands (see `flows/identity/screenAttempt.ts`, `flows/contacts/contactPayFlow.ts`). The view reads `useStore(flow.state)` and calls commands. Pure selectors map `Summary` JSON to display values; they take `now` as an argument.
- Remote reads (card list, ledger summary, transactions) = `Query` via `session.page.query<[...], T>("cardSummary", { needs, when, load, poll })` (see `flows/*` examples with `"sponsoredRail"`); `poll` keeps NFR 20 (5 s) while a view subscribes.
- Errors: `WalletError` (`@obsidion/core/errors`) with a code, and `actionFailed` from `@obsidion/wallet-features/failureCode`; catalog in `wallet-features/src/errorCatalog.ts`.

## Design-system components (`@obsidion/web-ds`, `design-system/src/index.ts`)

- Balance hero: `BalanceHeroCard { amount: string; fraction?: string; caption?: ReactNode; captionTone?: "default"|"positive"; loading?; busy?; actions: HomeQuickAction[]; children? }`; `HomeQuickActionsRow`, `AmountChipRow` (25%/50%/Max chips).
- Buttons: `PrimaryGradientButton { title; buttonStyle?: "gradient"|"secondary"|"dark"|"danger"|"plain"; leadingIcon?; trailingIcon?; onClick; disabled; loading }`, `DestructiveActionButton { title; icon?; iconPosition?; onClick }`, `GradientToggle { isOn; onChange?; ariaLabel? }`, `PillButton`, `ChipButton`, `GlassCircleButton`.
- Rows/lists: `ListRow { title; subtitle: ReactNode; disabled?; leading?; trailing?; floatingTrailing? }`, `SettingsRow`, `ActivityListRow` (+ `statusBadgeStyle`, `StatusBadge`), `DetailRows (DetailRow[])`, `NumberedStepRow`, `ChecklistRow`, `StepTracker { label; progress; steps: {label; detail?; state: "done"|"current"|"todo"; tone?; failed?}[] }`, `NextSteps`, `GlassRowCard`, `TitledGlassRowCard`, `Card`, `Section`, `SectionHeader`, `EmptyState { icon?; title?; body? }`, `InfoBox`/`FactBox` (banners), `StatusPill`.
- Sheets: `SheetShell { hero?; title; lead?; children; primary?: {label,onClick,disabled,loading,style?}; secondary?; note?; footnote? }`, `FocusSheet { title; description?; focus; children; actions; onClose?; onBack? }` with `FocusAmount`, `ConfirmationSheetShell` (+ `...Header/DetailRow/PartyCard`), `SheetHead`, `SheetActions`, `SheetBoxes`. Web wrappers: `ui/parts/Modal`, `ui/parts/SheetHeader/SheetHeader`, `ui/parts/Warning`.
- Inputs: `TextField { value; onChange; label?; placeholder?; type?; inputMode?; autoComplete?; error?; trailing?; suffix?; valid?; onSubmit?; disabled? }`, `StepperField`, `SearchField`, `Checkbox`, `SegmentedControl<T> { options; value; onChange; ariaLabel; variant?; fill? }` (use as tabs), `TabBar`/`TabBarShell`/`TabConfig` (phone tab bar), `PageHeader`, `SecondaryPage`, `ScreenNavBar`, `TopNavBar`.
- Money helpers in `web-wallet/src/ui/parts/format.ts`: `parseAmount`, `decimalInput`, `usdAtomic`, `usdFigure`, `floorToCents`, `amountError`. Card cents are 1e16 base units (18 decimals): convert with `bigint` math only.
- Card art does not exist in the design system: build `CardArt` in `web-wallet/src/ui/card/CardArt/` (spec in `paper-design.md`).

## Template features

- `savings`: `wallet-features/src/savings/*` (copy, pure view helpers) + `wallet-features/src/flows/savings/*` (flows, hooks) + `web-wallet/src/ui/savings/*` and `ui/savingsAccount/SavingsScreen/SavingsScreen.tsx` (route screen) + `ui/savings/MoveFundsSheet/MoveFundsSheet.tsx` (amount sheet with operation hand-off, the model for "Add funds" and "Withdraw").
- `limits`: `wallet-features/src/limits/*` (pure facts + copy) and `ui/limits/*` (sheet).
- Tests live in `wallet-features/test/**` and `web-wallet/test/**`, `sdk/test/**` (vitest; `sdk` sandbox tests end in `.sandbox.test.ts` and run with `pnpm --filter @obsidion/sdk test:sandbox <path>`; the plain `pnpm test` of sdk forbids network, `test/setup/noNetwork.ts`).

## Recommended layout for the card feature

```
sdk/src/card.ts                         re-export of card/index.js (subpath ./card)
sdk/src/card/                           NO React, no copy (the "core" module)
  keys.ts          port of vault-client keys.ts (vaultSecretsOf, cardAuthKeyOf, cardCommitmentOf, withdrawMessageOf ...)
  cardAuth.ts      cardAuthHeader({ key, method, path, body, nowSec }): Promise<string>
  api.ts           createCardApi({ cardUrl, ledgerUrl, settlerUrl, fetch, now, key }) -> typed routes of api.md
  summary.ts       mapSummary(json): CardSummaryView (cents bigint, holds, pendingDeposits, caps.pending)
  vault.ts         VaultParams, vaultInstanceOf, deployVault, vault call builders (outerCall), recovery scan
  kyc.ts           interface KycProvider; testKycProvider (only when card env is "test")
  artifacts/vault-Vault.json            copy + source commit in impl-notes
  *.test.ts or sdk/test/card/*.test.ts  vectors from keys.ts; one independent hash check
wallet-features/src/card/
  card.copy.ts, apply.copy.ts, funds.copy.ts   words
  cardEligibility.ts, applyFlow.ts, setupFlow.ts, fundFlow.ts, withdrawFlow.ts, exitFlow.ts, capsFlow.ts, recoveryFlow.ts
  cardSelectors.ts   pure: summary -> hero figures, holds with reasons, decline reason words, caps pending
  useCard.ts         hooks reading the Query/flows (wallet-features/src/flows/ style)
web-wallet/src/ui/card/
  CardRoutes.tsx     default lazy chunk: <Routes> for card/, apply/, setup/
  CardScreen/ (CardScreen.tsx, .module.css, .copy.ts)   details + lock/replace + transactions
  CardArt/, ApplyScreen/, SetupScreen/, FundSheet/, WithdrawSheet/, CapsSheet/, TransactionSheet/,
  CardNumberSheet/, ExitSheet/, RecoveryScreen/, SimPanel/ (test env only; /sim/* routes only)
web-wallet/src/ui/shell/navPaths.ts, AppShell.tsx/.copy.ts   CARD_PATH, nav entry behind cardEnabled
web-wallet/src/config/features.ts    cardEnabled, card env and URLs
scripts/card-e2e.ts (or sdk/test/card/card.sandbox.test.ts)   headless e2e on the sdk core module only
```

## Blockers and traps seen while reading

- `pnpm bootstrap` fails on `origin/next` at `@obsidion/l1-contracts` (missing `solidity/test/mocks/MintableToken.sol`, then `test/fixtures/MockOutbox.sol` and more). The wallet worktree has an untracked stub for the first only. `sdk` build also needs `@obsidion/app-client` and `@obsidion/l1-contracts/deploy`. Use `tsc --noEmit` (sources via the `source` condition) and vitest (`resolve.conditions: ["source"]`) instead of building dist.
- `forge` is at `~/.foundry/bin`; add it to PATH for any script that builds l1-contracts.
- Paper has no spendable/holds/caps/recovery/number-reveal/decline-reason/independent-withdrawal artboards; see `paper-design.md`.
