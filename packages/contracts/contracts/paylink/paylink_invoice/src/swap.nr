//! Where a claim withdraws to: the swap escrow that turns the portal's DAI into what Bridge asks
//! for. Its CREATE2 address commits to the route, the recipient, the recovery address, the relayer
//! tip and a nonce, so DAI sent there can only ever be swapped to Bridge's deposit address, and the
//! factory turns it into USDC for whoever claims the tip (`SwapEscrowFactory.deployAndExecute`).

use aztec::protocol::{address::EthAddress, traits::{Deserialize, Serialize, ToField}};
use keccak256::keccak256;

/// `SwapEscrow.ROUTE_USDC`.
pub global ROUTE_USDC: u8 = 0;
/// `SwapEscrow.BPS_DENOMINATOR` and `STABLE_MAX_SLIPPAGE_BPS`: the least the escrow accepts out of
/// the pool, so the least Bridge's address receives.
pub global BPS: u128 = 10000;
pub global STABLE_SLIPPAGE_BPS: u128 = 100;

/// What the payer chooses at claim time and the escrow address commits to.
#[derive(Deserialize, Serialize)]
pub struct SwapArgs {
    /// Signs the escrow's `recoverERC20` for DAI the route cannot deliver. Never zero.
    pub recovery: EthAddress,
    pub nonce: Field,
}

/// The least the escrow's swap pays out for `input` DAI, in the same base units.
pub fn min_out(input: u128) -> u128 {
    input * (BPS - STABLE_SLIPPAGE_BPS) / BPS
}

/// `SwapEscrowFactory.predictEscrowAddress(args)`: the OZ clone of the factory's implementation
/// with `abi.encode(args)` as immutable args, at salt zero.
pub fn swap_escrow_address(
    factory: EthAddress,
    recipient: EthAddress,
    relayer_tip: u128,
    args: SwapArgs,
) -> EthAddress {
    assert(args.recovery.to_field() != 0, "the swap escrow needs a recovery address");
    let factory_bytes: [u8; 20] = factory.to_field().to_be_bytes();
    let implementation = implementation_of(factory_bytes);
    // OZ Clones._cloneCodeWithImmutableArgs with 160 bytes of args:
    // 0x61 || uint16(0x2d + 160) || 3d81600a3d39f3363d3d373d3d3d363d73 || impl ||
    // 5af43d82803e903d91602b57fd5bf3 || abi.encode(route, recipient, recovery, tip, nonce)
    let mut init_code: [u8; 215] = [0; 215];
    init_code[0] = 0x61;
    init_code[1] = 0x00;
    init_code[2] = 0xcd;
    let prefix: [u8; 17] = [
        0x3d, 0x81, 0x60, 0x0a, 0x3d, 0x39, 0xf3, 0x36, 0x3d, 0x3d, 0x37, 0x3d, 0x3d, 0x3d, 0x36,
        0x3d, 0x73,
    ];
    for i in 0..17 {
        init_code[3 + i] = prefix[i];
    }
    for i in 0..20 {
        init_code[20 + i] = implementation[i];
    }
    let suffix: [u8; 15] =
        [0x5a, 0xf4, 0x3d, 0x82, 0x80, 0x3e, 0x90, 0x3d, 0x91, 0x60, 0x2b, 0x57, 0xfd, 0x5b, 0xf3];
    for i in 0..15 {
        init_code[40 + i] = suffix[i];
    }
    // Five words: the route right-aligned, two addresses right-aligned, the tip, the nonce.
    init_code[55 + 31] = ROUTE_USDC;
    let recipient_bytes: [u8; 20] = recipient.to_field().to_be_bytes();
    let recovery_bytes: [u8; 20] = args.recovery.to_field().to_be_bytes();
    for i in 0..20 {
        init_code[55 + 32 + 12 + i] = recipient_bytes[i];
        init_code[55 + 64 + 12 + i] = recovery_bytes[i];
    }
    let tip_bytes: [u8; 32] = (relayer_tip as Field).to_be_bytes();
    let nonce_bytes: [u8; 32] = args.nonce.to_be_bytes();
    for i in 0..32 {
        init_code[55 + 96 + i] = tip_bytes[i];
        init_code[55 + 128 + i] = nonce_bytes[i];
    }
    let init_code_hash = keccak256(init_code, 215);
    let mut create2: [u8; 85] = [0; 85];
    create2[0] = 0xff;
    for i in 0..20 {
        create2[1 + i] = factory_bytes[i];
    }
    // salt = bytes32(0): create2[21..53] stay zero.
    for i in 0..32 {
        create2[53 + i] = init_code_hash[i];
    }
    let digest = keccak256(create2, 85);
    let mut value: Field = 0;
    for i in 0..20 {
        value = value * 256 + digest[12 + i] as Field;
    }
    EthAddress::from_field(value)
}

/// The factory's first self-deploy (`getContractAddress({ from: factory, nonce: 1 })`):
/// keccak(rlp([factory, 1]))[12..].
fn implementation_of(factory: [u8; 20]) -> [u8; 20] {
    let mut rlp: [u8; 23] = [0; 23];
    rlp[0] = 0xd6;
    rlp[1] = 0x94;
    for i in 0..20 {
        rlp[2 + i] = factory[i];
    }
    rlp[22] = 0x01;
    let digest = keccak256(rlp, 23);
    let mut addr: [u8; 20] = [0; 20];
    for i in 0..20 {
        addr[i] = digest[12 + i];
    }
    addr
}

mod tests {
    use super::{min_out, swap_escrow_address, SwapArgs};
    use aztec::protocol::{address::EthAddress, traits::ToField};

    /// `predictSwapEscrowAddressLocally` (vendor/oxide/yarn-project/l1-contracts) over the same inputs.
    #[test]
    fn derives_the_factory_s_escrow_address() {
        let address = swap_escrow_address(
            EthAddress::from_field(0x1111111111111111111111111111111111111111),
            EthAddress::from_field(0x2222222222222222222222222222222222222222),
            5,
            SwapArgs {
                recovery: EthAddress::from_field(0x3333333333333333333333333333333333333333),
                nonce: 0x0444444444444444444444444444444444444444444444444444444444444444,
            },
        );
        assert(address.to_field() == 0x04a604c8db45d75763939605960256f601414557);
    }

    #[test(should_fail_with = "the swap escrow needs a recovery address")]
    fn a_zero_recovery_address_is_refused() {
        let _ = swap_escrow_address(
            EthAddress::from_field(0x1111111111111111111111111111111111111111),
            EthAddress::from_field(0x2222222222222222222222222222222222222222),
            5,
            SwapArgs { recovery: EthAddress::zero(), nonce: 1 },
        );
    }

    #[test]
    fn the_worst_rate_is_one_percent_under() {
        assert(min_out(10000) == 9900);
        assert(min_out(1000000000000000000) == 990000000000000000);
    }
}
