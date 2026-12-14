import { packingResponse } from '@/lib/packing-access'
import { workHistory } from '@/services/unf-work'

export function POST(request: Request) {
  return packingResponse(request, async () => workHistory(await request.json().catch(() => null)))
}
