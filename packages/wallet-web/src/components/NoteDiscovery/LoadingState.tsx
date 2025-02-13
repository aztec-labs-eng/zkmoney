import React from 'react'

interface LoadingStateProps {
  message: string
}

export const LoadingState: React.FC<LoadingStateProps> = ({ message }) => {
  return (
    <div className="w-full max-w-7xl mx-auto px-4 py-6 text-center dark:text-white">
      {message}
    </div>
  )
} 