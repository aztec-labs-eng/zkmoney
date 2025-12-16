use dep::aztec::{
    authwit::entrypoint::app::AppPayload,
    context::PrivateContext,
    oracle::{debug_log::debug_log, notes::set_sender_for_tags},
};
use dep::authenticator_interface::Authenticator;

use crate::account_actions::{execute_payloads, set_as_fee_payer};
use crate::lazy_validation_witness::{LazyValidationWitness, get_lazy_validation_witness};

global CAPSULE_SLOT: Field = 1234; // should be keccak256(obsidion_account_authwit)

/// Lazy-validation variant of AccountActions.
///
/// Key property: `get_lazy_validation_witness(payload_hash)` is called exactly once,
/// and the witness is cached and reused for the post-exec nullification check.
pub struct AccountActionsLazy<Context> {
    context: Context,
    witness: LazyValidationWitness,
    payload_hash: Field,
}

impl AccountActionsLazy<&mut PrivateContext> {

    // name is init but does start validation here unlike AccountActions::init()
    pub fn init(context: &mut PrivateContext, payload_hash: Field) -> Self {
        // Safety: witness is immediately validated (is_valid + authenticator signature).
        let witness: LazyValidationWitness = unsafe { get_lazy_validation_witness(payload_hash) };
        assert(witness.is_valid(context), "invalid call");
        assert(
            Authenticator::at(witness.authmod_address).validate_lazy(payload_hash).call(context),
            "invalid signature",
        );

        AccountActionsLazy { context, witness, payload_hash }
    }

    pub fn _entrypoint(self, app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("action_lazy.run_entrypoint()...");

        set_as_fee_payer(self.context, fee_payment_method);
        execute_payloads(self.context, app_payload, cancellable);

        // Must be called after execute_payloads in lazy validation flow.
        let id = self.witness.get_signing_pubkey_id(self.context.this_address());
        Authenticator::at(self.witness.authmod_address).assert_pubkey_not_nullified(id).enqueue_incognito(self.context);
    }

}