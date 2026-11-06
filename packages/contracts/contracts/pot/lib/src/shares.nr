//! A member's refund. Every unit contributed is one share, and a payout leaves the shares as they
//! are, so it shrinks every refund in proportion.

/// 2^120, the cap on the pot's shares, which also caps its balance. It keeps every product
/// below 2^249, under the field modulus (above 2^253), so `refund` can divide over the field.
pub global MAX_SHARES: u128 = 0x1000000000000000000000000000000;

/// 2^116, the cap on one member's shares. Each member is capped alone, so no join or contribution
/// reads the others, and 10 members stay under `MAX_SHARES`.
pub global MAX_MEMBER_SHARES: u128 = 0x100000000000000000000000000000;

/// What `shares` of `total` take of `balance` when they leave: the floor of their part. Each
/// refund rounds down, so the pot never pays more than it holds, and whoever leaves last, holding
/// every remaining share, takes the whole remaining balance.
pub fn refund(shares: u128, total: u128, balance: u128) -> u128 {
    assert(total <= MAX_SHARES, "shares above the cap");
    assert(balance <= MAX_SHARES, "balance above the cap");
    assert(shares <= total, "shares above the total");
    let product = shares as Field * balance as Field;
    // Safety: `check_division` accepts only the floor and its remainder.
    let (quotient, remainder) = unsafe { divide(product, total) };
    check_division(product, total, quotient, remainder);
    quotient
}

/// `quotient * divisor + remainder == product` with `remainder < divisor`. The quotient and
/// remainder are below 2^128 and `refund` caps the divisor at 2^120, so the left side stays below
/// 2^249, under the field modulus: the equation holds over the integers and fixes the floor.
fn check_division(product: Field, divisor: u128, quotient: u128, remainder: u128) {
    (quotient as Field).assert_max_bit_size::<128>();
    (remainder as Field).assert_max_bit_size::<128>();
    assert(remainder < divisor, "remainder must be below the divisor");
    assert_eq(
        quotient as Field * divisor as Field + remainder as Field,
        product,
        "quotient and remainder must recompose the product",
    );
}

/// Long division, a bit at a time. Field accumulators never overflow, so a bad input fails in
/// `check_division` rather than here.
unconstrained fn divide(product: Field, divisor: u128) -> (u128, u128) {
    let mut quotient: Field = 0;
    let mut remainder: Field = 0;
    if divisor != 0 {
        let bits: [bool; 254] = product.to_be_bits();
        for bit in bits {
            remainder = remainder * 2 + bit as Field;
            quotient = quotient * 2;
            if !remainder.lt(divisor as Field) {
                remainder -= divisor as Field;
                quotient += 1;
            }
        }
    }
    (quotient as u128, remainder as u128)
}

mod test {
    use crate::MAX_MEMBERS;
    use super::{check_division, MAX_MEMBER_SHARES, MAX_SHARES, refund};

    global BIG: u128 = MAX_SHARES - 1;

    #[test]
    fn cap_is_two_to_the_120() {
        assert_eq(MAX_SHARES as Field, 2.pow_32(120));
    }

    #[test]
    fn members_fit_under_the_cap() {
        assert_eq(MAX_MEMBER_SHARES as Field, 2.pow_32(116));
        assert(MAX_MEMBER_SHARES * MAX_MEMBERS as u128 <= MAX_SHARES);
    }

    #[test]
    fn exact_parts() {
        assert_eq(refund(1, 2, 10), 5);
        assert_eq(refund(20, 60, 60), 20);
        assert_eq(refund(3, 3, 7), 7);
    }

    #[test]
    fn rounds_down() {
        assert_eq(refund(1, 3, 10), 3);
        assert_eq(refund(2, 3, 10), 6);
        assert_eq(refund(20, 60, 50), 16);
        assert_eq(refund(1, 3, 2), 0);
    }

    #[test]
    fn edges() {
        assert_eq(refund(0, 5, 10), 0);
        assert_eq(refund(5, 5, 0), 0);
        assert_eq(refund(5, 5, 9), 9);
    }

    // Products up to 2^240, past any u128.
    #[test]
    fn wide_products() {
        assert_eq(refund(MAX_SHARES, MAX_SHARES, MAX_SHARES), MAX_SHARES);
        assert_eq(refund(BIG, MAX_SHARES, MAX_SHARES), BIG);
        assert_eq(refund(BIG, BIG, BIG), BIG);
        // (2^120 - 1)^2 / 2^120 = 2^120 - 2 + 2^-120.
        assert_eq(refund(BIG, MAX_SHARES, BIG), MAX_SHARES - 2);
        // (2^120 - 1)(2^120 - 2) / (2^120 - 1) = 2^120 - 2, exactly.
        assert_eq(refund(BIG, BIG, MAX_SHARES - 2), MAX_SHARES - 2);
        assert_eq(refund(1, MAX_SHARES, BIG), 0);
        assert_eq(refund(2, MAX_SHARES, BIG), 1);
        // 2^60 of 2^120 shares, of 2^120 - 1: (2^180 - 2^60) / 2^120 = 2^60 - 2^-60.
        let two_60: u128 = 0x1000000000000000;
        assert_eq(refund(two_60, MAX_SHARES, BIG), two_60 - 1);
        assert_eq(refund(two_60, MAX_SHARES, MAX_SHARES), two_60);
    }

    // Every small case against u128 arithmetic.
    #[test]
    unconstrained fn matches_integer_division() {
        for total in 1..13 {
            for shares in 0..13 {
                if shares <= total {
                    for balance in 0..40 {
                        assert_eq(refund(shares, total, balance), shares * balance / total);
                    }
                }
            }
        }
    }

    // Members leave in turn, each taking the floor of their part of what is left.
    unconstrained fn leave_in_turn<let N: u32>(shares: [u128; N], balance: u128) -> [u128; N] {
        let mut total = 0;
        for s in shares {
            total += s;
        }
        let mut left = balance;
        let mut remaining = total;
        let mut out = [0; N];
        for i in 0..N {
            out[i] = refund(shares[i], remaining, left);
            left -= out[i];
            remaining -= shares[i];
        }
        assert_eq(remaining, 0);
        assert_eq(left, 0);
        out
    }

    #[test]
    unconstrained fn refunds_pay_out_the_whole_balance() {
        // 60 shares over 50: fair parts of 16.67 each.
        assert_eq(leave_in_turn([20, 20, 20], 50), [16, 17, 17]);
        assert_eq(leave_in_turn([7, 11, 13], 23), [5, 8, 10]);
        assert_eq(leave_in_turn([13, 11, 7], 23), [9, 8, 6]);
        assert_eq(leave_in_turn([BIG, 1], BIG), [BIG - 1, 1]);
    }

    // Whatever the order, refunds add up to the balance and nobody gets less than the floor of
    // their fair part.
    #[test]
    unconstrained fn no_member_gets_less_than_the_floor_of_their_part() {
        for a in 1..6 {
            for b in 1..6 {
                for c in 1..6 {
                    for balance in 0..25 {
                        let shares = [a, b, c];
                        let total = a + b + c;
                        let paid = leave_in_turn(shares, balance);
                        for i in 0..3 {
                            assert(paid[i] >= shares[i] * balance / total);
                        }
                    }
                }
            }
        }
    }

    #[test(should_fail_with = "shares above the total")]
    fn rejects_shares_above_the_total() {
        let _ = refund(4, 3, 10);
    }

    #[test(should_fail_with = "shares above the total")]
    fn rejects_shares_with_no_total() {
        let _ = refund(1, 0, 10);
    }

    #[test(should_fail_with = "remainder must be below the divisor")]
    fn rejects_no_total() {
        let _ = refund(0, 0, 10);
    }

    #[test(should_fail_with = "shares above the cap")]
    fn rejects_a_total_above_the_cap() {
        let _ = refund(1, MAX_SHARES + 1, 1);
    }

    #[test(should_fail_with = "balance above the cap")]
    fn rejects_a_balance_above_the_cap() {
        let _ = refund(1, 1, MAX_SHARES + 1);
    }

    // 7 * 10 = 70 = 3 * 23 + 1.
    #[test]
    fn accepts_the_floor() {
        check_division(70, 23, 3, 1);
    }

    #[test(should_fail_with = "quotient and remainder must recompose the product")]
    fn rejects_a_quotient_too_high() {
        check_division(70, 23, 4, 1);
    }

    #[test(should_fail_with = "remainder must be below the divisor")]
    fn rejects_a_quotient_too_low() {
        check_division(70, 23, 2, 24);
    }

    #[test(should_fail_with = "remainder must be below the divisor")]
    fn rejects_a_remainder_equal_to_the_divisor() {
        check_division(69, 23, 2, 23);
    }
}
