import type { PDFWebJob, PDFWebJobSource } from './types.js'
import { holds, isInstance, isRecord } from '@orkestrel/contract'
import { isPDFJob, isPDFJobSource, isPDFPositiveInteger } from '@src/core'

/**
 * Checks whether an unknown value is a {@link PDFWebJobSource}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a core job source or a `blob` source over a `Blob` with a valid `piece`; false otherwise
 *
 * @example
 * ```ts
 * isPDFWebJobSource({ via: 'blob', blob: new Blob([]) }) // true
 * isPDFWebJobSource({ via: 'blob', blob: new Uint8Array(0) }) // false
 * ```
 */
export function isPDFWebJobSource(value: unknown): value is PDFWebJobSource {
	return (
		isPDFJobSource(value) ||
		holds(
			() =>
				isRecord(value) &&
				value.via === 'blob' &&
				isInstance(value.blob, Blob) &&
				(value.piece === undefined || isPDFPositiveInteger(value.piece)),
		)
	)
}

/**
 * Checks whether an unknown value is a {@link PDFWebJob}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a job whose source is a {@link PDFWebJobSource}; false otherwise
 *
 * @example
 * ```ts
 * isPDFWebJob({ operation: 'count', source: { via: 'blob', blob: new Blob([]) } }) // true
 * isPDFWebJob({ operation: 'count', source: { via: 'path', path: 'document.pdf' } }) // false
 * ```
 */
export function isPDFWebJob(value: unknown): value is PDFWebJob {
	return isPDFJob(value, isPDFWebJobSource)
}
