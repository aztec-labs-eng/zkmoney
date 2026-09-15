import XCTest
@testable import NativeUIKit

/// Amount inputs accept both "." and "," decimal separators (the iOS decimal pad
/// inserts the locale separator). Parsing and JS-bound emits canonicalize to ".".
final class AmountInputTests: XCTestCase {
    func testCanonicalAmountTextConvertsCommaDecimal() {
        XCTAssertEqual(canonicalAmountText("1,5"), "1.5")
        XCTAssertEqual(canonicalAmountText("1.5"), "1.5")
        XCTAssertEqual(canonicalAmountText("12"), "12")
        XCTAssertEqual(canonicalAmountText(""), "")
    }

    func testLocalizedDigitsAndArabicSeparator() {
        for text in ["١٢٫٣٤", "۱۲٫۳۴", "१२.३४", "১২.৩৪", "１２．３４"] {
            XCTAssertEqual(canonicalAmountText(text), "12.34")
            XCTAssertEqual(parseAmount(text), 12.34)
        }
        XCTAssertEqual(canonicalAmountText("9007199254740993,12"), "9007199254740993.12")
        XCTAssertEqual(numpadApply(.decimal, to: "1٫5", decimalSeparator: "٫"), "1٫5")
        XCTAssertEqual(numpadApply(.digit("9"), to: "1٫57", decimalSeparator: "٫"), "1٫57")
        XCTAssertEqual(formatDisplayAmount("1٫5", decimalSeparator: "٫"), "1٫5")
    }

    func testParseAmountAcceptsBothSeparators() {
        XCTAssertEqual(parseAmount("1,5"), 1.5)
        XCTAssertEqual(parseAmount("1.5"), 1.5)
        XCTAssertEqual(parseAmount("0,05"), 0.05)
        XCTAssertEqual(parseAmount("12"), 12)
        XCTAssertNil(parseAmount(""))
        XCTAssertNil(parseAmount("1,2,3"))
        XCTAssertNil(parseAmount("abc"))
    }

    func testFormatDisplayAmountPreservesTypedSeparator() {
        XCTAssertEqual(formatDisplayAmount("1,5", decimalSeparator: ","), "1,5")
        XCTAssertEqual(formatDisplayAmount("1.5", decimalSeparator: ","), "1.5")
        XCTAssertEqual(formatDisplayAmount("1,", decimalSeparator: ","), "1,")
        XCTAssertEqual(formatDisplayAmount("15", decimalSeparator: ","), "15")
        XCTAssertEqual(formatDisplayAmount("0", decimalSeparator: ","), "0,00")
        XCTAssertEqual(formatDisplayAmount("", decimalSeparator: "."), "0.00")
    }

    func testNumpadApplyInsertsGivenSeparator() {
        XCTAssertEqual(numpadApply(.decimal, to: "1", decimalSeparator: ","), "1,")
        XCTAssertEqual(numpadApply(.decimal, to: "1", decimalSeparator: "."), "1.")
    }

    func testNumpadApplyIgnoresSecondSeparatorOfEitherKind() {
        XCTAssertEqual(numpadApply(.decimal, to: "1,5", decimalSeparator: ","), "1,5")
        XCTAssertEqual(numpadApply(.decimal, to: "1.5", decimalSeparator: ","), "1.5")
    }

    func testNumpadApplyEnforcesMaxDecimalsOnCommaAmounts() {
        XCTAssertEqual(numpadApply(.digit("7"), to: "1,5", decimalSeparator: ","), "1,57")
        XCTAssertEqual(numpadApply(.digit("9"), to: "1,57", decimalSeparator: ","), "1,57")
    }

    func testNumpadApplyDigitsAndBackspace() {
        XCTAssertEqual(numpadApply(.digit("5"), to: "0", decimalSeparator: ","), "5")
        XCTAssertEqual(numpadApply(.backspace, to: "1,", decimalSeparator: ","), "1")
        XCTAssertEqual(numpadApply(.backspace, to: "5", decimalSeparator: ","), "0")
    }
}
