/** Separate persistence port so transport unit tests cannot write into an operator's database. */
export { appendSecurityEvent as writeSecurityEvent } from '@countersign/db'
