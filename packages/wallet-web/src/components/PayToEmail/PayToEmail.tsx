import { useState } from "react"
import { Mail, SendIcon, Loader2, Copy, CheckCheck, Share2 } from "lucide-react"
import { useAccountContext, useAssetContext, useNetworkContext } from "src/contexts"
import cn from "classnames"
import { AssetDropdown } from "../AssetDropdown"
import { Asset } from "src/types"
import { AccountEscrowContract, bytesToFields, EMAIL_LEN, stringToFixedByteArray, getSponsoredFeePaymentMethod } from "@obsidion/kernel"
import { AztecAddress, BatchCall, deriveKeys, Fr, SponsoredFeePaymentMethod, Wallet } from "@aztec/aztec.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { TokenContract } from "@aztec/noir-contracts.js/Token"


export function PayToEmail() {
  const [email, setEmail] = useState("")
  const [amount, setAmount] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const { kernelAccount } = useAccountContext()
  const { assets } = useAssetContext()
  const [selectedAsset, setSelectedAsset] = useState(assets?.[0] || null)
  const { pxe } = useNetworkContext()
  const [escrowSecret, setEscrowSecret] = useState<string | null>(null)
  const [kernelAccountAddress, setKernelAccountAddress] = useState<string | null>(null)
  const [copiedSecret, setCopiedSecret] = useState(false)
  const [copiedAddress, setCopiedAddress] = useState(false)
  const [partialAddress, setPartialAddress] = useState("")
  const [copiedPartialAddress, setCopiedPartialAddress] = useState(false)
  const [copiedPaylink, setCopiedPaylink] = useState(false)
  const [generatedPaylink, setGeneratedPaylink] = useState<string | null>(null)

  const payToEmail = async (email: string, amount: string, asset: Asset) => {
    //these steps should follow the test logic
    //get the emailhash
    console.log("[PayToEmail] Starting payment process", { 
      email, 
      emailLength: email.length, 
      amount, 
      assetSymbol: asset.symbol, 
      assetAddress: asset.address 
    })
    
    if(!kernelAccount || !pxe) {
      console.error("[PayToEmail] Missing kernelAccount or pxe")
      return
    }

    try {
      // Validate email length
      if (email.length > 64) {
        console.warn("[PayToEmail] Email is longer than 64 characters, it will be truncated")
      }
      
      // Using any type to avoid type mismatch between different versions
      console.log("[PayToEmail] Getting sponsored fee payment method")
      const paymentMethod: any = await getSponsoredFeePaymentMethod(pxe)

      // Store the kernel account address
      const kernelAddressStr = kernelAccount.getAddress().toString()
      console.log("[PayToEmail] Kernel account address:", kernelAddressStr)
      setKernelAccountAddress(kernelAddressStr)

      // Create email hash using poseidon2Hash directly - simplify to match test approach
      console.log("[PayToEmail] Creating email hash for:", email)
      
      // Remove length validation - stringToFixedByteArray handles truncation automatically
      const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
      console.log("[PayToEmail] Email bytes created, length:", emailBytes.length)
      
      // Convert directly to fields using bytesToFields as used in tests
      const emailFields = bytesToFields(emailBytes)
      console.log("[PayToEmail] Email fields created, length:", emailFields.length)
      
      // Hash the fields directly
      const emailHash = poseidon2Hash(emailFields)
      console.log("[PayToEmail] Email hash created:", emailHash.toString())
      
      const secret = Fr.random()
      const secretStr = secret.toString()
      console.log("[PayToEmail] Generated escrow secret")
      setEscrowSecret(secretStr)
      
      console.log("[PayToEmail] Deriving public keys from secret")
      const escrowPublicKeys = (await deriveKeys(secret)).publicKeys
      
      // Convert amount string to BigInt based on token decimals
      console.log("[PayToEmail] Converting amount with decimals:", amount, "decimals:", asset.decimals)
      let send_amount: bigint;
      try {
        // Parse the amount as a float
        const floatAmount = parseFloat(amount);
        if (isNaN(floatAmount) || floatAmount <= 0) {
          console.warn("[PayToEmail] Invalid amount, using default amount");
          // Default to 1 token with proper decimals
          send_amount = BigInt(10) ** BigInt(asset.decimals);
        } else {
          // Convert to BigInt with proper decimal places
          // For example, if amount is 1.5 and decimals is 18, this will be 1.5 * 10^18
          const amountWithDecimals = floatAmount * (10 ** asset.decimals);
          send_amount = BigInt(Math.floor(amountWithDecimals));
          console.log("[PayToEmail] Converted amount:", floatAmount, "to:", send_amount.toString(), 
            "with", asset.decimals, "decimals");
        }
      } catch (amountError) {
        console.error("[PayToEmail] Error converting amount, using default:", amountError);
        // Default to 1 token with proper decimals
        send_amount = BigInt(10) ** BigInt(asset.decimals);
      }
      
      console.log("[PayToEmail] Transfer amount:", send_amount.toString())

      // Initialize the deployment method
      console.log("[PayToEmail] Initializing escrow contract deployment")
      const deployMethod = AccountEscrowContract.deployWithPublicKeys(
        escrowPublicKeys,
        kernelAccount as Wallet,
        send_amount,
        emailHash,
        AztecAddress.fromString(asset.address)
      )

      // Register the not-yet-deployed contract
      console.log("[PayToEmail] Registering escrow contract")
      const escrowContract = await deployMethod.register()
      
      // Get the address that the contract will have once deployed
      const escrowAddress = escrowContract.address
      console.log("[PayToEmail] Escrow contract address:", escrowAddress.toString())

      const escrowPartialAddress = await escrowContract.partialAddress
      const partialAddressStr = escrowPartialAddress.toString()
      console.log("[PayToEmail] Escrow partial address:", partialAddressStr)
      setPartialAddress(partialAddressStr)
      
      // Register the contract account with PXE
      console.log("[PayToEmail] Registering account with PXE")
      await pxe.registerAccount(secret, escrowPartialAddress)
      console.log("[PayToEmail] PXE registration successful")

      //make an instance of the token for the user
      console.log("[PayToEmail] Creating token contract instance for asset:", asset.symbol)
      const tokenInstance = await TokenContract.at(AztecAddress.fromString(asset.address), kernelAccount as Wallet)
      console.log("[PayToEmail] Token contract instance created")
      
      // Create the transfer call
      console.log("[PayToEmail] Creating transfer method")
      const transferMethod = tokenInstance.methods.transfer_in_private(
        kernelAccount.getAddress(), 
        escrowAddress, 
        send_amount, 
        0
      )
      
      // Batch the deployment and transfer together
      console.log("[PayToEmail] Executing batch call (deployment + transfer)")
      try {
        console.log("[PayToEmail] Using minimalist approach to reduce call stack")
        
        // First execute the deployment separately
        console.log("[PayToEmail] Deploying escrow contract...")
        const deployTx = await new BatchCall(kernelAccount, [deployMethod])
          .send({ fee: { paymentMethod: paymentMethod } });
        
        console.log("[PayToEmail] Waiting for deployment to complete...")
        await deployTx.wait();
        console.log("[PayToEmail] Deployment complete!")
        
        // Then execute the transfer as a separate batch call
        console.log("[PayToEmail] Executing transfer...")
        const transferTx = await new BatchCall(kernelAccount, [transferMethod])
          .send({ fee: { paymentMethod: paymentMethod } });
        
        console.log("[PayToEmail] Waiting for transfer to complete...")
        await transferTx.wait();
        console.log("[PayToEmail] Transfer complete!")
        
        console.log("[PayToEmail] Payment completed successfully!", {
          escrowSecret: secretStr,
          kernelAddress: kernelAddressStr,
          escrowAddress: escrowAddress.toString()
        })
      } catch (batchError: unknown) {
        console.error("[PayToEmail] Batch execution failed:", batchError);
        
        // Additional error diagnostics for debugging
        if (batchError instanceof Error) {
          console.error("[PayToEmail] Error details:", {
            name: batchError.name,
            message: batchError.message,
            stack: batchError.stack
          });
          
          // Rethrow the error to be handled by the outer catch block
          throw new Error(`Batch call failed: ${batchError.message}`);
        } else {
          // Rethrow the error with a generic message for non-Error objects
          throw new Error(`Batch call failed: Unknown batch error`);
        }
      }
      
      return { escrowSecret: secretStr, kernelAccountAddress: kernelAddressStr }
    } catch (error) {
      console.error("[PayToEmail] Error during payment process:", error)
      throw error
    }
  }

  const handleSend = async () => {
    if (!email) {
      setError("Please enter an email address")
      return
    }

    if (!amount || isNaN(parseFloat(amount)) || parseFloat(amount) <= 0) {
      setError("Please enter a valid amount")
      return
    }

    if (!selectedAsset) {
      setError("Please select an asset to send")
      return
    }

    setLoading(true)
    setError(null)

    try {
      // Call the actual payment function
      const parsedAmount = parseFloat(amount).toString()
      await payToEmail(email, parsedAmount, selectedAsset)
      
      // Automatically generate the payment link
      generatePaylink()
      
      // Set the success state
      setSuccess(true)
      setEmail("")
      setAmount("")
    } catch (err) {
      console.error("Failed to send payment:", err)
      setError("Failed to send payment. Please try again.")
      setEscrowSecret(null)
      setKernelAccountAddress(null)
    } finally {
      setLoading(false)
    }
  }

  const copyToClipboard = async (text: string, setIsCopied: (copied: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(text)
      setIsCopied(true)
      setTimeout(() => setIsCopied(false), 2000)
    } catch (err) {
      console.error("Failed to copy text: ", err)
    }
  }

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value
    // Only allow numbers and a single decimal point
    if (value === "" || /^[0-9]*\.?[0-9]*$/.test(value)) {
      setAmount(value)
    }
  }

  const amountValue = parseFloat(amount) || 0
  const dollarValue = selectedAsset ? (amountValue * (selectedAsset.price || 0)).toFixed(2) : "0.00"

  const generatePaylink = () => {
    if (!escrowSecret || !kernelAccountAddress || !partialAddress) {
      console.error("Cannot generate paylink: missing required information")
      return null
    }

    // Create base URL with origin only
    const baseUrl = window.location.origin
    
    // Create URL parameters
    const params = new URLSearchParams()
    params.append('secret', escrowSecret)
    params.append('sender', kernelAccountAddress)
    params.append('partial', partialAddress)
    const queryString = params.toString()
    
    // Generate multiple possible URL formats to handle different router configurations
    // The correct one will be used by the browser, rest will fail gracefully
    let paylink = `${baseUrl}/#/email_payments?${queryString}` // Hash routing (most common)
    
    // Log all options for debugging
    console.log("[PayToEmail] Generated payment link:", paylink)
    
    setGeneratedPaylink(paylink)
    return paylink
  }

  const handleSharePaylink = async () => {
    const link = generatedPaylink || generatePaylink()
    if (!link) return

    // Use Web Share API if available
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Claim your payment',
          text: 'Click this link to claim your payment on Obsidion',
          url: link
        })
        console.log('Paylink shared successfully')
      } catch (err) {
        console.error('Error sharing paylink:', err)
        // Fall back to copying to clipboard
        copyToClipboard(link, setCopiedPaylink)
      }
    } else {
      // Fall back to copying to clipboard
      copyToClipboard(link, setCopiedPaylink)
    }
  }

  return (
    <div className="p-6">
      <h1 className="text-2xl font-semibold text-gray-800 dark:text-gray-200 mb-6">
        Pay to Email
      </h1>

      <div className="w-full max-w-2xl mx-auto bg-white dark:bg-gray-900 rounded-lg p-6 shadow-sm">
        {success ? (
          <div className="flex flex-col items-center space-y-4 text-center p-6">
            <Mail className="h-12 w-12 text-purple-500 dark:text-blue-500" />
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              Payment Sent Successfully
            </h3>
            <p className="text-gray-600 dark:text-gray-400 mb-4">
              Your payment has been sent successfully!
            </p>
            
            {/* {escrowSecret && kernelAccountAddress && (
              <div className="w-full bg-gray-50 dark:bg-gray-800 rounded-lg p-4 mt-4 text-left">
                <h4 className="text-lg font-semibold text-gray-800 dark:text-gray-200 mb-2">
                  Important: Save these recovery details
                </h4>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                  These details allow the recipient to recover funds if they don't claim them. 
                  Write them down and keep them safe.
                </p>
                
                <div className="space-y-4">
                  <div className="flex flex-col space-y-2">
                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      Escrow Secret:
                    </label>
                    <div className="flex items-center">
                      <div className="bg-white dark:bg-gray-700 px-3 py-2 rounded border border-gray-300 dark:border-gray-600 flex-1 font-mono text-sm overflow-x-auto">
                        {escrowSecret}
                      </div>
                      <button 
                        onClick={() => copyToClipboard(escrowSecret, setCopiedSecret)}
                        className="ml-2 p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                      >
                        {copiedSecret ? <CheckCheck className="h-5 w-5 text-green-500" /> : <Copy className="h-5 w-5" />}
                      </button>
                    </div>
                  </div>
                  
                  <div className="flex flex-col space-y-2">
                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      Kernel Account Address:
                    </label>
                    <div className="flex items-center">
                      <div className="bg-white dark:bg-gray-700 px-3 py-2 rounded border border-gray-300 dark:border-gray-600 flex-1 font-mono text-sm overflow-x-auto">
                        {kernelAccountAddress}
                      </div>
                      <button 
                        onClick={() => copyToClipboard(kernelAccountAddress, setCopiedAddress)}
                        className="ml-2 p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                      >
                        {copiedAddress ? <CheckCheck className="h-5 w-5 text-green-500" /> : <Copy className="h-5 w-5" />}
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col space-y-2">
                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      Escrow Partial Address:
                    </label>
                    <div className="flex items-center">
                      <div className="bg-white dark:bg-gray-700 px-3 py-2 rounded border border-gray-300 dark:border-gray-600 flex-1 font-mono text-sm overflow-x-auto">
                        {partialAddress}
                      </div>
                      <button 
                        onClick={() => copyToClipboard(partialAddress, setCopiedPartialAddress)}
                        className="ml-2 p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                      >
                        {copiedPartialAddress ? <CheckCheck className="h-5 w-5 text-green-500" /> : <Copy className="h-5 w-5" />}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
             */}
             
            {/* Shareable Payment Link */}
            <div className="w-full bg-purple-50 dark:bg-blue-900/30 rounded-lg p-4 mt-4 text-left border border-purple-200 dark:border-blue-800">
              <h4 className="text-lg font-semibold text-gray-800 dark:text-gray-200 mb-2 flex items-center">
                <Share2 className="h-5 w-5 mr-2 text-purple-500 dark:text-blue-400" />
                Share Payment Link
              </h4>
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                Generate a link that the recipient can click to instantly claim their payment without manually entering details.
              </p>
              
              {generatedPaylink ? (
                <div className="space-y-4">
                  <div className="flex flex-col space-y-2">
                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      Payment Link:
                    </label>
                    <div className="flex items-center">
                      <div className="bg-white dark:bg-gray-700 px-3 py-2 rounded border border-gray-300 dark:border-gray-600 flex-1 font-mono text-sm overflow-x-auto">
                        {generatedPaylink}
                      </div>
                      <button 
                        onClick={() => copyToClipboard(generatedPaylink, setCopiedPaylink)}
                        className="ml-2 p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                      >
                        {copiedPaylink ? <CheckCheck className="h-5 w-5 text-green-500" /> : <Copy className="h-5 w-5" />}
                      </button>
                    </div>
                  </div>
                  
                  <button
                    onClick={handleSharePaylink}
                    className="w-full mt-2 px-4 py-2 flex items-center justify-center bg-purple-100 dark:bg-blue-800 text-purple-700 dark:text-blue-100 rounded-md hover:bg-purple-200 dark:hover:bg-blue-700 transition-colors"
                  >
                    <Share2 className="mr-2 h-4 w-4" />
                    Share Link
                  </button>
                </div>
              ) : (
                <button
                  onClick={generatePaylink}
                  className="w-full mt-2 px-4 py-2 flex items-center justify-center bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors"
                >
                  <Share2 className="mr-2 h-4 w-4" />
                  Generate Payment Link
                </button>
              )}
            </div>
            
            <button
              onClick={() => {
                setSuccess(false)
                setEscrowSecret(null)
                setKernelAccountAddress(null)
              }}
              className="mt-8 px-4 py-2 text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900 transition-colors"
            >
              Send Another Payment
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex items-center justify-center">
              <Mail className="h-12 w-12 text-purple-500 dark:text-blue-500" />
            </div>
            <h2 className="text-xl font-bold text-center text-gray-800 dark:text-gray-200">
              Send Payment to Email
            </h2>
            <p className="text-center text-gray-600 dark:text-gray-400">
              Send assets to someone using their email address
            </p>

            {error && (
              <div className="rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
                {error}
              </div>
            )}

            <div className="space-y-4">
              <div className="flex flex-col gap-2">
                <label className="text-sm font-bold text-gray-500 dark:text-gray-400">
                  Recipient Email
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="recipient@example.com"
                  disabled={loading}
                  className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500"
                />
              </div>

              <div className="flex flex-col gap-2">
                <label className="text-sm font-bold text-gray-500 dark:text-gray-400">
                  Asset
                </label>
                {selectedAsset && assets ? (
                  <AssetDropdown
                    selectedAsset={selectedAsset}
                    assets={assets}
                    onAssetSelect={setSelectedAsset}
                  />
                ) : (
                  <div className="p-2 text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800 rounded-md">
                    No assets available
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <label className="text-sm font-bold text-gray-500 dark:text-gray-400">
                  Amount
                </label>
                <div className="space-y-1">
                  <input
                    type="text"
                    placeholder="0.00"
                    value={amount}
                    onChange={handleAmountChange}
                    disabled={loading}
                    className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500"
                  />
                  {amount && (
                    <p className="text-xs text-gray-500 dark:text-gray-400 pl-1">≈ ${dollarValue}</p>
                  )}
                </div>
              </div>

              <button
                onClick={handleSend}
                disabled={loading || !email || !amount || !selectedAsset}
                className={cn(
                  "w-full mt-6 px-4 py-3 flex items-center justify-center rounded-md transition-colors",
                  loading || !email || !amount || !selectedAsset
                    ? "bg-gray-300 dark:bg-gray-700 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                    : "bg-purple-600 dark:bg-blue-600 text-white hover:bg-purple-700 dark:hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-gray-900"
                )}
              >
                {loading ? (
                  <div className="flex items-center">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Sending...
                  </div>
                ) : (
                  <div className="flex items-center">
                    <SendIcon className="mr-2 h-4 w-4" />
                    Send Payment
                  </div>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
