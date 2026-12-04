import { readinessResponse, readinessDependencies } from '@/lib/readiness'

export const dynamic = 'force-dynamic'

export function GET(): Promise<Response> {
  return readinessResponse(readinessDependencies)
}
