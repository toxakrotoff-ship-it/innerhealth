import CredentialsProvider from 'next-auth/providers/credentials'
import { SessionStrategy } from 'next-auth'
import { verifyPassword, isBcryptHash } from '@/lib/password'
import { consumeGrant } from '@/lib/two-factor'
import * as userService from '@/services/user.service'

// Debug logging for NEXTAUTH_SECRET
const NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET
if (!NEXTAUTH_SECRET || NEXTAUTH_SECRET.length < 32) {
  console.warn('[NextAuth Debug] NEXTAUTH_SECRET is missing or too short:', NEXTAUTH_SECRET ? `length=${NEXTAUTH_SECRET.length}` : 'undefined')
  console.warn('[NextAuth Debug] Ensure NEXTAUTH_SECRET is set in .env.local and restart dev server')
} else {
  console.log('[NextAuth Debug] NEXTAUTH_SECRET is set, length:', NEXTAUTH_SECRET.length)
}

export const authOptions = {
  debug: process.env.NODE_ENV === 'development',
  logger: {
    error(code, metadata) {
      console.error('[NextAuth Error]', code, metadata)
    },
    warn(code) {
      console.warn('[NextAuth Warn]', code)
    },
    debug(code, metadata) {
      console.log('[NextAuth Debug]', code, metadata)
    }
  },
  providers: [
    CredentialsProvider({
      name: 'Credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
        grantToken: { label: 'Grant Token', type: 'text' },
      },
      async authorize(credentials) {
        const grantToken = credentials?.grantToken as string | undefined
        if (grantToken?.trim()) {
          const result = await consumeGrant(grantToken.trim())
          if (!result) return null
          const user = await userService.findUserByIdForAuth(result.userId)
          if (!user) return null
          return {
            id: user.id,
            email: user.email,
            name: user.name ?? 'Admin User',
            role: user.role,
            mustChangePassword: user.mustChangePassword,
            isEmailVerified: Boolean(user.emailVerifiedAt),
            sessionVersion: user.sessionVersion,
          }
        }

        if (!credentials?.email || !credentials?.password) return null
        const email = credentials.email.trim().toLowerCase()
        const user = await userService.findUserByEmail(email)
        if (!user) return null
        const valid = isBcryptHash(user.password)
          ? await verifyPassword(credentials.password, user.password)
          : user.password === credentials.password
        if (!valid) return null
        if (user.twoFactorEnabled) return null
        return {
          id: user.id,
          email: user.email,
          name: user.name ?? 'Admin User',
          role: user.role,
          mustChangePassword: user.mustChangePassword,
          isEmailVerified: Boolean(user.emailVerifiedAt),
          sessionVersion: user.sessionVersion,
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user?.id) {
        token.id = user.id
        token.email = user.email
        token.role = user.role
        token.mustChangePassword = user.mustChangePassword
        token.isEmailVerified = Boolean(user.isEmailVerified)
        token.sessionVersion = user.sessionVersion
        try {
          await userService.updateLastLoginAt(user.id)
        } catch (err) {
          console.error('[NextAuth] updateLastLoginAt failed:', err)
        }
      }
      return token
    },
    async session({ session, token }) {
      const userId = token.id as string | undefined
      if (!userId) return session
      const user = await userService.findUserById(userId)
      if (!user) {
        return { ...session, user: null as unknown as typeof session.user }
      }
      if (token.sessionVersion !== user.sessionVersion || token.role !== user.role) {
        return { ...session, user: null as unknown as typeof session.user }
      }
      if (session.user) {
        session.user.id = userId
        session.user.email = token.email as string
        session.user.role = user.role
        session.user.canPack = user.role === 'WRITER' && user.canPack
        session.user.mustChangePassword = user.mustChangePassword
        session.user.isEmailVerified = Boolean(user.emailVerifiedAt)
        session.user.sessionVersion = user.sessionVersion
        const fullName = [user.name, user.lastName].filter(Boolean).join(' ') || (token.email as string)
        session.user.name = fullName
      }
      return session
    }
  },
  pages: {
    signIn: '/login',
  },
  session: {
    strategy: 'jwt' as SessionStrategy,
    maxAge: 30 * 24 * 60 * 60, // 30 days
  },
  secret: process.env.NEXTAUTH_SECRET,
}
