porco | Obsidion OP — 2/7/25, 9:55 PM By default whenever it reads the private mutable value with
get_note(), it destroys the existing note and creates a new one which should be emitted
subsequently.

But this is expensive. I wonder if it's necessary to do the above even in the situation where...
only you control the note and so you are always sure it's the latest value when reading you are ok
to leak the note's value

it seems technically possible to skip destroy/create/emit and just get it via
note::note_getter::get_note() directly like below. #[storage] struct Storage<Context> {
private_mutable: PrivateMutable<ValueNote, Context>, }

    #[private]
    fn read_private_mutable() -> Field {
        let storage_slot = storage.private_mutable.storage_slot;
        let mut (note, note_hash_for_read_request):(ValueNote, Field) = get_note(&mut context, storage_slot);
        note.value
    }

This is as cheap as reading private immutable & the circuit size it takes is just 6% of what the
default reading does.

As an example, one can use this for private storage that holds pubkey in account contract, where
is_valid_impl is just for reading and you are 100% sure the read value is the latest. This makes
private mutable compatible with #[view] function, e.g. verify_private_authwit(). \*Related issue cc
@Rahul | Aztec

Lmk if I'm missing smth and any feedback appreciated. joshc

— 2/8/25, 12:41 AM you are ok to leak the note's value why not use public state then? porco |
Obsidion OP — 2/8/25, 1:07 AM Yeah actually it's not that I can't use public state for the mentioned
issue I have, i.e. is_valid_impl() but the way I think is...

1. you can't have direct access to public mutable from account's entrypoint() which is private
   method, and enqueueing public call to assert the value is not an encouraged approach afaik ( plus
   always requiring public simulation )

2. shared mutable is 3x more expensive to read and its delay complicates other logics such as
   initialization & rotation.

This might be the whole different conversation but, for instance, as I tested,
accountManager.deploy() stopped working with private constructor in which a public call to schedule
a change to shared mutable state is enqueued. This kind of uncertainty made me feel like avoiding
crossing the context as much as possible.

Considering the above, I ended up thinking private mutable might be way to go if it makes sense.
It's true I'm talking about very specific stuff so in general I agree there is no point of using
private mutable for things you are ok to reveal. Alex — 2/8/25, 2:16 AM i still don't get why you
need to nullify a PrivateMutable note when you read it. The docs say that this prevents a sequencer
from learning some information. How? Does the sequencer know what notes were read in a #[private]
function call? porco | Obsidion OP — 2/8/25, 2:36 AM honestly same Alex — 2/11/25, 4:41 AM @joshc
joshc

— 2/11/25, 5:41 AM I am not sure if the sequencer knows note reads, I'll have to check

But reads have to nullified because you have to be sure that you are using the latest value during
execution. If reads weren't nullified, the protocol wouldn't be able to ensure that the read value
isn't outdated and a user could maliciously provide an outdated value. If we just check that the
value exists in the note hash tree, all historical values are valid Alex — 2/11/25, 5:43 AM from our
convo:

1.  "is it possible to make a NON membership check of a nullifier in aztec transaction
    (either #[private] or #[public])?"

2.  "if not, is it because the nullifier tree root is not accessible within a contract transaction"?

3.  "does context.push_note_hash_read_request check the note hash is NOT nullified during either
    contract tx or a rollup
    circuit"?https://github.com/AztecProtocol/aztec-packages/blob/6dcab2044eb0a485a56677141fbfd7b2c31687bc/noir-projects/aztec-nr/aztec/src/note/note_getter/mod.nr#L98
    https://github.com/AztecProtocol/aztec-packages/blob/6dcab2044eb0a485a56677141fbfd7b2c31687bc/noir-projects/noir-protocol-circuits/crates/reset-kernel-lib/src/reset/read_request.nr#L111
    Mike — 2/11/25, 6:39 AM Hey hey! If you want a private mutable variable, then aztec_nr is
    designed to make it very private. An observer won't learn what the underlying note is (at any
    point in time), and an observer will not be able to link any txs which have modified that state
    (i.e. txs which have nullified the note and created a new note in its place).

As Josh alluded to, suppose the historic sequence of values within a note changed over time from 1
to 2 to 3.

To change from 1 to 2, the note containing 1 was nullified. To change from 2 to 3, the note
containing 2 was nullified. If the user reads a note for this state variable without nullifying it,
the user can "lie" and claim the current note is 1 or 2. But that's not the current state; it's 3.
By emitting a nullifier every time we read a private mutable, we prevent incorrect claimed reads of
1 or 2. E.g. if we read 2, and we're forced to emit the note's nullifier, there will be a nullifier
collision, since the nullifier was already emitted when changing the state from 2 to 3. Great, the
smart contract has forced the user to read the latest value of 3.

There's no way to ask the protocol "Has this nullifier been emitted already yet?" because that leaks
the nullifier to the world, which then links this tx with all other txs which made this query, and
will link the tx which actually spends the note with this query. Linking txs is avoided wherever
possible in the design of aztec_nr.

only you control the note and so you are always sure it's the latest value when reading

I think you need to convince the smart contract that the value is the latest, because there are
other people / contracts with a vested interest that the state is being managed correctly. If there
aren't other people who have a vested interest in the state variable's correctness, then it's
unlikely to be something that needs to be tracked by a smart contract. A call to is_valid is static,
to prevent malicious state changes when someone executes code in another user's account contract.
This means a nullifier can't be emitted from an is_valid call, which means a user's tx
authentication key (in whatever custom form it takes) can't be stored in a PrivateMutable, since
modification of a PrivateMutable emits a nullifier. This means, as it looks like you've encountered,
a SharedMutable would need to be used, so that the public key: can be publicly shared, publicly
mutated, and privately read. A better name for SharedMutable would be
PrivatelyReadablePubliclyMutable state; but apparently that's too much of a mouthful. Mike —
2/11/25, 6:48 AM shared mutable is 3x more expensive to read and its delay complicates other logics
such as initialization & rotation.

Please could you expand on the complications around initialization and rotation that you
encountered? "does context.push_note_hash_read_request check the note hash is NOT nullified during
either contract tx or a rollup circuit"?

Pushing a read request results in a merkle membership check in the kernel circuit; it only checks
for existence, and doesn't check the note's nullification status. Alex — 2/11/25, 6:59 AM got it. I
actually got to the same design in mezcal - a ZK-MPC dark pool implementation in Noir on EVM chain.

Correct me if i am wrong, but you can't have a NON-membership check of a nullifier in a tx because
the nullifier tree root hash changes on every tx, so user's proof is very likely to be invalid(due
to outdated nullifier tree root hash), right? Mike — 2/11/25, 7:05 AM Yep, that's right: you'd be
chasing a nullifier tree root that keeps changing by the time your tx is included in a block. After
you submit your tx, it will end up in the middle of some block, and there will have been other txs
earlier in the block. A private function cannot see the nullifiers that were emitted earlier in the
block, so cannot be sure that you haven't already used that nullifier earlier in the block. This is
because a private function will always read from a tree root of some previous block. I guess
technically if you're in cahoots with the sequencer, you could get included as the first tx in a
block, in which case you'd be able to read from the previous block's nullifier tree root; but a
private function cannot be sure where your tx will end up, so this edge case is irrelevant. porco |
Obsidion OP — 2/18/25, 6:56 PM @Mike Appreciate your answers.

Pushing a read request results in a merkle membership check in the kernel circuit; it only checks
for existence, and doesn't check the note's nullification status.

I'm not yet sure what push_note_hash_read_request does internally but if a merkle membership of note
can be performed in private kernel circuit and be considered valid, how can you not do the same for
nullifier tree to get nullification status to see if a nullifier has already been added to the tree?
it's a mermbership check instead of non-membership. Then malicious user who wants to read a note
that's already been nullified cannot generate correct proof. the circuit should revert if the pushed
check returns true. Mike — 2/18/25, 7:44 PM I'm not yet sure what push_note_hash_read_request does
internally but if a merkle membership of note can be performed in private kernel circuit and be
considered valid It does a Merkle membership proof in the private kernel circuit, you're absolutely
right 🙂 cc @joshc - perhaps we should better document what all of the methods on the context do
under the hood, with big block comments.

You actually can check whether a nullifier exists in the nullifier tree: there's a
push_nullifier_read_request function on the PrivateContext.

The problem is that checking non-membership of a nullifier in a private tx does not guarantee that
the nullifier won't have been inserted by the time the tx is "mined".

Suppose a malicious user is proving tx1 against block N (i.e. they do membership proofs against the
tree roots of block N). That malicious user can read a note which has not yet been nullified as at
block N. The user could then nullify the note in a separate tx2 in block N+1. Since there's a period
of time between a user generating the private proof of tx1, and tx1 being included in an aztec
block, it could be that tx1 only gets included at time N+5. But at time N+5 the note that was read
in tx1 has already been nullified by tx2 in block N+1.

It's like if you video yourself opening a red envelope containing £100 (an unspent note) on Monday,
and then show me that video on Friday (when the tx is included in a block) to convince me that the
envelope still contains the money. I won't believe you, because you might have spent that money
earlier in the week. The only way you can convince me that it wasn't spent on Tues/Weds/Thurs/Fri is
for Monday's video to actually show you spending the envelope (nullifying the note) on Monday. (Or
to use a SharedMutable which was designed to get around this problem). porco | Obsidion OP —
2/18/25, 8:37 PM Ahh yeah, understood! thank you a lot for detailed explanation plus good analogy.
wei3erHase

— 2/20/25, 2:45 AM why is NullifiableNote trait needed for PrivateImmutable tho? Mike — 2/26/25,
7:28 PM why is NullifiableNote trait needed for PrivateImmutable tho?

This sounds like tech debt. Notes and their traits are being refactored considerably by Nico's team
at the moment. 🙂

Alex — 5/6/25, 9:00 PM how do you derive note hash that is inserted in the note hash tree from a
storage variable? E.g., i have something like this:

struct Storage { nums: Map<AztecAddress, PrivateMutable<UintNote>> }

how do i derive the note hash of storage.nums.at(my_address)? zkDom — 4/25/25, 3:44 PM Thats my
function:

#[private] fn create_trade(trade_hash: Field, seller: AztecAddress, asset_address: AztecAddress,
amount: u128, nonce: Field) { let config = storage.config.read(); assert(context.msg_sender() ==
config.trade_oracle);

        // Only call transfer_in_private; the token contract emits the note.
        Token::at(asset_address)
            .transfer_in_private(seller, context.this_address(), amount, nonce)
            .call(&mut context);

        let new_status = StatusNote::new(STATUS_ESCROW, config.payment_oracle);
        let trade_slot = storage.trades.at(trade_hash);

        trade_slot
            .initialize(new_status)
            .emit(encode_and_encrypt_note(&mut context, config.payment_oracle, context.msg_sender()));

        let event = TradeCreated {
            trade_hash,
            seller,
            asset_address,
            amount,
        };

        event.emit(encode_and_encrypt_event(&mut context, context.msg_sender(), context.msg_sender()));
        event.emit(encode_and_encrypt_event(&mut context, config.regulator, context.msg_sender()));
    }

and thats my storage:

#[storage] struct Storage<Context> { config: PublicImmutable<Config, Context>, trades: Map<Field,
PrivateMutable<StatusNote, Context>, Context>, }

can you please show me what i have to change, i really out of ideas :/ Mike — 2/11/25, 6:45 AM A
call to is_valid is static, to prevent malicious state changes when someone executes code in another
user's account contract. This means a nullifier can't be emitted from an is_valid call, which means
a user's tx authentication key (in whatever custom form it takes) can't be stored in a
PrivateMutable, since modification of a PrivateMutable emits a nullifier. This means, as it looks
like you've encountered, a SharedMutable would need to be used, so that the public key: can be
publicly shared, publicly mutated, and privately read. A better name for SharedMutable would be
PrivatelyReadablePubliclyMutable state; but apparently that's too much of a mouthful. Alex — 2/8/25,
2:16 AM i still don't get why you need to nullify a PrivateMutable note when you read it. The docs
say that this prevents a sequencer from learning some information. How? Does the sequencer know what
notes were read in a #[private] function call? porco | Obsidion OP — 2/7/25, 9:55 PM By default
whenever it reads the private mutable value with get_note(), it destroys the existing note and
creates a new one which should be emitted subsequently.

But this is expensive. I wonder if it's necessary to do the above even in the situation where...
only you control the note and so you are always sure it's the latest value when reading you are ok
to leak the note's value

it seems technically possible to skip destroy/create/emit and just get it via
note::note_getter::get_note() directly like below. #[storage] struct Storage<Context> {
private_mutable: PrivateMutable<ValueNote, Context>, }

    #[private]
    fn read_private_mutable() -> Field {
        let storage_slot = storage.private_mutable.storage_slot;
        let mut (note, note_hash_for_read_request):(ValueNote, Field) = get_note(&mut context, storage_slot);
        note.value
    }

This is as cheap as reading private immutable & the circuit size it takes is just 6% of what the
default reading does.

As an example, one can use this for private storage that holds pubkey in account contract, where
is_valid_impl is just for reading and you are 100% sure the read value is the latest. This makes
private mutable compatible with #[view] function, e.g.
verify_private_authwit(). \*[Related issue](https://github.com/AztecProtocol/aztec-packages/issues/11543)
cc @Rahul | Aztec

Lmk if I'm missing smth and any feedback appreciated. Alex OP — 10/31/24, 12:25 AM Why do you need
to destroy and create the same note for privatemutable then? What's the difference? Alex OP —
10/29/24, 3:25 PM PrivateImmutable::get_note does not destroy the note and create a new one(unlike
PrivateMutable::get_note). Why? Does it not leak privacy? porco | Obsidion OP — 10/17/24, 3:10 AM I
faced the following error....

(JSON-RPC PROPAGATED) Non-empty items must be placed continuously from index 0. for
accountManager.deploy().wait() ( test log points out wait() )

...right after the deployment of a account contract that initializes private mutable state in a
nested mapping like below

storage: owners: Map<AztecAddress, Map<AztecAddress, PrivateMutable<OwnerNote, Context>, Context>,
Context>,

state initialization: let mut owner_note = OwnerNote::new(owner_id, weight, this_keys.npk_m.hash());
storage.owners.at(sender).at(owner).initialize(&mut owner_note).emit(
encode_and_encrypt_note_with_keys( &mut context, this_keys.ovpk_m, this_keys.ivpk_m, sender ) );

two questions:

is the nested mapping of private state, e.g. PrivateMutable, proven ( ≒ tested ) to work properly
with aztec's js packages.

what can i learn from this error message to where this happens? It looks like it comes from
[countAccumulatedItems](https://github.com/AztecProtocol/aztec-packages/blob/aztec-packages-v0.56.0/yarn-project/circuits.js/src/utils/index.ts)
method in circuits.js but it's used in too many files ( mainly around reading notes ), so it's hard
to locate where exactly it happens.

Note: this is not runtime error happening inside the contract as i can see debu_log values called
after the initialization. if i remove the initialization part or make it non-nested mapping, this
error goes away, indicating that this is about nested mapping. none of the parameters for
initializing this note is empty, I'm sure that params in deployment/note initialization have nothing
to do with this error. aztec package / sandbox versions: 0.56.0 nested mappings for private mutable
state used to work with 0.46.1 device: M1 mac

GitHub aztec-packages/yarn-project/circuits.js/src/utils/index.ts at aztec... Contribute to
AztecProtocol/aztec-packages development by creating an account on GitHub.
aztec-packages/yarn-project/circuits.js/src/utils/index.ts at aztec... yash_bit OP — 9/11/24, 2:21
AM Hi,

I have implemented an ECDSA feature with KeyRotation. However, I am still unsure and stuck with a
few bugs:

Should I use PrivateMutable Instead? That seems like a good idea.

So for eg, I will get: public_key: PrivateMutable<EcdsaPublicKeyNote>,

I get the errors:

error: Type NoteEmission<EcdsaPublicKeyNote> has no member named x ┌─ src/main.nr:61:59 │ 61 │
std::ecdsa_secp256k1::verify_signature(public_key.x, public_key.y, signature, hashed_message) │ - │

error: Type NoteEmission<EcdsaPublicKeyNote> has no member named y ┌─ src/main.nr:61:73 │ 61 │
std::ecdsa_secp256k1::verify_signature(public_key.x, public_key.y, signature, hashed_message) │ - │

Also, I want to use the hash of the context. In this,

fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool { // Load public key from
storage let storage = Storage::init(context); let public_key = storage.public_key.get_note(); //
Load auth witness let witness: [Field; 64] = unsafe { get_auth_witness(outer_hash) }; let mut
signature: [u8; 64] = [0; 64]; for i in 0..64 { signature[i] = witness[i] as u8; } // Verify payload
signature using Ethereum's signing scheme let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
let hashed_message: [u8; 32] = std:#️⃣:sha256(outer_hash_bytes);
std::ecdsa_secp256k1::verify_signature(public_key.x, public_key.y, signature, hashed_message) }

I want to use this function in a private function which rotates the keys, is this the correct
parameter to fetch it? context.get_args_hash() ?
