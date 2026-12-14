import { getUnfReport, UnfError } from '@/services/unf-stock.service'
import { switches } from '@/services/unf-control'
import { unfResponse } from '../unf-response'

export async function GET(request: Request) {
  return unfResponse(request, async () => {
    if (!(await switches()).onec) throw new UnfError('Обмен с УНФ приостановлен', 503)
    return getUnfReport()
  })
}
