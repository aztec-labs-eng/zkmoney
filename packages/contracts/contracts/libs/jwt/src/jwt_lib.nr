use nodash::str_to_u64;

/// Parse a decimal ASCII string (e.g. from a JWT claim) into a Field.
/// Bytes beyond `len` are ignored. Digits must be 0-9 (ASCII 48-57).
/// Works for BN254 field elements (up to 77 decimal digits; use N >= 80).
pub fn parse_decimal_field<let N: u32>(bytes: [u8; N], len: u32) -> Field {
    let mut result: Field = 0;
    for i in 0..N {
        if i < len {
            result = result * 10 + (bytes[i] - 48) as Field;
        }
    }
    result
}

/// Wrapper around decoded JWT payload JSON bytes providing typed claim extraction.
/// Uses the unconstrained-extraction + constrained-verification pattern from string_search.
///
/// N: The fixed length of the payload_json array (must be <= 1024).
///    In practice this is JWT_PAYLOAD_JSON_MAX_LEN (768), padded with spaces.
pub struct JwtPayload<let N: u32> {
    payload_json: [u8; N],
}

impl<let N: u32> JwtPayload<N> {
    pub fn new(payload_json: [u8; N]) -> Self {
        assert(N <= 1024, "payload_json must be at most 1024 bytes");
        JwtPayload { payload_json }
    }

    /// Extract a string claim from the JWT payload.
    /// KEY_LEN is inferred from the claim_key array length.
    /// MAX_VAL_LEN must be specified at the call site via the return-type annotation, e.g.:
    ///   let email: BoundedVec<u8, 64> = payload.get_claim_string("email".as_bytes());
    pub fn get_claim_string<let KEY_LEN: u32, let MAX_VAL_LEN: u32>(
        self,
        claim_key: [u8; KEY_LEN],
    ) -> BoundedVec<u8, MAX_VAL_LEN> {
        self.get_claim::<KEY_LEN, MAX_VAL_LEN>(claim_key, true, false)
    }

    /// Like get_claim_string but also asserts the key appears only once (no duplicate keys).
    /// Use for identity-critical claims (email, sub) to prevent duplicate-key injection.
    pub fn get_claim_string_unique<let KEY_LEN: u32, let MAX_VAL_LEN: u32>(
        self,
        claim_key: [u8; KEY_LEN],
    ) -> BoundedVec<u8, MAX_VAL_LEN> {
        self.get_claim::<KEY_LEN, MAX_VAL_LEN>(claim_key, true, true)
    }

    /// Extract a numeric (u64) claim from the JWT payload.
    pub fn get_claim_number<let KEY_LEN: u32>(self, claim_key: [u8; KEY_LEN]) -> u64 {
        let claim: BoundedVec<u8, 20> = self.get_claim::<KEY_LEN, 20>(claim_key, false, false);
        str_to_u64(claim.storage())
    }

    /// Extract a boolean claim from the JWT payload.
    pub fn get_claim_bool<let KEY_LEN: u32>(self, claim_key: [u8; KEY_LEN]) -> bool {
        let value: BoundedVec<u8, 5> = self.get_claim::<KEY_LEN, 5>(claim_key, false, false);
        let mut is_true = true;
        for i in 0..4 {
            is_true = is_true & (value.storage()[i] == "true".as_bytes()[i]);
        }
        let is_false = value.storage() == "false".as_bytes();
        assert(is_true | is_false, "claim is not a boolean");
        is_true
    }

    /// Internal: extract and constrain a claim from the payload.
    /// When check_no_duplicate is true, asserts the key does not appear again after its value (prevents duplicate-key injection).
    fn get_claim<let KEY_LEN: u32, let MAX_VAL_LEN: u32>(
        self,
        claim_key: [u8; KEY_LEN],
        is_value_quoted: bool,
        check_no_duplicate: bool,
    ) -> BoundedVec<u8, MAX_VAL_LEN> {
        let haystack: string_search::StringBody1024 =
            string_search::StringBody::new(self.payload_json, N);

        // Extract value unconstrained, then verify in-circuit
        let value: BoundedVec<u8, MAX_VAL_LEN> = unsafe {
            self.extract_claim_unconstrained::<KEY_LEN, MAX_VAL_LEN>(claim_key, is_value_quoted)
        };

        // Build `"key"` needle for substring search
        let mut key_with_quotes: [u8; KEY_LEN + 2] = [0; KEY_LEN + 2];
        key_with_quotes[0] = 34; // "
        for i in 0..KEY_LEN {
            key_with_quotes[i + 1] = claim_key[i];
        }
        key_with_quotes[KEY_LEN + 1] = 34; // "

        let needle: string_search::SubString32 =
            string_search::SubString::new(key_with_quotes, KEY_LEN + 2);
        let (found, position): (bool, u32) = haystack.substring_match(needle);
        assert(found, "claim key not found in JWT payload");

        // Assert colon immediately follows the quoted key
        let colon_index = position + KEY_LEN + 2;
        assert(haystack.body[colon_index] == 58); // ':'

        let mut value_start_index = colon_index + 1;
        let mut index_after_value = value_start_index + value.len();

        if is_value_quoted {
            value_start_index += 1; // skip opening quote
            index_after_value += 2; // account for both surrounding quotes
            assert(haystack.body[value_start_index - 1] == 34); // opening '"'
            assert(haystack.body[index_after_value - 1] == 34); // closing '"'
        }

        // Match each value byte, and forbid value terminators inside the value so
        // value.len() is pinned to the first boundary (a longer len would otherwise
        // absorb later payload bytes). Mirrors extract_claim_unconstrained.
        for i in 0..MAX_VAL_LEN {
            if i < value.len() {
                let b = value.storage()[i];
                assert(haystack.body[value_start_index + i] == b);
                if is_value_quoted {
                    assert(b != 34); // '"'
                } else {
                    assert((b != 34) & (b != 44) & (b != 125)); // '"' ',' '}'
                }
            }
        }

        // Assert the character after the value is ',' or '}' (valid JSON delimiter)
        let char_after_value = haystack.body[index_after_value];
        assert((char_after_value == 44) | (char_after_value == 125)); // ',' or '}'

        // // When requested, assert the key does not appear again (prevents duplicate-key injection).
        if check_no_duplicate {
            let needle_len = KEY_LEN + 2;
            let scan_start = index_after_value + 1;
            let mut total_duplicates: u32 = 0;
            for i in 0..(N - needle_len + 1) {
                let in_range = i >= scan_start;
                let mut bytes_match = true;
                for j in 0..needle_len {
                    bytes_match = bytes_match & (haystack.body[i + j] == key_with_quotes[j]);
                }
                let match_at_i = in_range & bytes_match;
                total_duplicates = total_duplicates + (match_at_i as u32);
            }
            assert(total_duplicates == 0, "duplicate claim key");
        }

        value
    }

    /// Unconstrained extraction of a claim value. Finds the value at runtime;
    /// the constrained path in get_claim then verifies it.
    unconstrained fn extract_claim_unconstrained<let KEY_LEN: u32, let MAX_VAL_LEN: u32>(
        self,
        claim_key: [u8; KEY_LEN],
        is_value_quoted: bool,
    ) -> BoundedVec<u8, MAX_VAL_LEN> {
        let haystack: string_search::StringBody1024 =
            string_search::StringBody::new(self.payload_json, N);

        let mut key_with_quotes: [u8; KEY_LEN + 2] = [0; KEY_LEN + 2];
        key_with_quotes[0] = 34;
        for i in 0..KEY_LEN {
            key_with_quotes[i + 1] = claim_key[i];
        }
        key_with_quotes[KEY_LEN + 1] = 34;

        let needle: string_search::SubString32 =
            string_search::SubString::new(key_with_quotes, KEY_LEN + 2);
        let (_, position): (bool, u32) = haystack.substring_match(needle);

        // Value starts after: "key": (+ optional opening quote for strings)
        let mut value_start_idx = position + KEY_LEN + 3; // +3 = 2 quotes + 1 colon
        if is_value_quoted {
            value_start_idx += 1; // skip opening quote
        }

        let mut value: BoundedVec<u8, MAX_VAL_LEN> = BoundedVec::new();
        for i in 0..MAX_VAL_LEN {
            let byte = haystack.body[value_start_idx + i];
            if (byte == 34) | (byte == 44) | (byte == 125) {
                // '"', ',' or '}'
                break;
            }
            value.push(byte);
        }

        value
    }
}

/// A value followed by more string fields still extracts to the first boundary,
/// and the no-terminator constraint accepts a legitimate email. (The forged
/// longer-len attack needs an ACVM witness override, unreachable from an honest test.)
#[test]
fn get_claim_pins_first_boundary() {
    let json = "{\"email\":\"alice@gmail.com\",\"email_verified\":true,\"name\":\"John Doe\"}"
        .as_bytes();
    let mut payload: [u8; 768] = [0; 768];
    for i in 0..json.len() {
        payload[i] = json[i];
    }
    let email: BoundedVec<u8, 64> =
        JwtPayload::new(payload).get_claim_string_unique("email".as_bytes());

    let expected = "alice@gmail.com".as_bytes();
    assert(email.len() == expected.len(), "email must be canonical length");
    for i in 0..expected.len() {
        assert(email.storage()[i] == expected[i], "email byte mismatch");
    }
}

/// Unquoted branch: a number followed by another field extracts to the first boundary.
#[test]
fn get_claim_number_pins_first_boundary() {
    let json = "{\"iat\":1234567890,\"exp\":9999999999}".as_bytes();
    let mut payload: [u8; 768] = [0; 768];
    for i in 0..json.len() {
        payload[i] = json[i];
    }
    let iat = JwtPayload::new(payload).get_claim_number("iat".as_bytes());
    assert(iat == 1234567890, "iat must be canonical value");
}
