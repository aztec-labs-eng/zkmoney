# Trust model

What each party in the system can and cannot do to your funds. For who can see what, see
[Privacy](/docs/privacy). For how you get your funds out if a service stops, see
[Exiting zk.money](/docs/exit). For how Oxide itself works, see
[How it works](https://oxide.aztec-labs.com/guide/how-it-works) in the Oxide documentation.

```text
   your device                operators                    chains
+---------------+     +---------------------+     +--------------------+
| passkey       |     | Oxide enclave       |     | Aztec Network      |
| your keys     |<--->| fee-paying contract |<--->| your private notes |
| private       |     | Oxide relayer       |     +--------------------+
| execution     |     | Oxide resolver      |<--->| Ethereum           |
+---------------+     | Aztec node          |     | portal, registry   |
                      +---------------------+     +--------------------+
```

## What zk.money protects against

Any zk.money server or Oxide enclave do not hold your
[signing key](/docs/passkeys#signing-and-secret-keys). Every service in the system can refuse to
participate in your transaction, but no service can move your funds for you.

The contracts on Ethereum cannot be changed once they are deployed. There is no upgrade function.
There is no function that lets any person take your funds out of the portal.

Finalization of a deposit and of a withdrawal on Ethereum is permissionless.

<span id="parties"></span>

## The parties in the system and what they can do

**Oxide enclaves.** A service running in a sealed server. It co-signs every token operation, so each
send and each withdrawal needs a signature from one. Its purpose it to protect against soundness
bugs of Aztec L2. Anyone can register an Oxide enclave. Hence if enclaves refuse to provide with a
signature you can run your own (see "If every operator stops operating" on
[Exiting zk.money](/docs/exit)). You need an AWS to spin up an enclave. See
[Run an enclave](https://oxide.aztec-labs.com/enclave/) in the Oxide documentation.

**The fee-paying contract.** You do not pay network fees inside zk.money. A contract on the network
pays them for you. If that contract runs empty, your transactions stop until it is topped up again,
and you cannot pay a fee out of your own balance instead.

**The Oxide relayer.** It moves a deposit from its arrival address into the L2, and finishes a
withdrawal on Ethereum. Anyone can run a relayer. See
[How relayers work](https://oxide.aztec-labs.com/relayer/) in the Oxide documentation.

**The Oxide resolver.** The resolver derives a deposit address for a person who pays your tag from
outside zk.money. The resolver can never return a wrong address: Ethereum verifies the proof behind
every resolution. See [Send and receive](/docs/send-and-receive).

**The Aztec node.** Your wallet reads the network and sends transactions through an Aztec node
hosted by zk.money. If that node is unavailable, your wallet cannot read or send until it uses
another one. You can set up a different endpoint in the **Endpoints** section of Settings.

**The account service.** It authorizes new tag registrations, so it can stop a new account from
registering.

**Address screening.** zk.money's wallet won't start a withdrawal to an address Predicate flags, or
any withdrawal while Predicate is down, and its relayer won't finish one. Neither check is onchain:
the portal accepts a signed withdrawal to any address, and you can finish one yourself. See
[Address screening](/docs/address-screening).

**The Savings vaults.** Money in Savings sits in a vault that zk.money does not run: Sky's savings
vault, or the Steakhouse Prime vault on Morpho. Each vault's own rules and risks apply. See
[Savings](/docs/savings).

**The service that publishes the contract addresses.** If it is compromised, it can give your
wallet a deposit address that someone else controls, and funds you send there are lost. The same
goes for registration fees and Savings deposits. Nothing signs the list of addresses.

The portal has no owner and no admin functions. The enclave software version it accepts is fixed
when the TEERegistry contract is deployed.

Anyone can freeze the portal contract when the Aztec Network upgrades. At that point you are forced
to exit to Ethereum. To do that you need an access to old Aztec Network data and an Oxide enclave.
See [Freeze and recovery](https://oxide.aztec-labs.com/portal/freeze) in the Oxide documentation.

<span id="attacks"></span>

## What breaks if zk.money is attacked

**The contracts cannot change.** They are fixed at deployment. Nobody can upgrade them or alter
their rules.

**The software can change.** Whoever controls how zk.money reaches you — the code repository, the
web deployment, or the domain — could push a version that asks you to sign a malicious transaction.
To reduce this risk, use the [desktop app](/docs/desktop-app). It runs the version you installed, so a later change to the web deployment or the domain does not reach it.

**A system wide compromise needs 2 failures at once.** Draining the portal needs both a soundness
fault in the Aztec Network _and_ a compromised enclave.
