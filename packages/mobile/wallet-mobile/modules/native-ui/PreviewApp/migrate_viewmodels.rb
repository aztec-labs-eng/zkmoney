#!/usr/bin/env ruby
# One-shot migration: extract ViewModels (and their colocated supporting
# types) out of modules/native-ui/ios/Bridge/*ExpoView.swift files and into
# companion files next to each ContentView. This unblocks SwiftUI Previews
# for the 14 ContentViews that previously couldn't compile inside PreviewApp
# (because their VMs imported ExpoModulesCore transitively via the same file).
#
# Run once:  ruby migrate_viewmodels.rb
#
# After running:
#   1. Drop the 14 paths from EXCLUDED_RELATIVE_PATHS in generate.rb
#   2. Re-run generate.rb
#   3. Build PreviewApp + the main wallet-mobile app to verify both sides

require "pathname"

IOS_ROOT = Pathname.new(__dir__).join("..", "ios").expand_path

# (bridge_relative, destination_relative). bridge_relative is the
# *ExpoView.swift file we slice the VM out of. destination_relative is the
# new file we write the VM into — colocated with the ContentView.
MIGRATIONS = [
  ["Bridge/Deposits/AddFundsSheet/NativeAddFundsSheetExpoView.swift",                "Screens/Deposits/AddFundsSheet/AddFundsSheetViewModel.swift"],
  ["Bridge/Deposits/ManualTransfer/NativeManualTransferExpoView.swift",              "Screens/Deposits/ManualTransfer/ManualTransferViewModel.swift"],
  ["Bridge/Onboarding/ConnectWallet/NativeConnectWalletExpoView.swift",              "Screens/Onboarding/ConnectWallet/ConnectWalletViewModel.swift"],
  ["Bridge/Onboarding/Onboarding/NativeOnboardingExpoView.swift",                    "Screens/Onboarding/Onboarding/OnboardingViewModel.swift"],
  ["Bridge/Payments/AddressEntrySheet/NativeAddressEntrySheetExpoView.swift",        "Screens/Payments/AddressEntrySheet/AddressEntrySheetViewModel.swift"],
  ["Bridge/Payments/ClaimPaylink/NativeClaimPaylinkExpoView.swift",                  "Screens/Payments/ClaimPaylink/ClaimPaylinkViewModel.swift"],
  ["Bridge/Payments/Contacts/NativeContactsExpoView.swift",                          "Screens/Payments/Contacts/ContactsViewModel.swift"],
  ["Bridge/Payments/NewPayment/NativeNewPaymentExpoView.swift",                      "Screens/Payments/NewPayment/NewPaymentViewModel.swift"],
  ["Bridge/Payments/OnchainTransferSheet/NativeOnchainTransferSheetExpoView.swift",  "Screens/Payments/OnchainTransferSheetViewModel.swift"],
  ["Bridge/Payments/SendFundsLink/NativeSendFundsLinkExpoView.swift",                "Screens/Payments/SendFundsLink/SendFundsLinkViewModel.swift"],
  ["Bridge/Shared/ErrorScreen/NativeErrorScreenExpoView.swift",                      "Screens/Shared/ErrorScreen/ErrorScreenViewModel.swift"],
  ["Bridge/Wallets/WalletDetail/NativeWalletDetailExpoView.swift",                   "Screens/Wallets/WalletDetail/WalletDetailViewModel.swift"],
  ["Bridge/Withdrawals/NativeOnchainWithdrawExpoView.swift",                         "Screens/Withdrawals/OnchainWithdrawViewModel.swift"],
  ["Bridge/Withdrawals/NativeWithdrawFundsExpoView.swift",                           "Screens/Withdrawals/WithdrawFundsViewModel.swift"],
].freeze

class MigrationError < StandardError; end

MIGRATIONS.each do |bridge_rel, dest_rel|
  bridge_path = IOS_ROOT.join(bridge_rel)
  dest_path   = IOS_ROOT.join(dest_rel)

  raise MigrationError, "Missing bridge file: #{bridge_path}" unless bridge_path.file?

  if dest_path.exist?
    puts "  ⚠ Skipping #{dest_rel} — already exists"
    next
  end

  lines = bridge_path.read.lines

  # Find the ExpoView class declaration line (with optional preceding
  # blank lines / comments).
  expo_idx = lines.index { |l| l.start_with?("public final class Native") }
  raise MigrationError, "No ExpoView declaration in #{bridge_rel}" unless expo_idx

  # Header = the original `import ...` lines (and any leading blank
  # lines/comments before the first declaration). We keep them in the
  # bridge file unchanged.
  header_end = lines.index { |l| l.match?(/\A(struct|enum|class) /) }
  raise MigrationError, "No declaration found in #{bridge_rel}" unless header_end

  header = lines[0...header_end]                 # imports + blank line(s)
  vm_block = lines[header_end...expo_idx]        # VM + any helper types
  expo_block = lines[expo_idx..]                 # ExpoView declaration onward

  # Trim trailing blank lines from vm_block — the blank line(s)
  # separating VM from ExpoView declaration belong in the bridge file.
  vm_block.pop while vm_block.last && vm_block.last.strip.empty?

  # Write the new VM file.
  dest_path.dirname.mkpath
  dest_content = +"import SwiftUI\n\n"
  dest_content << vm_block.join
  dest_content << "\n" unless dest_content.end_with?("\n")
  dest_path.write(dest_content)

  # Rewrite the bridge file: header + one blank line + ExpoView block.
  trimmed_expo = expo_block.dup
  trimmed_header = header.dup
  # Ensure exactly one blank line between header and expo block.
  trimmed_header.pop while trimmed_header.last && trimmed_header.last.strip.empty?
  bridge_path.write(trimmed_header.join + "\n" + trimmed_expo.join)

  puts "  ✓ #{bridge_rel} → #{dest_rel} (#{vm_block.size} lines)"
end

puts "\nDone. Next steps:"
puts "  1. Edit generate.rb → empty out EXCLUDED_RELATIVE_PATHS"
puts "  2. ruby generate.rb"
puts "  3. xcodebuild ... build  (verify PreviewApp)"
puts "  4. Build wallet-mobile.xcworkspace to verify production"
