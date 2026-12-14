import { packingResponse } from '@/lib/packing-access'
import { workQueue, newPractice } from '@/services/unf-work'

export function GET(request: Request) {
  return packingResponse(request, user => workQueue(user.id))
}
export function POST(request: Request) {
  return packingResponse(request, async () => newPractice(await request.json().catch(() => null)))
}
