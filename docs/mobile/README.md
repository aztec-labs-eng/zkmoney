---
title: The mobile app
---

# The mobile app

The mobile app is an Expo app for iOS and Android that runs the web wallet's own code. The wallet's logic is a web page with no interface: the sdk, front-core and a full PXE, as the browser wallet runs them. The app loads that page into a web view that never shows, and draws its screens in React Native from what the page reports.

## Why the wallet runs in a web view

The PXE needs WebAssembly to simulate circuits, to hash, sign and prove with bb.js, and to keep its sqlite store. bb.js ships one WebAssembly build, which needs shared memory and worker threads. A web view runs all of it unchanged, so the app takes a new Aztec version when the web wallet does, with no native port of any Aztec package. That keeps the rule against copying `@aztec/*` logic. The app's one native piece of Aztec is its prover, which is barretenberg itself at a pinned commit ([Proving](#proving)).

React Native's JavaScript engine, Hermes, cannot host the PXE. Its WebAssembly support is [a preview](https://tmikov.blogspot.com/2026/02/webassembly-comes-to-hermes_01829874520.html) that interprets a module and has no shared memory, so bb.js does not load. Hermes also has no worker threads and no store the PXE can open. An iOS app's own process may not compile code at run time, so any JavaScript engine inside it would interpret WebAssembly. A web view's process compiles it.

Two things would reopen the choice: Hermes shipping WebAssembly with shared memory in a React Native release, or Aztec publishing bb.js and the ACVM for React Native. The app's screens reach the page only through the bridge, so another host would change no screen.

The earlier native app took the other path. It replaced each WebAssembly package with a native one, and every Aztec release meant porting them again. It was removed in [#1941](https://github.com/aztec-labs-eng/obsidion-wallet/pull/1941).

iOS runs a web view's content in a process of its own, and so does Android, so the PXE's memory does not count against the app's.

## The packages

| Package | What it is |
| --- | --- |
| `packages/mobile-engine` | The page. A workspace member, built with Vite against sdk and front-core. `src/app` composes the wallet, `src/platform` holds the web view adapters, and `src/protocol.ts` types the bridge. |
| `packages/mobile` | The Expo app. It is outside the pnpm workspace, with its own lockfile, so React Native stays out of the monorepo's install. `modules/wallet-engine` is its one native module, in Swift for iOS and in Kotlin for Android ([the Android app](./android.md)). In `src`, `views` holds a folder per view with its copy, when it has one; `logic` holds a folder per module of code with no UI (the engine client, and the rules and formatting the views use) with its copy and tests. |
| `packages/design/mobile` | The app's design system, `@obsidion/mobile-ds`: its tokens and React Native components, over [design-core](../conventions/design-core.md). It sits with the other design packages, but it is a member of the app's pnpm root, so React Native stays out of the monorepo's install. The app's Metro compiles it and resolves its imports from the app. |
| `packages/mobile-prover` | The build of [the native prover](./native-prover.md). A workspace member with no dependencies, which writes one framework per Aztec major version. |

The app takes two things from the page: its built `dist`, which `pnpm engine:sync` copies into the native module, and the types in `protocol.ts`, which the app's tsconfig maps by path. It takes the prover's built framework the same way, with `pnpm prover:sync`. At run time it imports no workspace package but design-core's dependency-free modules, which its design system imports from source. The app's README has [the steps to run it](../../packages/mobile/README.md#run-it-on-a-simulator).

## The bridge

The page and the app exchange JSON text, so neither side converts a value on the way.

- **State, from the page.** The page posts its whole `EngineState` each time it changes: whether the wallet is loading, ready or failed, which rollup it syncs and whether L1 confirmed it, where the PXE keeps its data, and whether the page can prove on several threads. Once an account signs in, the state adds its address, its name, its balance and whether each action may start. The balance is whole base units as decimal text, because the amount can exceed what a JSON number holds. While the page runs work that iOS would pause with the app, the state adds `busy` ([Leaving the app](#leaving-the-app)). The native module keeps the last state, for an app that starts listening after the page posted it.
- **Requests, from the app.** `EngineRequests` lists them, each with its params and its result: `blockNumber`, `signIn`, `signOut`, `createPasskey` ([Creating a passkey](#creating-a-passkey)), the four an account pays and asks with, `findTag`, `send`, `createPaylink` and `createRequestLink` ([Paying and requesting](#paying-and-requesting)), and the three that keep its contact book, `addContact`, `renameContact` and `removeContact`. A request never rejects: the reply is `{ ok: true, value }` or `{ ok: false, failure }`, where `failure` holds a `WalletError` code. A page that cannot answer, because it has not loaded or iOS ended its process, gives `wallet.notReady`.
- **Signatures, from the page.** To send a transaction the page asks the app for the signed-in passkey's signature over the transaction's hash, and the app decides whether to ask iOS ([Signing a payment](#signing-a-payment)).
- **The store key, from the app.** The page asks the app for the key its databases are encrypted with as it boots, and has the app forget it when the account signs out ([Where keys rest](#where-keys-rest)). The key crosses as hex.
- **New passkeys, from the page.** During a sign-up the user confirmed, the page asks the app to create a passkey, and to read its PRF once when the creation gave none ([Creating a passkey](#creating-a-passkey)).
- **The app's lifecycle, from the app.** Swift calls the page's `zkmEngine.lifecycle` when the app leaves or returns to the foreground, and when iOS ends the background time it held. The page tells Swift when its work that needs that time starts and ends ([Leaving the app](#leaving-the-app)).
- **Proofs, from the page.** An app built with the native prover installs a second handler, named for the prover's Aztec major: `zkmProverV6`. The page asks for the handler of its own Aztec version, sends it a transaction's steps and gets the proof back ([Proving](#proving)). Both cross as base64, because a web view's messages carry no bytes.

A screen turns a failure's code into its own words. A passkey refusal is the exception: passkey-web words its refusals itself, so the failure carries the refusal's name and those words, and a screen shows them as they are. A failure's `detail` is debug text, and only a development build shows it.

In the page, `createEngine` builds the wallet as a front-core **Service** and derives the state as a **Store**, and `serve` puts both on the bridge. A failed boot retries with a backoff, because a phone loses its network often. The signed-in account is a second **Service**, its deposits and its transfer scan **Tasks**, and its balance a **Store** the scan writes. In the app, `createEngineClient` turns the native module into a store that a screen reads with `useSyncExternalStore`.

### A flow on the bridge

The page's `src/protocol.ts` joins the bridge's types, and each area types its own in a file of `src/protocol/`: `account.ts`, `payments.ts`, `contacts.ts`, `activity.ts`, `passkeyCreation.ts`, `lifecycle.ts` and `actions.ts`. A new flow, such as a withdrawal, adds a file named after it, so two flows never edit the same lines. `protocol.ts` re-exports every file, and the app imports from it alone.

A flow crosses the bridge in two pieces:

- **One slice of state.** The flow's state is one serializable value in `EngineState`, or in its `account` when the flow belongs to the account, named after the flow, such as `withdraw`. The page computes it with a front-core **Selector** over its **Stores**, and the app draws it as it is. A screen reads where the flow stands from the slice, never from a reply.
- **One request, `<flow>Action`.** Its params name the action, as `{ action: "confirm" }`, with that action's own fields beside it. Its reply holds only what the state can't carry, such as a paylink's address, and `null` otherwise.

An action that sends a transaction asks for the passkey's signature, and `signedRequests` in `src/protocol/signing.ts` names it: `true` for a request whose every call signs, such as `send`, or the action that signs, such as `withdrawAction: "confirm"`. The app sends those through `requestSigned`, whose params type allows only that action. The build writes the same list beside the page as `signing.json`, and the native module reads it (`SigningPolicy.swift`, and `SigningPolicy.kt` on Android): it opens a signing window only for a request the list names, and for an action request only when its params name that action, so the flow's other actions open none. A new signed flow adds its entry to the list and changes no Swift or Kotlin.

The state carries the bridge's version, `protocol`. The app compares it with its own (`PROTOCOL` in the app's `src/logic/engineClient/engineClient.ts`), and when they differ it says it can't run the wallet, as for a page bundled from another build. `ProtocolVersion` types both values, so raising it fails each side's typecheck until that side is raised too. Raise it for a change that an app built before it would misread, such as a removed or renamed field or request. A new optional field doesn't need it.

## The web view

`modules/wallet-engine` owns one `WKWebView` for the life of the process. Reloading the app's JavaScript makes a new native module, which takes over the same web view: a second page could not open the PXE's data while the first holds it. The rules below are iOS's; [the Android app](./android.md#the-web-view) says how each holds there.

- It keeps the page's data in a data store of its own, `WKWebsiteDataStore(forIdentifier:)`, which no other web view shares. The default store's tracking prevention could delete the page's data an hour after a tap in another web view, since the page itself is never tapped. Earlier builds kept the page's data in the clear in the default store, which no other web view uses, so the module deletes everything in it once, retrying at each launch until the delete completes.
- It serves the page from the app bundle at `zkm-engine://app/`, through a URL scheme handler. A page loaded from a file URL gets no response headers, and the page needs the cross-origin isolation headers to share memory between its proving threads. WebKit treats the scheme as a secure context, so the page has OPFS.
- It sits in the app's window, one point wide and almost transparent. WebKit suspends a web view that is in no window.
- It refuses every navigation away from its own origin, and hears messages only from the page's own main frame. WebKit gives a message handler to every frame.
- It asks for mobile content, so its user agent names an iPhone and bb.js applies its own iPhone memory settings. A desktop user agent gets a Mac's sizes, which exhaust a phone's memory ([why](../conventions/bb-ios-settings.md#why-it-exists)).
- Safari can inspect it only in a debug build. A debug build also writes the page's uncaught errors to the device log, marked `[wallet page]`, because a hidden web view has no console.
- When iOS kills the web view's process to free memory, the module tells the app the page has no state, and loads the page again. The PXE opens the data it saved.

The PXE's data is sqlite over OPFS, in the web view's own storage, named by the rollup the boot checks settle on. Beside it, a second sqlite database named the same way holds what the web wallet keeps on disk of each account: its transfers, links and deposits, how far each of their scans got, and its contact book. Each account's records sit under one prefix, `obsidion.<address>.`, shaped like a web wallet Session's namespace with the address for its id, and open through front-core's `openSessionCore` as the web wallet's do. A relaunch reads them back and scans only what is new, so a contact someone deleted stays deleted. Both databases are encrypted with a key the app keeps on the phone ([Where keys rest](#where-keys-rest)). A web view without OPFS keeps both databases in memory, and the state says so. Signing out deletes both.

On iOS, the app is built for iPhone only. Nobody has run it on an iPad.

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

The domain and the salts come from `passkey.json`, which the page's build writes beside the page: the domain from the web wallet's `VITE_PASSKEY_ENVIRONMENT`, and the salts from passkey-web's `prfSalts`. The app reads the file from its bundle, so Swift holds no copy of a salt. `pnpm engine:sync` refuses a page built for a domain that `app.config.ts` does not name.

iOS shows its passkey sheet only for a domain whose `apple-app-site-association` file lists the app's ID under `webcredentials`, and that the app's entitlement names. That file gives the app full passkey authority over every account on the domain, as the related-origins file does for a web origin. Each build of the app names one domain (`APP_VARIANT` in `app.config.ts`): the staging build, `money.zk.mobile.staging`, names `staging.zk.money`, and the store build, `money.zk.mobile`, names `auth.zk.money`. Each domain's file lists its build, and staging's lists the store build too. Both still list the prototype build, `money.zk.mobile-proto`, until no test phone runs it. The sandbox's passkeys live under `localhost`, which no app can be associated with. Android reads another file, the domain's Digital Asset Links ([the Android app](./android.md#signing-in)).

The page runs the web wallet's rule for a device that has never held the account (`src/app/signIn.ts`). The rules are passkey-web's and front-core's, and the page orders them:

1. Each PRF slot gives a candidate master key, behind passkey-web's gates on the answer.
2. The signature recovers to two possible public keys. The account a candidate predicts on Ethereum lists the keys installed on it. That list picks the passkey's key and gives the account's whole key set.
3. The Registry's record must name the address a candidate derives with that set. The account's name is the one the passkey carries, when it hashes to the name that record registered.

The page derives a master key from the passkey's PRF output alone. A backup passkey's PRF opens an envelope that holds the master key, and the page opens no envelope, so a backup passkey finds no account. An account registered only on a retired rollup finds none either. A refusal is passkey-web's own error, such as `NoWalletForPasskeyError`, worded for an iPhone.

The page then registers the account in the PXE. Its signer asks the app ([Signing a payment](#signing-a-payment)). A PXE holds one person's accounts: the signed-in account and, once it has rotated, the single-key accounts that pay its fees ([Paying and requesting](#paying-and-requesting)). When it lists any other account, from a sign-in on an earlier launch, the page has the app forget the store key, deletes its data and boots the wallet again under a new key before it registers this one. The PXE lists an account once its registration finished. A page killed halfway through one leaves that account's keys unlisted, which this check cannot see: the PXE has no call that lists the keys it holds.

The master key stays in the page's memory, and nothing saves it between launches. A reload therefore signs the account out, though the PXE and the wallet database keep their data until the same account signs in again or another replaces it. `signOut` stops the PXE, has the app forget the store key, deletes everything the page keeps on disk, every rollup's store included, and reloads the page. It needs no booted wallet. It reloads even when the delete fails, and its reply says whether the data stayed readable.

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
- **Fees.** Each transaction pays through the ClaimFPC's `registered` rail, on every network, as the web wallet's sends and paylinks do. front-core's `registeredRailSponsor` picks the context: an account that holds the rail's subscription note rides it as it is, and one that holds none carries a subscribe leg in the same batch, gated on the NamePortal's message about its name. The page reads that gate from what sign-in already reads: the ClaimFPC generations, the master key's bootstrap key, the portal and the L1 Inbox, scanned from the rollup's first deployment. A subscribe that landed is noted, so the next batch rides without reading the note again. Every batch that lands also owes its ClaimFPC a refuel check, which front-core's `fpcRefuels` task runs as a background proof, as the web wallet's does (`src/app/sponsorMined.ts`). The passkey signs once, first (`authorizeSponsoredBatch`), so a subscribe adds no second prompt. A batch the ClaimFPC refuses fails with `sponsorship.allowanceExhausted`, `sponsorship.feesTooHigh` or `sponsorship.paused`, one whose note could not be read with `sponsorship.unconfirmed`, and one whose registration has not reached the rollup with `sponsorship.registrationPending`; nothing is sent in each case.
- **A rotated account.** An account whose key set lists more than one passkey (a backup passkey was added) has moved to a new address, and its subscription can stay on its previous single-key account. The page pays through that account as the web wallet does, with front-core's `sponsorAccounts` (`src/app/feePayer.ts`). The first single-key account of the account's keys that holds the rail's note pays the batch's fee, and the page records it per ClaimFPC, so a later launch reads no note to find it. The page registers that account in the PXE, with the app's passkey as its signer when the signed-in passkey is its key, and otherwise with a signer that never signs. The passkey still signs once, for the account that sends: the payer only names the ClaimFPC's user. A rotated account whose single-key accounts hold no note subscribes itself, as the web wallet's does.
- **Fees above the ClaimFPC's cap.** While an account is signed in, the page reads every minute whether network fees are above what the ClaimFPC sponsors (`ObsidionWallet.sponsoredFeesAboveCap`), as the web wallet's Home does, and reports it as `feesAboveCap`. While they are, Home says payments are paused, and the pay sheet makes no send or paylink, so the passkey is never asked for a payment the ClaimFPC would refuse. A request link sends nothing, so it is still made.
- **The TEE signer.** A send needs the token's co-signer, which a balance does not. The first payment connects it, through front-core's `openTeeSigner`.
- **Each payment is an operation.** A send and a paylink run through front-core's `runOperation`, as the web wallet's do, and the account's operations store keeps their records in the wallet database. The reply comes when the node has the transaction, and its record stays `sent` until a task reads its receipt and settles it. The activity reads a link's funding from its record.
- **One payment at a time.** The page refuses the next payment while a payment proves or waits for its block, then reads the balance again. The sdk holds a send until the one before it is in a block, and a payment that waited there could outlast the two minutes the app allows its signature ([Signing a payment](#signing-a-payment)). Sent records hold the next payment across a reload too, until the chain settles them. At sign-in, a record an earlier launch left before its hash ends, because nothing will send it now: it fails when its proof had begun, and is dropped when nothing was proven.
- **The wallet database keeps each payment.** The page's scan stores the account's transfers, and front-core's `rebuildPaylinks` recovers each link the account made, address included, from the chain with the master key, in the links pass front-core's `chainPass` runs (`src/app/activity.ts`). Activity lists both. A payment's record holds no address, so until that pass finds the link its address is only in the reply, and the screen says to share the link before leaving.
- **`<wallet>` is the network's web wallet** (front-core's `walletBaseUrl`). `VITE_LINK_ORIGIN` names another, such as a local one for the sandbox.

On the sandbox, a scripted run in a browser has the page send to another account's name, make a paylink that the web wallet claims and make a request link that the web wallet opens, with a virtual passkey standing in for iOS. On staging, an iPhone has signed in, paid and made paylinks with the app, and a Pixel 7a has signed in and paid ([the Android app](./android.md#signing-in)).

## Creating a passkey

`createPasskey` creates a passkey for a name and holds what it derives from in the page, for the account that follows. It registers nothing, and the page refuses it once an account has signed in. The rules are the web wallet's: the page runs passkey-web's `runPasskeyCreation` on a phone, which checks the route, the provider and the backup flag, and reads the PRF again when the creation gave none. Only the ceremony underneath is the app's (`src/platform/passkeyCeremony.ts`), so no rule has a second copy.

- **The app asks, during a sign-up the user confirmed.** A screen sends `createPasskey` through `requestCreating`. While that request runs, `PasskeyCreator.swift` lets the page ask for one passkey within two minutes, and then lets it read that passkey's PRF once. It refuses any other time, while the app is not in front, and a read of any other passkey.
- **The page writes the passkey's name and handle, and nothing else.** The handle carries the name, as the web wallet's does, so a sign-in on any device reads it back. Swift picks the challenge, and the domain and the salts come from `passkey.json`, as for a sign-in. iOS asks for user verification, because a PRF read without it is another secret.
- **The PRF outputs go from Swift to the page**, as the reply to the page's own message, and never through the app's JavaScript. iOS hands back the attestation object, and the page reads the new key, its flags and its provider's id from it with passkey-web's parsers.
- **The new passkey signs from then on.** When `createPasskey` succeeds, Swift keeps the new passkey's id as the one that signs, as a sign-in does. The page creates one only while no account is signed in, so the id of a signed-in account's passkey never changes.
- **A closed sheet creates nothing.** The request ends as `aborted`. A sheet closed at the read ends it the same way, after iOS saved the passkey. Any failure after iOS saved the passkey carries `passkeyWritten`, so a screen can say a passkey was saved, as passkey-web's refusals do.
- **iOS creates a passkey on this phone alone**, through `ASAuthorizationPlatformPublicKeyCredentialProvider`. The app offers no security key, and passkey-web's phone route refuses a passkey another device made. If iOS gives no PRF output at creation, the read asks for Face ID a second time.
- **A sandbox build replays a recording.** iOS cannot ask under `localhost`, so `createPasskeyFromRecord` takes a `RecordedCreation`: the handle, iOS's answer and the read. Like a recorded sign-in, it must come from a passkey to throw away. A release build refuses it.

No screen creates a passkey yet. A test build on an iPhone, with a button added for the test, and a debug build on a Pixel 7a, called through its debugger, have each created one. Both phones gave the PRF outputs at creation, so the second read has not run on a phone. A failed creation leaves the passkey on the phone, where the person deletes it in the Passwords app: the page's call that asks a browser to forget one does not reach iOS.

## Signing a payment

An account verifies a passkey's signature over a transaction's hash. So a payment needs the passkey to sign a hash the page built, which is what [signing in](#signing-in) never lets a page do.

- **The page asks, and Swift decides.** The page posts the hash to the app (`src/platform/host.ts`). `PaymentSigner.swift` asks iOS only while a request the user has just confirmed is running: a screen sends a payment through `requestSigned`, which allows one signature for the length of that request, and for two minutes at most. The native module takes only the requests the page's signing policy names ([A flow on the bridge](#a-flow-on-the-bridge)). It runs one such request at a time, and it refuses a hash that arrives at any other time. A hash can arrive while the app is not in front: an alert from iOS, the notification shade or Control Center can come up just before it. Then the signature waits for the app to come back, inside the same two minutes, and the sheet shows only once it is back. The signature is refused if the window runs out or the request ends first. `SignatureWindow.swift` holds that rule, and `pnpm test:swift` runs its cases. Android's signer follows the same rule ([the Android app](./android.md#signing-a-payment)).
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
- **A proof pauses once the app's background time runs out.** The app holds about 30 seconds of it while a proof runs ([Leaving the app](#leaving-the-app)). Then iOS suspends the app, and the proof goes on when the app returns. It is lost if iOS ends the app first.
- **Each proof writes to the device log, in Release too**, under the app's bundle id with the category `prover`: when it started, then how long it took, its memory mode, whether it succeeded, the proof's size, and how many files and bytes of the CRS it downloaded. The framework downloads inside its one call, so a proof that downloaded counts that time in its own, and the next proof shows proving alone. A proof the app was suspended through counts the suspension too. The app compares the CRS files' sizes, not their dates, which the App Store asks a reason for. The log holds those numbers and the mode, never the steps or the proof. A failure names its step, `free storage`, `files` or `framework`. Its reason is the framework's own text, which could quote an input, so the log keeps it private, and a device shows it only to an attached debugger.
- **The app carries one Aztec version's prover.** `scripts/sync-prover.mjs`, the module's podspec, `ChonkProver.swift` and `EngineHost.swift` name version 6. An app that carries a second version, as during a migration, needs each of them once more.
- **The app's minimum is iOS 18.4.** The app links the framework, which loads on no earlier iOS. Signing in also needs iOS 18.0, the first iOS that gives an app a passkey's PRF outputs. `app.config.ts` and the module's podspec set it, and `pnpm prover:sync` refuses a framework that needs a later iOS than either.

A simulator cannot prove one of the wallet's own transactions natively: it holds no passkey that could sign one. An iPhone 16 Pro has proved them natively with a staging build since 2026-11-15. One proof there took about 4 seconds, read from the app's file dates, because that build came before the proof log above.

## Where keys rest

The page's two databases hold what an account must keep from anyone else. From a sign-in until `signOut` or another account's sign-in deletes it, the PXE's data holds the account's viewing keys, which read its whole history and balance. The wallet database holds the secret of each link the account made, which claims the link's funds. Both sit in the web view's storage, which iOS puts in device backups: WebKit keeps a site's storage out of backups for its first 24 hours only.

So the page encrypts both with a key the app keeps on the phone. The kv-store's sqlite encrypts the databases' files with ChaCha20, block by block, under that key (`src/platform/pageStores.ts`). The app keeps the key in the Keychain as a `WhenUnlockedThisDeviceOnly` item (`modules/wallet-engine/ios/StoreKey.swift`), which iOS wraps with the phone's own key in every backup. A backup restored onto the same phone opens as before. On another phone, whether from a backup or a transfer, the databases are ciphertext that no key there reads. On Android, the module keeps the key wrapped by a Keystore key and leaves the web view's storage out of backups and transfers ([Android](./android.md#where-keys-rest)).

The page asks for the key each time it boots, and the app makes one on the first ask. A locked phone neither gives nor saves the key, so a page that boots while the phone is locked waits for the user to unlock it; the app asks the Keychain again each second. The Keychain keeps the item when the app is deleted, so a reinstall finds the old key and no data.

When either database does not open with the key, the page deletes all its data and opens both empty. That happens after a restore or a transfer onto another phone, and after a sign-out whose delete failed. The PXE then syncs from the chain again at sign-in, the page finds the account's links again from its master key, and it scans the transfers again. What the user added by hand is lost: the contacts, as in a new browser.

A sign-out, and another account's sign-in, has the app forget the key before the page deletes the data. A delete that fails or stops halfway then leaves only ciphertext, which the next boot deletes, so the sign-out reports a failure only when the delete failed and the key stayed. A page with no app to give it a key keeps its data in the clear on the sandbox, and refuses to boot on any other network (`config.invalid`).

`pnpm test:browser` in `packages/mobile-engine` runs the databases in Chromium: ciphertext on disk, a typed failure under the wrong key, the delete and fresh start, and the sign-out. `pnpm test:browser:webkit` adds WebKit, which needs `npx playwright install --with-deps webkit` first.

On 2026-11-18 the encryption passed its checks on Théo's iPhone 16 Pro and Pixel 7a, with staging builds. On each phone, a fresh install signed in and paid, and neither store's files on disk had a SQLite header or held the name of a contact added for the check. A log out and back in left none of the old data. An update over a build that kept the databases in the clear deleted them, and the page opened encrypted ones. A restore or transfer onto another phone, and an update from one encrypted build over another, have not run, at Théo's word. [The Android app](./android.md#where-keys-rest) has the Pixel's details.

The app still refuses to sign in on mainnet (`src/logic/passkey/passkey.ts`), because the page cannot pay mainnet's fees ([What the app does](#what-the-app-does)).

## Leaving the app

iOS suspends an app soon after it leaves the foreground, and the web view with it. Work in the page stops there and goes on when the app returns, unless iOS ends the app first, which loses it. A payment is safe once the node has its transaction: the chain finishes it with no app running.

- **The app tells the page where it is.** `AppLifecycle.swift` calls the page's `zkmEngine.lifecycle` with `background` when the app enters the background, and with `foreground` when it returns. A page that loads hears where the app is with its first state. In the background the page's Tasks and Queries pause, as the web wallet's do in a hidden tab, so they spend none of the app's background time. On return each runs at once, and the page wakes every other poll that waits on its pace (`Pace.wake`).
- **The page asks for time.** `backgroundWork`, in `src/app/lifecycle.ts`, runs the page's long work. It posts `{ kind: "work", body: "start" }` when the first piece starts and `"end"` when the last settles, and Swift holds a `UIApplication` background task in between. A payment holds it from the request until the node has the transaction, not until the block. A native proof holds a task of its own in Swift. No background mode is needed, so `app.config.ts` does not change.
- **The time is short.** iOS gives about 30 seconds once the app leaves the foreground. That covers a short trip out of the app, not a bb.js proof or a slow node, so the person still needs to keep the app open.
- **When the time runs out**, iOS calls the task's expiration handler. Swift ends the task and calls `lifecycle` with `expired`, which the page hears when it next runs. The page marks the work that was running as interrupted and aborts the `expired` signal `backgroundWork` gave it, so a record of that work can say so. The work goes on if the app returns.
- **The state says what runs.** `EngineState.busy` lists the work that needs the app open, `send` or `createPaylink`, and says whether iOS ended its time. A screen that shows it asks the person to keep the app open. None draws it: the leave notice that would, #4146 on iPhone and #4149 on Android, is parked until the core works on both platforms.
- **The page listens to the app, not to `visibilitychange`.** By WebKit's source, a web view in a window is visible only while its app is out of the background, so the page's own `visibilitychange` should follow the app. Nobody has watched it on a phone, and the event can come after iOS has suspended the page, so the app tells the page instead.
- **The web view's process is WebKit's to run.** A native proof runs in the app's process, which the background task keeps running. Proving with bb.js, and sending, run in the web view's process. By WebKit's source, WebKit keeps that process running while a request from the app is in flight, which a payment is, and asks iOS for the app's background time itself. Nobody has watched either on a phone.

On 2026-11-17, a release build on Théo's iPhone 16 Pro passed three trips out of the app: a payment with 5 to 10 seconds away, a payment with about a minute away, past the 30 seconds, and an idle minute away. Only the outcomes were seen: the page's `busy` state and the prover's log lines were not.

Android does the same in `AppLifecycle.kt`, with a foreground service in place of the background task. Android gives that service about 3 minutes once the app leaves, and a Pixel 7a has run it ([the Android app](./android.md#leaving-the-app)).

## The store build's settings

`packages/mobile/app.config.ts` holds what App Store Connect checks on each upload. `ios/` is generated from it, so `expo prebuild` runs again after any change.

- **Two builds.** `APP_VARIANT` picks one when `ios/` or `android/` is generated. `store` is the App Store build, `money.zk.mobile`, on production's passkey domain. `staging`, the default, is `money.zk.mobile.staging` on staging's. Both show the name zk.money on the home screen, so on a phone only their IDs tell them apart. The IDs differ on both platforms, so both install on one phone, and App Store Connect takes only the store build under the store record.
- **Version and build number.** `version` is the version the store shows: 0.0.1 for the first release, as the team chose on 2026-11-19, raised by hand for each one after. `ios.buildNumber` is the minute, in UTC, of the `expo prebuild` that wrote `ios/`, as `YYYYMMDDHHMM`. App Store Connect refuses a build number it already has for a version, so each upload comes from its own `expo prebuild --clean`, and two prebuilds a minute or more apart never collide.
- **No custom URL scheme.** Expo adds the bundle ID as one to every build. `ios.infoPlist` sets `CFBundleURLTypes` to an empty list, which keeps Expo's out of the Info.plist: a paylink's fragment is a bearer secret, and any app can claim a custom scheme ([What the app does](#what-the-app-does)).
- **Export compliance.** `ios.config.usesNonExemptEncryption` writes `ITSAppUsesNonExemptEncryption` as false, so an upload does not ask the encryption questions each time and App Store Connect expects no export documentation. The team chose false on 2026-11-18. The page does encrypt and decrypt notes with AES-128 in barretenberg's WebAssembly (`Aes128` in `@aztec/foundation`, and the Oxide token's note delivery), so a later change to the classification changes this one value.
- **Launch screen.** iOS shows `assets/LaunchScreen.storyboard` until the app draws its first frame: the canvas color, `#070707`, and nothing else. A config plugin, `plugins/withLaunchScreen.js`, copies it over the storyboard of Expo's template, which points at an image the app does not have.
- **Privacy manifests.** Apple asks each binary that calls a required-reason API to say why ([Describing use of required reason API](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api)).
  - The app's manifest, from `ios.privacyManifests`, declares disk space for `E174.1`: `ChonkProver.swift` reads the free space before a low memory proof and refuses one under 1 GiB. When `pod install` runs, React Native adds its own entries and those of each pod that ships a manifest in its `resource_bundles`.
  - The `WalletEngine` pod ships the same declaration, in `modules/wallet-engine/ios/PrivacyInfo.xcprivacy`.
  - The prover framework carries `packages/mobile-prover/src/PrivacyInfo.xcprivacy`, which declares file timestamps for `C617.1`: barretenberg calls `stat` and `fstat` on the cached CRS files in the app's caches folder (`get_bn254_crs.cpp`). Its build refuses a slice that imports a required-reason C function whose category the manifest does not declare, and `pnpm prover:sync` refuses a framework without a manifest ([the native prover](./native-prover.md#build)).
  - Each manifest says the app tracks nobody and collects no data type. The team chose on 2026-11-18 to keep that for now, so the page's requests to the node, the L1 RPC and the account service count as no collected data, and the App Store's privacy answers must agree with it.
  - Xcode's privacy report on an archive, and the email Apple sends after an upload, are the checks that these declarations are complete. Neither has run.

## What the app does

The app boots the PXE against the node its config profile names. Its screens copy the web wallet's phone layout, with its font, colors, icons and words, and show only what the page can do. Withdrawals and notifications have no place on screen, and a deposit shows only as a row of activity. The page's state picks the screen (`src/logic/screen/screen.ts`):

- **The boot screen**, while the wallet starts or after it failed to: the web wallet's spinner and "Loading zk.money…", with the failure's words while the page tries again.
- **The landing**, once the wallet is ready: the web wallet's landing, with Log in in place of Create Account. Log in asks the phone for a passkey and signs in the account the page finds. Dismissing the sheet returns to the landing with no message. The button is disabled in a build that cannot sign in.
- **The shell**, once an account is signed in: the web wallet's phone header, page and tab bar (`src/views/Shell/Shell.tsx`). The header's search looks a name up as the user types, and a name that can be paid opens the pay sheet. The menu holds the pages and Log out, which asks first and keeps the menu up until the page has signed out. It asks the web wallet's question, without the web wallet's warning that a transaction is still being sent. The page's last state shows the account until its reload, so the shell waits for that. When the delete failed, the landing says the data stayed.

The tab bar holds the three of the web wallet's pages that the app can fill, and the menu adds Activity:

- **Home**: the balance, with Receive and Send, and the three newest rows of activity, or of what is pending, with View all. The balance is in dollars, floored to the cent, as the web wallet shows it. The page says so while a deposit may be missing from the figure.
- **Requests**: the web wallet's New request page. It makes a request link for the amount, or none for any amount, and the note as the user types, and shows it as the web wallet's code with Share link. An account whose passkey carries no name cannot ask.
- **Send**: Send via paylink, the web wallet's "What is a paylink?" explainer, and the recent contacts, with View all contacts. That opens Contacts, with its own search. A contact's page shows the transfers with them as a chat, with Send. It adds someone new to the book, and renames or deletes a saved contact.
- **Activity**: the account's transfers, the links it made and its deposits, filtered by kind and grouped by day. A row opens the transaction's detail sheet, which shares and copies a link the account made.

A send to a name and a paylink open the web wallet's pay sheet (`src/views/PaySheet/PaySheet.tsx`): an amount within the balance and a note, a review, then the passkey while the page proves. A send ends on what was sent. A paylink ends on the link, with Share and Copy paylink. Leaving a paylink that was never shared or copied asks first. Its words still say the app won't show the link again, though Activity lists it once the page has rebuilt it from the chain.

A sandbox build cannot ask for a passkey, so a development build of one signs in with a test passkey's recorded answer, which it reads from `EXPO_PUBLIC_TEST_PASSKEY` ([how to set it](../../packages/mobile/README.md#sign-in-on-a-sandbox-build)). The page takes a recorded answer as it takes a fresh one, because it never picks the challenge. The answer holds the PRF outputs that derive the account's master key, so it must come from an account to throw away. The app uses it only when iOS cannot be asked (`src/logic/passkey/passkey.ts`). A release build never reads the variable, so a release build of a sandbox page cannot sign in. No build signs in on mainnet yet ([Where keys rest](#where-keys-rest)).

These are not built:

- **Creating an account.** The app can create a passkey ([Creating a passkey](#creating-a-passkey)), but no screen asks for one, and nothing opens an account with it yet.
- **Sessions.** The web wallet builds its **Page** and most of its **Session** in `web-wallet/src`, which no package may import. The **Stores** both fronts keep (transfers, links, operations, contacts and deposits) and the **Milestones** open through front-core's `openSessionCore`, which the page calls at sign-in. The page composes its own **Tasks** over them, apart from the paylink sweep, which it runs from front-core as the web wallet does, and builds Activity's feed of transfers, links and deposits from those stores (`src/app/activity.ts`). Requests, withdrawals, Savings moves, upgrades, the web wallet's other **Tasks** and the rest of its **Session** stay in `web-wallet/src` until they move down to front-core.
- **A request sent to a name.** The web wallet delivers one to the other wallet over XMTP. The page has no XMTP client: the web wallet's sits in `web-wallet/src`. That client registers a new installation in the account's XMTP inbox whenever it starts without its local database, and revokes the inbox's oldest once the inbox holds ten. The page deletes its data at every sign-out, so each sign-in would register one. A request from the app is a link.
- **Taking a link back.** Activity lists the links an account made, but the app takes none back.
- **Short request links.** A request link from the app is the whole code, where the web wallet can announce a short one.
- **Paylink deep links.** A paylink's fragment is a bearer secret, and iOS does not reserve a custom URL scheme for one app. Expo registers the bundle id as such a scheme in every build, so the app's config drops it ([The store build's settings](#the-store-builds-settings)). Paylinks must open the app through universal links only, and the app must ignore a URL that arrives on a custom scheme. Links that open the app, #4053 on iPhone and #4174 on Android, are parked until the core works on both platforms.

## What the page repeats from the web wallet

The page may not import `web-wallet`, so it repeats three small pieces of it:

- the Vite glue in `vite.config.ts`: the node polyfill resolve fix and the sqlite runtime assets;
- the two shims in `src/shims`, for a native KZG addon and `node:module`;
- `src/platform/pxeStore.ts`, which opens the PXE's store as the web wallet's `createPxeStore` does.

A package below both fronts should own them, beside `passkey-web`.

It also orders shared rules its own way in two places, where the web wallet's ordering lives in `web-wallet/src`:

- `src/app/signIn.ts` is the fresh-device branch of the web wallet's `enterOnce` (`features/onboarding/oxideOnboarding.ts`), with the catalog's account factories as `features/registration/oxideGenerations.ts` lists them;
- `src/app/account.ts` reads the deployment's facts as `app/pageChain.ts` does, builds the identity catalog as `oxideGenerations.ts` does, and derives the deposit keys and wires the scan as `features/deposit/sipaRail.ts` and `sipaTasks.ts` do, without the parts that publish or that a screen watches;
- `src/app/account.ts` loads the `registered` rail and hands it to front-core's `registeredRailSponsor` as the registration branch of the web wallet's `claimSponsorContext` (`features/registration/claimSponsorship.ts`) does, with the account as its own payer.

A rule that changes in front-core or passkey-web reaches both fronts. A step the web wallet adds to its own ordering does not reach the page. The page's bundle is also larger than it needs to be, about 80 MB: the page imports front-core through `./headless`, which re-exports all of front-core's React-free code, so importing its **Service** and **Store** brings in all of that.
