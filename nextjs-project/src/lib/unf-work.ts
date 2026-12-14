import type { UnfPacking } from './unf-types'

export type Staff = { id: string; name: string }
export type Problem = { kind: 'damaged' | 'unreadable'; itemId: string }
export type WorkStatus = 'waiting' | 'packing' | 'packed' | 'problem' | 'cancelled' | 'sold' | 'returned'
export type WorkRow = {
  id: string; orderNumber: number; practice: boolean; createdAt: string; status: WorkStatus
  owner: Staff | null; problem: Problem | null; picked: number; total: number
  products: { title: string; sku: string | null; gtin: string | null }[]
}
export type Switches = { packing: boolean; onec: boolean; checking: boolean; fiscal: boolean; alerts: boolean }
export type Control = Switches & {
  notices: { time: string; text: string; status: string }[]
}
export type WorkQueue = {
  me: Staff; admin: boolean; staff: Staff[]; rows: WorkRow[]; switches: Switches
  products: { id: string; title: string; gtin: string }[]
}
export type WorkDetail = UnfPacking & {
  owner: Staff | null; practice: boolean; problem: Problem | null; switches: Switches
}
export type WorkCommand =
  | { action: 'claim' | 'release' | 'fix' }
  | { action: 'transfer'; userId: string }
  | { action: 'problem'; itemId: string; kind: 'damaged' | 'unreadable' }
export type WorkHistory = { events: {
  orderNumber: number; practice: boolean; time: string; actor: string; label: string; title: string; tail: string
}[] }
