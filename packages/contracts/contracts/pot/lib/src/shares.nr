//! A member's refund. Every unit contributed is one share, and a payout leaves the shares as they
//! are, so it shrinks every refund in proportion.

/// 2^120, the cap on the pot's shares, which also caps its balance. It keeps every product
/// below 2^249, under the field modulus (above 2^253), so `refund` can divide over the field.
pub global MAX_SHARES: u128 = 0x1000000000000000000000000000000;

/// 2^116, the highest `transfer_cap`, which caps one member's shares. Each member is capped alone,
/// so no join or contribution reads the others, and 8 members stay under `MAX_SHARES`.
pub global MAX_MEMBER_SHARES: u128 = 0x100000000000000000000000000000;

/// What `shares` of `total` take of `balance`: the floor of their part, so the refunds never pay
/// out more than the balance.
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

    // Three members' refunds never pass the balance and leave less than a unit per member.
    #[test]
    unconstrained fn refunds_leave_less_than_a_unit_per_member() {
        for a in 1..6 {
            for b in 1..6 {
                for c in 1..6 {
                    for balance in 0..25 {
                        let total = a + b + c;
                        let paid = refund(a, total, balance)
                            + refund(b, total, balance)
                            + refund(c, total, balance);
                        assert(paid <= balance);
                        assert(balance - paid < 3);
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
