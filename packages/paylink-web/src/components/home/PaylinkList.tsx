import type { PaylinkRecord } from "src/types"
import PaylinkCard from "./PaylinkCard"

interface PaylinkListProps {
  records: PaylinkRecord[]
  onShare?: (record: PaylinkRecord) => void
  onCancel?: (record: PaylinkRecord) => void
}

export default function PaylinkList({ records, onShare, onCancel }: PaylinkListProps) {
  return (
    <div className="flex flex-col gap-3 px-4 pt-4 pb-8 flex-1 overflow-y-auto">
      <h2 className="text-title-gradient text-[16px] font-semibold px-1">All links</h2>
      <div className="flex flex-col gap-2">
        {records.map((record) => (
          <PaylinkCard key={record.id} record={record} onShare={onShare} onCancel={onCancel} />
        ))}
      </div>
    </div>
  )
}
