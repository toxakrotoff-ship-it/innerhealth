import { packingResponse } from '@/lib/packing-access'
import { control } from '@/services/unf-control'

export function GET(request: Request) {
  return packingResponse(request, () => control(), true)
}
export function POST(request: Request) {
  return packingResponse(request, async user => control({ adminId: user.id, body: await request.json().catch(() => null) }), true)
}
