import { useNavigate } from "react-router-dom"
import { ArrowLeft, Shield, FileText } from "lucide-react"
import cn from "classnames"
import { useUIConfigContext } from "@obsidion/front-core"

export function Legal() {
  const navigate = useNavigate()
  const { isDarkMode } = useUIConfigContext()

  return (
    <div
      className={cn(
        "min-h-screen",
        isDarkMode ? "bg-gradient-to-tr from-[#0c0c0c] to-[#191919]" : "bg-primary/5",
      )}
    >
      <div className="max-w-4xl mx-auto px-6 py-8">
        <div className="flex items-center mb-8">
          <button
            onClick={() => navigate("/")}
            className="flex items-center gap-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition-colors"
          >
            <ArrowLeft size={20} />
            <span>Return to App</span>
          </button>
        </div>

        <h1 className="text-2xl font-semibold text-gray-800 dark:text-white mb-8">Legal</h1>

        <div className="grid gap-6 md:grid-cols-2">
          <button
            onClick={() => navigate("/privacy")}
            className="p-6 rounded-lg bg-white dark:bg-gray-800 shadow-sm hover:shadow-md transition-shadow"
          >
            <div className="flex items-center gap-4 mb-4">
              <Shield className="w-8 h-8 text-primary dark:text-blue-400" />
              <h2 className="text-xl font-medium text-gray-800 dark:text-white">Privacy Policy</h2>
            </div>
            <p className="text-gray-600 dark:text-gray-300 text-left">
              Learn about how we collect, use, and protect your personal information.
            </p>
          </button>

          <button
            onClick={() => navigate("/terms-of-service")}
            className="p-6 rounded-lg bg-white dark:bg-gray-800 shadow-sm hover:shadow-md transition-shadow"
          >
            <div className="flex items-center gap-4 mb-4">
              <FileText className="w-8 h-8 text-primary dark:text-blue-400" />
              <h2 className="text-xl font-medium text-gray-800 dark:text-white">
                Terms of Service
              </h2>
            </div>
            <p className="text-gray-600 dark:text-gray-300 text-left">
              Review the terms and conditions that govern your use of our services.
            </p>
          </button>
        </div>
      </div>
    </div>
  )
}
