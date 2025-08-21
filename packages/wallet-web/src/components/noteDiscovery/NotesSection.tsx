import React from "react"
import { NoteStore } from "@obsidion/front-core"
import { NoteCard } from "./NoteCard"

interface NotesSectionProps {
  title: string
  notes: NoteStore[]
  isLoading: boolean
  filterFn?: (note: NoteStore) => boolean
}

export const NotesSection: React.FC<NotesSectionProps> = ({
  title,
  notes,
  isLoading,
  filterFn = () => true,
}) => {
  const filteredNotes = notes.filter(filterFn)

  if (!isLoading && filteredNotes.length === 0) {
    return (
      <div>
        <h2 className="text-xl font-semibold text-gray-800 dark:text-white mb-4">{title}</h2>
        <div className="text-center py-4 text-gray-600 dark:text-gray-400">
          No {title.toLowerCase()} found.
        </div>
      </div>
    )
  }

  return (
    <div>
      <h2 className="text-xl font-semibold text-gray-800 dark:text-white mb-4">{title}</h2>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {isLoading
          ? Array(3)
              .fill(0)
              .map((_, i) => (
                <div
                  key={i}
                  className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-4 border border-gray-200 dark:border-gray-700"
                >
                  <div className="animate-pulse flex space-x-4">
                    <div className="rounded-full bg-gray-300 dark:bg-gray-700 h-12 w-12"></div>
                    <div className="flex-1 space-y-4 py-1">
                      <div className="h-4 bg-gray-300 dark:bg-gray-700 rounded w-3/4"></div>
                      <div className="space-y-2">
                        <div className="h-4 bg-gray-300 dark:bg-gray-700 rounded"></div>
                        <div className="h-4 bg-gray-300 dark:bg-gray-700 rounded w-5/6"></div>
                      </div>
                    </div>
                  </div>
                </div>
              ))
          : filteredNotes.map((note, index) => <NoteCard key={index} note={note} />)}
      </div>
    </div>
  )
}
