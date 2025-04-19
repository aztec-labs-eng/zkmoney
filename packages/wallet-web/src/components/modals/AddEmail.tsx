import { useState, useEffect, useRef } from "react"
import { Loader2, Mail, Info, CheckCircle } from "lucide-react"
import { CredentialResponse, GoogleLogin, useGoogleLogin } from "@react-oauth/google"
import { PublicKeyRegistry, prepareJwtFromGoogle, decodeJwt, EmailRegistryService } from "@obsidion/kernel"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { EmailStorage, TransactionService, AccountStorage } from "src/backend"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { useEmail } from "src/hooks"
import { getPaymentOptions } from "src/utils"
import axios from "axios"

interface AddEmailProps {
  opened: boolean
  onClose: () => void
  currentEmail?: string | null
  selectedAddress?: string
}

const EMAIL_LENGTH = 64

export function AddEmail({ opened, onClose, currentEmail, selectedAddress }: AddEmailProps) {
  console.log("[AddEmail] Component rendering, opened:", opened)
  
  const { kernelAccount } = useAccountContext()
  const { emailRegistryService } = useEmail()
  const { pxe } = useNetworkContext()
  const [loading, setLoading] = useState(false)
  const [initializingServices, setInitializingServices] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [emailAdded, setEmailAdded] = useState(false)
  // Add state for Google authentication status
  const [googleAuthStatus, setGoogleAuthStatus] = useState<{
    authenticated: boolean;
    email?: string;
    name?: string;
    registrationInProgress?: boolean;
  }>({ authenticated: false });

  // Track processed codes to prevent multiple processing
  const processedCodes = useRef<Set<string>>(new Set());
  // Transaction in progress flag
  const transactionInProgress = useRef<boolean>(false);
  // Service initialization timeout ID
  const serviceInitTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isChangingEmail = !!currentEmail

  // Important: Register all effects regardless of whether the component is visible

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (emailAdded) {
      timer = setTimeout(() => {
        handleClose()
      }, 10000)
    }
    return () => clearTimeout(timer)
  }, [emailAdded])

  // Check URL for Google OAuth redirect code as soon as component mounts, not just when opened
  useEffect(() => {
    console.log("[AddEmail] Checking URL for Google OAuth redirect code")
    const urlParams = new URLSearchParams(window.location.search)
    console.log("[AddEmail] URL search params:", urlParams.toString())
    const code = urlParams.get('code')

    console.log("[AddEmail] Code from URL:", code ? "present" : "not present")
    console.log("[AddEmail] Using redirect flow", window.location.origin + window.location.pathname)
    
    if (code && !processedCodes.current.has(code) && opened) {
      console.log("[AddEmail] Found Google auth code in URL:", code.substring(0, 10) + "...")
      
      // Mark this code as being processed
      processedCodes.current.add(code);
      
      // Don't clear the URL yet - this will be done by the Settings component
      
      // Retrieve the email intent from localStorage
      const emailIntent = localStorage.getItem('email_registry_intent')
      console.log("[AddEmail] Retrieved email intent from localStorage:", emailIntent ? "found" : "not found")
      
      if (emailIntent) {
        const intentData = JSON.parse(emailIntent)
        console.log("[AddEmail] Parsed email intent:", intentData)
        
        if (emailRegistryService && kernelAccount && pxe) {
          console.log("[AddEmail] All dependencies ready, processing Google auth code")
          
          // Process the code once all dependencies are available
          processGoogleAuthCode(code, intentData.isChanging, intentData.currentEmail)
        } else {
          setError("Email registry not initialized. Please try refreshing the page.")
          // window.location.reload()
        }
      } else {
        setError("Email registration intent lost. Please try again.")
      }
    } else if (code && !opened) {
      // If we're not showing the modal, we need to force open it
      console.log("[AddEmail] Modal not open, notifying parent component to open it")
      // If the modal isn't open yet but we have a code, we should notify the parent component
      // to open it. We'll use a custom event for this purpose.
      window.dispatchEvent(new CustomEvent('open_email_modal', { detail: { code } }))
    }
  }, [emailRegistryService, kernelAccount, pxe, opened]) // Include all dependencies

  // Listen for open_email_modal event from Settings component
  useEffect(() => {
    console.log("[AddEmail] Setting up open_email_modal event listener")
    
    const handleOpenEmailModal = (event: CustomEvent<{code: string, source?: string}>) => {
      const code = event.detail?.code;
      if (!code) {
        console.log("[AddEmail] No code in event detail");
        return;
      }
      
      // If already processed, skip
      if (processedCodes.current.has(code)) {
        console.log("[AddEmail] Code already processed, skipping");
        return;
      }
      
      console.log("[AddEmail] Received open_email_modal event with code from", event.detail.source || "unknown source");
      
      // If we need to process code, do it here
      if (opened && emailRegistryService && kernelAccount && pxe) {
        // Mark this code as being processed
        processedCodes.current.add(code);
        
        // Check if transaction is already in progress
        if (transactionInProgress.current) {
          console.log("[AddEmail] Transaction already in progress, ignoring event");
          return;
        }
          
        // Retrieve the email intent from localStorage
        const emailIntent = localStorage.getItem('email_registry_intent')
        console.log("[AddEmail] Retrieved email intent from localStorage:", emailIntent ? "found" : "not found")
        
        if (emailIntent) {
          const intentData = JSON.parse(emailIntent)
          console.log("[AddEmail] Email intent data:", intentData)
          // Process this code asynchronously
          processGoogleAuthCode(
            code, 
            intentData.isChanging, 
            intentData.currentEmail
          )
        } else {
          console.error("[AddEmail] No email intent found in localStorage")
          setError("Email registration intent lost. Please try again.")
        }
      } else {
        // Store for later processing - don't mark as processed yet
        console.log("[AddEmail] Dependencies not ready yet or modal not open, storing code for later processing")
        sessionStorage.setItem('pending_google_auth_code', code)
      }
    }
    
    window.addEventListener('open_email_modal', handleOpenEmailModal as EventListener)
    console.log("[AddEmail] Added open_email_modal event listener")
    
    return () => {
      window.removeEventListener('open_email_modal', handleOpenEmailModal as EventListener)
      console.log("[AddEmail] Removed open_email_modal event listener")
    }
  }, [emailRegistryService, kernelAccount, pxe, opened])

  // Check for pending code when component mounts and dependencies are available
  useEffect(() => {
    console.log("[AddEmail] Checking for pending code in sessionStorage")
    
    // Only proceed if all dependencies are available
    if (!emailRegistryService || !kernelAccount || !pxe || !opened) {
      console.log("[AddEmail] Dependencies or modal not ready:", {
        emailRegistryService: !!emailRegistryService,
        kernelAccount: !!kernelAccount,
        pxe: !!pxe,
        opened
      })
      return
    }
    
    const pendingCode = sessionStorage.getItem('pending_google_auth_code')
    if (pendingCode && !processedCodes.current.has(pendingCode)) {
      console.log("[AddEmail] Found pending Google auth code, processing it now:", pendingCode.substring(0, 10) + "...")
      
      // Mark this code as being processed
      processedCodes.current.add(pendingCode);
      
      // Check if a transaction is already in progress
      if (transactionInProgress.current) {
        console.log("[AddEmail] Transaction already in progress, ignoring pending code");
        return;
      }
      
      // Retrieve the email intent from localStorage
      const emailIntent = localStorage.getItem('email_registry_intent')
      console.log("[AddEmail] Retrieved email intent from localStorage:", emailIntent ? "found" : "not found")
      
      if (emailIntent) {
        const intentData = JSON.parse(emailIntent)
        console.log("[AddEmail] Email intent data:", intentData)
        
        // Process the code
        processGoogleAuthCode(
          pendingCode, 
          intentData.isChanging, 
          intentData.currentEmail
        )
        
        // Clear the pending code after processing
        sessionStorage.removeItem('pending_google_auth_code')
        console.log("[AddEmail] Cleared pending code from sessionStorage")
      } else {
        console.error("[AddEmail] No email intent found in localStorage for pending code")
        setError("Email registration intent lost. Please try again.")
      }
    } else {
      console.log("[AddEmail] No pending code found in sessionStorage")
    }
  }, [emailRegistryService, kernelAccount, pxe, opened])

  // Check for dependencies being loaded
  useEffect(() => {
    // If modal is opened, check for service dependencies
    if (opened) {
      if (!emailRegistryService) {
        console.log("[AddEmail] Waiting for emailRegistryService to initialize...");
        setInitializingServices(true);
        
        // Start a timeout to check for dependencies
        const checkDependencies = () => {
          console.log("[AddEmail] Checking for dependency status:", {
            emailRegistryService: !!emailRegistryService,
            kernelAccount: !!kernelAccount, 
            pxe: !!pxe
          });
          
          if (emailRegistryService && kernelAccount && pxe) {
            console.log("[AddEmail] All services initialized");
            setInitializingServices(false);
            
            // Clear any existing timeout
            if (serviceInitTimeoutRef.current) {
              clearTimeout(serviceInitTimeoutRef.current);
              serviceInitTimeoutRef.current = null;
            }
          } else {
            // Schedule another check
            serviceInitTimeoutRef.current = setTimeout(checkDependencies, 1000);
          }
        };
        
        // Start checking
        checkDependencies();
      } else {
        setInitializingServices(false);
      }
    }
    
    // Cleanup on unmount
    return () => {
      if (serviceInitTimeoutRef.current) {
        clearTimeout(serviceInitTimeoutRef.current);
        serviceInitTimeoutRef.current = null;
      }
    };
  }, [opened, emailRegistryService, kernelAccount, pxe]);

  const handleClose = () => {
    setError(null)
    setEmailAdded(false)
    // Clean up localStorage when closing the modal
    localStorage.removeItem('email_registry_intent')
    localStorage.removeItem('email_registry_return_path')
    localStorage.removeItem('google_id_token')
    sessionStorage.removeItem('pending_google_auth_code')
    // Reset transaction flags and processed codes
    transactionInProgress.current = false;
    processedCodes.current.clear();
    // Clear any initialization timeouts
    if (serviceInitTimeoutRef.current) {
      clearTimeout(serviceInitTimeoutRef.current);
      serviceInitTimeoutRef.current = null;
    }
    onClose()
  }

  // Use redirect flow instead of popup
  console.log("[AddEmail] Using redirect flow", window.location.origin + "/settings?tab=general");
  const googleLogin = useGoogleLogin({
    flow: "auth-code",
    ux_mode: "redirect",
    redirect_uri: window.location.origin + "/settings?tab=general",
    onNonOAuthError: (error) => {
      console.error("Google login non-OAuth error:", error)
      setError("Google login failed. Please try again.")
    }
  })

  // Handle the Google login click
  const handleGoogleLoginClick = () => {
    // Store the return path in localStorage to come back to the right page
    localStorage.setItem('email_registry_return_path', window.location.pathname)
    
    // Store intent information in localStorage
    localStorage.setItem('email_registry_intent', JSON.stringify({
      isChanging: isChangingEmail,
      currentEmail: currentEmail || null
    }))
    
    // Start Google login process
    googleLogin()
  }

  // Process Google auth code received from redirect
  const processGoogleAuthCode = async (code: string, isChanging: boolean, oldEmail?: string) => {
    console.log("[AddEmail] Starting to process Google auth code...")
    
    // Prevent multiple simultaneous transactions
    if (transactionInProgress.current) {
      console.log("[AddEmail] Transaction already in progress, skipping");
      return;
    }
    
    if (!emailRegistryService) {
      console.error("[AddEmail] Email registry service not initialized")
      setError("Email registry not initialized. Please try refreshing the page.")
      return
    }
    if (!kernelAccount) {
      console.error("[AddEmail] Kernel account not initialized")
      setError("Kernel account not initialized. Please try refreshing the page.")
      return
    }
    if (!pxe) {
      console.error("[AddEmail] PXE not initialized")
      setError("PXE not initialized. Please try refreshing the page.")
      return
    }

    setLoading(true)
    setError(null)
    transactionInProgress.current = true;
    
    try {
      let tokens;
      let decoded;
      
      // If this is a manual registration (not from OAuth redirect), skip token exchange
      if (code === 'manual_registration' && googleAuthStatus.authenticated) {
        console.log("[AddEmail] Using existing Google authentication for manual registration");
      } else {
        // Exchange the code for tokens through our backend
        console.log("[AddEmail] Exchanging code for tokens via backend API");
        try {
          const response = await axios.post(`${import.meta.env.VITE_BACKEND_URL}/api/auth/google/token`, { 
            code, 
            redirect_uri: window.location.origin + "/settings?tab=general"
          });
          tokens = response.data.tokens;
          console.log("[AddEmail] Tokens received successfully:", !!tokens);
        } catch (apiError) {
          console.error("[AddEmail] API error getting tokens:", apiError);
          throw new Error("Failed to exchange Google code for tokens. Please try again.");
        }

        if (!tokens || !tokens.id_token) {
          console.error("[AddEmail] No id_token in response");
          throw new Error("Failed to get valid tokens from Google");
        }

        // decode the id_token
        try {
          decoded = decodeJwt(tokens.id_token);
          console.log("[AddEmail] Decoded token successfully");
        } catch (decodeError) {
          console.error("[AddEmail] Failed to decode token:", decodeError);
          throw new Error("Failed to decode Google token. Please try again.");
        }

        // Update Google auth status with user info
        if (decoded.payload) {
          console.log("[AddEmail] Token payload contains email:", decoded.payload.email);
          
          setGoogleAuthStatus({
            authenticated: true,
            email: decoded.payload.email,
            name: (decoded.payload as any).name || (decoded.payload as any).given_name,
            registrationInProgress: true
          });
        }
      }
      
      // Set registration in progress flag if not already set
      if (!googleAuthStatus.registrationInProgress) {
        setGoogleAuthStatus(prev => ({
          ...prev,
          registrationInProgress: true
        }));
      }

      const publicKeyRegistry = new PublicKeyRegistry()
      const { input, subHash, emailHash: preEmailHash } = code === 'manual_registration' 
        ? await prepareJwtFromGoogle(localStorage.getItem('google_id_token') || '', publicKeyRegistry)
        : await prepareJwtFromGoogle(tokens!.id_token, publicKeyRegistry);
      
      // Store the token in localStorage for potential manual registration later
      if (code !== 'manual_registration' && tokens?.id_token) {
        localStorage.setItem('google_id_token', tokens.id_token);
      }
      
      console.log("[AddEmail] JWT prepared, input:", !!input);

      // Create transaction queue item - estimated 30s for full process
      const queueService = TransactionQueueService.getInstance()
      const actionType = isChanging ? "Change Email" : "Register Email"
      const queueId = queueService.addToQueue(`${actionType} in Registry`, 30000)
      queueService.updateStatus(queueId, "signing", 10)

      let result
      const paymentOptions = await getPaymentOptions(pxe)
      
      // Update status to simulating
      queueService.updateStatus(queueId, "simulating", 30)
      
      try {
        if (isChanging && oldEmail) {
          result = await emailRegistryService.changeEmail(
            kernelAccount,
            oldEmail,
            input,
            preEmailHash,
            subHash,
            paymentOptions,
          )
        } else {
          result = await emailRegistryService.registerEmail(
            kernelAccount,
            input,
            preEmailHash,
            subHash,
            paymentOptions,
          )
        }
        
        // Update status to completed
        queueService.updateStatus(queueId, "success", 100, undefined, result.txHash.toString())
        
        // Create transaction record
        const emailAction = isChanging ? "Change Email" : "Register Email"
        TransactionService.createEmailRegistryTransaction(
          queueId,
          result.txHash.toString(),
          emailAction,
          result.email
        )
        
        // Update transaction with completion information
        TransactionService.updateTransactionCompletion(queueId, "success", Date.now());
        
        EmailStorage.saveEmailToCache(kernelAccount.getAddress().toString(), result.email)

        if (!result) {
          throw new Error(isChanging ? "Email change failed" : "Email registration failed")
        }

        console.log(
          isChanging
            ? "Email change transaction completed"
            : "Email registration transaction completed",
        )
        
        // Clean up localStorage after successful email registration
        localStorage.removeItem('email_registry_intent')
        localStorage.removeItem('email_registry_return_path')
        localStorage.removeItem('google_id_token')
        
        // Reset google auth status since we're done with registration
        setGoogleAuthStatus({ authenticated: false })
        
        // Show success confirmation
        setEmailAdded(true)
      } catch (err) {
        // Update status to failed
        queueService.updateStatus(
          queueId, 
          "failed", 
          100, 
          err instanceof Error ? err.message : "Unknown error"
        )
        
        throw err;  // Re-throw to be caught by outer catch
      }
    } catch (err) {
      console.error(isChanging ? "Failed to change email:" : "Failed to add email:", err)
      setError(
        isChanging
          ? "Failed to change email. Please try again."
          : "Failed to add email. Please try again.",
      )
    } finally {
      setLoading(false)
      transactionInProgress.current = false;
    }
  }

  // const handleAppleSuccess = async (response: any) => {
  //   if (!emailRegistry || !kernelAccount || !pxe) {
  //     setError("Email registry not initialized")
  //     return
  //   }

  //   setLoading(true)
  //   setError(null)
  //   try {
  //     // TODO: Implement Apple-specific JWT handling
  //     // For now, show an error message
  //     setError("Apple Sign-in integration is coming soon!")
  //   } catch (err) {
  //     console.error(isChangingEmail ? "Failed to change email:" : "Failed to add email:", err)
  //     setError(isChangingEmail ? "Failed to change email. Please try again." : "Failed to add email. Please try again.")
  //   } finally {
  //     setLoading(false)
  //   }
  // }

  // const handleAppleError = () => {
  //   setError("Apple login failed. Please try again.")
  // }

  // IMPORTANT: Only return null after all hooks are registered
  if (!opened) {
    return null
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[600px] rounded-lg bg-white dark:bg-gray-900 p-6 text-gray-900 dark:text-white shadow-xl">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-200">
            {emailAdded
              ? "Email Updated"
              : isChangingEmail
              ? "Change Email"
              : "Add Email to Registry"}
          </h2>
          <button
            onClick={handleClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-gray-400 dark:focus:ring-gray-500 rounded-full p-1"
          >
            <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        {emailAdded ? (
          <div className="flex flex-col items-center space-y-4 text-center">
            <Mail className="h-12 w-12 text-purple-500 dark:text-blue-500" />
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              {isChangingEmail ? "Email Successfully Changed" : "Email Successfully Added"}
            </h3>
            <p className="text-gray-600 dark:text-gray-400">
              {isChangingEmail
                ? "Your email has been successfully updated!"
                : "Your email has been successfully added to your account!"}
            </p>
            <button
              onClick={handleClose}
              className="mt-8 px-4 py-2 text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900 transition-colors"
            >
              Got it
            </button>
          </div>
        ) : initializingServices ? (
          <div className="flex flex-col items-center space-y-4 text-center py-8">
            <Loader2 className="h-12 w-12 text-purple-500 dark:text-blue-500 animate-spin" />
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              Initializing Services
            </h3>
            <p className="text-gray-600 dark:text-gray-400">
              Please wait while we initialize the email registry service...
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center space-y-4 text-center">
            <Mail className="h-12 w-12 text-purple-500 dark:text-blue-500" />
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              {isChangingEmail ? "Change Email in Registry" : "Add Email to Registry"}
            </h3>
            <p className="text-gray-600 dark:text-gray-400">
              {isChangingEmail
                ? "Update your email using Google login. Your old email will be replaced with the new one."
                : "Add your email to your Aztec account using Google login. This will allow others to find and send assets to you using your email address."}
            </p>
            <div className="flex items-center space-x-2">
              <div className="relative group">
                <Info className="h-4 w-4 text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-400 cursor-help" />
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-64 p-2 bg-gray-900 dark:bg-gray-700 text-white text-xs rounded-lg opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 shadow-lg">
                  <div className="text-left space-y-1">
                    <p>By {isChangingEmail ? "changing" : "adding"} your email:</p>
                    <ul className="list-disc pl-4">
                      <li>You'll need to verify via Google Sign-in</li>
                      <li>Your email will be hashed before storage</li>
                      {isChangingEmail && <li>Your old email will be removed</li>}
                    </ul>
                  </div>
                  <div className="absolute bottom-0 left-1/2 -translate-x-1/2 translate-y-full w-2 h-2 border-8 border-transparent border-t-gray-900 dark:border-t-gray-700"></div>
                </div>
              </div>
            </div>
            {error && (
              <div className="mt-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
                {error}
              </div>
            )}
            <div className="mt-6">
              {loading ? (
                <div className="flex items-center justify-center">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {isChangingEmail ? "Changing Email..." : "Adding Email..."}
                </div>
              ) : googleAuthStatus.authenticated ? (
                <div className="space-y-4">
                  <div className="p-4 bg-green-50 dark:bg-green-900/20 rounded-lg border border-green-100 dark:border-green-800 text-green-800 dark:text-green-200">
                    <div className="flex items-start">
                      <div className="flex-shrink-0">
                        <CheckCircle className="h-5 w-5 text-green-500 dark:text-green-400" />
                      </div>
                      <div className="ml-3">
                        <h3 className="text-sm font-medium">Google Authentication Successful</h3>
                        <div className="mt-1 text-sm">
                          <p className="font-medium">{googleAuthStatus.name || googleAuthStatus.email}</p>
                          <p className="text-green-700 dark:text-green-300">{googleAuthStatus.email}</p>
                        </div>
                        <div className="mt-3">
                          <p className="text-xs text-green-700 dark:text-green-300">
                            {googleAuthStatus.registrationInProgress ? (
                              <>
                                Your email is being registered... 
                                <Loader2 className="inline-block ml-2 h-3 w-3 animate-spin" />
                              </>
                            ) : (
                              "Ready to register your email"
                            )}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                  
                  {!googleAuthStatus.registrationInProgress && (
                    <button
                      onClick={() => {
                        const emailIntent = localStorage.getItem('email_registry_intent');
                        if (emailIntent) {
                          const intentData = JSON.parse(emailIntent);
                          processGoogleAuthCode(
                            'manual_registration', 
                            intentData.isChanging, 
                            intentData.currentEmail
                          );
                        } else {
                          processGoogleAuthCode('manual_registration', isChangingEmail, currentEmail || undefined);
                        }
                      }}
                      className="w-full px-4 py-2 bg-purple-600 dark:bg-blue-600 text-white font-medium rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors"
                    >
                      Register Email Now
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  <button
                    onClick={handleGoogleLoginClick}
                    className="flex items-center justify-center gap-2 px-4 py-2 bg-white text-gray-800 rounded-full border border-gray-300 hover:bg-gray-50 font-medium transition-colors"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18">
                      <path
                        fill="#4285F4"
                        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                      />
                    </svg>
                    Sign in with Google
                  </button>
                  {/* <AppleSignin
                    authOptions={{
                      clientId: import.meta.env.VITE_APPLE_CLIENT_ID,
                      scope: 'email',
                      redirectURI: import.meta.env.VITE_APPLE_REDIRECT_URI,
                      state: nonce,
                      usePopup: true
                    }}
                    onSuccess={handleAppleSuccess}
                    onError={handleAppleError}
                    uiType="dark"
                    buttonExtraChildren="Continue with Apple"
                  /> */}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
