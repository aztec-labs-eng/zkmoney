import { useEffect, useState } from "react"
import ReactMarkdown from "react-markdown"
import termsOfServiceContent from "./ObsidionToS.md?raw"
import { useNavigate } from "react-router-dom"
import { ArrowLeft } from "lucide-react"
import cn from "classnames"
import { useUIConfigContext } from "src/contexts"

export function TermsOfService() {
  const [content, setContent] = useState("")
  const navigate = useNavigate()
  const { isDarkMode } = useUIConfigContext()

  useEffect(() => {
    setContent(termsOfServiceContent)
  }, [])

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
            onClick={() => navigate("/legal")}
            className="flex items-center gap-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition-colors"
          >
            <ArrowLeft size={20} />
            <span>Back to Legal</span>
          </button>
        </div>
        <div className="prose dark:prose-invert prose-sm sm:prose-base lg:prose-lg mx-auto">
          <ReactMarkdown>{content}</ReactMarkdown>
        </div>
      </div>
    </div>
  )
}
