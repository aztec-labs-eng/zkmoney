---
title: Trust assumptions
---

# Trust assumptions

What the wallet assumes rather than defends against. A bug, audit finding or security report whose trigger needs one of these assumptions to fail is out of scope. Cite the IDs in triage evidence.

## TA-1 L1 and L2 endpoints are trusted

The wallet trusts its L1 RPC and L2 RPC endpoints. Each is either the wallet's default or one the user explicitly and knowingly set in place of it. If a default becomes unreachable, the user can always set their own instead. Nothing else can change an endpoint; any way to do so is a security bug.

## TA-2 The operator's build and config profile are trusted

The wallet trusts the build it runs and the config profile it loads, including the default endpoints and the deployment the profile names. The profile comes only from the URL the build names, or from one the user explicitly sets in its place. Nothing else can change the profile the wallet loads; any way to do so is a security bug.

The features document beside the profile is trusted the same way, including the bridge endpoints and contracts it names. Its URL derives only from the profile's. It cannot change anything the profile pins, and it names Oxide contracts only through Oxide features of the profile's pinned deployment.

## TA-3 The user's device is trusted

The wallet trusts the device it runs on: its operating system, browser, browser extensions and passkey authenticator. A finding that needs malware, a malicious extension or access to the unlocked device is out of scope. Other websites, and any link, paylink or message the user opens, are not trusted.

## TA-4 The OHTTP relay and gateway do not collude, and a build gives every user the same gateway

A build that pins OHTTP sends its data-plane requests (the default node, the default L1 RPC except the Oxide and TEE co-signer reads, the account service, Predicate and CCIP-reads) through a relay run by a third party to zk.money's gateway ([OHTTP](../architecture/edge-and-network.md#a-pinned-wallet-request-ohttp)). The relay sees the user's IP address but not the requests; the gateway sees the requests but not the address. The wallet trusts that the two do not combine what they see.

It also trusts that every user of a build reaches the same gateway, with the same key, through the same relay, since a gateway key or relay served to one user alone would tell the gateway which requests are theirs. The build fixes all three (`packages/config-client/ohttp/<profileId>.json`); the live profile can only pick a stand-in relay the build lists, which the wallet shows as degraded. A Desktop build's pin is fixed by its signed installer. The hosted wallet's bundle is served to each address by the operator, so a bundle made for one user could still single them out, and the live profile's contract and asset addresses and its Oxide manifest pointer are not pinned, so a profile served to one user could mark their requests too. Both are [TA-2](#ta-2-the-operators-build-and-config-profile-are-trusted), not this assumption.

Out of scope: a finding that needs the relay and the gateway to share logs, or a build served with a per-user pin. OHTTP does not hide timing, size or request count from the gateway. It does not cover a stand-in relay, which zk.money runs and the wallet marks degraded, an endpoint the user sets in Settings, which goes direct by design, or the flows listed under [egress outside OHTTP](../architecture/edge-and-network.md#egress-outside-ohttp); a report that one of these shows the user's IP address describes documented behavior.
