// Mock implementation of @zkpassport/sdk for React Native
// This provides the interface needed by useIdentityRegistry without the WebAssembly dependencies

export interface ProofResult {
  name?: string
  vkeyHash?: string
  proof?: any
  publicInputs?: any
  [key: string]: any
}

export interface QueryResult {
  uniqueIdentifier?: string
  verified: boolean
  [key: string]: any
}

export interface QueryResultErrors {
  [key: string]: any
}

export interface QueryBuilder {
  done(): {
    url: string
    requestId: string
    onRequestReceived: (callback: () => void) => void
    onGeneratingProof: (callback: () => void) => void
    onProofGenerated: (callback: (proof: ProofResult) => void) => void
    onResult: (
      callback: (result: {
        uniqueIdentifier?: string
        verified: boolean
        result: QueryResult
        queryResultErrors?: QueryResultErrors
      }) => void,
    ) => void
    onError: (callback: (error: any) => void) => void
  }
}

export interface ZKPassportRequestOptions {
  name: string
  logo: string
  purpose: string
  scope: string
}

export class ZKPassport {
  async request(options: ZKPassportRequestOptions): Promise<QueryBuilder> {
    console.warn("Using mock ZKPassport - verification will be simulated")

    // Generate a mock verification URL
    const mockUrl = `https://mock-zkpassport.com/verify?scope=${encodeURIComponent(
      options.scope,
    )}&name=${encodeURIComponent(options.name)}`
    const mockRequestId = `mock-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`

    let requestReceivedCallback: (() => void) | null = null
    let generatingProofCallback: (() => void) | null = null
    let proofGeneratedCallback: ((proof: ProofResult) => void) | null = null
    let resultCallback: ((result: any) => void) | null = null
    let errorCallback: ((error: any) => void) | null = null

    return {
      done() {
        return {
          url: mockUrl,
          requestId: mockRequestId,

          onRequestReceived(callback: () => void) {
            requestReceivedCallback = callback
          },

          onGeneratingProof(callback: () => void) {
            generatingProofCallback = callback
          },

          onProofGenerated(callback: (proof: ProofResult) => void) {
            proofGeneratedCallback = callback
          },

          onResult(
            callback: (result: {
              uniqueIdentifier?: string
              verified: boolean
              result: QueryResult
              queryResultErrors?: QueryResultErrors
            }) => void,
          ) {
            resultCallback = callback

            // Simulate the verification flow after a delay
            setTimeout(() => {
              // Simulate request received
              if (requestReceivedCallback) {
                requestReceivedCallback()
              }

              // Simulate proof generation
              setTimeout(() => {
                if (generatingProofCallback) {
                  generatingProofCallback()
                }

                // Simulate proof generated
                setTimeout(() => {
                  const mockProof: ProofResult = {
                    name: "mock-proof",
                    vkeyHash: "0x" + "a".repeat(64), // Mock verification key hash
                    proof: "mock-proof-data",
                    publicInputs: ["mock-public-input"],
                  }

                  if (proofGeneratedCallback) {
                    proofGeneratedCallback(mockProof)
                  }

                  // Simulate final result
                  setTimeout(() => {
                    const mockResult = {
                      uniqueIdentifier: "mock-zkid-" + Math.random().toString(36).substr(2, 9),
                      verified: true, // Always verify successfully in mock
                      result: {
                        uniqueIdentifier: "mock-zkid-" + Math.random().toString(36).substr(2, 9),
                        verified: true,
                      } as QueryResult,
                    }

                    if (resultCallback) {
                      resultCallback(mockResult)
                    }
                  }, 1000)
                }, 2000)
              }, 1000)
            }, 500)
          },

          onError(callback: (error: any) => void) {
            errorCallback = callback
          },
        }
      },
    }
  }
}

// // Export default for compatibility
// export default {
//   ZKPassport,
// }
