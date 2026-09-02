---
id: obsidion-wallet#0001-parallel-fpc-rails
title: Parallel FPC rails
status: draft
owner: grego@aztec-labs.com
---

## Problem

Right now the ClaimFPC is drainable due to the fact that the account service unconditionally signs a
NameClaim regardless of the user being registered on Oxide's AccountRegistry, or having paid for the
tag. We cannot check registration SIPAs or payments on account-service for legal reasons, and we
still need to sponsor the broadcast of the registration SIPA (but nothing else).

The plan is divided into two halves:

Oxide is going to to change (TBD by the oxide team). They will emit an L1->L2 message with an
arbitrary, user-chosen rollup and recipient that in our particular case will be set to the FPC.
During a migration, it will also emit a message that targets the NEW FPC and NEW rollup (user
metadata change)

The FPC is going to gain generic support for multiple policies/rails:

We'll have a very strict policy that only allows broadcast_sipa to be executed, whitelisted, single
shot (no refill). It will be gated on the current NameClaim signature scheme.

We'll have a new rail that uses the current BY_ANY policy for all the current sponsorships. It will
be gated by proving the existence of an L1->L2 message emitted by the accountregistry, showing the
user ACTUALLY registered and that the user controls the L2 address that the registration is credited
to

## Requirements

- **R1**: The FPC supports multiple policies and gates
- **R2**: The overall FPC structure (gate for subscription, sponsor once subscribed) is maintained
- **R3**: The subscriptions can have auto refillable daily tx limits or not
- **R4**: It is possible to broadcast a registration sipa using a strict rail gated on the
  NameClaim, but nothing else.
- **R5**: It is possible have all the other zkmoney sponsored flows using a rail gated on the L1->L2
  message emitted by the account registry

## Invariants

- **I1**: The schema survives the "phone in the ocean" test. It is possible to recover a
  subscription, or to subscribe for the first time just from onchain data.

## Non-goals

Checking payment status on account-service Adding additional signatures or endpoints in
account-service Changes in oxide
