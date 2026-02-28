import { Link2 } from "lucide-react"

export default function EmptyState() {
  return (
    <div className="flex flex-col items-center justify-center gap-6 flex-1 px-6">
      <div className="flex items-center justify-center size-20 rounded-full bg-icon-bg shadow-icon">
        <Link2 size={36} className="text-white" />
      </div>
      <div className="flex flex-col items-center gap-2 text-center">
        <h1 className="text-title-gradient text-[24px] font-bold">
          Create New Payment Link
        </h1>
        <p className="text-secondary-text text-[14px] font-medium">
          Send and receive crypto through shareable links
        </p>
      </div>
    </div>
  )
}
