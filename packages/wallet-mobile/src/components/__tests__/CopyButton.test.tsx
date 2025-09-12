import React from "react"
import { render, fireEvent } from "@testing-library/react-native"
import { CopyButton } from "../CopyButton"

// Mock the clipboard
jest.mock("@react-native-clipboard/clipboard", () => ({
  setString: jest.fn(),
}))

describe("CopyButton", () => {
  it("renders correctly", () => {
    const { getByText } = render(<CopyButton text="test-address" />)

    // Should show clipboard emoji initially
    expect(getByText("📋")).toBeTruthy()
  })

  it("shows copied state when pressed", async () => {
    const { getByText, getByRole } = render(<CopyButton text="test-address" />)

    const button = getByRole("button")
    fireEvent.press(button)

    // Should show checkmark after copying
    expect(getByText("✓")).toBeTruthy()
  })

  it("calls clipboard with correct text", () => {
    const Clipboard = require("@react-native-clipboard/clipboard")
    const { getByRole } = render(<CopyButton text="test-address-123" />)

    const button = getByRole("button")
    fireEvent.press(button)

    expect(Clipboard.setString).toHaveBeenCalledWith("test-address-123")
  })
})
