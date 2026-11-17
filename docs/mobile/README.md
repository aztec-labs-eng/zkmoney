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

- **State, from the page.** The page posts its whole `EngineState` each time it changes: whether the wallet is loading, ready or failed, which rollup it syncs and whether L1 confirmed it, where the PXE keeps its data, and whether the page can prove on several threads. Once an account signs in, the state adds its address, its name, its balance, whether each action may start and Receive's code. The balance is whole base units as decimal text, because the amount can exceed what a JSON number holds. The native module keeps the last state, for an app that starts listening after the page posted it.
- **Requests, from the app.** `EngineRequests` lists them, each with its params and its result: `blockNumber`, `signIn`, `signOut`, `createPasskey` ([Creating a passkey](#creating-a-passkey)), the four an account pays and asks with, `findTag`, `send`, `createPaylink` and `createRequestLink`, the three that keep Receive's code, `setReceiveCode`, `clearReceiveCode` and `showNextCode` ([Paying and requesting](#paying-and-requesting)), the three that keep its contact book, `addContact`, `renameContact` and `removeContact`, `signupAction`, the sign-up up to the tag's claim ([Signing up](#signing-up)), `registrationAction`, for the deposit that registers the tag ([The registration](#the-registration)), and `depositAction`, for the deposit screens, which refuses each action until the page serves it. A request never rejects: the reply is `{ ok: true, value }` or `{ ok: false, failure }`, where `failure` holds a `WalletError` code. A page that cannot answer, because it has not loaded or iOS ended its process, gives `wallet.notReady`.
- **Signatures, from the page.** To send a transaction the page asks the app for the signed-in passkey's signature over the transaction's hash, and the app decides whether to ask iOS ([Signing a payment](#signing-a-payment)).
- **New passkeys, from the page.** During a sign-up the user confirmed, the page asks the app to create a passkey, and to read its PRF once when the creation gave none ([Creating a passkey](#creating-a-passkey)).
- **Proofs, from the page.** An app built with the native prover installs a second handler, named for the prover's Aztec major: `zkmProverV6`. The page asks for the handler of its own Aztec version, sends it a transaction's steps and gets the proof back ([Proving](#proving)). Both cross as base64, because a web view's messages carry no bytes.

A screen turns a failure's code into its own words. A passkey refusal is the exception: passkey-web words its refusals itself, so the failure carries the refusal's name and those words, and a screen shows them as they are. A failure's `detail` is debug text, and only a development build shows it.

In the page, `createEngine` builds the wallet as a front-core **Service** and derives the state as a **Store**, and `serve` puts both on the bridge. A failed boot retries with a backoff, because a phone loses its network often. The signed-in account is a second **Service**, its deposits and its transfer scan **Tasks**, and its balance a **Store** the scan writes. In the app, `createEngineClient` turns the native module into a store that a screen reads with `useSyncExternalStore`.

### A flow on the bridge

The page's `src/protocol.ts` joins the bridge's types, and each area types its own in a file of `src/protocol/`: `account.ts`, `payments.ts`, `contacts.ts`, `activity.ts`, `actions.ts`, `requests.ts` and `passkeyCreation.ts`. A new flow, such as a withdrawal, adds a file named after it, so two flows never edit the same lines. `protocol.ts` re-exports every file, and the app imports from it alone.

A flow crosses the bridge in two pieces:

- **One slice of state.** The flow's state is one serializable value in `EngineState`, or in its `account` when the flow belongs to the account, named after the flow, such as `withdraw`. The page computes it with a front-core **Selector** over its **Stores**, and the app draws it as it is. A screen reads where the flow stands from the slice, never from a reply.
- **One request, `<flow>Action`.** Its params name the action, as `{ action: "confirm" }`, with that action's own fields beside it. Its reply holds only what the state can't carry, such as a paylink's address, and `null` otherwise.

An action that sends a transaction asks for the passkey's signature, and `SignedRequests` names it: `true` for a request whose every call signs, such as `send`, or the actions that sign, such as `withdrawAction: "confirm"`. The app sends those through `requestSigned`, whose params type allows only those actions. The native module refuses a signed request whose method it doesn't list (`signed` in `WalletEngineModule.swift`). It checks the method alone, so an action request that signs needs that check to read the params' `action` first: listing the method would open the signing window for each of its actions.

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

## Signing up

Until an account signs in, the page publishes the sign-up in `EngineState.signup` and takes one request, `signupAction` (`src/app/signup.ts`). It covers what the web wallet does up to the deposit: Create Account draws a tag, and the person keeps it, shuffles it for another, or types and picks their own. Then the passkey's account opens under that tag and claims it.

- **The draw.** `start` asks the claim server for a tag with front-core's `drawTag`, once the wallet has booted: the claim server's address and the bridge's domain come from the config profile. A tap before the boot waits for it. `drawing` is true until the tag lands. `startOver` drops the drawn and the chosen tag, and any draw in flight. A failed draw leaves the step as it was and sets `failure`, which the next action clears.
- **The drawn tag is free.** `keep` chooses it. `shuffle` draws another and drops the chosen one, as the web wallet's does.
- **The person's own tag.** `checkTag` sets the text of the own-tag field, and front-core's tag-pick flow checks it: it waits for the person to stop typing, then asks the claim server. `tagCheck` holds the answer, or the first rule the text breaks. `chooseTag` takes the tag only once its check reads it available. An own tag is paid: the page has no past-user check, which needs an Ethereum signature, so a past user signs up on the web.
- **The price.** `price` holds what the account is asked to deposit to activate, with a drawn tag and with one's own. The page's build reads the web wallet's variables for them, `VITE_REGISTRATION_ASK_DEPOSIT_TOTAL` and `VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL`, so a page built with the web deploy's values quotes the same deposit. A figure the build leaves out is core's `REGISTRATION_ASK_DEPOSIT_TOTAL`.
- **The passkey's account.** Once a tag is chosen, the app has iOS create a passkey named for it with `createPasskey` ([Creating a passkey](#creating-a-passkey)), and `create` opens the account it derives. The master key comes from the passkey's PRF, and the account lists the passkey's key alone, as the web wallet's account creation does, so a sign-in with the passkey finds the same account once the tag is claimed. `create` refuses a passkey named for another tag and a PRF read without user verification. A failure keeps the passkey, so another `create` tries it again. While iOS makes a passkey, `create` and a second `createPasskey` give `operation.running`, and a passkey iOS finishes after a sign-in fails, so the app never signs an account's payments with another account's passkey. The step is then `created`, `EngineState.account` holds the account, and the claim follows.
- **The claim.** Once the account opens, `create` claims the tag with front-core's `claimWith`, as the web wallet's sign-up does (`src/app/claim.ts`). The claim server reserves the tag for the account, and the page files the registration in the account's records, with the address its deposit goes to and the terms the claim server signed. A drawn tag is priced at the earned ask and spends the grant it was drawn with. On the sandbox the claim server takes the claim in its test mode, as it does the web wallet's. The step is then `claimed`, and the account owes the deposit that registers the tag, or `registered` when the tag is the account's on Ethereum already.
- **When it fails.** `refusal` says what a failure of `create` leaves the person to do. `tagTaken`: someone else holds the tag, so the person signs out, which empties the page, and starts over with another tag and a new passkey. `alreadyClaimed`: the passkey's account owns a tag already, so the person signs out and signs in with the passkey. `passkeyMismatch`: the passkey is named for another tag, so the person creates one for the chosen tag. `claimFailed`: any other failure of the claim. `claim`, behind Activate account, then claims again for the same account.
- **The stages.** `stage` says what a spinner waits on: `passkey` while iOS creates the passkey, `confirming` while it reads the PRF the creation gave none of, `account` while the page builds the account, `reserving` while the claim server reserves the tag, and `settingUp` while the page derives the address the deposit goes to.
- **In memory alone.** A reload starts the sign-up over at the landing. Ethereum names the account only once its deposit registers the tag, so until then a sign-in with its passkey finds nothing, though the account's records keep its registration.

Every action but `claim` refuses once an account is open on the page. A sign-in ends the sign-up, so the state then has no `signup`.

## The registration

Once the claim files the registration, the page carries it to its close with front-core's registration Tasks, as the web wallet's Session does (`src/app/registration.ts`), and publishes the account's newest registration in `EngineState.registration`. The records rest in the account's scope of the page's wallet database, beside its deposits.

- **The Tasks.** Detection reads the address's deposit and the registry until the tag is the account's or lost. The entry confirms the tag once the deposit buys it, the refunds Task records a refund the chain settled off the address, and the identity Task names the account once the registration settles. Each pauses while the page is hidden: the runtime's `visible` store, which the app's lifecycle events set once NAT.4 lands. With no open registration, none of them reads the chain.
- **The slice.** `tag` and `stage` say where the registration stands, from `reserved` (the deposit is owed) to `registered` or `failed`. While the deposit is owed, `ask` holds the deposit to send in all, what the address shows so far and what is still to send, priced as the web wallet's deposit sheet prices them. `address` holds the address and its broadcast, until the registration closes. `reservedUntil` is when the claim server stops holding the tag. `paused` says the deployment takes no registration by deposit now, and the slice then asks for nothing. `settled` says the deposit buys the tag or the tag is the account's. The identity Task then stores the tag as the account's name, and from then on `EngineState.account.tag`, the account's payments and its request links carry it, with no second sign-in.
- **The check.** `checkAgain` scans the account's deposits, reads a failed price again and runs one detection pass now, past the back-off a failed one set, then runs the other Tasks. A failed check sets `failure`, which the next action clears.
- **The broadcast.** Nothing in the page sends the address's broadcast yet, so a registration whose address is unpublished waits there, with its broadcast `queued`. The web wallet sends it from its broadcasts Task, which the page takes on with the deposit rail (DEP.5).
- **What it leaves out.** The page sends no refund, re-signs no lapsed claim and seeds no claim inputs: a sign-up on the page has its own records, and a sign-in to an account the page has no record of reaches its registration only once Ethereum names it.

## The balance

A PXE that never held the account reads a balance of zero until it has three things. The page sets them up after a sign-in (`src/app/account.ts`):

- the token's immutables, read from its L1 portal and checked against the ones its bridge publishes (`portalTokenImmutables`, in front-core);
- the senders the account's notes are tagged by (`setupSipaDiscovery`);
- the account's swept deposits, which the PXE stores again from Ethereum. Storing one is a simulation and sends nothing. A deposit is stored on the token of the row it settled on, so a Savings deposit is stored too, though the state reports Main's balance alone.

A **Task** replays the deposits every minute with front-core's `scanSipaDeposits` and `claimSipaDeposits`. The transfer scan reads the balance, as the web wallet's does. The account builds it with front-core's `transferScan`, as a web wallet Session does, and exposes it with the balance **Store**, so a later **Task** can have each pass read a token beside Main with `alsoRead`. Each pass of front-core's `WalletSyncCoordinator` that scans reads Main's balance at the block it scanned to and stores it in the account's balance **Store** (`createBalanceStore`), in the account's scope of the wallet database. A pass skips while the chain's head stays where it was, for a minute at most. Front-core's `createBalances` and `selectHomeMain` turn the stored reads into the figure the state reports, so a figure above zero that an earlier launch stored shows at sign-in, with `updating: true` until this launch's first read lands. A payment spends from no such figure until then. A scan that rebuilds history before the first balance opens the boot sync. While it runs, the state's balance says `syncing`, and `progress` is the share of the pending swept deposits the replay has gone through, once it knows how many there are. The sync ends once the first balance and the deposits are in, three minutes after the first balance, or, when no balance lands, ten minutes after it opened. Meanwhile a stored figure stays hidden until a read lands, because it can be higher than what the account now holds, and the activity shows its skeleton, as the web wallet's does. The page replays no Savings moves and reads no old versions, so it marks those two **Milestones** at sign-in, and the sync waits on neither. `arriving` stays absent until the page follows funds on their way.

The state's balance says `complete: true` only while the last pass stored every deposit and the figure was read after the last one stored. It says `false` while a pass fell short, from the balance read a pass makes after storing deposits until that pass ends, and while a swept deposit has not reached L2, when the next pass comes after 15 seconds. The balance is read again after a deposit is stored and before `complete` turns true, so a complete figure never predates a stored deposit. The scan's first stored read marks the account's `firstBalance` **Milestone**, and the first pass that does not fall short marks `depositsReplayed`. The page's **Tasks** start at sign-in, over the account's Milestones.

The page publishes nothing. A deposit sent to the account's name waits at its address until a wallet publishes that address, which the web wallet does and this page does not. Once it is published and swept, the page's next pass stores it.

## The actions

The account's `actions` hold front-core's action verdict for each action the web wallet gates: `open`, or why the action waits. The page builds them with front-core's `actionState`, over what it knows of the account (`src/app/actions.ts`). Every verdict is `open` today. A sign-in opens only an account whose name the Registry holds, so no name or claim is owed. The page registers nothing, adds no backup passkey and runs no upgrade from an old version, so it does not gate on them. Its payments ride the ClaimFPC's registered rail, which the name a sign-in needs satisfies, so the sponsored rail reads as ready. The app shows none of them yet.

## Paying and requesting

A signed-in account can send to a name, make a paylink and make a request link (`src/app/payments.ts`). The page calls the sdk's token and paylink services itself, as the keyboard prototype's page does.

- **A send to a name.** The page reads the name's account from the registry on Ethereum with front-core's `resolveTagViaRegistry`, when the user types the name and again when the payment is sent. It sends with `TokenService.sendTokenSponsored`. The payment carries both names and the note, as the web wallet's does.
- **A paylink.** `PaylinkService.createSponsoredPaylink` puts the amount in a direct link's escrow. The link can be claimed for 30 days, after the web wallet's grace period. The reply holds the link once the node has the deposit. Its address is `<wallet>/link#…`, in the short form when the deployment announces links.
- **A paylink's voucher.** As the web wallet's does, a link can carry a voucher: one sponsored transaction out of the account's allowance, on the ClaimFPC's `voucher` rail, with which someone who has no account can claim. front-core's `paylinkVoucherAvailable` says whether it can: the deployment offers the rail, and the allowance covers the create and the gift. The app asks the page (`voucherAvailable`, capped at 8 seconds, false on any failure) when Send opens, for its paylink line and the sheet that explains paylinks, and again on the pay sheet's review, whose Recipient row then says who can claim. The review waits for that answer, and the create asks for the voucher only when it said yes. A voucher rail the create cannot read leaves the link without one, as the web wallet's does.
- **A request link.** front-core's `mintRequestLink` makes the web wallet's compact Receive code, `<wallet>/pay/<name>#…`, which asks for seven days. It carries the account's name and address, so an account whose passkey carries no name cannot ask. It sends no transaction.
- **The account's requests.** The page opens front-core's requests Store in the account's scope of the wallet database (`openRequests`), as the web wallet's Session does. A request reads paid from a transfer that carries its id, which the transfer scan keeps from the payment's metadata, or from a deposit to its address. The state lists them as `account.requests` (`src/app/requests.ts`, over front-core's `selectRequestLists`): the ones the account made and the ones made to it, each pending, fulfilled, declined, cancelled or expired. The ones made to it stay hidden while the contact book cannot be read. The feed takes them too, so a paid request link stands in for the receive that paid it. The activity lists no request row yet. front-core's `payerApprovals` Task makes whoever paid a request the account made a full contact. Receive's code stores its requests, so the sent list holds them. Until APP.8's paid-link rows replace it, the activity lists a paid request link, Receive's code among them, as the receive that paid it: a plain incoming transfer, as a stopgap.
- **Receive's code.** The page keeps the account's one code anyone can pay, as the web wallet's Receive does (`src/app/receiveCode.ts`, over front-core's `createReceiveCodeService`), and publishes it as `account.receiveCode`. A **Task** runs every 10 seconds while the account's name is active: it mints the code, mints a stale one anew (seven days old, or pinned to another L2 address), and tries a failed mint again. The name is not active while the registrations load or while the registration owes its deposit, and the state then holds no code. Each code's request is stored before the code shows, and the unpaid code it replaces is cancelled. `setReceiveCode` puts an amount and a note of at most `PAYMENT_REQUEST_NOTE_MAX_LEN` characters on the code, and `clearReceiveCode` drops them, as Receive does when it opens. front-core's `watchRequestPayment` reads a private payment by the request's id. The state's `paid` then holds what the payment moved, who paid and whether they are a full contact, until `showNextCode`. The next code is minted at once. A code holds no deposit address yet, so an Ethereum wallet cannot pay it (REQ.9).
- **Fees.** Each transaction pays through the ClaimFPC's `registered` rail, on every network, as the web wallet's sends and paylinks do. front-core's `registeredRailSponsor` picks the context: an account that holds the rail's subscription note rides it as it is, and one that holds none carries a subscribe leg in the same batch, gated on the NamePortal's message about its name. The page reads that gate from what sign-in already reads: the ClaimFPC generations, the master key's bootstrap key, the portal and the L1 Inbox, scanned from the rollup's first deployment. A subscribe that landed is noted, so the next batch rides without reading the note again. Every batch that lands also owes its ClaimFPC a refuel check, which front-core's `fpcRefuels` task runs as a background proof, as the web wallet's does (`src/app/sponsorMined.ts`). The passkey signs once, first (`authorizeSponsoredBatch`), so a subscribe adds no second prompt. A batch the ClaimFPC refuses fails with `sponsorship.allowanceExhausted`, `sponsorship.feesTooHigh` or `sponsorship.paused`, one whose note could not be read with `sponsorship.unconfirmed`, and one whose registration has not reached the rollup with `sponsorship.registrationPending`; nothing is sent in each case.
- **A rotated account.** An account whose key set lists more than one passkey (a backup passkey was added) has moved to a new address, and its subscription can stay on its previous single-key account. The page pays through that account as the web wallet does, with front-core's `sponsorAccounts` (`src/app/feePayer.ts`). The first single-key account of the account's keys that holds the rail's note pays the batch's fee, and the page records it per ClaimFPC, so a later launch reads no note to find it. The page registers that account in the PXE, with the app's passkey as its signer when the signed-in passkey is its key, and otherwise with a signer that never signs. The passkey still signs once, for the account that sends: the payer only names the ClaimFPC's user. A rotated account whose single-key accounts hold no note subscribes itself, as the web wallet's does.
- **Fees above the ClaimFPC's cap.** While an account is signed in, the page reads every minute whether network fees are above what the ClaimFPC sponsors (`ObsidionWallet.sponsoredFeesAboveCap`), as the web wallet's Home does, and reports it as `feesAboveCap`. While they are, Home says payments are paused, and the pay sheet makes no send or paylink, so the passkey is never asked for a payment the ClaimFPC would refuse. A request link sends nothing, so it is still made.
- **The TEE signer.** A send needs the token's co-signer, which a balance does not. The first payment connects it, through front-core's `openTeeSigner`.
- **Each payment is an operation.** A send and a paylink run through front-core's `runOperation`, as the web wallet's do, and the account's operations store keeps their records in the wallet database. The reply comes when the node has the transaction, and its record stays `sent` until a task reads its receipt and settles it. The activity reads a link's funding from its record.
- **One payment at a time.** The page refuses the next payment while a payment proves or waits for its block, then reads the balance again. The sdk holds a send until the one before it is in a block, and a payment that waited there could outlast the two minutes the app allows its signature ([Signing a payment](#signing-a-payment)). Sent records hold the next payment across a reload too, until the chain settles them. At sign-in, a record an earlier launch left before its hash ends, because nothing will send it now: it fails when its proof had begun, and is dropped when nothing was proven.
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

- **The page asks, and Swift decides.** The page posts the hash to the app (`src/platform/host.ts`). `PaymentSigner.swift` asks iOS only while a request the user has just confirmed is running: a screen sends a payment through `requestSigned`, which allows one signature for the length of that request, and for two minutes at most. It runs one such request at a time. It refuses a hash that arrives at any other time, or while the app is not in front.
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

The app boots the PXE against the node its config profile names. Its screens copy the web wallet's phone layout, with its font, colors, icons and words, and show only what the page can do. Deposits, withdrawals and notifications have no place on screen. The page's state picks the screen (`src/logic/screen/screen.ts`):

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

- **Creating an account.** The page opens the account of a new passkey and claims its tag ([Signing up](#signing-up)), but no screen asks for one, and nothing carries the registration further: no task watches its deposit or publishes the address the deposit goes to, and a sign-in finds no account whose tag is claimed but unpaid.
- **Sessions.** The web wallet builds its **Page** and most of its **Session** in `web-wallet/src`, which no package may import. The **Stores** both fronts keep (transfers, links, operations, contacts and deposits) and the **Milestones** open through front-core's `openSessionCore`, which the page calls at sign-in. The page composes its own **Tasks** over them, apart from the paylink sweep, which it runs from front-core as the web wallet does. The web wallet's other Tasks and the rest of its **Session** stay in `web-wallet/src` until they move down to front-core.
- **A request sent to a name.** The web wallet delivers one to the other wallet over XMTP. The page has no XMTP client: the web wallet's sits in `web-wallet/src`, and each page that started one would add an installation to the account's XMTP inbox, which holds ten. A request from the app is a link.
- **The links an account made.** The app lists none and takes none back. The account's master key finds its paylinks again (`PaylinkService.recoverPaylinks`), which no screen uses.
- **Short request links.** A request link from the app is the whole code, where the web wallet can announce a short one.
- **Where keys rest.** The PXE's data sits in the web view's default data store, which iOS includes in device backups. Once an account signs in, that data holds its viewing keys until `signOut` or another account's sign-in deletes it. The wallet database beside it holds the secret of each link the account made, which can claim the link, in the same backups. That needs a decision before the app signs in on a network with real funds, so the app refuses to sign in on mainnet.
- **Paylink deep links.** A paylink's fragment is a bearer secret, and iOS does not reserve a custom URL scheme for one app. Expo registers the bundle id as such a scheme in every build. Paylinks must open the app through universal links only, and the app must ignore a URL that arrives on a custom scheme.
- **Android.**

## What the page repeats from the web wallet

The page may not import `web-wallet`, so it repeats three small pieces of it:

- the Vite glue in `vite.config.ts`: the node polyfill resolve fix and the sqlite runtime assets;
- the two shims in `src/shims`, for a native KZG addon and `node:module`;
- `src/platform/pxeStore.ts`, which opens the PXE's store as the web wallet's `createPxeStore` does.

A package below both fronts should own them, beside `passkey-web`.

It also orders shared rules its own way in seven places, where the web wallet's ordering lives in `web-wallet/src`:

- `src/app/signIn.ts` is the fresh-device branch of the web wallet's `enterOnce` (`features/onboarding/oxideOnboarding.ts`), with the catalog's account factories as `features/registration/oxideGenerations.ts` lists them;
- `src/app/signup.ts` is the draw, keep, shuffle and own-tag pick of `features/onboarding/OnboardingScreen/signupFlow.ts`, without its past-user and paylink routes;
- `signUp` in `src/app/signIn.ts` derives a new passkey's account as `platform/auth/WebAlphaAuthService.ts`'s `createPasskey` does, and the page opens it as it opens a sign-in's. It skips front-core's `createAccount`, which also writes the passkey to the browser's passkey map and caches the master key for the next reload: the page does neither, since a sign-in finds the account on Ethereum and the key stays in memory;
- `src/app/registration.ts` composes the registration Tasks as `app/sessionTasks.ts` does, without the link sign-up, the broadcasts and the seeding, and prices the deposit it asks for as `features/onboarding/useRegistrationDepositEntry.ts` does;
- `src/app/account.ts` reads the deployment's facts as `app/pageChain.ts` does, builds the identity catalog as `oxideGenerations.ts` does, and derives the deposit keys and wires the scan as `features/deposit/sipaRail.ts` and `sipaTasks.ts` do, without the parts that publish or that a screen watches;
- `src/app/account.ts` loads the `registered` rail and hands it to front-core's `registeredRailSponsor` as the registration branch of the web wallet's `claimSponsorContext` (`features/registration/claimSponsorship.ts`) does, with the account as its own payer;
- `src/app/receiveCode.ts` runs Receive's code as `features/receive/useReceiveCode.ts` does, with the 10-second retry as a **Task**, withholds it as `ReceiveScreen.tsx` does while the deposit is owed, and stores each code's request as `features/requests/requestLinkCreation.ts` does, without the ready address and the deposit watch.

A rule that changes in front-core or passkey-web reaches both fronts. A step the web wallet adds to its own ordering does not reach the page. The page's bundle is also larger than it needs to be, about 80 MB: front-core has one entry point, so importing its **Service** and **Store** brings in all of it.
