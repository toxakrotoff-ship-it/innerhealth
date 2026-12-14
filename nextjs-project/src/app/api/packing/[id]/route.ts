import { packingAction, unfPacking } from '@/services/unf-packing.service'
import { packingResponse } from '@/lib/packing-access'
import { UnfError } from '@/services/unf-stock.service'

type Context = { params: Promise<{ id: string }> }
export function GET(request: Request, context: Context) {
  return packingResponse(request, async () => unfPacking((await context.params).id))
}
export function POST(request: Request, context: Context) {
  return packingResponse(request, async user => {
    const parsed = packingAction.safeParse(await request.json().catch(() => null))
    if (!parsed.success) throw new UnfError('Проверьте действие и данные сборки', 400)
    return unfPacking((await context.params).id, { adminId: user.id, action: parsed.data })
  })
}
