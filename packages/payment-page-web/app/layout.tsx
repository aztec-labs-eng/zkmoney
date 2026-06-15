import type { Metadata, Viewport } from "next"
import { Sen } from "next/font/google"
import "./globals.css"

const sen = Sen({ subsets: ["latin"], variable: "--font-sen" })

export const metadata: Metadata = {
  title: "zk.money Payment Page",
  description: "Pay or get paid easily with zk.money",
}

export const viewport: Viewport = {
  themeColor: "#070707",
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={sen.variable}>
      <body>{children}</body>
    </html>
  )
}
