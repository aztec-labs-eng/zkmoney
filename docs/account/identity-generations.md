# Identity generations

Oxide can replace its L1 account factory and keep the NameRegistry and the AccountMetadataRegistry. `OxideAccountFactory.predictAccountAddress` deploys each account as a CREATE2 clone of the factory's own `implementation`, so a replacement factory predicts a **different** L1 account for the same bootstrap key. A user who registered before the change keeps their passkey, their username, their L1 account and their L2 account; only the factory that predicts the account changes.

## The generation

A **generation** is one deployed ClaimFPC plus the three L1 addresses its on-chain `Config` pins:

| Field | What it is |
| --- | --- |
| `factory_address` | the account factory that predicts the account |
| `implementation_address` | the clone target that factory deploys |
| `name_portal_address` | the NamePortal whose message the registration rail accepts |

The wallet reads this `Config` with `get_config`, which is `unconstrained` and runs with `{ from: NO_FROM }`. The read needs no account and pays no fee, so sign-in reads every published generation before it has an account to adopt.

## How the catalog is built

`readClaimFpcIdentityCatalog` takes the ClaimFPC record from the config profile: the `current` address plus every address in `meta.retired`. `loadOxideGenerations` reads each one from the live node and labels it with the live rollup version. Reading from the live node is what confines the catalog to this rollup.

Evidence that cannot be read is never read as an absence:

- a profile that publishes no ClaimFPC, a malformed `retired` list, or an entry that names no address raises `ClaimFpcCatalogUnavailableError`;
- a generation whose `Config` does not answer raises the same error.

Sign-in then blocks and the user can try again. A missing generation would hide an existing account and offer its owner a new registration.

## How an account is found

`resolveOxideIdentity` admits a generation only when every one of these holds:

1. the generation's rollup version equals the live one;
2. the generation's NamePortal reads the preserved NameRegistry;
3. the factory still clones the implementation the `Config` pins.

For each admitted generation it predicts the account from the bootstrap key, reads `nameOf`, and reads the account's metadata record. The record must name the recovered L2 address **and** the live rollup: an L2 address only means something inside one rollup.

The outcome is one of four:

| Outcome | Meaning | What the wallet does |
| --- | --- | --- |
| `verified` | one account, named, and its record names this candidate | enters the account |
| `unverified` | an account holds a name this device cannot attribute | refuses; adopting it or registering over it both lose the account |
| `no-generation` | no published generation was admitted | refuses; the evidence is missing, not absent |
| `none` | admitted generations hold no name for this key | a real new user, who signs up |

Two distinct **named** accounts raise `AmbiguousOxideIdentityError`, whatever the catalog order. The wallet never chooses one.

Several generations that bind one account are normal, and are not an ambiguity.

## Which ClaimFPC pays

A ClaimFPC accepts only the portal message its own `Config` pins, and its gate re-derives the owner from its own factory. A fresh portal message addressed to the current instance does not make that instance able to gate an account another factory predicted. So a batch rides:

1. the instance the profile names current, when the account already holds a subscription note for the rail and that rail pays for the deployment's token; otherwise
2. the instance of a generation that binds the verified identity, taking the first one whose rail pays for the token and whose portal message is ready.

An account the session does not own, a rotated wallet's previous account moving its funds, cannot mint and takes no generation: after the current instance it rides the first instance in the profile's `retired` list on which it already holds the note and whose rail pays for the token. A batch pinned to one deployment's instance asks that instance alone. With no note on any published instance its batch fails.

Several compatible instances are not an ambiguity. Nothing falls back to an instance this account cannot satisfy.

## Boundaries

- Readiness is not billability. `sponsoredRailPending` says whether this account can ride the sponsored rail; it supplies no operation calls, so it cannot promise that a given batch is paid for.
- Pending registration recovery is out of scope here. `resumePendingRegistration` still predicts through the active factory, so a funded registration that was pending before a factory change is not carried by this model.
- Same rollup only. A ClaimFPC does not survive a rollup change, so cross-rollup sponsorship is a different problem.
