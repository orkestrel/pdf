import type {
	PDFBox,
	PDFDict,
	PDFJob,
	PDFJobOutcome,
	PDFJobRefusal,
	PDFJobResult,
	PDFJobSource,
	PDFName,
	PDFObject,
	PDFPageProfile,
	PDFRef,
	PDFScannedImage,
	PDFSourceInterface,
	PDFStream,
	PDFTextPage,
} from './types.js'
import {
	holds,
	isArray,
	isArrayBuffer,
	isBoolean,
	isFiniteNumber,
	isFunction,
	isNonEmptyString,
	isNull,
	isObject,
	isRecord,
	isSafeInteger,
	isString,
	isUint8Array,
} from '@orkestrel/contract'
import { PDF_JOB_OPERATIONS, PDF_JOB_REFUSAL_CODES } from './constants.js'

/**
 * Checks whether an unknown value is a non-negative safe integer.
 *
 * @param value - Value to inspect
 * @returns True if the value is a non-negative safe integer; false otherwise
 *
 * @example
 * ```ts
 * isPDFNonNegativeInteger(0) // true
 * isPDFNonNegativeInteger(-1) // false
 * ```
 */
export function isPDFNonNegativeInteger(value: unknown): value is number {
	return isSafeInteger(value) && value >= 0
}

/**
 * Checks whether an unknown value is a positive safe integer.
 *
 * @param value - Value to inspect
 * @returns True if the value is a positive safe integer; false otherwise
 *
 * @example
 * ```ts
 * isPDFPositiveInteger(1) // true
 * isPDFPositiveInteger(0) // false
 * ```
 */
export function isPDFPositiveInteger(value: unknown): value is number {
	return isSafeInteger(value) && value > 0
}

/**
 * Checks whether an unknown value is a positive finite number.
 *
 * @param value - Value to inspect
 * @returns True if the value is a finite number above zero; false otherwise
 *
 * @example
 * ```ts
 * isPDFPositiveNumber(0.5) // true
 * isPDFPositiveNumber(Number.POSITIVE_INFINITY) // false
 * ```
 */
export function isPDFPositiveNumber(value: unknown): value is number {
	return isFiniteNumber(value) && value > 0
}

/**
 * Checks whether an unknown value is a plain record whose every value is a string, as HTTP headers are.
 *
 * @param value - Value to inspect
 * @returns True if the value is a plain record of string values; false otherwise
 *
 * @example
 * ```ts
 * isPDFHeaderRecord({ authorization: 'Bearer token' }) // true
 * isPDFHeaderRecord({ retries: 3 }) // false
 * ```
 */
export function isPDFHeaderRecord(value: unknown): value is Readonly<Record<string, string>> {
	return holds(() => isRecord(value) && Object.values(value).every((entry) => isString(entry)))
}

/**
 * Checks whether an unknown value satisfies {@link PDFSourceInterface}.
 *
 * @param value - Value to inspect
 * @returns True if the value exposes a non-negative integer `size` and callable `read`; false otherwise
 *
 * @example
 * ```ts
 * isPDFSource(createPDFMemorySource(new Uint8Array(4))) // true
 * isPDFSource(new Uint8Array(4)) // false
 * ```
 */
export function isPDFSource(value: unknown): value is PDFSourceInterface {
	return holds(() => {
		if (!isObject(value)) return false
		if (!('size' in value) || !('read' in value)) return false
		return isPDFNonNegativeInteger(value.size) && isFunction(value.read)
	})
}

/**
 * Checks whether an unknown value is a {@link PDFName}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a PDF name object; false otherwise
 *
 * @example
 * ```ts
 * isPDFName({ category: 'name', value: 'Page' }) // true
 * isPDFName('Page') // false
 * ```
 */
export function isPDFName(value: unknown): value is PDFName {
	return holds(
		() =>
			isObject(value) &&
			'category' in value &&
			value.category === 'name' &&
			'value' in value &&
			isString(value.value),
	)
}

/**
 * Checks whether an unknown value is a {@link PDFRef}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a PDF indirect reference; false otherwise
 *
 * @example
 * ```ts
 * isPDFRef({ category: 'ref', id: 1, generation: 0 }) // true
 * isPDFRef({ id: 1, generation: 0 }) // false
 * ```
 */
export function isPDFRef(value: unknown): value is PDFRef {
	return holds(
		() =>
			isObject(value) &&
			'category' in value &&
			value.category === 'ref' &&
			'id' in value &&
			isPDFNonNegativeInteger(value.id) &&
			'generation' in value &&
			isPDFNonNegativeInteger(value.generation),
	)
}

/**
 * Checks whether an unknown value is a {@link PDFDict}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a `Map` representing a PDF dictionary; false otherwise
 *
 * @example
 * ```ts
 * isPDFDict(new Map([['Count', 1]])) // true
 * isPDFDict({}) // false
 * ```
 */
export function isPDFDict(value: unknown): value is PDFDict {
	return holds(() => {
		if (!(value instanceof Map)) return false
		for (const [key] of value.entries()) {
			if (!isString(key)) return false
		}
		return true
	})
}

/**
 * Checks whether an unknown value is a {@link PDFStream}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a PDF stream object; false otherwise
 *
 * @example
 * ```ts
 * isPDFStream({ category: 'stream', dictionary: new Map(), raw: new Uint8Array(0) }) // true
 * isPDFStream(new Map()) // false
 * ```
 */
export function isPDFStream(value: unknown): value is PDFStream {
	return holds(
		() =>
			isObject(value) &&
			'category' in value &&
			value.category === 'stream' &&
			'dictionary' in value &&
			isPDFDict(value.dictionary) &&
			'raw' in value &&
			isUint8Array(value.raw),
	)
}

/**
 * Checks whether an unknown value is a readonly PDF array.
 *
 * @param value - Value to inspect
 * @returns True if the value is an array; false otherwise
 *
 * @example
 * ```ts
 * isPDFArray([0, 0, 612, 792]) // true
 * isPDFArray(null) // false
 * ```
 */
export function isPDFArray(value: unknown): value is readonly PDFObject[] {
	return Array.isArray(value)
}

/**
 * Checks whether an unknown value is a four-number {@link PDFBox}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a tuple of four finite numbers; false otherwise
 *
 * @example
 * ```ts
 * isPDFBox([0, 0, 612, 792]) // true
 * isPDFBox([0, 0, 612]) // false
 * ```
 */
export function isPDFBox(value: unknown): value is PDFBox {
	return holds(
		() =>
			Array.isArray(value) &&
			value.length === 4 &&
			isFiniteNumber(value[0]) &&
			isFiniteNumber(value[1]) &&
			isFiniteNumber(value[2]) &&
			isFiniteNumber(value[3]),
	)
}

/**
 * Checks whether an unknown value is a valid {@link PDFObject} within a recursion cap.
 *
 * @param value - Value to inspect
 * @param depth - Current nesting depth. Default: `0`
 * @returns True if the value is a valid PDF object; false otherwise
 *
 * @example
 * ```ts
 * isPDFObject({ category: 'name', value: 'Catalog' }) // true
 * isPDFObject(undefined) // false
 * ```
 */
export function isPDFObject(value: unknown, depth = 0): value is PDFObject {
	if (depth > 64) return false
	return holds(() => {
		if (isNull(value) || isBoolean(value) || isFiniteNumber(value) || isUint8Array(value)) {
			return true
		}
		if (isPDFName(value) || isPDFRef(value)) return true
		if (isPDFStream(value)) {
			for (const entry of value.dictionary.values()) {
				if (!isPDFObject(entry, depth + 1)) return false
			}
			return true
		}
		if (isPDFDict(value)) {
			for (const entry of value.values()) {
				if (!isPDFObject(entry, depth + 1)) return false
			}
			return true
		}
		if (Array.isArray(value)) {
			return value.every((entry) => isPDFObject(entry, depth + 1))
		}
		return false
	})
}

/**
 * Checks whether an unknown value is a `Uint8Array` over a plain `ArrayBuffer`.
 *
 * @param value - Value to inspect
 * @returns True if the value is a byte array whose backing buffer is an `ArrayBuffer`; false otherwise
 *
 * @example
 * ```ts
 * isPDFByteArray(new Uint8Array(4)) // true
 * isPDFByteArray(new Uint8Array(new SharedArrayBuffer(4))) // false
 * ```
 */
export function isPDFByteArray(value: unknown): value is Uint8Array<ArrayBuffer> {
	return holds(() => isUint8Array(value) && isArrayBuffer(value.buffer))
}

/**
 * Checks whether an unknown value is a {@link PDFScannedImage}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a `'jpeg'` or `'decoded'` scanned image with positive integer sides; false otherwise
 *
 * @example
 * ```ts
 * isPDFScannedImage({ encoding: 'decoded', width: 1, height: 1, pixels: new Uint8Array(3) }) // true
 * isPDFScannedImage({ encoding: 'jpeg', width: 1, height: 1, pixels: new Uint8Array(3) }) // false
 * ```
 */
export function isPDFScannedImage(value: unknown): value is PDFScannedImage {
	return holds(() => {
		if (!isRecord(value)) return false
		if (!isPDFPositiveInteger(value.width) || !isPDFPositiveInteger(value.height)) return false
		if (!isPDFByteArray(value.pixels)) return false
		if (value.encoding === 'decoded') return true
		return value.encoding === 'jpeg' && isPDFByteArray(value.jpeg)
	})
}

/**
 * Checks whether an unknown value is a {@link PDFTextPage}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a text page whose blocks each hold a box and string lines; false otherwise
 *
 * @example
 * ```ts
 * isPDFTextPage({ index: 0, width: 612, height: 792, blocks: [], glyphs: 0, unmapped: 0 }) // true
 * isPDFTextPage({ index: 0, width: 612, height: 792, blocks: [{ lines: [] }], glyphs: 0, unmapped: 0 }) // false
 * ```
 */
export function isPDFTextPage(value: unknown): value is PDFTextPage {
	return holds(
		() =>
			isRecord(value) &&
			isPDFNonNegativeInteger(value.index) &&
			isPDFPositiveNumber(value.width) &&
			isPDFPositiveNumber(value.height) &&
			isPDFNonNegativeInteger(value.glyphs) &&
			isPDFNonNegativeInteger(value.unmapped) &&
			isArray(value.blocks) &&
			value.blocks.every(
				(block) =>
					isRecord(block) &&
					isPDFBox(block.box) &&
					isArray(block.lines) &&
					block.lines.every((line) => isString(line)),
			),
	)
}

/**
 * Checks whether an unknown value is a {@link PDFPageProfile}.
 *
 * @param value - Value to inspect
 * @returns True if the value holds non-negative integer counts and a coverage from `0` through `1`; false otherwise
 *
 * @example
 * ```ts
 * isPDFPageProfile({ glyphs: 0, unmapped: 0, hidden: 0, images: 1, paths: 0, coverage: 1 }) // true
 * isPDFPageProfile({ glyphs: 0, unmapped: 0, hidden: 0, images: 1, paths: 0, coverage: 2 }) // false
 * ```
 */
export function isPDFPageProfile(value: unknown): value is PDFPageProfile {
	return holds(
		() =>
			isRecord(value) &&
			isPDFNonNegativeInteger(value.glyphs) &&
			isPDFNonNegativeInteger(value.unmapped) &&
			isPDFNonNegativeInteger(value.hidden) &&
			isPDFNonNegativeInteger(value.images) &&
			isPDFNonNegativeInteger(value.paths) &&
			isFiniteNumber(value.coverage) &&
			value.coverage >= 0 &&
			value.coverage <= 1,
	)
}

/**
 * Checks whether an unknown value is a {@link PDFJobSource}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a `bytes` source over an `ArrayBuffer` or a `url` source with valid options; false otherwise
 *
 * @example
 * ```ts
 * isPDFJobSource({ via: 'url', url: 'https://example.com/document.pdf' }) // true
 * isPDFJobSource({ via: 'url', url: '' }) // false
 * ```
 */
export function isPDFJobSource(value: unknown): value is PDFJobSource {
	return holds(() => {
		if (!isRecord(value)) return false
		if (value.via === 'bytes') return isPDFByteArray(value.bytes)
		return (
			value.via === 'url' &&
			isNonEmptyString(value.url) &&
			(value.headers === undefined || isPDFHeaderRecord(value.headers)) &&
			(value.piece === undefined || isPDFPositiveInteger(value.piece))
		)
	})
}

/**
 * Checks whether an unknown value is a {@link PDFJob} whose source satisfies a source guard.
 *
 * @remarks
 * Requires a declared `operation`, a source the guard accepts, a non-negative integer `index` for
 * every operation but `count`, and a record wherever `limits`, `render`, or `layout` is present.
 * The option records are validated in full when the job runs, which refuses a bad value with `FORMAT`.
 *
 * @param value - Value to inspect
 * @param source - Guard every job source must satisfy. Default: {@link isPDFJobSource}
 * @returns True if the value is a job of a declared operation; false otherwise
 *
 * @example
 * ```ts
 * isPDFJob({ operation: 'text', source: { via: 'bytes', bytes: new Uint8Array(0) }, index: 0 }) // true
 * isPDFJob({ operation: 'text', source: { via: 'bytes', bytes: new Uint8Array(0) } }) // false
 * ```
 */
export function isPDFJob<TSource = PDFJobSource>(
	value: unknown,
	source?: (value: unknown) => value is TSource,
): value is PDFJob<TSource> {
	const guard: (value: unknown) => boolean = source ?? isPDFJobSource
	return holds(() => {
		if (!isRecord(value) || !guard(value.source)) return false
		if (value.limits !== undefined && !isRecord(value.limits)) return false
		const operation = value.operation
		if (operation === 'count') return true
		if (!isPDFNonNegativeInteger(value.index)) return false
		if (operation === 'render' || operation === 'png') {
			return value.render === undefined || isRecord(value.render)
		}
		if (operation === 'text') return value.layout === undefined || isRecord(value.layout)
		return operation === 'scan' || operation === 'profile'
	})
}

/**
 * Checks whether an unknown value is a {@link PDFJobRefusal}.
 *
 * @param value - Value to inspect
 * @returns True if the value carries a declared operation, a refusal code, and a string message; false otherwise
 *
 * @example
 * ```ts
 * isPDFJobRefusal({ operation: 'count', code: 'ENCRYPTED', message: 'Encrypted.' }) // true
 * isPDFJobRefusal({ operation: 'count', code: 'ABORT', message: 'Aborted.' }) // false
 * ```
 */
export function isPDFJobRefusal(value: unknown): value is PDFJobRefusal {
	return holds(() => {
		if (!isRecord(value)) return false
		const operation = value.operation
		const code = value.code
		return (
			PDF_JOB_OPERATIONS.some((declared) => declared === operation) &&
			PDF_JOB_REFUSAL_CODES.some((declared) => declared === code) &&
			isString(value.message)
		)
	})
}

/**
 * Checks whether an unknown value is a {@link PDFJobResult}.
 *
 * @remarks
 * Refuses any record carrying a `code`, so a refusal never passes as a result. A `render` result's
 * `pixels` length must equal `width * height * channels`.
 *
 * @param value - Value to inspect
 * @returns True if the value carries every field its `operation` declares; false otherwise
 *
 * @example
 * ```ts
 * isPDFJobResult({ operation: 'count', count: 1, version: '1.4' }) // true
 * isPDFJobResult({ operation: 'count', count: -1, version: '1.4' }) // false
 * ```
 */
export function isPDFJobResult(value: unknown): value is PDFJobResult {
	return holds(() => {
		if (!isRecord(value) || 'code' in value) return false
		const operation = value.operation
		if (operation === 'count') {
			return isPDFNonNegativeInteger(value.count) && isString(value.version)
		}
		if (operation === 'text') return isPDFTextPage(value.text)
		if (!isPDFNonNegativeInteger(value.index)) return false
		if (operation === 'scan') return value.image === undefined || isPDFScannedImage(value.image)
		if (operation === 'profile') return isPDFPageProfile(value.profile)
		if (!isPDFPositiveInteger(value.width) || !isPDFPositiveInteger(value.height)) return false
		if (operation === 'png') return isPDFByteArray(value.png)
		return (
			operation === 'render' &&
			isPDFPositiveInteger(value.channels) &&
			isPDFNonNegativeInteger(value.peak) &&
			isPDFByteArray(value.pixels) &&
			value.pixels.length === value.width * value.height * value.channels
		)
	})
}

/**
 * Checks whether an unknown value is a {@link PDFJobOutcome}: a job result or a job refusal.
 *
 * @param value - Value to inspect
 * @returns True if the value is a {@link PDFJobResult} or a {@link PDFJobRefusal}; false otherwise
 *
 * @example
 * ```ts
 * isPDFJobOutcome({ operation: 'count', count: 1, version: '1.4' }) // true
 * isPDFJobOutcome({ operation: 'count' }) // false
 * ```
 */
export function isPDFJobOutcome(value: unknown): value is PDFJobOutcome {
	return isPDFJobResult(value) || isPDFJobRefusal(value)
}
