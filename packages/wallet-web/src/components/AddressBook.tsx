import { useEffect, useState, useCallback } from "react"
import {
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
  Check,
  Shield,
  Mail,
  User,
  RefreshCw,
  ArrowUpFromLine,
  ArrowDownToLine,
} from "lucide-react"
import { AddressBookService } from "src/backend"
import { AddressEntry } from "src/types"
import { shortenAddress } from "src/utils"
import { AztecAddress } from "@aztec/aztec.js"
import { CreateEntry } from "./modals/CreateEntry"
import { useAccountContext } from "src/contexts/useAccountContext"
import { CopyIconButton } from "./CopyIconButton"
import { assert } from "ts-essentials"
import { useNetworkContext } from "src/contexts"
import { useEmail, useIdentityRegistry } from "src/hooks"
import { processBatch } from "@obsidion/kernel"

const EMAIL_SYNC_INTERVAL = 5 * 60 * 1000 // 5 minutes in milliseconds
const LAST_EMAIL_SYNC_KEY = "obsidion_last_email_sync"

export function AddressBook() {
  const { kernelAccount } = useAccountContext()
  const { pxe } = useNetworkContext()
  const [searchTerm, setSearchTerm] = useState("")
  const [addresses, setAddresses] = useState<AddressEntry[]>([])
  const [addressBookService] = useState(() => new AddressBookService())
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [editedName, setEditedName] = useState("")
  const [editedAddress, setEditedAddress] = useState("")
  const [showEmailModal, setShowEmailModal] = useState(false)
  const [editedEmail, setEditedEmail] = useState("")
  const [editedVerified, setEditedVerified] = useState<boolean | undefined>(undefined)
  const { getEmailForAddress, lookupEmailAddress, lookupEmailAdressRaw } = useEmail()
  const [addressError, setAddressError] = useState<string | undefined>(undefined)
  const [emailError, setEmailError] = useState<string | undefined>(undefined)
  const [nameError, setNameError] = useState<string | undefined>(undefined)
  const [viewFilter, setViewFilter] = useState<"all" | "manual" | "auto">("all")
  const [isSyncing, setIsSyncing] = useState(false)

  const { checkOtherUserZkID } = useIdentityRegistry()

  useEffect(() => {
    const getAddresses = async () => {
      if (!addressBookService) return
      const addresses = addressBookService.getEntries()
      // Force new array reference to ensure React detects changes
      setAddresses([...addresses])
    }
    getAddresses()
  }, [addressBookService])

  // const handleExportCSV = () => {
  //   const csvContent = [
  //     ["Name", "Address", "Email", "Verified"],
  //     ...addresses.map((entry) => [
  //       entry.name,
  //       entry.address,
  //       entry.email || "",
  //       entry.verified ? "Yes" : "No",
  //     ]),
  //   ]
  //     .map((row) => row.join(","))
  //     .join("\n")

  //   const blob = new Blob([csvContent], { type: "text/csv" })
  //   const url = window.URL.createObjectURL(blob)
  //   const link = document.createElement("a")
  //   link.href = url
  //   link.setAttribute("download", "address-book.csv")
  //   document.body.appendChild(link)
  //   link.click()
  //   document.body.removeChild(link)
  // }

  // const handleImportCSV = (event: React.ChangeEvent<HTMLInputElement>) => {
  //   const file = event.target.files?.[0]
  //   if (!file) return

  //   const reader = new FileReader()
  //   reader.onload = (e) => {
  //     const text = e.target?.result as string
  //     const rows = text.split("\n").slice(1) // Skip header row
  //     const newAddresses = rows
  //       .filter((row) => row.trim())
  //       .map((row) => {
  //         const [name, address, email, verified] = row.split(",")
  //         return {
  //           name: name.trim(),
  //           address: address.trim(),
  //           email: email?.trim(), // Optional email field
  //           verified: verified?.trim().toLowerCase() === "yes", // Optional verified field
  //         }
  //       })

  //     try {
  //       // Add entries to the global address book
  //       addressBookService.addEntries(newAddresses)
  //       // Refresh the addresses list
  //       setAddresses([...addressBookService.getEntries()])
  //     } catch (error) {
  //       console.error("Failed to import entries:", error)
  //       alert("Failed to import some entries. They might be duplicates.")
  //     }
  //   }
  //   reader.readAsText(file)
  // }

  // Helper functions for email sync timing
  const shouldRunSync = (): boolean => {
    const lastSyncTime = localStorage.getItem(LAST_EMAIL_SYNC_KEY)
    if (!lastSyncTime) return true

    const timeSinceLastSync = Date.now() - parseInt(lastSyncTime)
    return timeSinceLastSync > EMAIL_SYNC_INTERVAL
  }

  const updateLastSyncTime = (): void => {
    localStorage.setItem(LAST_EMAIL_SYNC_KEY, Date.now().toString())
  }

  const forceSync = async (): Promise<void> => {
    setIsSyncing(true)
    try {
      await updateZKPassportStatus()
      await updateEmailEntries()
      updateLastSyncTime()
    } finally {
      setIsSyncing(false)
    }
  }

  // Helper function to process a single email lookup
  const processEmailLookup = useCallback(
    async (address: AddressEntry) => {
      if (!address.email) {
        return {
          address,
          lookupResult: { success: false, message: "No email to check", isChecking: false },
        }
      }
      try {
        const lookupResult = await lookupEmailAdressRaw(address.email)
        return {
          address,
          lookupResult,
        }
      } catch (error) {
        console.error(`Failed to lookup email for address ${address.address}:`, error)
        return {
          address,
          lookupResult: { success: false, message: "Lookup failed", isChecking: false },
        }
      }
    },
    [lookupEmailAdressRaw],
  )

  // Helper function to resolve address conflicts
  const resolveAddressConflicts = (lookupAddress: string, currentAddress: AddressEntry) => {
    const allEntries = addressBookService.getEntries()
    const conflictingEntry = allEntries.find(
      (e) => e.address === lookupAddress && e !== currentAddress,
    )

    if (conflictingEntry) {
      try {
        addressBookService.removeEntry(conflictingEntry.address)
        return true
      } catch (error) {
        console.error("Failed to remove conflicting entry:", error)
        return false
      }
    }
    return true
  }

  // Helper function to update a single entry from email lookup
  const updateEntryFromEmailLookup = (
    address: AddressEntry,
    lookupResult: any,
    originalAddress: string,
  ) => {
    let needsUpdate = false
    let updatedEntry = { ...address }

    if (lookupResult.success && lookupResult.address) {
      // Update to the registry address (source of truth)
      updatedEntry.address = lookupResult.address
      needsUpdate = true
    } else if (
      !lookupResult.success &&
      (lookupResult.message === "Email not found in registry" ||
        lookupResult.message === "No registered address found for this email")
    ) {
      // Clear the address but keep the email for future re-registration
      updatedEntry.address = ""
      needsUpdate = true
    }

    if (needsUpdate) {
      try {
        addressBookService.modifyEntryFromRegistry(updatedEntry, originalAddress)
        return true
      } catch (error) {
        console.error("Failed to update entry in AddressBookService:", error)
        return false
      }
    }
    return false
  }

  // Helper function to process a single ZKPassport lookup
  const processZKPassportLookup = useCallback(
    async (address: AddressEntry) => {
      try {
        const lookupResult = await checkOtherUserZkID(address.address)
        return {
          address,
          lookupResult,
        }
      } catch (error) {
        console.error("Error checking ZKPassport status:", error)
        return {
          address,
          lookupResult: address.verified, // Keep current status if lookup fails
        }
      }
    },
    [checkOtherUserZkID],
  )

  // Helper function to update verification status for a single entry
  const updateVerificationStatus = (address: AddressEntry, newVerificationStatus: boolean) => {
    if (newVerificationStatus !== address.verified) {
      try {
        const wasUpdated = addressBookService.updateVerificationStatus(
          address.address,
          newVerificationStatus,
        )
        return wasUpdated
      } catch (error) {
        console.error("Failed to update verification status:", error)
        return false
      }
    }
    return false
  }

  const updateZKPassportStatus = useCallback(async () => {
    const addresses = addressBookService.getEntries()
    const BATCH_SIZE = 10

    let totalChanges = false
    try {
      for (let i = 0; i < addresses.length; i += BATCH_SIZE) {
        const batch = addresses.slice(i, i + BATCH_SIZE)
        let batchHasChanges = false
        const batchNumber = Math.floor(i / BATCH_SIZE) + 1

        // Process the batch of ZKPassport lookups
        const results = await processBatch(batch, processZKPassportLookup, batchNumber)

        // Update entries where verification status has changed
        results.forEach(({ address, lookupResult }) => {
          const newVerificationStatus = Boolean(lookupResult)
          const wasUpdated = updateVerificationStatus(address, newVerificationStatus)

          if (wasUpdated) {
            batchHasChanges = true
            totalChanges = true
          }
        })

        // Update state after each batch if there were changes
        if (batchHasChanges) {
          const updatedAddresses = addressBookService.getEntries()
          setAddresses([...updatedAddresses])
          console.log(`Batch ${batchNumber} verification status updates applied`)
        }
      }

      // Final log message
      if (totalChanges) {
        console.log("ZKPassport verification status sync completed - all changes applied")
      } else {
        console.log("ZKPassport verification status sync completed - no changes needed")
      }
    } catch (error) {
      console.error("Failed to update ZKPassport verification status:", error)
    }
  }, [addressBookService, processBatch, processZKPassportLookup])

  // Memoize the updateEmailEntries function to prevent unnecessary recreations
  const updateEmailEntries = useCallback(async () => {
    const addresses = addressBookService.getEntries()
    const BATCH_SIZE = 10 // Reasonable batch size to avoid overwhelming the service

    let hasChanges = false

    try {
      // Process addresses in batches
      for (let i = 0; i < addresses.length; i += BATCH_SIZE) {
        const batch = addresses.slice(i, i + BATCH_SIZE)
        const batchNumber = Math.floor(i / BATCH_SIZE) + 1

        // Process the batch of email lookups
        const results = await processBatch(batch, processEmailLookup, batchNumber)

        // First pass: identify conflicts and remove outdated entries
        const entriesToUpdate: Array<{ address: any; lookupResult: any; originalAddress: string }> =
          []

        results.forEach(({ address, lookupResult }) => {
          const originalAddress = address.address

          if (lookupResult.success && lookupResult.address) {
            // Email lookup returned an address
            if (lookupResult.address !== address.address) {
              // Registry is source of truth - resolve conflicts first
              const conflictResolved = resolveAddressConflicts(lookupResult.address, address)
              if (conflictResolved) {
                entriesToUpdate.push({ address, lookupResult, originalAddress })
              }
            }
          } else if (
            !lookupResult.success &&
            (lookupResult.message === "Email not found in registry" ||
              lookupResult.message === "No registered address found for this email")
          ) {
            // Email not in registry, clear the address but keep the email
            if (address.address) {
              entriesToUpdate.push({ address, lookupResult, originalAddress })
            }
          }
        })

        // Second pass: perform the updates after conflicts are resolved
        let batchHasChanges = false
        entriesToUpdate.forEach(({ address, lookupResult, originalAddress }) => {
          const wasUpdated = updateEntryFromEmailLookup(address, lookupResult, originalAddress)
          if (wasUpdated) {
            batchHasChanges = true
            hasChanges = true
          }
        })

        // Update state after each batch if there were changes
        if (batchHasChanges) {
          const updatedAddresses = addressBookService.getEntries()
          setAddresses([...updatedAddresses])
          console.log(`Batch ${batchNumber} email sync updates applied`)
        }
      }

      // Final log message
      if (hasChanges) {
        const finalAddresses = addressBookService.getEntries()
        setAddresses(finalAddresses)
        console.log("Email sync completed - all changes applied")
      } else {
        console.log("Email sync completed - no changes needed")
      }
    } catch (error) {
      console.error("Failed to update email entries:", error)
    }
  }, [addressBookService, processBatch, processEmailLookup])

  // Automatic email sync with time-based throttling
  useEffect(() => {
    const performAutomaticSync = async () => {
      // Only run automatic sync if enough time has passed
      if (shouldRunSync()) {
        await updateZKPassportStatus()
        await updateEmailEntries()
        updateLastSyncTime()
      } else {
        console.log("Skipping automatic email sync - too soon since last sync")
      }
    }

    // Run sync when dependencies change, but respect time throttling
    if (addressBookService) {
      performAutomaticSync()
    }
  }, [addressBookService, updateZKPassportStatus, updateEmailEntries])

  const handleCreateEntry = async (
    name: string,
    address: string,
    email?: string,
    verified?: boolean,
  ) => {
    console.log("handleCreateEntry...")

    assert(name && address, "Nickname and Address cannot be empty.")

    // Clear previous errors
    setAddressError(undefined)
    setEmailError(undefined)
    setNameError(undefined)

    const aztecAddress = AztecAddress.fromString(address)
    assert(aztecAddress, "Invalid Aztec Address")

    // Use the provided email or fetch from registry if not provided
    const contactEmail = email || getEmailForAddress(address)
    console.log("Using email for address:", contactEmail)

    // Create the new entry with the email and verification status
    const newEntry: AddressEntry = {
      name,
      address,
      email: contactEmail || undefined,
      verified: verified,
    }

    try {
      addressBookService.addEntry(newEntry)
      setAddresses([...addressBookService.getEntries()])
      // Close modal on success
      setIsModalOpen(false)
    } catch (error) {
      if (error instanceof Error && error.message.includes("Duplicate entry - email")) {
        setEmailError("A contact with this email already exists")
      } else if (error instanceof Error && error.message.includes("Duplicate entry - address")) {
        setAddressError("A contact with this address already exists")
      } else if (error instanceof Error && error.message.includes("Duplicate entry - nickname")) {
        setNameError("A contact with this nickname already exists")
      } else {
        console.error("Failed to add entry:", error)
      }
    }
  }

  const handleRemoveAddress = (address: string) => {
    addressBookService.removeEntry(address)
    setAddresses([...addressBookService.getEntries()])
  }

  const handleModifyEntry = async (index: number) => {
    if (editingIndex === null || !pxe) return

    const updatedEntry: AddressEntry = {
      name: editedName.trim(),
      address: editedAddress.trim(),
      email: editedEmail.trim() || undefined,
      verified: editedVerified,
    }

    if (!updatedEntry.name || !updatedEntry.address) {
      alert("Nickname and Address cannot be empty.")
      return
    }

    // Check if any changes were actually made
    const currentEntry = addresses[index]
    const hasChanges =
      updatedEntry.name !== currentEntry.name ||
      updatedEntry.address !== currentEntry.address ||
      updatedEntry.email !== currentEntry.email ||
      updatedEntry.verified !== currentEntry.verified

    // If no changes, just close the edit mode
    if (!hasChanges) {
      setEditingIndex(null)
      setEditedName("")
      setEditedAddress("")
      setEditedEmail("")
      setEditedVerified(undefined)
      return
    }

    try {
      const aztecAddress = AztecAddress.fromString(updatedEntry.address)
      assert(aztecAddress, "Invalid Aztec Address")

      // If the address has changed, fetch the new email
      if (updatedEntry.address !== addresses[index].address) {
        updatedEntry.email = getEmailForAddress(updatedEntry.address) || undefined
      }
      // If the email has changed, try to fetch the associated address
      else if (updatedEntry.email !== addresses[index].email && kernelAccount) {
        if (updatedEntry.email) {
          const lookupResult = await lookupEmailAddress(updatedEntry.email)
          if (lookupResult.success && lookupResult.address) {
            updatedEntry.address = lookupResult.address
          } else {
            throw new Error("No address found for this email in the registry")
          }
        }

        try {
          // Pass the original address to identify which entry to modify
          addressBookService.modifyEntry(updatedEntry, currentEntry.address)
          setAddresses([...addressBookService.getEntries()])
          setEditingIndex(null)
          setEditedName("")
          setEditedAddress("")
          setEditedEmail("")
          setEditedVerified(undefined)
        } catch (error) {
          if (error instanceof Error && error.message.includes("nickname already exists")) {
            throw new Error("A contact with this nickname already exists")
          }
          throw error
        }
      }
    } catch (error) {
      console.error(error)
      const errorMessage =
        error instanceof Error
          ? error.message
          : typeof error === "string"
          ? error
          : "An unknown error occurred"

      // Check for specific contract error
      if (errorMessage.includes("address does not exist")) {
        alert("This address is not registered in the email registry")
      } else {
        alert("Failed to modify entry: " + errorMessage)
      }
    }
  }

  const openModal = () => {
    // Clear any previous errors
    setAddressError(undefined)
    setEmailError(undefined)
    setNameError(undefined)
    setIsModalOpen(true)
  }

  const closeModal = () => {
    setAddressError(undefined)
    setEmailError(undefined)
    setNameError(undefined)
    setIsModalOpen(false)
  }

  const startEditing = (index: number) => {
    setEditingIndex(index)
    setEditedName(addresses[index].name)
    setEditedAddress(addresses[index].address)
    setEditedEmail(addresses[index].email || "")
    setEditedVerified(addresses[index].verified)
  }

  const cancelEditing = () => {
    setEditingIndex(null)
    setEditedName("")
    setEditedAddress("")
    setEditedEmail("")
    setEditedVerified(undefined)
  }

  const handleEmailModalClose = () => {
    setShowEmailModal(false)
    localStorage.setItem("hasSeenEmailModal", "true")
  }

  return (
    <div className="p-6">
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-semibold text-gray-800 dark:text-gray-200">Contacts</h1>
        <button
          onClick={forceSync}
          disabled={isSyncing}
          className="flex items-center gap-2 px-3 py-2 bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white rounded-lg hover:bg-purple-100 dark:hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          title="Refresh contacts from registry"
        >
          <RefreshCw className={`w-4 h-4 ${isSyncing ? "animate-spin" : ""}`} />
        </button>
      </div>

      <div className="flex flex-col sm:flex-row gap-4 mb-6">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 dark:text-gray-500 w-4 h-4" />
          <input
            type="text"
            placeholder="Search by nickname, address, or email ..."
            className="w-full pl-10 pr-4 py-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 text-gray-800 dark:text-gray-200"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>

        <div className="flex gap-2">
          {/* <div className="relative">
            <input
              type="file"
              accept=".csv"
              onChange={handleImportCSV}
              className="hidden"
              id="import-csv"
            />
            <label
              htmlFor="import-csv"
              className="flex items-center font-medium gap-2 px-4 py-2 bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white rounded-lg hover:bg-purple-100 dark:hover:bg-blue-800 cursor-pointer transition-colors whitespace-nowrap"
            >
              <ArrowDownToLine className="w-4 h-4" />
              Import
            </label>
          </div>

          <button
            onClick={handleExportCSV}
            className="flex items-center font-medium gap-2 px-4 py-2 bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white rounded-lg hover:bg-purple-100 dark:hover:bg-blue-800 cursor-pointer transition-colors whitespace-nowrap"
          >
            <ArrowUpFromLine className="w-4 h-4" />
            Export
          </button> */}
          <button
            onClick={openModal}
            className="flex items-center font-medium gap-2 px-4 py-2 bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white rounded-lg hover:bg-purple-100 dark:hover:bg-blue-800 cursor-pointer transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Add contact
          </button>
        </div>
      </div>

      {/* Filter buttons */}
      <div className="flex gap-2 mb-4">
        <button
          onClick={() => setViewFilter("all")}
          className={`px-3 py-1 rounded-lg text-sm font-medium transition-colors ${
            viewFilter === "all"
              ? "bg-purple-500 dark:bg-blue-500 text-white"
              : "bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600"
          }`}
        >
          All Contacts
        </button>
        <button
          onClick={() => setViewFilter("manual")}
          className={`px-3 py-1 rounded-lg text-sm font-medium transition-colors flex items-center gap-1 ${
            viewFilter === "manual"
              ? "bg-purple-500 dark:bg-blue-500 text-white"
              : "bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600"
          }`}
        >
          <User className="w-3 h-3" />
          Manual
        </button>
        <button
          onClick={() => setViewFilter("auto")}
          className={`px-3 py-1 rounded-lg text-sm font-medium transition-colors flex items-center gap-1 ${
            viewFilter === "auto"
              ? "bg-purple-500 dark:bg-blue-500 text-white"
              : "bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600"
          }`}
        >
          <Mail className="w-3 h-3" />
          Auto-added
        </button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
        <table className="w-full bg-white/50 dark:bg-gray-900">
          <thead>
            <tr className="bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700">
              <th className="text-left py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400 w-32">
                Nickname
              </th>
              <th className="text-left py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400 flex-1">
                Address
              </th>
              <th className="text-left py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400">
                Email
              </th>
              <th className="text-center py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400">
                Verified
              </th>
              <th className="py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400">
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {addresses.length !== 0 ? (
              addresses
                .filter(
                  (entry) =>
                    entry.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                    entry.address.toLowerCase().includes(searchTerm.toLowerCase()) ||
                    (entry.email?.toLowerCase().includes(searchTerm.toLowerCase()) ?? false),
                )
                .filter((entry) => {
                  if (viewFilter === "manual") return !entry.autoAdded
                  if (viewFilter === "auto") return entry.autoAdded
                  return true // "all" filter
                })
                .map((entry, index) => (
                  <tr
                    key={index}
                    className="border-b border-gray-200 dark:border-gray-700 last:border-0"
                  >
                    <td className="py-3 px-4 text-gray-800 dark:text-gray-200 w-48">
                      {editingIndex === index ? (
                        <div>
                          <input
                            type="text"
                            value={editedName}
                            onChange={(e) => setEditedName(e.target.value)}
                            className="w-32 py-0 bg-transparent border-0 border-b border-dotted border-gray-300 dark:border-gray-600 focus:outline-none focus:ring-0 focus:border-gray-500"
                          />
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span>{entry.name}</span>
                          {entry.autoAdded && (
                            <div className="tooltip-container">
                              <Mail className="w-3 h-3 text-blue-500 dark:text-blue-400" />
                              <span className="tooltip-text">Auto-added from email send</span>
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-gray-800 dark:text-gray-200 flex-1">
                      {editingIndex === index ? (
                        <div>
                          <input
                            type="text"
                            value={editedAddress}
                            onChange={(e) => setEditedAddress(e.target.value)}
                            className="w-full py-0 bg-transparent border-0 border-b border-dotted border-gray-300 dark:border-gray-600 focus:outline-none focus:ring-0 focus:border-gray-500"
                          />
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className="block lg:hidden">{shortenAddress(entry.address)}</span>
                          <span className="hidden lg:block">{shortenAddress(entry.address)}</span>
                          <CopyIconButton text={entry.address} size={4} />
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-gray-800 dark:text-gray-200">
                      {editingIndex === index ? (
                        <div>
                          <input
                            type="text"
                            value={editedEmail}
                            onChange={(e) => setEditedEmail(e.target.value)}
                            className="w-full py-0 bg-transparent border-0 border-b border-dotted border-gray-300 dark:border-gray-600 focus:outline-none focus:ring-0 focus:border-gray-500"
                          />
                        </div>
                      ) : (
                        entry.email || "-"
                      )}
                    </td>
                    <td className="py-3 px-4 text-gray-800 dark:text-gray-200 text-center">
                      {/* {editingIndex === index ? (
                        <div className="flex justify-center">
                          <select
                            value={editedVerified ? "yes" : "no"}
                            onChange={(e) => setEditedVerified(e.target.value === "yes")}
                            className="py-0 bg-transparent border-0 border-b border-dotted border-gray-300 dark:border-gray-600 focus:outline-none focus:ring-0 focus:border-gray-500"
                          >
                            <option value="yes">Yes</option>
                            <option value="no">No</option>
                          </select>
                        </div>
                      ) : ( */}
                      <div className="flex justify-center">
                        {entry.verified ? (
                          <div className="tooltip-container">
                            <Shield className="w-5 h-5 text-green-600 dark:text-green-400" />
                            <span className="tooltip-text">Identity verified with zkPassport</span>
                          </div>
                        ) : (
                          <div className="tooltip-container">
                            <Shield className="w-5 h-5 text-gray-300 dark:text-gray-600" />
                            <span className="tooltip-text">Not verified with zkPassport</span>
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center justify-end gap-2">
                        {editingIndex === index ? (
                          <>
                            <button
                              onClick={cancelEditing}
                              className="p-1 text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-200"
                            >
                              <X className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleModifyEntry(index)}
                              className="p-1 text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200 bg-transparent"
                            >
                              <Check className="w-4 h-4" />
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              onClick={() => startEditing(index)}
                              className="p-1 text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleRemoveAddress(entry.address)}
                              className="p-1 text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
            ) : (
              <tr>
                <td colSpan={5} className="py-3 px-4 text-gray-800 dark:text-gray-200">
                  No entries found
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <CreateEntry
        opened={isModalOpen}
        onClose={closeModal}
        onSave={handleCreateEntry}
        addressError={addressError}
        emailError={emailError}
        nameError={nameError}
      />

      <style>
        {`
          .tooltip-container {
            position: relative;
            cursor: pointer;
          }
          .tooltip-container:hover .tooltip-text {
            visibility: visible;
            opacity: 1;
          }
          .tooltip-text {
            visibility: hidden;
            opacity: 0;
            position: absolute;
            top: -30px;
            left: 50%;
            transform: translateX(-50%);
            background-color: #333;
            color: white;
            padding: 4px 8px;
            border-radius: 4px;
            font-size: 12px;
            white-space: nowrap;
            transition: opacity 0.2s;
            z-index: 10;
          }
        `}
      </style>
    </div>
  )
}
