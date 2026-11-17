---
title: The mobile app
---

# The mobile app

The mobile app is an Expo app for iOS that runs the web wallet's own code. The wallet's logic is a web page with no interface: the sdk, front-core and a full PXE, as the browser wallet runs them. The app loads that page into a web view that never shows, and draws its screens in React Native from what the page reports.

## Why the wallet runs in a web view

The PXE needs WebAssembly to simulate circuits, to hash, sign and prove with bb.js, and to keep its sqlite store. bb.js ships one WebAssembly build, which needs shared memory and worker threads. A web view runs all of it unchanged, so the app takes a new Aztec version when the web wallet does, with no native port of any Aztec package. That keeps the rule against copying `@aztec/*` logic. The app's one native piece of Aztec is its prover, which is barretenberg itself at a pinned commit ([Proving](#proving)).

React Native's JavaScript engine, Hermes, cannot host the PXE. Its WebAssembly support is [a preview](https://tmikov.blogspot.com/2026/02/webassembly-comes-to-hermes_01829874520.html) that interprets a module and has no shared memory, so bb.js does not load. Hermes also has no worker threads and no store the PXE can open. An iOS app's own process may not compile code at run time, so any JavaScript engine inside it would interpret WebAssembly. A web view's process compiles it.

Two things would reopen the choice: Hermes shipping WebAssembly with shared memory in a React Native release, or Aztec publishing bb.js and the ACVM for React Native. The app's screens reach the page only through the bridge, so another host would change no screen.

The earlier native app took the other path. It replaced each WebAssembly package with a native one, and every Aztec release meant porting them again. It was removed in [#1941](https://github.com/aztec-labs-eng/obsidion-wallet/pull/1941).

iOS runs a web view's content in a process of its own, so the PXE's memory does not count against the app's.

## The packages

| Package | What it is |
| --- | --- |
| `packages/mobile-engine` | The page. A workspace member, built with Vite against sdk and front-core. `src/app` composes the wallet, `src/platform` holds the web view adapters, and `src/protocol.ts` types the bridge. |
| `packages/mobile` | The Expo app. It is outside the pnpm workspace, with its own lockfile, so React Native stays out of the monorepo's install. `modules/wallet-engine` is its one native module, in Swift. In `src`, `views` holds a folder per view with its copy, when it has one; `logic` holds a folder per module of code with no UI (the engine client, and the rules and formatting the views use) with its copy and tests. |
| `packages/design/mobile` | The app's design system, `@obsidion/mobile-ds`: its tokens and React Native components, over [design-core](../conventions/design-core.md). It sits with the other design packages, but it is a member of the app's pnpm root, so React Native stays out of the monorepo's install. The app's Metro compiles it and resolves its imports from the app. |
| `packages/mobile-prover` | The build of [the native prover](./native-prover.md). A workspace member with no dependencies, which writes one framework per Aztec major version. |

The app takes two things from the page: its built `dist`, which `pnpm engine:sync` copies into the native module, and the types in `protocol.ts`, which the app's tsconfig maps by path. It takes the prover's built framework the same way, with `pnpm prover:sync`. At run time it imports no workspace package but design-core's dependency-free modules, which its design system imports from source. The app's README has [the steps to run it](../../packages/mobile/README.md#run-it-on-a-simulator).

## The bridge

The page and the app exchange JSON text, so neither side converts a value on the way.

- **State, from the page.** The page posts its whole `EngineState` each time it changes: whether the wallet is loading, ready or failed, which rollup it syncs and whether L1 confirmed it, where the PXE keeps its data, and whether the page can prove on several threads. Once an account signs in, the state adds its address, its name, its balance and whether each action may start. The balance is whole base units as decimal text, because the amount can exceed what a JSON number holds. The native module keeps the last state, for an app that starts listening after the page posted it.
- **Requests, from the app.** `EngineRequests` lists them, each with its params and its result: `blockNumber`, `signIn`, `signOut`, `createPasskey` ([Creating a passkey](#creating-a-passkey)), the four an account pays and asks with, `findTag`, `send`, `createPaylink` and `createRequestLink` ([Paying and requesting](#paying-and-requesting)), the three that keep its contact book, `addContact`, `renameContact` and `removeContact`, the four of the withdraw flow, `withdrawOpen`, `withdrawEvent`, `withdraw` and `withdrawClose` ([Withdrawals](#withdrawals)), the three that check a recipient, `resolveEns`, `screenAddress` and `checkAddress` ([Screening a recipient](#screening-a-recipient)), and the four of the move flow, `moveOpen`, `moveEvent`, `moveSend` and `moveClose` ([Savings](#savings)). A request never rejects: the reply is `{ ok: true, value }` or `{ ok: false, failure }`, where `failure` holds a `WalletError` code. A page that cannot answer, because it has not loaded or iOS ended its process, gives `wallet.notReady`.
- **Signatures, from the page.** To send a transaction the page asks the app for the signed-in passkey's signature over the transaction's hash, and the app decides whether to ask iOS ([Signing a payment](#signing-a-payment)).
- **New passkeys, from the page.** During a sign-up the user confirmed, the page asks the app to create a passkey, and to read its PRF once when the creation gave none ([Creating a passkey](#creating-a-passkey)).
- **Proofs, from the page.** An app built with the native prover installs a second handler, named for the prover's Aztec major: `zkmProverV6`. The page asks for the handler of its own Aztec version, sends it a transaction's steps and gets the proof back ([Proving](#proving)). Both cross as base64, because a web view's messages carry no bytes.

The page words each failure from the wallet's error catalog in front-core: the failure carries its code's words with their data filled in, or the catalog's generic words, and a screen shows them. A failure the app makes itself, when the page cannot answer or iOS cannot ask for the passkey, carries no words, so the app words it by its code. A passkey refusal is the exception: passkey-web words its refusals itself, so the failure carries the refusal's name and those words, and a screen shows them as they are. A failure's `detail` is debug text, and only a development build shows it.

In the page, `createEngine` builds the wallet as a front-core **Service** and derives the state as a **Store**, and `serve` puts both on the bridge. A failed boot retries with a backoff, because a phone loses its network often. The signed-in account is a second **Service**, its deposits and its transfer scan **Tasks**, and its balance a **Store** the scan writes. In the app, `createEngineClient` turns the native module into a store that a screen reads with `useSyncExternalStore`.

### A flow on the bridge

The page's `src/protocol.ts` joins the bridge's types, and each area types its own in a file of `src/protocol/`: `account.ts`, `payments.ts`, `contacts.ts`, `activity.ts`, `actions.ts`, `passkeyCreation.ts`, `recipient.ts`, `savings.ts`, `move.ts` and `withdraw.ts`. A new flow adds a file named after it, so two flows never edit the same lines. `protocol.ts` re-exports every file, and the app imports from it alone.

A flow crosses the bridge in two pieces:

- **One slice of state.** The flow's state is one serializable value in `EngineState`, or in its `account` when the flow belongs to the account, named after the flow, such as `withdraw`. The page computes it with a front-core **Selector** over its **Stores**, and the app draws it as it is. A screen reads where the flow stands from the slice, never from a reply.
- **One request, `<flow>Action`.** Its params name the action, as `{ action: "confirm" }`, with that action's own fields beside it. Its reply holds only what the state can't carry, such as a paylink's address, and `null` otherwise.

A flow that front-core drives through a **Coordinator**, such as the withdrawal, takes the Coordinator's events instead of actions. `withdrawOpen` opens it and replies with its `flowId`, `withdrawEvent` moves it, and `withdrawClose` ends it. A Savings move works the same way through `moveOpen`, `moveEvent` and `moveClose`. The app sends a typed amount once the user stops typing. The flow carries a `revision`, which the page raises on every change to it, and the event's reply is the flow as the slice then shows it. A reply and a state post reach the app by different routes, so either can arrive after a newer one: the app's engine client keeps the flow at the higher revision of the two in the slice, and screens still read the slice alone. A request for a flow that is no longer open fails, so a late event can't move the flow that replaced it. The events never sign: a Coordinator flow sends through a request of its own, such as the withdrawal's `withdraw` or the move's `moveSend`.

An action that sends a transaction asks for the passkey's signature, and `signedRequests` in `src/protocol/signing.ts` names it: `true` for a request whose every call signs, such as `send` or a Coordinator flow's send request, such as the withdrawal's `withdraw`, or the action that signs of a `<flow>Action` request. The app sends those through `requestSigned`, whose params type allows only that action. The build writes the same list beside the page as `signing.json`, and the native module reads it (`SigningPolicy.swift`): it opens a signing window only for a request the list names, and for an action request only when its params name that action, so the flow's other actions open none. A new signed flow adds its entry to the list and changes no Swift.

The state carries the bridge's version, `protocol`. The app compares it with its own (`PROTOCOL` in the app's `src/logic/engineClient/engineClient.ts`), and when they differ it says it can't run the wallet, as for a page bundled from another build. `ProtocolVersion` types both values, so raising it fails each side's typecheck until that side is raised too. Raise it for a change that an app built before it would misread, such as a removed or renamed field or request. A new optional field doesn't need it.

## The web view

`modules/wallet-engine` owns one `WKWebView` for the life of the process. Reloading the app's JavaScript makes a new native module, which takes over the same web view: a second page could not open the PXE's data while the first holds it.

- It serves the page from the app bundle at `zkm-engine://app/`, through a URL scheme handler. A page loaded from a file URL gets no response headers, and the page needs the cross-origin isolation headers to share memory between its proving threads. WebKit treats the scheme as a secure context, so the page has OPFS.
- It sits in the app's window, one point wide and almost transparent. WebKit suspends a web view that is in no window.
- It refuses every navigation away from its own origin, and hears messages only from the page's own main frame. WebKit gives a message handler to every frame.
- It asks for mobile content, so its user agent names an iPhone and bb.js applies its own iPhone memory settings. A desktop user agent gets a Mac's sizes, which exhaust a phone's memory ([why](../conventions/bb-ios-settings.md#why-it-exists)).
- Safari can inspect it only in a debug build. A debug build also writes the page's uncaught errors to the device log, marked `[wallet page]`, because a hidden web view has no console.
- When iOS kills the web view's process to free memory, the module tells the app the page has no state, and loads the page again. The PXE opens the data it saved.

The PXE's data is sqlite over OPFS, in the web view's own storage, named by the rollup the boot checks settle on. Beside it, a second sqlite database named the same way holds what the web wallet keeps on disk of each account: its transfers, links and deposits, how far each of their scans got, and its contact book. Each account's records sit under one prefix, `obsidion.<address>.`, shaped like a web wallet Session's namespace with the address for its id, and open through front-core's `openSessionCore` as the web wallet's do. A relaunch reads them back and scans only what is new, so a contact someone deleted stays deleted. A web view without OPFS keeps both databases in memory, and the state says so. Signing out deletes both.

The app is built for iPhone only. Nobody has run it on an iPad.

## The boot checks

The page runs the web wallet's checks before it opens the PXE's data. The rules are shared code, so one changes in one place. Each front builds its own L1 client and words its own refusals.

- **The profile's policy.** `assertProfilePolicy`, in `@obsidion/config-client`, refuses a profile with no Oxide deployment, a mainnet one that pins no deploy cut, and a dev or sandbox manifest on a durable network.
- **The rollup's identity.** The page reads the rollup's version and addresses from the profile's portal on L1, and asks the node for the same. `bootIdentity`, in front-core, judges the two reads: the node must agree with L1. When L1 gives no identity at all, the node's own answer stands in, because the node is always the build's own, and the state reports `identity` as `node`. The profile's rollup version must match too.
- **The pinned wallet.** The PXE's data is named after the rollup the check settled on, and the wallet takes that identity in place of the node's later answers.

A node or an L1 RPC that goes silent holds the boot for about 30 seconds. The node's read has that deadline in front-core, and the page's L1 client tries each of its two requests twice, for 7.5 seconds each. The L1 read has no deadline of its own: an RPC that answers and then stalls, or that asks the page to wait before a retry, holds the boot for longer.

A node, L1 RPC or profile that disagrees with L1 fails the boot with `config.invalid`. The L1 RPC is the profile's, or `VITE_L1_RPC_URL` when the build sets it.

The page leaves out what the web wallet does for cases the app does not have: a node or RPC the user set in Settings, a profile baked into the build for when the config service is down, and the zkJWT key comparison.

## Signing in

`signIn` takes a passkey's answer and opens the account it finds. Whoever asks the passkey picks the challenge and the wallet's two PRF salts, never the page. An account accepts a passkey's signature over a transaction's hash whatever domain it names, so a page that chose the challenge could have the passkey sign a payment.

The app asks in Swift (`modules/wallet-engine/ios/PasskeyPrompt.swift`). It picks a random challenge, asks iOS for a passkey of the build's domain with both salts, and hands the answer to the page's `signIn` itself, so the PRF outputs never enter the app's JavaScript. A release build refuses a `signIn` request that comes from that JavaScript.

The domain and the salts come from `passkey.json`, which the page's build writes beside the page: the domain from the web wallet's `VITE_PASSKEY_ENVIRONMENT`, and the salts from passkey-web's `prfSalts`. The app reads the file from its bundle, so Swift holds no copy of a salt. `pnpm engine:sync` refuses a page built for a domain that `app.json` does not name.

iOS shows its passkey sheet only for a domain whose `apple-app-site-association` file lists the app's ID under `webcredentials`, and that the app's entitlement names. That file gives the app full passkey authority over every account on the domain, as the related-origins file does for a web origin. Staging's domain, `staging.zk.money`, lists the app, and `app.json` names the domain. Production's, `auth.zk.money`, lists the app too, but `app.json` does not name that domain, so `pnpm engine:sync` refuses a page built for it. The sandbox's passkeys live under `localhost`, which no app can be associated with.

The page runs the web wallet's rule for a device that has never held the account (`src/app/signIn.ts`). The rules are passkey-web's and front-core's, and the page orders them:

1. Each PRF slot gives a candidate master key, behind passkey-web's gates on the answer.
2. The signature recovers to two possible public keys. The account a candidate predicts on Ethereum lists the keys installed on it. That list picks the passkey's key and gives the account's whole key set.
3. The Registry's record must name the address a candidate derives with that set. The account's name is the one the passkey carries, when it hashes to the name that record registered.

Only the passkey an account was created with derives its master key, so a backup passkey finds no account. An account registered only on a retired rollup finds none either. A refusal is passkey-web's own error, such as `NoWalletForPasskeyError`, worded for an iPhone.

The page then registers the account in the PXE. Its signer asks the app ([Signing a payment](#signing-a-payment)). A PXE holds one person's accounts: the signed-in account and, once it has rotated, the single-key accounts that pay its fees ([Paying and requesting](#paying-and-requesting)). When it lists any other account, from a sign-in on an earlier launch, the page deletes its data and boots the wallet again before it registers this one. The PXE lists an account once its registration finished. A page killed halfway through one leaves that account's keys unlisted, which this check cannot see: the PXE has no call that lists the keys it holds.

The master key stays in the page's memory, and nothing saves it between launches. A reload therefore signs the account out, though the PXE and the wallet database keep their data until the same account signs in again or another replaces it. `signOut` stops the PXE, deletes everything the page keeps on disk, every rollup's store included, and reloads the page. It needs no booted wallet. It reloads even when the delete fails, and its reply says which happened.

## The balance

A PXE that never held the account reads a balance of zero until it has three things. The page sets them up after a sign-in (`src/app/account.ts`):

- the token's immutables, read from its L1 portal and checked against the ones its bridge publishes (`portalTokenImmutables`, in front-core);
- the senders the account's notes are tagged by (`setupSipaDiscovery`);
- the account's swept deposits, which the PXE stores again from Ethereum. Storing one is a simulation and sends nothing. A deposit is stored on the token of the row it settled on, so a Savings deposit is stored too, though the state reports Main's balance alone.

A **Task** replays the deposits every minute with front-core's `scanSipaDeposits` and `claimSipaDeposits`. The transfer scan reads the balance, as the web wallet's does. The account builds it with front-core's `transferScan`, as a web wallet Session does, and exposes it with the balance **Store**, so `savingsLookup` can have each pass read a Savings share token beside Main ([Savings](#savings)). Each pass of front-core's `WalletSyncCoordinator` that scans reads Main's balance at the block it scanned to and stores it in the account's balance **Store** (`createBalanceStore`), in the account's scope of the wallet database. A pass skips while the chain's head stays where it was, for a minute at most. Front-core's `createBalances` and `selectHomeMain` turn the stored reads into the figure the state reports, so a figure above zero that an earlier launch stored shows at sign-in, with `updating: true` until this launch's first read lands. A payment spends from no such figure until then. A scan that rebuilds history before the first balance opens the boot sync. While it runs, the state's balance says `syncing`, and `progress` is the share of the pending swept deposits the replay has gone through, once it knows how many there are. The sync ends once the first balance and the deposits are in, three minutes after the first balance, or, when no balance lands, ten minutes after it opened. Meanwhile a stored figure stays hidden until a read lands, because it can be higher than what the account now holds, and the activity shows its skeleton, as the web wallet's does. The page reads no old versions, so it marks `oldVersionsRead` at sign-in and the sync does not wait on it. The moves' replay marks `movesReplayed`. `arriving` stays absent until the page follows funds on their way.

The state's balance says `complete: true` only while the last pass stored every deposit and the figure was read after the last one stored. It says `false` while a pass fell short, from the balance read a pass makes after storing deposits until that pass ends, and while a swept deposit has not reached L2, when the next pass comes after 15 seconds. The balance is read again after a deposit is stored and before `complete` turns true, so a complete figure never predates a stored deposit. The scan's first stored read marks the account's `firstBalance` **Milestone**, and the first pass that does not fall short marks `depositsReplayed`. The page's **Tasks** start at sign-in, over the account's Milestones.

The page publishes nothing. A deposit sent to the account's name waits at its address until a wallet publishes that address, which the web wallet does and this page does not. Once it is published and swept, the page's next pass stores it.

## Withdrawals

The page follows the account's withdrawals (`src/app/withdrawals.ts`). At sign-in it opens front-core's `withdrawalsSlice` through `openSessionCore`'s `slice`, so the withdrawals' **Store** opens after the balance's and ahead of the other Stores, as the web wallet's does. Its **Tasks** come from `withdrawalTasks`:

- the tracker, which follows each withdrawal until Ethereum releases it;
- at sign-in, front-core's `interruptedSweep`, which fails a withdrawal an earlier launch or a reload left before its burn's hash was saved, as it ends such a payment. One whose hash was saved stays for the tracker;
- a reorg pass every 30 seconds, which reopens a withdrawal or a payment whose transaction the chain took back, and then reads the balance again;
- the rescan, which rebuilds the account's past withdrawals from its own burn events on chain. It runs once per sign-in, after `firstBalance` and `depositsReplayed`. A sign-in that emptied the PXE and the wallet database gets the account's withdrawals back only this way. It rescans Main's token alone, where the web wallet also rescans the share tokens the account holds.

The account's activity lists each withdrawal, from its record in the Store (`src/app/activity.ts`). Front-core's feed builds the item, with its `pending` and `delayed`, and the page sends the record's phase, amount, recipient, destination chain and transactions, front-core's badge for the phase, and a failure in the error catalog's words. A group of legs lists as one withdrawal: its head's, with the group's worst phase, its sum and its wait. Ethereum's release links to Etherscan, and a local chain gives its hash alone.

The withdraw flow opens in the page (`src/app/withdraw.ts`). `account.withdraw` appears once the page has read what the network offers, and `methods` lists the routes beside a typed Ethereum address that receives DAI, which every network takes:

- `fresh`, when the network runs a swap stack and its Oxide deployment names every contract a fresh-address withdrawal reads. Testnet has no swap stack.
- `bridge`, the features document's Across chains that the token's bridge has an escrow factory for, each with a coin that Oxide delivers there. A features document the page can't read turns every feature off, so the flow offers no bridge until the next launch. The web wallet falls back to a document baked into its build instead.

The rules are the web wallet's (`freshAddressAvailability.ts`, and `bridgeOutChains` in `features/withdraw/bridgeOutQuote.ts`), so staging, which has no swap stack and whose features document names no feature, offers the typed address alone. `flow` is front-core's withdraw **Coordinator** with the page's own pieces: no Ethereum wallet, no analytics, and a failed burn's error worded as an `EngineFailure` in `flow.failure`. The account prices the burn through `withdrawQuotes`, front-core's quotes as the web wallet reads them: on the direct route the fee is the withdrawal executor's own fee and the fixed tips (`directQuote`), and a swap route is simulated on Ethereum (`swapQuotes` over `simulateSwapRoute`).

`flow.view` carries what the quote prices: `feeAtomic`, the whole fee, which comes out of From, and `receivedAtomic`, what lands, which is a swap's estimate for a coin other than DAI. While a new amount, gas share or tip is priced, `pricing` is true and `feeAtomic` is the last fee the route priced. The flow keeps its quotes read while it is open. A swap's simulation is read again every 30 seconds, and one older than 60 seconds is read again before a flow shows it. The reads stop while the app is in the background, since front-core's **Query** polls only while the page's `visible` store is true. That store reads `true` until the app's lifecycle reaches the page (#4055 on iOS, #4147 on Android). `flow.view.notice` says why the figures fall short, and the app words it as the web wallet does:

- `no-swaps`, when the coin picked is one the network can't swap to, so the flow withdraws DAI: "Swaps aren't offered on this network. Withdraw DAI instead."
- `quote-failed`: "Couldn't get a quote. Check the amount and try again."
- `fee-moved`, past the amount step, when the fee grew over the From typed: "The fee has changed and the amount no longer covers it. Go back and adjust the amount."

On the review, `flow.view.feeChanged` says a refresh moved the fee since the review opened, which the web wallet words "The fee changed. Check the new amounts before confirming." A review `withdraw` can't send yet says why in `flow.view.unsendable`, and `flow.view.valid` stays false: `swap`, for any route but DAI straight to Ethereum, since `withdraw` sends DAI straight to its recipient alone.

`withdraw` confirms the flow's review, and refuses one the view says can't be confirmed (`flow.view.valid`). It names the flow, not a plan: the page burns the plan it priced. The burn (`src/app/withdrawBurn.ts`) is the web wallet's sponsored burn, front-core's `burnContext` and `runSponsoredBurn` over `TokenService.exitToL1PrivateSponsored`. The ClaimFPC's `registered` rail pays its fee on every network, mainnet included, through the same `sponsor` and `sponsorMined` the account's payments use ([Paying and requesting](#paying-and-requesting)): a rotated account's fee payer pays it, and a burn that lands owes its ClaimFPC the refuel check. `burnContext` screens the recipient again before it seeds a record, as the web wallet's does, and a refusal the ClaimFPC gives fails the burn with the payment's `sponsorship.*` code. The page sends no swap yet, so it burns DAI straight to its recipient alone. That refusal is the one check at the top of `withdrawBurn.ts`, beside the review's `swap` reason.

- **The reply comes once the node has the burn**, inside the two minutes the app allows its signature ([Signing a payment](#signing-a-payment)). It carries the withdrawal record's `localId` and the burn's hash. The burn's block comes later, and the tracker takes the withdrawal from there.
- **`flow.beat` follows the burn**: `preparing` while it builds, `signing` while the passkey sheet is up, `proving` once it is answered, and `sent` once the node has the burn. It goes once the burn is in a block or has failed, and `flow.localId` stays.
- **Closing the flow while the burn builds cancels it**, and `withdraw` replies `aborted`. Once its proof starts, the burn goes on, and `withdraw` still replies. front-core's Coordinator cancels a burn only by closing, so the flow needs no request of its own for it.
- **A closed passkey sheet sends nothing.** The signer's refusal reads as a browser's closed prompt does, so the flow goes back to its review with no failure, the operation's record goes, and `withdraw` replies `aborted`.
- **A withdrawal is an operation**, through `runOperation`, and shares the one-transaction-at-a-time rule with payments: either refuses while the other runs, with `operation.running`. A refused withdrawal stays on its review, which shows why in `flow.failure`.

Nobody has withdrawn through the app on a phone yet, and no device check has shown that the signature's two minutes cover the burn.

### Screening a recipient

Three requests check an address before a withdrawal pays it (`src/app/recipients.ts`, typed in `src/protocol/recipient.ts`):

- `resolveEns` gives the address an ENS name points to, through front-core's `ensAddresses`, or `null` when it points nowhere. `invalid` marks text that is not a name ENS can read, and a lookup that fails is a failure. Mainnet and Sepolia read their own ENS registry; the sandbox has none, so every name points nowhere.
- `screenAddress` asks Predicate whether the address may receive a withdrawal, on the chain it sends from, through front-core's `screenings` **Query**. The answer is `compliant`, `blocked` with the policy's reason when it gave one, or `error` when no verdict came. Only `compliant` clears an address, so an error blocks as a block does.
- `checkAddress` reads the address's code, nonce and ETH on the L1, through front-core's `l1AddressActivities`. Another chain is refused until the page reads the bridge chains too, as the web wallet's every-chain history check (#3990) will.

The withdraw flow screens its recipient itself, on the chain the withdrawal lands on, and shows the verdict as `flow.recipient.screening`. Only a `compliant` one lets the review be confirmed. The burn screens the recipient again at the commit point, with no cache, before any record or burn exists.

The page screens by the web wallet's rules, front-core's `resolvePredicateConfig`, from the same settings: `VITE_PREDICATE_VERIFICATION_HASH`, `VITE_PREDICATE_CHAIN`, `VITE_PREDICATE_BASE_URL` and `VITE_PREDICATE_DISABLED`. A mainnet build must screen, the switch that turns screening off is refused on mainnet, and a build that screens nothing passes every address. The page ships inside the app, so it never takes `VITE_PREDICATE_API_KEY`, and the build refuses to run when it is set: Vite would write it into the page. The page calls the web wallet's Predicate proxy, which adds the key, at the absolute URL `VITE_PREDICATE_BASE_URL` names, such as `https://<web wallet>/svc/predicate` for the profile's environment. A boot fails when a build that screens names no absolute URL. The page runs at `zkm-engine://app/`, so the proxy must answer its CORS preflight; each screen sends only `Content-Type` and no credentials. On a tier whose proxy does not answer the page's origin yet, or that sits behind the basic-auth gate, every screen fails, and no withdrawal there can be confirmed.

## Savings

The page settles the account's Savings moves and sends the one the move flow reviews (`src/app/moves.ts`). At sign-in it opens the moves' **Store** (`createMoveStore`) and builds front-core's `movesPorts` once, through `accountMoves`, over the account's fixed Services, the balance **Store** and the page's platform (`pagePlatform`). Its **Tasks**, the move flow's quotes and its send go through those ports. The **Tasks** come from `openSavingsTasks`:

- `savingsLookup`, which finds the share token of every holding the deployment has, listed or not, after the first balance, and has each pass of the transfer scan read it beside Main's with `alsoRead`. A token two holdings share is read once;
- `settleMoves`, which carries each open move on every 10 seconds once the first balance is in, claims its deposit and reads the balance again;
- `replayMoves`, which rebuilds the moves another device made from the recovery events of the account's burns, once per sign-in, after `firstBalance` and `depositsReplayed`. It settles them and then marks `movesReplayed`, so the boot sync ends with their deposits in.

None of them sends a move. A move's send reads its sponsor, its limit and, out of Savings, its token's co-signer. The limit is the web wallet's: Main's withdrawal limits on a move in, and the portal's cap on a move's shares, refused as `move.overNetworkLimit`. A move's burn rides the ClaimFPC's registered rail, as on the web. The page gives the ports the account's own `sponsor` and `sponsorMined`, which its payments and withdrawals use too, so all of the account's batches ride one rail. The burn asks the rail for its sponsor before it proves, and notes the sponsor's subscription and refuel check once the burn is mined. A burn the ClaimFPC refuses fails its record as `sponsorship.paused`, `sponsorship.feesTooHigh` or `sponsorship.allowanceExhausted`, and the move flow shows the same code. A move out connects its Savings token's co-signer as the web wallet does (`tokenCoSigners` in `src/app/moves.ts`): at the fleet of the token's own bridge, for the portal its immutables name, with one signer per fleet and portal. Front-core reports any failure to reach the co-signer as `move.signerUnreachable`, and the next move out connects again. A move's own Ethereum step, a recovery or a route's run, is a transaction from the person's Ethereum wallet, which the page does not have, so it refuses the step with `move.l1WalletNeeded`. The ports also take whether the withdrawal rescan sighted a vault move's burn, which binds the vault's rail on a fresh device. The page's rescan does not report one, so a fresh device rebuilds a vault move only once the account holds the vault's shares or a record of the move.

A move whose burn a killed launch left proving fails. At sign-in front-core's `interruptedSweep` fails the burn's withdrawal record, which holds no hash, as `withdrawal.interrupted`, and `settleMoves` fails the move that joins that record through `withdrawalLocalId`, with the record's failure.

The activity lists no move yet, since `activityItems` drops the `move` kind. Front-core's feed still joins each move to its burn, so the burn does not list as a withdrawal.

The state's `account.savings` is front-core's Savings line (`savingsLine`) over the holdings, their prices, the balance **Store**, the moves and the withdrawals (`openSavings` in `src/app/savings.ts`). It is absent until the deployment's holdings and each holding's shares are read, and stays absent while the first read of the holdings fails. It then says whether the app offers Savings, as the web wallet's nav does: the profile lists a holding, or the account holds shares of one. It also says whether every line is read, gives each line's shares, value in dollars, rate and price time, and the total once every line with shares is priced. The prices are read every minute while the app listens. No screen shows them yet.

The move flow opens in the page (`src/app/move.ts`). `moveOpen` takes a direction and, optionally, the line the move goes through, and refuses until the lines are read, or when the account has no line of that holding. While the flow is open, `account.savings.move.flow` carries it. `flow` is front-core's move **Coordinator** (`openMoveFlow`), which the page follows as the web sheet's render does: it reads the cap of the line the move goes through and holds the quote of the figure it asks, so a figure is quoted 400 ms after the last event that changed it. A new figure, or a closed flow, drops the quote still out. The view gives the line, the vaults the move can go through or switch into, MAX, the limit, the problem the amount step shows, the quote's fee, net and protocol fee, the payback, whether the terms are still needed, and whether the review can be confirmed. The rules for the amount and the limits are the web wallet's (`moveRules` in `features/savings/MoveFundsSheet/moveFlowDeps.ts`), built from front-core's limits, and the words for each holding are the profile's `holdingCopy`. The page reads no move timing yet, so the view carries no ETA. No event submits or cancels the move, since `moveSend` and `moveClose` do, and an event the flow has no case for is refused with `invariant`.

`moveSend` sends the move the flow's review shows, and refuses a flow off its review or one the view says can't be confirmed (`flow.view.valid`). It names the flow, not a figure: the page runs the Coordinator's own `submit`, which burns the quote the review shows, through the account's move commands (front-core's `openMoves` over the same ports).

- **The reply comes once the burn's hash is saved**, as the page hands the burn to the node, inside the two minutes the app allows its signature ([Signing a payment](#signing-a-payment)). It carries the move's id, which its burn's withdrawal record shares, and the burn's hash. The burn's block, its release and the deposit come later, and `settleMoves` carries the move through them. A node that turns the burn down after the reply fails its record, and so the move.
- **A quote that changed since the review sends nothing.** `moveSend` replies `move.quoteChanged`, and the flow is back on its review with the new figures.
- **`flow.beat` follows the burn**: `preparing` while it builds, `signing` while the passkey sheet is up, `proving` once it is answered, and `sent` once the hash is saved. It goes once the send ends, and `flow.localId` stays.
- **Closing the flow while the burn builds cancels it**, and `moveSend` replies `aborted`. Once the burn's record is seeded, the burn goes on, and `moveSend` still replies. front-core's Coordinator cancels a move only by closing, so the flow needs no request of its own to cancel.
- **A closed passkey sheet sends nothing.** The flow goes back to its review with no failure, and `moveSend` replies `aborted`. A failed send shows on the review in `flow.failure`, and its reply carries the same code.
- **A move's burn is an operation**, through `runOperation`, and shares the one-transaction-at-a-time rule with payments and withdrawals: each refuses while another runs, with `operation.running`. Before its burn's operation begins, a send reads its quote again and saves the move, so the page holds the next transaction off from the send's start until the node has the burn.

Nobody has moved funds through the app on a phone yet.

## The actions

The account's `actions` hold front-core's action verdict for each action the web wallet gates: `open`, or why the action waits. The page builds them with front-core's `actionState`, over what it knows of the account (`src/app/actions.ts`). Every verdict is `open` today. A sign-in opens only an account whose name the Registry holds, so no name or claim is owed. The page registers nothing, adds no backup passkey and runs no upgrade from an old version, so it does not gate on them. Its payments ride the ClaimFPC's registered rail, which the name a sign-in needs satisfies, so the sponsored rail reads as ready. The app shows none of them yet.

## Paying and requesting

A signed-in account can send to a name, make a paylink and make a request link (`src/app/payments.ts`). The page calls the sdk's token and paylink services itself, as the keyboard prototype's page does.

- **A send to a name.** The page reads the name's account from the registry on Ethereum with front-core's `resolveTagViaRegistry`, when the user types the name and again when the payment is sent. It sends with `TokenService.sendTokenSponsored`. The payment carries both names and the note, as the web wallet's does.
- **A paylink.** `PaylinkService.createSponsoredPaylink` puts the amount in a direct link's escrow. The link can be claimed for 30 days, after the web wallet's grace period. The reply holds the link once the node has the deposit. Its address is `<wallet>/link#…`, in the short form when the deployment announces links.
- **A paylink's voucher.** As the web wallet's does, a link can carry a voucher: one sponsored transaction out of the account's allowance, on the ClaimFPC's `voucher` rail, with which someone who has no account can claim. front-core's `paylinkVoucherAvailable` says whether it can: the deployment offers the rail, and the allowance covers the create and the gift. The app asks the page (`voucherAvailable`, capped at 8 seconds, false on any failure) when Send opens, for its paylink line and the sheet that explains paylinks, and again on the pay sheet's review, whose Recipient row then says who can claim. The review waits for that answer, and the create asks for the voucher only when it said yes. A voucher rail the create cannot read leaves the link without one, as the web wallet's does.
- **A request link.** front-core's `mintRequestLink` makes the web wallet's compact Receive code, `<wallet>/pay/<name>#…`, which asks for seven days. It carries the account's name and address, so an account whose passkey carries no name cannot ask. It sends no transaction.
- **Fees.** Each transaction pays through the ClaimFPC's `registered` rail, on every network, as the web wallet's sends, paylinks and withdrawals do. front-core's `registeredRailSponsor` picks the context: an account that holds the rail's subscription note rides it as it is, and one that holds none carries a subscribe leg in the same batch, gated on the NamePortal's message about its name. The page reads that gate from what sign-in already reads: the ClaimFPC generations, the master key's bootstrap key, the portal and the L1 Inbox, scanned from the rollup's first deployment. A subscribe that landed is noted, so the next batch rides without reading the note again. Every batch that lands also owes its ClaimFPC a refuel check, which front-core's `fpcRefuels` task runs as a background proof, as the web wallet's does (`src/app/sponsorMined.ts`). The passkey signs once, first (`authorizeSponsoredBatch`), so a subscribe adds no second prompt. A batch the ClaimFPC refuses fails with `sponsorship.allowanceExhausted`, `sponsorship.feesTooHigh` or `sponsorship.paused`, one whose note could not be read with `sponsorship.unconfirmed`, and one whose registration has not reached the rollup with `sponsorship.registrationPending`; nothing is sent in each case.
- **A rotated account.** An account whose key set lists more than one passkey (a backup passkey was added) has moved to a new address, and its subscription can stay on its previous single-key account. The page pays through that account as the web wallet does, with front-core's `sponsorAccounts` (`src/app/feePayer.ts`). The first single-key account of the account's keys that holds the rail's note pays the batch's fee, and the page records it per ClaimFPC, so a later launch reads no note to find it. The page registers that account in the PXE, with the app's passkey as its signer when the signed-in passkey is its key, and otherwise with a signer that never signs. The passkey still signs once, for the account that sends: the payer only names the ClaimFPC's user. A rotated account whose single-key accounts hold no note subscribes itself, as the web wallet's does.
- **Fees above the ClaimFPC's cap.** While an account is signed in, the page reads every minute whether network fees are above what the ClaimFPC sponsors (`ObsidionWallet.sponsoredFeesAboveCap`), as the web wallet's Home does, and reports it as `feesAboveCap`. While they are, Home says payments are paused, and the pay sheet makes no send or paylink, so the passkey is never asked for a payment the ClaimFPC would refuse. A request link sends nothing, so it is still made.
- **The TEE signer.** A send needs the token's co-signer, which a balance does not. The first payment connects it, through front-core's `openTeeSigner`.
- **Each payment is an operation.** A send and a paylink run through front-core's `runOperation`, as the web wallet's do, and the account's operations store keeps their records in the wallet database. The reply comes when the node has the transaction, and its record stays `sent` until a task reads its receipt and settles it. The activity reads a link's funding from its record.
- **One payment at a time.** The page refuses the next payment while a payment, a withdrawal or a move proves or waits for its block, then reads the balance again. The sdk holds a send until the one before it is in a block, and a payment that waited there could outlast the two minutes the app allows its signature ([Signing a payment](#signing-a-payment)). Sent records hold the next payment across a reload too, until the chain settles them. At sign-in, a record an earlier launch left before its hash ends, because nothing will send it now: it fails when its proof had begun, and is dropped when nothing was proven. The page's load time draws the line, so a reload of the web view while the app stays open ends them too.
- **A paylink's address exists only in the reply.** The record holds no address, so the screen says to share the link before leaving.
- **`<wallet>` is the network's web wallet** (front-core's `walletBaseUrl`). `VITE_LINK_ORIGIN` names another, such as a local one for the sandbox.

On the sandbox, a scripted run in a browser has the page send to another account's name, make a paylink that the web wallet claims and make a request link that the web wallet opens, with a virtual passkey standing in for iOS. No phone has paid.

## Creating a passkey

`createPasskey` creates a passkey for a name and holds what it derives from in the page, for the account that follows. It registers nothing, and the page refuses it once an account has signed in. The rules are the web wallet's: the page runs passkey-web's `runPasskeyCreation` on a phone, which checks the route, the provider and the backup flag, and reads the PRF again when the creation gave none. Only the ceremony underneath is the app's (`src/platform/passkeyCeremony.ts`), so no rule has a second copy.

- **The app asks, during a sign-up the user confirmed.** A screen sends `createPasskey` through `requestCreating`. While that request runs, `PasskeyCreator.swift` lets the page ask for one passkey within two minutes, and then lets it read that passkey's PRF once. It refuses any other time, while the app is not in front, and a read of any other passkey.
- **The page writes the passkey's name and handle, and nothing else.** The handle carries the name, as the web wallet's does, so a sign-in on any device reads it back. Swift picks the challenge, and the domain and the salts come from `passkey.json`, as for a sign-in. iOS asks for user verification, because a PRF read without it is another secret.
- **The PRF outputs go from Swift to the page**, as the reply to the page's own message, and never through the app's JavaScript. iOS hands back the attestation object, and the page reads the new key, its flags and its provider's id from it with passkey-web's parsers.
- **The new passkey signs from then on.** When `createPasskey` succeeds, Swift keeps the new passkey's id as the one that signs, as a sign-in does. The page creates one only while no account is signed in, so the id of a signed-in account's passkey never changes.
- **A closed sheet creates nothing.** The request ends as `aborted`. A sheet closed at the read ends it the same way, after iOS saved the passkey. The refusal says a passkey was saved, as passkey-web's do.
- **iOS creates a passkey on this phone alone**, through `ASAuthorizationPlatformPublicKeyCredentialProvider`. The app offers no security key, and passkey-web's phone route refuses a passkey another device made. If iOS gives no PRF output at creation, the read asks for Face ID a second time.
- **A sandbox build replays a recording.** iOS cannot ask under `localhost`, so `createPasskeyFromRecord` takes a `RecordedCreation`: the handle, iOS's answer and the read. Like a recorded sign-in, it must come from a passkey to throw away. A release build refuses it.

Nobody has created a passkey through the app on a phone yet. A failed creation leaves the passkey on the phone, where the person deletes it in the Passwords app: the page's call that asks a browser to forget one does not reach iOS.

## Signing a payment

An account verifies a passkey's signature over a transaction's hash. So a payment needs the passkey to sign a hash the page built, which is what [signing in](#signing-in) never lets a page do.

- **The page asks, and Swift decides.** The page posts the hash to the app (`src/platform/host.ts`). `PaymentSigner.swift` asks iOS only while a request the user has just confirmed is running: a screen sends a payment through `requestSigned`, which allows one signature for the length of that request, and for two minutes at most. The native module takes only the requests the page's signing policy names ([A flow on the bridge](#a-flow-on-the-bridge)). It runs one such request at a time. It refuses a hash that arrives at any other time, or while the app is not in front.
- **Only the passkey that signed in signs.** Swift keeps that passkey's id from the sign-in and asks iOS for it alone. The page never names a passkey. Swift forgets the id whenever a page loads, which a sign-out and a page whose process ended both lead to.
- **The page checks the answer** before it proves anything (`src/app/signer.ts`): the signature is the account's key's, by passkey-web's `signatureMatchesKey`, and it is over the hash the page asked for.
- **Swift cannot read what the hash pays.** The page builds it, so the passkey sheet approves whatever the bundled page built for the request the user confirmed.
- **A closed sheet sends nothing.** The request ends as `aborted`, and the pay sheet returns to its review with no message.
- **A sandbox build cannot pay.** It signs in with a recorded answer, and a recorded answer cannot sign a new hash.

## Proving

A transaction carries one proof, the Chonk proof, and making it is the step that needs a phone's memory and time. The app makes it natively when its build holds [the native prover](./native-prover.md) of the page's Aztec version. Otherwise the page makes it with bb.js, as the web wallet does on an iPhone. The state's `prover` says which.

The page gives the PXE Aztec's own prover with one method replaced (`src/platform/nativeProver.ts`). That method writes the transaction's steps with Aztec's `serializePrivateExecutionSteps`, sends them to the app, and reads the proof back with `ChonkProofWithPublicInputs.fromBufferArray`. The rest of that prover, which simulates the kernel circuits, runs in the page as before. The page calls Aztec's code and copies none of it.

In the app, `ChonkProver.swift` writes the steps to a file and calls the framework's one function on a thread with an 8 MB stack, the size barretenberg's command line proves on. It returns the proof in the two forms the PXE takes.

- **The steps are the transaction's private inputs.** Their file is unreadable while the phone is locked, and is deleted when the proof ends. A launch deletes the file of a proof that a killed app left behind.
- **The CRS is downloaded.** It sits in the app's caches, which iOS may empty, and the prover fetches what a proof needs over plain HTTP. It checks what it downloads against hashes built into the framework before it keeps it. Later proofs read the kept copy unchecked.
- **The phone's memory picks the mode.** A phone that reports under 3 GiB of memory proves in the framework's low memory mode, and any other in normal mode (`ChonkProver.swift`). A phone sold with 3 GB reports less, so it takes low memory mode. The app chooses once, because a low memory proof changes the framework's allocator and its memory budget for the rest of the process. [The prover's doc](./native-prover.md#parity-test) has each mode's measurements.
- **Low memory mode writes a proof's data to files in the app's temp folder** ([what that costs](./native-prover.md#what-the-pin-costs-and-when-it-goes)). The app refuses to start a low memory proof with under 1 GiB free on disk at that moment. The figure is a guess. It goes if the framework's wrapper sets barretenberg's `storage_budget`, which could turn a full disk into an error.
- **The framework is built from code upstream has not approved.** [Its pin](./native-prover.md#the-pin) is ahead of the v6 release for low memory mode alone. So every native proof runs that code over the transaction's private inputs, and a phone in normal mode does so for a benefit it does not take.
- **A proof pauses when the app leaves the foreground.** iOS suspends the app, and nothing asks it for time to finish the proof. The proof is lost if iOS ends the app before it returns.
- **The app carries one Aztec version's prover.** `scripts/sync-prover.mjs`, the module's podspec, `ChonkProver.swift` and `EngineHost.swift` name version 6. An app that carries a second version, as during a migration, needs each of them once more.
- **The app's minimum is iOS 18.4.** The app links the framework, which loads on no earlier iOS. Signing in also needs iOS 18.0, the first iOS that gives an app a passkey's PRF outputs. `app.json` and the module's podspec set it, and `pnpm prover:sync` refuses a framework that needs a later iOS than either.

No transaction of the wallet's own has gone through the native prover: a simulator holds no passkey that could sign one. No phone has run it either.

## What the app does

The app boots the PXE against the node its config profile names. Its screens copy the web wallet's phone layout, with its font, colors, icons and words, and show only what the page can do. Deposits, withdrawals, Savings and notifications have no place on screen. The page's state picks the screen (`src/logic/screen/screen.ts`):

- **The boot screen**, while the wallet starts or after it failed to: the web wallet's spinner and "Loading zk.money…", with the failure's words while the page tries again.
- **The landing**, once the wallet is ready: the web wallet's landing, with Log in in place of Create Account. Log in asks iOS for a passkey and signs in the account the page finds. Dismissing the sheet returns to the landing with no message. The button is disabled in a build that cannot sign in.
- **The shell**, once an account is signed in: the web wallet's phone header, page and tab bar (`src/views/Shell/Shell.tsx`). The header's search looks a name up as the user types, and a name that can be paid opens the pay sheet. The menu holds the pages and Log out, which asks first, as the web wallet does, and keeps the menu up until the page has signed out. The page's last state shows the account until its reload, so the shell waits for that. When the delete failed, the landing says the data stayed.

The shell has the three pages of the web wallet's tab bar that the app can fill:

- **Home**: the balance, with Receive and Send. The balance is in dollars, floored to the cent, as the web wallet shows it. The page says so while a deposit may be missing from the figure.
- **Requests**: the web wallet's New request page. It makes a request link for the amount, or none for any amount, and the note as the user types, and shows it as the web wallet's code with Share link. An account whose passkey carries no name cannot ask.
- **Send**: Send via paylink, the web wallet's "What is a paylink?" explainer, and the recent contacts, with View all contacts.

A send to a name and a paylink open the web wallet's pay sheet (`src/views/PaySheet/PaySheet.tsx`): an amount within the balance and a note, a review, then the passkey while the page proves. A send ends on what was sent. A paylink ends on the link, with Share and Copy paylink. Leaving a paylink that was never shared or copied asks first, because the app shows it nowhere else.

A sandbox build cannot ask for a passkey, so a development build of one signs in with a test passkey's recorded answer, which it reads from `EXPO_PUBLIC_TEST_PASSKEY` ([how to set it](../../packages/mobile/README.md#sign-in-on-a-sandbox-build)). The page takes a recorded answer as it takes a fresh one, because it never picks the challenge. The answer holds the PRF outputs that derive the account's master key, so it must come from an account to throw away. The app uses it only when iOS cannot be asked (`src/logic/passkey/passkey.ts`). A release build never reads the variable, so a release build of a sandbox page cannot sign in. No build signs in on mainnet, because of where keys rest (below).

These are not built:

- **Creating an account.** The app can create a passkey ([Creating a passkey](#creating-a-passkey)), but no screen asks for one, and nothing opens an account with it yet.
- **Sessions.** The web wallet builds its **Page** and most of its **Session** in `web-wallet/src`, which no package may import. The **Stores** both fronts keep (transfers, links, operations, contacts, deposits and withdrawals) and the **Milestones** open through front-core's `openSessionCore`, which the page calls at sign-in. The page composes its own **Tasks** over them, apart from the paylink sweep and the Savings moves' Tasks, which it runs from front-core as the web wallet does. The web wallet's other Tasks and the rest of its **Session** stay in `web-wallet/src` until they move down to front-core.
- **A request sent to a name.** The web wallet delivers one to the other wallet over XMTP. The page has no XMTP client: the web wallet's sits in `web-wallet/src`, and each page that started one would add an installation to the account's XMTP inbox, which holds ten. A request from the app is a link.
- **The links an account made.** The app lists none and takes none back. The account's master key finds its paylinks again (`PaylinkService.recoverPaylinks`), which no screen uses.
- **Short request links.** A request link from the app is the whole code, where the web wallet can announce a short one.
- **Where keys rest.** The PXE's data sits in the web view's default data store, which iOS includes in device backups. Once an account signs in, that data holds its viewing keys until `signOut` or another account's sign-in deletes it. The wallet database beside it holds the secret of each link the account made, which can claim the link, in the same backups. That needs a decision before the app signs in on a network with real funds, so the app refuses to sign in on mainnet.
- **Paylink deep links.** A paylink's fragment is a bearer secret, and iOS does not reserve a custom URL scheme for one app. Expo registers the bundle id as such a scheme in every build. Paylinks must open the app through universal links only, and the app must ignore a URL that arrives on a custom scheme.
- **Android.**

## What the page repeats from the web wallet

The page may not import `web-wallet`, so it repeats four small pieces of it:

- the Vite glue in `vite.config.ts`: the node polyfill resolve fix and the sqlite runtime assets;
- the two shims in `src/shims`, for a native KZG addon and `node:module`;
- `src/platform/pxeStore.ts`, which opens the PXE's store as the web wallet's `createPxeStore` does;
- the two Ethereum explorers in `src/app/activity.ts`, which the web wallet's `lib/explorer.ts` lists with the bridge's chains.

A package below both fronts should own them, beside `passkey-web`.

It also orders shared rules its own way in two places, where the web wallet's ordering lives in `web-wallet/src`:

- `src/app/signIn.ts` is the fresh-device branch of the web wallet's `enterOnce` (`features/onboarding/oxideOnboarding.ts`), with the catalog's account factories as `features/registration/oxideGenerations.ts` lists them;
- `src/app/account.ts` reads the deployment's facts as `app/pageChain.ts` does, builds the identity catalog as `oxideGenerations.ts` does, and derives the deposit keys and wires the scan as `features/deposit/sipaRail.ts` and `sipaTasks.ts` do, without the parts that publish or that a screen watches;
- `src/app/account.ts` loads the `registered` rail and hands it to front-core's `registeredRailSponsor` as the registration branch of the web wallet's `claimSponsorContext` (`features/registration/claimSponsorship.ts`) does, with the account as its own payer.

A rule that changes in front-core or passkey-web reaches both fronts. A step the web wallet adds to its own ordering does not reach the page. The page's bundle is also larger than it needs to be, about 80 MB: front-core has one entry point, so importing its **Service** and **Store** brings in all of it.
