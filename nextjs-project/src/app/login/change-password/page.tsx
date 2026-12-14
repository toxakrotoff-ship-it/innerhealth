import { redirect } from 'next/navigation'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import ChangePasswordForm from './ChangePasswordForm'

export default async function ChangePasswordPage() {
  const session = await getServerSession(authOptions)
  if (!session?.user) {
    redirect('/login')
  }
  if (!session.user.mustChangePassword) {
    if (session.user.role === 'PACKER' || (session.user.role === 'WRITER' && session.user.canPack)) redirect('/packing')
    redirect(session.user.role === 'ADMIN' ? '/admin' : '/account')
  }
  return <ChangePasswordForm />
}
