interface ReferenceFieldProps {
  value: string
  onChange: (value: string) => void
}

export default function ReferenceField({ value, onChange }: ReferenceFieldProps) {
  return (
    <div className="flex flex-col gap-2 w-full">
      <label className="text-secondary-text text-[12px] font-medium leading-[1.5]">
        Reference
      </label>
      <div className="bg-card-bg rounded-card p-3">
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Add a note..."
          className="w-full bg-transparent text-white text-[16px] font-medium outline-none placeholder:text-muted leading-[1.5]"
        />
      </div>
    </div>
  )
}
