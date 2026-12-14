export interface UnfRow {
  guid: string
  sku: string | null
  title: string | null
  gtin: string | null
  marking: string | null
  physical: number | null
  allocated: number
  estimated: number | null
  difference: number | null
  flags: string[]
  first_seen?: boolean
  site: {
    id: string
    sku: string | null
    title: string
    quantity: number | null
    reserved: number
    aged: number
    legacy: number
    trashed: number
    unexported: number
    review: number
  } | null
}

export interface UnfReport {
  readiness: UnfReadiness[]
  time: string
  warehouse: string
  stale: boolean
  status: string
  rows: UnfRow[]
  missing: { productId: string; sku: string | null; title: string; orders: number; units: number }[]
}

export interface UnfReadiness {
  days: number
  total: number // paid, Inner, non-YCP
  pilot: number // at least one linked line
  linked: number // fully linked
  ready: number // all lines eligible without manual review, fresh snapshot
  gifts: number // pilot orders with gifts
  blockers: { title: string; sku: string | null; reason: string; orders: number }[]
  gains: { titles: string[]; extraOrders: number }[] // additional fully linked pilot orders
  failures: { reason: string; count: number }[] // simulation events in window
}

export type CheckResult = 'success' | 'invalid' | 'sold' | 'offline' | 'timeout'
export type UnfAction =
  | { action: 'scan'; itemId: string; code: string; scenario: CheckResult }
  | { action: 'replace'; scanId: string; code: string; scenario: CheckResult }
  | { action: 'remove' | 'retry' | 'reconcile'; scanId: string }
  | { action: 'ordinary'; itemId: string; enabled: boolean }
  | { action: 'pick'; itemId: string; quantity: number } // absolute physical count on ordinary lines
  | { action: 'finish' | 'reopen' | 'cancel' | 'resolve' }
  | { action: 'sell'; scenario: 'success' | 'offline' | 'timeout' }
  | { action: 'return'; itemId: string; scanId?: string } // one unit

export interface UnfPacking {
  orderNumber: number
  version: number
  stage: 'open' | 'packed' | 'pending' | 'sold' | 'partial' | 'returned' | 'cancelled'
  finished: boolean // stage !== open
  canFinish: boolean
  canSell: boolean
  stale: boolean
  history: { actor?: string; version: number; time: string; label: string; itemId: string | null; tail: string | null; scanId: string | null; operationId: string | null }[]
  items: {
    id: string
    title: string
    sku: string | null
    quantity: number
    isGift: boolean
    gtin: string | null
    marking: string | null
    mode: 'marked' | 'ordinary' | 'review' | 'blocked' // review allows training scans OR explicit ordinary
    picked: number
    returned: number
    issue: string | null
    scans: { id: string; tail: string; result: CheckResult; returned: boolean }[]
  }[]
}
