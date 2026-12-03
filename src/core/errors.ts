import type { PDFErrorCode, PDFErrorContext, PDFErrorOptions } from './types.js'
import { holds, INTRINSICS, isError, isFunction, isObject } from '@orkestrel/contract'
import { PDF_ERROR_BRAND, PDF_ERROR_CODES } from './constants.js'

/**
 * Reports one PDF failure under a machine-readable condition code.
 *
 * @remarks
 * Every refusal raised by byte sources, stream decoders, cross-reference parsers, and page-tree
 * traversal arrives as one of these, so callers branch on `code` rather than message text. Narrow
 * caught values with {@link isPDFError} before reading `code`.
 *
 * @example
 * ```ts
 * const error = new PDFError('Missing %PDF- header.', { code: 'FORMAT', context: { offset: 0 } })
 * error.code // 'FORMAT'
 * ```
 */
export class PDFError extends Error {
	override readonly name = 'PDFError'
	readonly code: PDFErrorCode
	readonly context: PDFErrorContext | undefined

	/**
	 * Creates one classified PDF failure.
	 *
	 * @param message - Human-readable description of the failure
	 * @param options - Condition code, optional context, and optional cause
	 */
	constructor(message: string, options: PDFErrorOptions) {
		super(message, 'cause' in options ? { cause: options.cause } : undefined)
		INTRINSICS.define(this, PDF_ERROR_BRAND, { value: this })
		this.code = options.code
		this.context = options.context
	}
}

/**
 * Checks whether an unknown value is a {@link PDFError}.
 *
 * @remarks
 * Recognition requires a native `Error` whose prototype is not `Error.prototype`, an own brand
 * property holding the tested value itself, a declared condition code, and an object, callable, or
 * absent context. It recognizes errors across duplicate package copies and refuses unbranded
 * look-alikes, transparent proxies over branded errors, and plain objects carrying the brand.
 *
 * @param value - Value to inspect
 * @returns True if the value is a {@link PDFError}; false otherwise
 *
 * @example
 * ```ts
 * isPDFError(new PDFError('Encrypted PDF.', { code: 'ENCRYPTED' })) // true
 * isPDFError(new Error('Encrypted PDF.')) // false
 * ```
 */
export function isPDFError(value: unknown): value is PDFError {
	return holds(() => {
		if (!isError(value) || INTRINSICS.prototype(value) === INTRINSICS.error.prototype) return false
		if (INTRINSICS.describe(value, PDF_ERROR_BRAND)?.value !== value) return false
		const code: unknown = INTRINSICS.reflect.read(value, 'code')
		const context: unknown = INTRINSICS.reflect.read(value, 'context')
		return (
			PDF_ERROR_CODES.some((declared) => declared === code) &&
			(context === undefined || isObject(context) || isFunction(context))
		)
	})
}
