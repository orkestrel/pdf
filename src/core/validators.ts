import type {
	PDFBox,
	PDFDictionary,
	PDFJob,
	PDFJobOutcome,
	PDFJobRefusal,
	PDFJobResult,
	PDFJobSource,
	PDFLimitPolicy,
	PDFName,
	PDFObject,
	PDFPageProfile,
	PDFReference,
	PDFScanResult,
	PDFScannedImage,
	PDFScannedJPEG,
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
	isMap,
	isNonEmptyString,
	isNonNegativeInteger,
	isNull,
	isObject,
	isRecord,
	isSafeInteger,
	isString,
	isUint8Array,
} from '@orkestrel/contract'
import { PDF_JOB_OPERATIONS, PDF_JOB_REFUSAL_CODES, PDF_OBJECT_DEPTH_LIMIT } from './constants.js'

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
 * isPDFSource(createPDFInMemorySource(new Uint8Array(4))) // true
 * isPDFSource(new Uint8Array(4)) // false
 * ```
 */
export function isPDFSource(value: unknown): value is PDFSourceInterface {
	return holds(() => {
		if (!isObject(value)) return false
		if (!('size' in value) || !('read' in value)) return false
		const { size, read } = value
		return isNonNegativeInteger(size) && isSafeInteger(size) && isFunction(read)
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
 * Checks whether an unknown value is a {@link PDFReference}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a PDF indirect reference; false otherwise
 *
 * @example
 * ```ts
 * isPDFReference({ category: 'reference', id: 1, generation: 0 }) // true
 * isPDFReference({ id: 1, generation: 0 }) // false
 * ```
 */
export function isPDFReference(value: unknown): value is PDFReference {
	return holds(() => {
		if (!isObject(value) || !('category' in value) || value.category !== 'reference') return false
		if (!('id' in value) || !('generation' in value)) return false
		const { id, generation } = value
		return (
			isNonNegativeInteger(id) &&
			isSafeInteger(id) &&
			isNonNegativeInteger(generation) &&
			isSafeInteger(generation)
		)
	})
}

/**
 * Checks whether an unknown value is a {@link PDFDictionary}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a `Map` representing a PDF dictionary; false otherwise
 *
 * @example
 * ```ts
 * isPDFDictionary(new Map([['Count', 1]])) // true
 * isPDFDictionary({}) // false
 * ```
 */
export function isPDFDictionary(value: unknown): value is PDFDictionary {
	return holds(() => {
		if (!isMap(value)) return false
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
			isPDFDictionary(value.dictionary) &&
			'raw' in value &&
			isUint8Array(value.raw),
	)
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
			isArray(value) &&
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
 * @param depth - Current nesting depth; a value nested past {@link PDF_OBJECT_DEPTH_LIMIT} fails. Default: `0`
 * @returns True if the value is a valid PDF object; false otherwise
 *
 * @example
 * ```ts
 * isPDFObject({ category: 'name', value: 'Catalog' }) // true
 * isPDFObject(undefined) // false
 * ```
 */
export function isPDFObject(value: unknown, depth = 0): value is PDFObject {
	if (!isSafeInteger(depth) || depth < 0 || depth > PDF_OBJECT_DEPTH_LIMIT) return false
	return holds(() => {
		if (isNull(value) || isBoolean(value) || isFiniteNumber(value) || isUint8Array(value)) {
			return true
		}
		if (isPDFName(value) || isPDFReference(value)) return true
		if (isPDFStream(value)) {
			const dictionary = value.dictionary
			for (const entry of dictionary.values()) {
				if (!isPDFObject(entry, depth + 1)) return false
			}
			return true
		}
		if (isPDFDictionary(value)) {
			for (const entry of value.values()) {
				if (!isPDFObject(entry, depth + 1)) return false
			}
			return true
		}
		if (isArray(value)) {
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
 * @returns True if the value is a `'jpeg'` or `'raw'` scanned image with positive integer sides; false otherwise
 *
 * @example
 * ```ts
 * isPDFScannedImage({ format: 'raw', width: 1, height: 1, pixels: new Uint8Array(3) }) // true
 * isPDFScannedImage({ format: 'jpeg', width: 1, height: 1, pixels: new Uint8Array(3) }) // false
 * ```
 */
export function isPDFScannedImage(value: unknown): value is PDFScannedImage {
	return holds(() => {
		if (!isRecord(value)) return false
		const { width, height, pixels, format, jpeg } = value
		if (!isPDFPositiveInteger(width) || !isPDFPositiveInteger(height)) return false
		if (!isPDFByteArray(pixels)) return false
		if (format === 'raw') return true
		return format === 'jpeg' && isPDFByteArray(jpeg)
	})
}

/**
 * Checks whether an unknown value is a {@link PDFScannedJPEG}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a `'jpeg'` scan with positive integer sides and JPEG bytes; false otherwise
 *
 * @example
 * ```ts
 * isPDFScannedJPEG({ format: 'jpeg', width: 1, height: 1, jpeg: new Uint8Array(4) }) // true
 * isPDFScannedJPEG({ format: 'raw', width: 1, height: 1, pixels: new Uint8Array(3) }) // false
 * ```
 */
export function isPDFScannedJPEG(value: unknown): value is PDFScannedJPEG {
	return holds(() => {
		if (!isRecord(value)) return false
		const { format, width, height, jpeg } = value
		return (
			format === 'jpeg' &&
			isPDFPositiveInteger(width) &&
			isPDFPositiveInteger(height) &&
			isPDFByteArray(jpeg)
		)
	})
}

/**
 * Checks whether an unknown value is a {@link PDFScanResult}.
 *
 * @param value - Value to inspect
 * @returns True if the value is a {@link PDFScannedImage} or an un-decoded {@link PDFScannedJPEG}; false otherwise
 *
 * @example
 * ```ts
 * isPDFScanResult({ format: 'jpeg', width: 1, height: 1, jpeg: new Uint8Array(4) }) // true
 * isPDFScanResult({ format: 'jpeg', width: 1, height: 1, pixels: new Uint8Array(3) }) // false
 * ```
 */
export function isPDFScanResult(value: unknown): value is PDFScanResult {
	return holds(() => {
		if (isPDFScannedImage(value)) return true
		if (!isPDFScannedJPEG(value)) return false
		return !('pixels' in value)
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
			isNonNegativeInteger(value.index) &&
			isSafeInteger(value.index) &&
			isPDFPositiveNumber(value.width) &&
			isPDFPositiveNumber(value.height) &&
			isNonNegativeInteger(value.glyphs) &&
			isSafeInteger(value.glyphs) &&
			isNonNegativeInteger(value.unmapped) &&
			isSafeInteger(value.unmapped) &&
			isArray(value.blocks) &&
			value.blocks.every((block) => {
				if (
					!isRecord(block) ||
					!isPDFBox(block.box) ||
					!isArray(block.lines) ||
					!block.lines.every((line) => isString(line))
				) {
					return false
				}
				const rotate = block.rotate
				if (rotate !== undefined && rotate !== 90 && rotate !== 180 && rotate !== 270) return false
				const rows = block.rows
				if (rows === undefined) return true
				if (!isArray(rows) || rows.length < 2) return false
				const first = rows[0]
				if (!isArray(first) || first.length < 2) return false
				const cols = first.length
				return rows.every((row) => isArray(row) && row.length === cols && row.every(isString))
			}),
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
			isNonNegativeInteger(value.glyphs) &&
			isSafeInteger(value.glyphs) &&
			isNonNegativeInteger(value.unmapped) &&
			isSafeInteger(value.unmapped) &&
			isNonNegativeInteger(value.hidden) &&
			isSafeInteger(value.hidden) &&
			isNonNegativeInteger(value.images) &&
			isSafeInteger(value.images) &&
			isNonNegativeInteger(value.paths) &&
			isSafeInteger(value.paths) &&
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
 * every operation but `count`, and a record wherever `limits`, `render`, `layout`, or `scan` is
 * present. The option records are validated in full when the job runs, which refuses a bad value
 * with `FORMAT`.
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
		if (!isNonNegativeInteger(value.index) || !isSafeInteger(value.index)) return false
		if (operation === 'render' || operation === 'png') {
			return value.render === undefined || isRecord(value.render)
		}
		if (operation === 'text') return value.layout === undefined || isRecord(value.layout)
		if (operation === 'scan') {
			return (
				value.scan === undefined ||
				(isRecord(value.scan) &&
					(value.scan.decoded === undefined || isBoolean(value.scan.decoded)))
			)
		}
		return operation === 'profile'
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
			const { count, version } = value
			return isNonNegativeInteger(count) && isSafeInteger(count) && isString(version)
		}
		const index = value.index
		if (!isNonNegativeInteger(index) || !isSafeInteger(index)) return false
		if (operation === 'text') return isPDFTextPage(value.text)
		if (operation === 'scan') {
			const image = value.image
			return image === undefined || isPDFScanResult(image)
		}
		if (operation === 'profile') return isPDFPageProfile(value.profile)
		const { width, height } = value
		if (!isPDFPositiveInteger(width) || !isPDFPositiveInteger(height)) return false
		if (operation === 'png') return isPDFByteArray(value.png)
		const { channels, peak, pixels } = value
		return (
			operation === 'render' &&
			isPDFPositiveInteger(channels) &&
			isNonNegativeInteger(peak) &&
			isSafeInteger(peak) &&
			isPDFByteArray(pixels) &&
			pixels.length === width * height * channels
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

/**
 * Checks whether an unknown value satisfies {@link PDFLimitPolicy} `stream` decompression limits.
 *
 * @param value - Value to inspect
 * @returns True if `bytes` and `ratio` are positive and `floor` is a non-negative safe integer; false otherwise
 *
 * @example
 * ```ts
 * isPDFStreamLimits({ bytes: 1024, ratio: 100, floor: 0 }) // true
 * isPDFStreamLimits({ bytes: 1024, ratio: 100, floor: -1 }) // false
 * ```
 */
export function isPDFStreamLimits(value: unknown): value is PDFLimitPolicy['stream'] {
	return holds(() => {
		if (!isRecord(value)) return false
		const { bytes, ratio, floor } = value
		return (
			isPDFPositiveInteger(bytes) &&
			isPDFPositiveNumber(ratio) &&
			isNonNegativeInteger(floor) &&
			isSafeInteger(floor)
		)
	})
}
