use aztec::macros::aztec;

pub mod condition;

/// The most operations one batch call carries: as many L2-to-L1 messages as an Aztec transaction can emit.
pub global MAX_L1_OPERATIONS_PER_BATCH: u32 = 8;

#[aztec]
pub contract Broadcaster {
    use crate::{condition::Condition, MAX_L1_OPERATIONS_PER_BATCH};
    use aztec::{
        context::PrivateContext,
        macros::{events::event, functions::external},
        protocol::{abis::function_selector::FunctionSelector, address::EthAddress, traits::{Serialize, ToField}},
    };
    use zk_money_constants::{
        L1_OPERATION_CALLDATA_FIELDS_128K, L1_OPERATION_CALLDATA_FIELDS_16K, L1_OPERATION_CALLDATA_FIELDS_2K,
        L1_OPERATION_CALLDATA_FIELDS_32K, L1_OPERATION_CALLDATA_FIELDS_4K, L1_OPERATION_CALLDATA_FIELDS_64K,
        L1_OPERATION_METADATA_FIELDS,
    };

    #[event]
    struct L1Operation {}

    // L1 operation broadcasts come in size tiers so a broadcast only proves the capacity it needs;
    // tier sizes live in zk_money_constants and are mirrored to TS for the relayer decoder.

    #[external("private")]
    fn broadcast_l1_operation_2k(
        target: EthAddress,
        payout_token: EthAddress,
        l1_calldata_bytes_len: u32,
        l1_calldata: [Field; L1_OPERATION_CALLDATA_FIELDS_2K],
        condition: Condition,
    ) {
        enqueue_l1_operation(
            self.context,
            target,
            payout_token,
            l1_calldata_bytes_len,
            l1_calldata,
            condition,
        );
    }

    // TODO(OX-1977): Only escrow withdrawals use this function, to pair the withdrawal release with the escrow run.
    // With withdraw-and-execute the escrows become executors, and then this function is not necessary.
    #[external("private")]
    fn broadcast_l1_operation_pair_2k(
        targets: [EthAddress; 2],
        payout_tokens: [EthAddress; 2],
        l1_calldata_bytes_lens: [u32; 2],
        l1_calldatas: [[Field; L1_OPERATION_CALLDATA_FIELDS_2K]; 2],
        conditions: [Condition; 2],
    ) {
        for i in 0..2 {
            enqueue_l1_operation(
                self.context,
                targets[i],
                payout_tokens[i],
                l1_calldata_bytes_lens[i],
                l1_calldatas[i],
                conditions[i],
            );
        }
    }

    #[external("private")]
    fn broadcast_l1_operation_batch_2k(
        targets: [EthAddress; MAX_L1_OPERATIONS_PER_BATCH],
        payout_tokens: [EthAddress; MAX_L1_OPERATIONS_PER_BATCH],
        l1_calldata_bytes_lens: [u32; MAX_L1_OPERATIONS_PER_BATCH],
        l1_calldatas: [[Field; L1_OPERATION_CALLDATA_FIELDS_2K]; MAX_L1_OPERATIONS_PER_BATCH],
        conditions: [Condition; MAX_L1_OPERATIONS_PER_BATCH],
        count: u32,
    ) {
        enqueue_l1_operations(
            self.context,
            targets,
            payout_tokens,
            l1_calldata_bytes_lens,
            l1_calldatas,
            conditions,
            count,
        );
    }

    #[external("private")]
    fn broadcast_l1_operation_4k(
        target: EthAddress,
        payout_token: EthAddress,
        l1_calldata_bytes_len: u32,
        l1_calldata: [Field; L1_OPERATION_CALLDATA_FIELDS_4K],
        condition: Condition,
    ) {
        enqueue_l1_operation(
            self.context,
            target,
            payout_token,
            l1_calldata_bytes_len,
            l1_calldata,
            condition,
        );
    }

    #[external("private")]
    fn broadcast_l1_operation_16k(
        target: EthAddress,
        payout_token: EthAddress,
        l1_calldata_bytes_len: u32,
        l1_calldata: [Field; L1_OPERATION_CALLDATA_FIELDS_16K],
        condition: Condition,
    ) {
        enqueue_l1_operation(
            self.context,
            target,
            payout_token,
            l1_calldata_bytes_len,
            l1_calldata,
            condition,
        );
    }

    #[external("private")]
    fn broadcast_l1_operation_32k(
        target: EthAddress,
        payout_token: EthAddress,
        l1_calldata_bytes_len: u32,
        l1_calldata: [Field; L1_OPERATION_CALLDATA_FIELDS_32K],
        condition: Condition,
    ) {
        enqueue_l1_operation(
            self.context,
            target,
            payout_token,
            l1_calldata_bytes_len,
            l1_calldata,
            condition,
        );
    }

    #[external("private")]
    fn broadcast_l1_operation_64k(
        target: EthAddress,
        payout_token: EthAddress,
        l1_calldata_bytes_len: u32,
        l1_calldata: [Field; L1_OPERATION_CALLDATA_FIELDS_64K],
        condition: Condition,
    ) {
        enqueue_l1_operation(
            self.context,
            target,
            payout_token,
            l1_calldata_bytes_len,
            l1_calldata,
            condition,
        );
    }

    #[external("private")]
    fn broadcast_l1_operation_128k(
        target: EthAddress,
        payout_token: EthAddress,
        l1_calldata_bytes_len: u32,
        l1_calldata: [Field; L1_OPERATION_CALLDATA_FIELDS_128K],
        condition: Condition,
    ) {
        enqueue_l1_operation(
            self.context,
            target,
            payout_token,
            l1_calldata_bytes_len,
            l1_calldata,
            condition,
        );
    }

    // Enqueues the first `count` operations. A slot after them enqueues nothing, whatever it holds.
    #[contract_library_method]
    fn enqueue_l1_operations<let N: u32>(
        context: &mut PrivateContext,
        targets: [EthAddress; MAX_L1_OPERATIONS_PER_BATCH],
        payout_tokens: [EthAddress; MAX_L1_OPERATIONS_PER_BATCH],
        l1_calldata_bytes_lens: [u32; MAX_L1_OPERATIONS_PER_BATCH],
        l1_calldatas: [[Field; N]; MAX_L1_OPERATIONS_PER_BATCH],
        conditions: [Condition; MAX_L1_OPERATIONS_PER_BATCH],
        count: u32,
    ) {
        assert(count > 0, "An L1 operation batch is empty");
        assert(count <= MAX_L1_OPERATIONS_PER_BATCH, "An L1 operation batch is over its capacity");
        for i in 0..MAX_L1_OPERATIONS_PER_BATCH {
            if i < count {
                enqueue_l1_operation(
                    context,
                    targets[i],
                    payout_tokens[i],
                    l1_calldata_bytes_lens[i],
                    l1_calldatas[i],
                    conditions[i],
                );
            }
        }
    }

    #[contract_library_method]
    fn enqueue_l1_operation<let N: u32>(
        context: &mut PrivateContext,
        target: EthAddress,
        payout_token: EthAddress,
        l1_calldata_bytes_len: u32,
        l1_calldata: [Field; N],
        condition: Condition,
    ) {
        let metadata: [Field; L1_OPERATION_METADATA_FIELDS] = [
            target.to_field(),
            payout_token.to_field(),
            l1_calldata_bytes_len as Field,
            condition.kind as Field,
            condition.token.to_field(),
            condition.recipient.to_field(),
        ];
        context.call_public_function(
            context.this_address(),
            comptime { FunctionSelector::from_signature("l1_operation_event()") },
            metadata.concat(l1_calldata.serialize()),
            false,
        );
    }

    // We don't declare here target, payout_token and l1_calldata so we can save on gas
    // We won't emit it anyway, as we don't need long lived DA, just the window while
    // this tx is submitted -> finalized
    #[external("public")]
    fn l1_operation_event() {
        self.emit(L1Operation {});
    }
}
