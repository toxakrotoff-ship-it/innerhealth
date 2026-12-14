import 'next-auth'

declare module 'next-auth' {
  interface User {
    id?: string
    /** USER | WRITER | ADMIN | PARTNER | PACKER */
    role?: string
    mustChangePassword?: boolean
    isEmailVerified?: boolean
    sessionVersion?: number
  }

  interface Session {
    user: {
      id?: string
      email?: string | null
      name?: string | null
      image?: string | null
      role?: string
      canPack?: boolean
      lastLogin?: string
      mustChangePassword?: boolean
      isEmailVerified?: boolean
      sessionVersion?: number
    }
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    id?: string
    email?: string
    role?: string
    mustChangePassword?: boolean
    isEmailVerified?: boolean
    sessionVersion?: number
  }
}
