use dep::aztec::macros::aztec;

#[aztec]
pub contract AutoShielder {
    use dep::aztec::{
        macros::{functions::{initializer, external, view, only_self}, storage::storage},
        oracle::{execution_cache::store, debug_log::{debug_log, debug_log_format}},
        protocol_types::{abis::function_selector::FunctionSelector, hash::poseidon2_hash_with_separator, address::AztecAddress, traits::{ToField, FromField, Empty, Hash}},
        state_vars::{Map, PublicMutable},
        hash::hash_calldata_array,
        authwit::entrypoint::function_call::FunctionCall,
    };

    use dep::obsidion_account::ObsidionAccount;
    use dep::token_contract::Token;

    global INITIALIZE_TRANSFER_COMMITMENT_SELECTOR: FunctionSelector = FunctionSelector::from_field(0xa116fff5);
    global TRANSFER_PUBLIC_TO_COMMITMENT_SELECTOR: FunctionSelector = FunctionSelector::from_field(0xd427610c);
    global TOKEN_SHIELDER_KEY_DOMAIN_SEPARATOR: u32 = 1;

    global EMPTY_FUNCTION_CALL: FunctionCall = FunctionCall {
        args_hash: 0,
        function_selector: FunctionSelector::empty(),
        target_address: AztecAddress::zero(),
        is_public: false,
        hide_msg_sender: false,
        is_static: false,
    };

    #[storage]
    struct Storage<Context> {
        admin: PublicMutable<AztecAddress, Context>,
        is_token_shield_enabled: Map<Field, PublicMutable<bool, Context>, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        self.storage.admin.write(admin);
    }

    #[external("private")]
    fn install(token: AztecAddress) {
        debug_log("[Auto Shielder] install...");
        let sender = self.context.msg_sender().unwrap();
        let key = compute_key(self.address, sender, token);
        self.enqueue_self.enable_token_shield(key);

        debug_log("[Auto Shielder] install done");
    }

    #[external("private")]
    fn uninstall(key: Field) {
        debug_log("[MpkJwtRecoveryModule] uninstall...");
        let sender = self.msg_sender().unwrap();
        self.enqueue_self.disable_token_shield(key);
     
        debug_log("[Auto Shielder] uninstall done");
    }

    // expose shield_with_commitment
    // let account call shield_with_commitment.
    // so func calls are
    // 1. transfer_public_to_public
    // 2. shield_with_commitment on this module

    // in this module
    // 1. initialize_transfer_commitment
    // 2. transfer_public_to_commitment
    // 3. transfer_private_to_private to account. 

    #[external("private")]
    fn execute_auto_shield(account: AztecAddress, token: AztecAddress, amount: u128) {
        let sender = self.context.msg_sender().unwrap();
        let key = compute_key(self.address, account, token);
        self.enqueue_self.assert_admin_and_token_shield_enabled(sender, key);

        let mut calls: [FunctionCall; 5] = [EMPTY_FUNCTION_CALL, EMPTY_FUNCTION_CALL, EMPTY_FUNCTION_CALL, EMPTY_FUNCTION_CALL, EMPTY_FUNCTION_CALL];

        let commitment = Token::at(token)
            .initialize_transfer_commitment(account, account)
            .call(self.context);

        let args = [account.to_field(), commitment, amount.to_field(), 0];
        let calldata = [TRANSFER_PUBLIC_TO_COMMITMENT_SELECTOR.to_field()].concat(args);
        let calldata_hash = hash_calldata_array(calldata);
        store(calldata, calldata_hash);  // Must store CALLDATA (selector+args), not just args

        let transfer_public_to_commitment_call: FunctionCall = FunctionCall {
            args_hash: calldata_hash, // For public calls, this field holds calldata_hash
            function_selector: TRANSFER_PUBLIC_TO_COMMITMENT_SELECTOR,
            target_address: token,
            is_public: true,
            hide_msg_sender: false,  // We want msg_sender to be the account
            is_static: false,
        };

        calls[0] = transfer_public_to_commitment_call;

        // lastly
        ObsidionAccount::at(account).execute_from_delegator(calls).call(self.context);
    }

    #[external("public")]
    #[only_self]
    fn assert_admin_and_token_shield_enabled(sender: AztecAddress, key: Field) {
        let admin = self.storage.admin.read();
        assert(sender.eq(admin), "sender is not the admin");
        let is_token_shield_enabled = self.storage.is_token_shield_enabled.at(key).read();
        assert(is_token_shield_enabled, "token shield is not enabled");
    }

    #[external("public")]
    #[only_self]
    fn enable_token_shield(key: Field) {
        self.storage.is_token_shield_enabled.at(key).write(true);
    }

    #[external("public")]
    #[only_self]
    fn disable_token_shield(key: Field) {
        self.storage.is_token_shield_enabled.at(key).write(false);
    }

    #[external("public")]
    #[view]
    fn is_nullified(key: Field) -> pub bool {
        self.storage.is_token_shield_enabled.at(key).read()
    }

    #[external("public")]
    #[view]
    fn get_admin() -> pub AztecAddress {
        self.storage.admin.read()
    }

    #[contract_library_method]
    fn compute_key(this: AztecAddress,account: AztecAddress, token: AztecAddress) -> Field {
        poseidon2_hash_with_separator([this.to_field(), account.to_field(), token.to_field()], TOKEN_SHIELDER_KEY_DOMAIN_SEPARATOR)
    }
}