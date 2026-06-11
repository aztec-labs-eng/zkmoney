import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getProfile } from "../../lib/profile"
import { PaymentPage } from "./PaymentPage"

interface Props {
  params: Promise<{ username: string }>
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { username } = await params
  const profile = getProfile(username)
  if (!profile) return { title: "zk.money Payment Page" }
  return {
    title: `Pay @${profile.username}`,
    description: "Pay or get paid easily using zk.money.",
  }
}

export default async function Page({ params }: Props) {
  const { username } = await params
  const profile = getProfile(username)
  if (!profile) notFound()
  return <PaymentPage profile={profile} />
}
