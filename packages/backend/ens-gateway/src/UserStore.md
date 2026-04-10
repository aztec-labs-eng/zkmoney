# Designing the User Store

To allow people to change their names and to ensure that users are always routing funds to the
correct account via the tag.

## Invariants

### L2

- The Tagging Public Key is Constant
- For a given user "U", their L2 identity is always: U -> L2_Address

### L1

- The spending pub key
- the viewing private key
- For given U, their L1 identity is always: U = PK_spend, && U = privK_view

## Mutable on both

- L2 address, changes for each rollup
- The user tag.
- T != U

However, what makes this tricky is that resolution has to be done in terms of the user tag. For this
to hold, the stale cache on the app cannot be the source of truth, we are going to need to make a
call to the backend source of truth everytime.

ie. - alice.eth -> U - alice2.eth -> U

## Safety

- A stale name must not point to an old user.
- A user cahnging names must not change their idenity
- l1 and l2 must stay linked through the same user record
  - alice.eth -> A_l2(Alice)
  - alice.eth -> PK_spend(Bob)
- name only affects discoverability, not identity

## 2 Different Stores

- We have the immutable "identity" of the user

```
User = {
  userId      UUID PRIMARY KEY
  taggingPubKey: TEXT UNIQUE
}
```

- And the mutable identity of the user

```
NameBindings {
  name        TEXT
  userId      UUID
  isActive    BOOLEAN
  expiresAt   TIMESTAMP NULL
  createdAt   TIMESTAMP

  PRIMARY KEY (name, createdAt)
}
```

```
L2Address {
  Address: TEXT
  userId UUID
  rollupVersion: TEXT
  status: TEXT
  Active: TIMESTAMP
  Expired: TIMESTAMP
}
```

```
StealthKeys {
  spendingPubKey: TEXT UNIQUE
  viewingPrivKey: TEXT UNIQUE
  userId: UUID
  active
}
```

## IDEA

Instead of storing the tagging pub key, ideally we dont have knowledge of this, we could hash it,
and accept a proof of hashing correctly instead, use this hash as the pub key used to sign the data?
Or is this over-engineering
