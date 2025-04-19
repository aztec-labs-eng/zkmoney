import { Shield, Cog, Wrench, GlobeIcon } from "lucide-react"
// import { Services } from "./settings/Services"
import { Security } from "./settings/Security"
import { General } from "./settings/General"
import { Networks } from "./settings/Networks"
import { AdvancedSettings } from "./settings/AdvancedSettings"
import cn from "classnames"
import { useUIConfigContext } from "src/contexts"
import { useEffect, useRef } from "react"

export function Settings() {
  console.log("[Settings] Component rendering")
  const { selectedSettingPage, updateSelectedSettingPage } = useUIConfigContext()
  
  // Track processed codes to avoid multiple modal opening
  const processedCodes = useRef<Set<string>>(new Set());

  // Add effect to check URL parameters and handle Google OAuth redirect
  useEffect(() => {
    console.log("[Settings] useEffect running to check URL parameters")
    const urlParams = new URLSearchParams(window.location.search)
    console.log("[Settings] URL search params:", window.location.search)
    const tabParam = urlParams.get('tab')
    const code = urlParams.get('code')
    
    console.log("[Settings] Parameters from URL - tab:", tabParam, "code:", code ? "present" : "not present")
    
    // If tab parameter is present, update selected tab
    if (tabParam && tabs.some(tab => tab.id === tabParam)) {
      console.log("[Settings] Updating selected tab to:", tabParam)
      updateSelectedSettingPage(tabParam)
    }
    
    // If Google OAuth code is present, open the email modal
    if (code && !processedCodes.current.has(code)) {
      console.log("[Settings] Found code in URL:", code.substring(0, 10) + "...")
      
      // Mark this code as processed
      processedCodes.current.add(code);
      
      // Force General tab to be active
      updateSelectedSettingPage("general")
      console.log("[Settings] Set active tab to general")
      
      // Check if we have the intent data in localStorage
      const emailIntent = localStorage.getItem('email_registry_intent')
      console.log("[Settings] Email intent in localStorage:", emailIntent ? "found" : "not found")
      
      if (!emailIntent) {
        console.warn("[Settings] No email intent found, creating a default one")
        // Create a default intent for new email registration
        localStorage.setItem('email_registry_intent', JSON.stringify({
          isChanging: false,
          currentEmail: null
        }))
        console.log("[Settings] Created default email intent")
      }
      
      // Store the code in sessionStorage to be picked up by the AddEmail component
      sessionStorage.setItem('pending_google_auth_code', code);
      console.log("[Settings] Stored code in sessionStorage")
      
      // Short timeout to ensure the General component is rendered
      console.log("[Settings] Setting timeout to dispatch open_email_modal event")
      setTimeout(() => {
        console.log("[Settings] Dispatching open_email_modal event")
        // Dispatch an event to notify the AddEmail modal to open
        window.dispatchEvent(new CustomEvent('open_email_modal', { 
          detail: { 
            code,
            source: 'google_redirect'
          } 
        }))
        
        // Delay cleaning URL to give AddEmail component time to read it
        console.log("[Settings] Setting timeout to clean URL")
        setTimeout(() => {
          // Clean URL without refreshing the page
          const newUrl = window.location.pathname + "?tab=general"
          window.history.replaceState({}, document.title, newUrl)
          console.log("[Settings] Cleaned URL to:", newUrl)
        }, 2000) // Increased delay to 2000ms to ensure AddEmail has time to see the code
      }, 1000) // Increased timeout to 1000ms to ensure General component is fully rendered
    }
  }, [updateSelectedSettingPage])

  const tabs = [
    {
      id: "general",
      label: "General",
      icon: Cog,
      content: <General />,
    },
    {
      id: "security",
      label: "Security",
      icon: Shield,
      content: <Security />,
    },
    // {
    //   id: "services",
    //   label: "Services",
    //   icon: Network,
    //   content: <Services />,
    // },
    {
      id: "networks",
      label: "Networks",
      icon: GlobeIcon,
      content: <Networks />,
    },
    // NOTE: comment-out until we have notifications
    // {
    //   id: "notifications",
    //   label: "Notifications",
    //   icon: Bell,
    //   content: "Notification preferences",
    // },
    {
      id: "advanced",
      label: "Advanced",
      icon: Wrench,
      content: <AdvancedSettings />,
    },
  ]

  return (
    <div className="p-6">
      <h1 className="text-2xl font-semibold text-gray-800 dark:text-gray-200 mb-6">Settings</h1>
      <div className="w-full bg-white dark:bg-gray-900 rounded-lg">
        <div className="border-b border-gray-200 dark:border-gray-700">
          <div className="flex">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                onClick={() => updateSelectedSettingPage(tab.id)}
                className={cn(
                  "flex items-center justify-center py-4 px-2 text-md font-medium transition-colors relative flex-1",
                  selectedSettingPage === tab.id
                    ? "text-purple-600 dark:text-blue-400"
                    : "text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50",
                )}
              >
                <tab.icon className="w-4 h-4 mr-2" />
                <span>{tab.label}</span>
                {selectedSettingPage === tab.id && (
                  <span className="absolute bottom-[-1px] bottom-0 left-0 right-0 w-full h-0.5 bg-purple-600 dark:bg-blue-600"></span>
                )}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-6 p-4">
          {tabs.map((tab) => (
            <div
              key={tab.id}
              className={cn(
                "text-gray-600 dark:text-gray-300",
                selectedSettingPage === tab.id ? "block" : "hidden",
              )}
            >
              {tab.content}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
