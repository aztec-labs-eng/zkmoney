// PaylinkProofTierRegistry: the public-state allowlist deciding which circuits a paylink escrow of
// a given tier accepts, which DKIM keys an invoice may be signed under, and which invoices have
// already funded one.
//
// A PaylinkNote carries a tier, never a verification key. What a tier admits is read here:
//   admits(tier, role, vkey) := vkeys[ Poseidon2([tier, role, generation[tier], vkey_hash]) ]
// Rotating a circuit is set_tier_vkeys, one atomic call that bumps the tier's generation and
// rewrites every role under it. Invalidating a tier is the same call with no keys, which makes
// every prior-generation entry unreachable in O(1).
//
// Roles are slots within a tier, not alternatives. An invoice escrow verifies its invoice proof at
// ROLE_INVOICE when it is funded and its identity proof at ROLE_IDENTITY when it is claimed; the
// escrow's own code fixes which proof fills which slot, so this allowlist only decides which
// circuit may fill it. That is what lets one escrow carry two proof types.
//
// Two-role access mirrors OidcKeyRegistry: a hot operator writes key sets; a cold guardian rotates
// the operator, invalidates a tier and pauses. The guardian cannot write a key, so a compromised
// guardian freezes but cannot admit a circuit. Pausing blocks proofs, not refunds — refunds never
// reach this contract, so a paused registry cannot strand a depositor's money.

use aztec::macros::aztec;
use poseidon::poseidon2::Poseidon2;

/// Storage key of one admitted verification key. Scoping by generation is what makes invalidating
/// a whole tier a single counter bump.
fn scope(tier: Field, role: Field, gen: u64, vkey_hash: Field) -> Field {
    Poseidon2::hash([tier, role, gen as Field, vkey_hash], 4)
}

#[aztec]
pub contract PaylinkProofTierRegistry {
    use aztec::{
        macros::{functions::{external, initializer, view}, storage::storage},
        protocol::{address::AztecAddress, traits::ToField},
        state_vars::{Map, PublicMutable},
    };
    use crate::scope;

    // Proof slots one tier can define: identity, payout, and the seven invoice circuits (`paylink_note`
    // roles 1 and 3 to 8), which is nine with none spare. A role is an index here, so a role past
    // the bound cannot be admitted at all.
    global MAX_ROLES: u32 = 9;

    // Keys admitted per role in one generation. More than one so a circuit upgrade can overlap:
    // proofs already generated against the outgoing key stay claimable while the new key rolls out.
    global MAX_VKEYS_PER_ROLE: u32 = 4;

    #[storage]
    struct Storage<Context> {
        operator: PublicMutable<AztecAddress, Context>,
        guardian: PublicMutable<AztecAddress, Context>,
        paused: PublicMutable<bool, Context>,
        // tier -> current generation (0 until the tier is first written)
        generation: Map<Field, PublicMutable<u64, Context>, Context>,
        // Poseidon2([tier, role, gen, vkey_hash]) -> admitted
        vkeys: Map<Field, PublicMutable<bool, Context>, Context>,
        // invoice nullifier -> already funded an escrow
        spent_invoices: Map<Field, PublicMutable<bool, Context>, Context>,
        // token -> base units per invoice minor unit (0 = not fundable from an invoice)
        token_scales: Map<Field, PublicMutable<u128, Context>, Context>,
        // invoice_dkim::dkim_key_hash(d=, key) -> admitted
        dkim_keys: Map<Field, PublicMutable<bool, Context>, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(operator: AztecAddress, guardian: AztecAddress) {
        self.storage.operator.write(operator);
        self.storage.guardian.write(guardian);
        self.storage.paused.write(false);
    }

    //--------------------------OPERATOR: tier key sets--------------------------

    // Atomically replace a tier's whole key set: bump the generation, then write the first
    // `counts[role]` keys of each role under it. A tier is rewritten in full because a generation
    // bump orphans every role at once; writing one role per call would silently unadmit the rest.
    #[external("public")]
    fn set_tier_vkeys(
        tier: Field,
        vkey_hashes: [[Field; MAX_VKEYS_PER_ROLE]; MAX_ROLES],
        counts: [u32; MAX_ROLES],
    ) {
        assert(self.msg_sender() == self.storage.operator.read(), "only operator");
        assert(!self.storage.paused.read(), "registry paused");

        let gen = self.storage.generation.at(tier).read() + 1;
        self.storage.generation.at(tier).write(gen);

        for role in 0..MAX_ROLES {
            assert(counts[role] <= MAX_VKEYS_PER_ROLE, "too many keys for role");
            for i in 0..MAX_VKEYS_PER_ROLE {
                if i < counts[role] {
                    let scoped = scope(tier, role as Field, gen, vkey_hashes[role][i]);
                    self.storage.vkeys.at(scoped).write(true);
                }
            }
        }
    }

    // Base units of `token` per invoice minor unit, e.g. 10_000 for a 6-decimal token against a
    // 2-decimal currency. Not generation-scoped: a token's decimals are a property of the token, not
    // of the circuit set, so rotating a tier must not silently unfund it. Zero blocks the token.
    #[external("public")]
    fn set_token_scale(token: AztecAddress, scale: u128) {
        assert(self.msg_sender() == self.storage.operator.read(), "only operator");
        assert(!self.storage.paused.read(), "registry paused");
        self.storage.token_scales.at(token.to_field()).write(scale);
    }

    // Admit or withdraw one DKIM key under the `d=` whose DNS record published it, as
    // `invoice_dkim::dkim_key_hash` binds the two. Not generation-scoped: a sender rotates its key
    // on its own schedule, not the circuit set's.
    #[external("public")]
    fn set_dkim_key(key_hash: Field, admitted: bool) {
        assert(self.msg_sender() == self.storage.operator.read(), "only operator");
        assert(!self.storage.paused.read(), "registry paused");
        self.storage.dkim_keys.at(key_hash).write(admitted);
    }

    //--------------------------GUARDIAN: invalidate / pause / rotate--------------------------

    // Invalidate a whole tier in O(1) by bumping its generation with no key writes. Escrows already
    // funded at that tier become unclaimable until the tier is rewritten, and stay refundable.
    #[external("public")]
    fn invalidate_tier(tier: Field) {
        assert(self.msg_sender() == self.storage.guardian.read(), "only guardian");
        let gen = self.storage.generation.at(tier).read() + 1;
        self.storage.generation.at(tier).write(gen);
    }

    #[external("public")]
    fn set_paused(paused: bool) {
        assert(self.msg_sender() == self.storage.guardian.read(), "only guardian");
        self.storage.paused.write(paused);
    }

    #[external("public")]
    fn rotate_operator(new_operator: AztecAddress) {
        assert(self.msg_sender() == self.storage.guardian.read(), "only guardian");
        self.storage.operator.write(new_operator);
    }

    //--------------------------PROOF-TIME CHECKS--------------------------

    // Assert `vkey_hash` is admitted at `role` of `tier` under the current generation. The caller
    // has already verified its proof against this key; this is what makes the key one the tier
    // accepts rather than one the prover chose.
    #[external("public")]
    #[view]
    fn assert_vkey(tier: Field, role: Field, vkey_hash: Field) {
        assert(!self.storage.paused.read(), "registry paused");
        let gen = self.storage.generation.at(tier).read();
        assert(self.storage.vkeys.at(scope(tier, role, gen, vkey_hash)).read(), "vkey not admitted");
    }

    // The invoice-tier funding check: the key is admitted, the invoice was signed under a DKIM key
    // admitted for its `d=`, AND the escrow holds exactly the invoiced total. `escrow_amount` is
    // published by this call, which for this tier reveals nothing new -- the invoice total is already
    // a public input of the proof being checked, and the point of the call is that the two agree.
    #[external("public")]
    #[view]
    fn assert_invoice_funding(
        tier: Field,
        role: Field,
        vkey_hash: Field,
        token: AztecAddress,
        escrow_amount: u128,
        invoice_minor: Field,
        dkim_key_hash: Field,
    ) {
        assert(!self.storage.paused.read(), "registry paused");
        let gen = self.storage.generation.at(tier).read();
        assert(self.storage.vkeys.at(scope(tier, role, gen, vkey_hash)).read(), "vkey not admitted");
        assert(self.storage.dkim_keys.at(dkim_key_hash).read(), "dkim key not admitted");

        let scale = self.storage.token_scales.at(token.to_field()).read();
        assert(scale != 0, "token not fundable from an invoice");

        let minor = invoice_minor as u128;
        assert(minor as Field == invoice_minor, "invoice amount out of range");
        assert(escrow_amount == minor * scale, "escrow amount is not the invoiced total");
    }

    // Burn an invoice so it funds at most one escrow. Escrow addresses are counterfactual and one
    // per link, so a nullifier pushed inside an escrow silos to that escrow and constrains nothing;
    // this shared map is the only state every escrow can reach. Permissionless by necessity — the
    // caller is a counterfactual escrow with no address to allowlist — and the nullifier is derived
    // from the invoice's DKIM signature, so pre-burning one means already holding the email.
    #[external("public")]
    fn consume_invoice(invoice_nullifier: Field) {
        assert(!self.storage.paused.read(), "registry paused");
        assert(!self.storage.spent_invoices.at(invoice_nullifier).read(), "invoice already funded");
        self.storage.spent_invoices.at(invoice_nullifier).write(true);
    }

    //--------------------------VIEWS--------------------------

    #[external("public")]
    #[view]
    fn is_vkey_admitted(tier: Field, role: Field, vkey_hash: Field) -> bool {
        let gen = self.storage.generation.at(tier).read();
        self.storage.vkeys.at(scope(tier, role, gen, vkey_hash)).read()
    }

    #[external("public")]
    #[view]
    fn is_invoice_spent(invoice_nullifier: Field) -> bool {
        self.storage.spent_invoices.at(invoice_nullifier).read()
    }

    #[external("public")]
    #[view]
    fn is_dkim_key_admitted(key_hash: Field) -> bool {
        self.storage.dkim_keys.at(key_hash).read()
    }

    #[external("public")]
    #[view]
    fn tier_generation(tier: Field) -> u64 {
        self.storage.generation.at(tier).read()
    }

    #[external("public")]
    #[view]
    fn token_scale(token: AztecAddress) -> u128 {
        self.storage.token_scales.at(token.to_field()).read()
    }

}
