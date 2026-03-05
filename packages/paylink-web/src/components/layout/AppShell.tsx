interface AppShellProps {
  children: React.ReactNode
}

export default function AppShell({ children }: AppShellProps) {
  return (
    <div className="bg-app-gradient min-h-screen w-full flex flex-col">
      {children}
    </div>
  )
}
