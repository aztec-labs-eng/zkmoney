import React from "react"
import { useContractServiceContext } from "src/contexts"

export function TestVersionBump() {
  const { resetConfirmation } = useContractServiceContext()

  const simulateMinorVersionBump = () => {
    // This would normally happen automatically when a version bump is detected
    // but here we can trigger it manually for testing
    console.log("Simulating minor version bump detection...")
  }

  const simulatePatchVersionBump = () => {
    // This would normally happen automatically when a version bump is detected
    // but here we can trigger it manually for testing
    console.log("Simulating patch version bump detection...")
  }

  return (
    <div className="p-4 border rounded-lg bg-gray-50 dark:bg-gray-800">
      <h3 className="text-lg font-medium mb-4">Version Bump Testing</h3>
      <div className="space-y-2">
        <p className="text-sm text-gray-600 dark:text-gray-300">
          Modal Status: {resetConfirmation.isOpen ? "Open" : "Closed"}
        </p>
        <p className="text-sm text-gray-600 dark:text-gray-300">
          Reset Type: {resetConfirmation.type || "None"}
        </p>
        <div className="flex space-x-2 mt-4">
          <button
            onClick={simulateMinorVersionBump}
            className="px-3 py-2 text-sm bg-red-100 text-red-700 rounded hover:bg-red-200"
          >
            Test Minor Version Bump
          </button>
          <button
            onClick={simulatePatchVersionBump}
            className="px-3 py-2 text-sm bg-orange-100 text-orange-700 rounded hover:bg-orange-200"
          >
            Test Patch Version Bump
          </button>
        </div>
      </div>
    </div>
  )
}
