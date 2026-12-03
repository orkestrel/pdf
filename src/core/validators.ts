import type {
	PDFBox,
	PDFDict,
	PDFName,
	PDFObject,
	PDFRef,
	PDFSourceInterface,
	PDFStream,
} from './types.js'
import {
	holds,
	isBoolean,
	isFiniteNumber,
	isFunction,
	isNull,
	isObject,
	isRecord,
	isSafeInteger,
	isString,
	isUint8Array,
} from '@orkestrel/contract'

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
