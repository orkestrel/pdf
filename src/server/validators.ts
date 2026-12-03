import type { PDFNodeJob, PDFNodeJobSource } from './types.js'
import { holds, isNonEmptyString, isRecord } from '@orkestrel/contract'
import { isPDFJob, isPDFJobSource, isPDFPositiveInteger } from '@src/core'

/**
 * Checks whether an unknown value is a {@link PDFNodeJobSource}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a core job source or a `path` source with a non-empty path and a valid `piece`; false otherwise
 *
 * @example
 * ```ts
 * isPDFNodeJobSource({ via: 'path', path: 'document.pdf' }) // true
 * isPDFNodeJobSource({ via: 'path', path: '' }) // false
 * ```
 */
export function isPDFNodeJobSource(value: unknown): value is PDFNodeJobSource {
	return (
		isPDFJobSource(value) ||
		holds(
			() =>
				isRecord(value) &&
				value.via === 'path' &&
				isNonEmptyString(value.path) &&
				(value.piece === undefined || isPDFPositiveInteger(value.piece)),
		)
	)
}

/**
 * Checks whether an unknown value is a {@link PDFNodeJob}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a job whose source is a {@link PDFNodeJobSource}; false otherwise
 *
 * @example
 * ```ts
 * isPDFNodeJob({ operation: 'count', source: { via: 'path', path: 'document.pdf' } }) // true
 * isPDFNodeJob({ operation: 'count', source: { via: 'blob', blob: new Blob([]) } }) // false
 * ```
 */
export function isPDFNodeJob(value: unknown): value is PDFNodeJob {
	return isPDFJob(value, isPDFNodeJobSource)
}
