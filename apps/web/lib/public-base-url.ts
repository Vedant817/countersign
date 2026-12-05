import { publicBaseUrl } from '@countersign/core'
export { publicBaseUrl } from '@countersign/core'

export function relyingParty() {
  const url = new URL(publicBaseUrl())
  return { origin: url.origin, rpID: url.hostname }
}
