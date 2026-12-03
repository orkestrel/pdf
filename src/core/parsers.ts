import type { PDFBox, PDFObject, PDFRef } from './types.js'
import { decodeLatin1 } from '@orkestrel/codec'
import { isFiniteNumber } from '@orkestrel/contract'
import { PDF_DEFAULT_LIMITS } from './constants.js'
import { PDFError } from './errors.js'
import { readPDFName, skipPDFTrivia } from './helpers.js'
import { isPDFName, isPDFNonNegativeInteger } from './validators.js'

/**
 * Parses an HTTP `Content-Range` header of the form `bytes first-last/total`.
 *
 * @param header - Raw `Content-Range` header value or `null`
 * @returns Tuple `[first, last, size]`, or `undefined` when absent or malformed
 *
 * @example
 * ```ts
 * parsePDFContentRange('bytes 0-99/1000') // [0, 99, 1000]
 * parsePDFContentRange('bytes 5-2/1000') // undefined
 * ```
 */
export function parsePDFContentRange(
	header: string | null,
): readonly [first: number, last: number, size: number] | undefined {
	if (header === null) return undefined
	const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/iu.exec(header.trim())
	if (match === null) return undefined
	const first = Number(match[1])
	const last = Number(match[2])
	const size = Number(match[3])
	if (
		!isPDFNonNegativeInteger(first) ||
		!isPDFNonNegativeInteger(last) ||
		!isPDFNonNegativeInteger(size) ||
		last < first ||
		last >= size
	) {
		return undefined
	}
	return [first, last, size]
}

/**
 * Parses the satisfied range from a `206 Partial Content` HTTP response.
 *
 * @param response - Fetch response object
 * @returns Tuple `[first, last, size]`, or `undefined` when status is not `206` or header is invalid
 *
 * @example
 * ```ts
 * parsePDFRangeResponse(new Response(null, { status: 206, headers: { 'content-range': 'bytes 0-0/10' } })) // [0, 0, 10]
 * ```
 */
export function parsePDFRangeResponse(
	response: Response,
): readonly [first: number, last: number, size: number] | undefined {
	return response.status === 206
		? parsePDFContentRange(response.headers.get('content-range'))
		: undefined
}

/**
 * Parses a single PDF delimiter or regular token starting at `offset`.
 *
 * @param bytes - Source byte buffer
 * @param offset - Starting byte offset
 * @returns Tuple `[token, nextOffset]`, or `undefined` when at end of buffer
 *
 * @example
 * ```ts
 * parsePDFToken(new TextEncoder().encode('obj 1'), 0) // ['obj', 3]
 * ```
 */
export function parsePDFToken(
	bytes: Uint8Array,
	offset: number,
): readonly [token: string, nextOffset: number] | undefined {
	const start = skipPDFTrivia(bytes, offset)
	if (start >= bytes.length) return undefined
	const first = bytes[start] ?? 0
	if (first === 60 && bytes[start + 1] === 60) return ['<<', start + 2]
	if (first === 62 && bytes[start + 1] === 62) return ['>>', start + 2]
	if (
		first === 40 ||
		first === 41 ||
		first === 60 ||
		first === 62 ||
		first === 91 ||
		first === 93 ||
		first === 123 ||
		first === 125 ||
		first === 47 ||
		first === 37
	) {
		return [String.fromCharCode(first), start + 1]
	}
	let end = start
	for (let step = start; step < bytes.length; step += 1) {
		const b = bytes[step] ?? 0
		if (
			b === 0 ||
			b === 9 ||
			b === 10 ||
			b === 12 ||
			b === 13 ||
			b === 32 ||
			b === 40 ||
			b === 41 ||
			b === 60 ||
			b === 62 ||
			b === 91 ||
			b === 93 ||
			b === 123 ||
			b === 125 ||
			b === 47 ||
			b === 37
		) {
			break
		}
		end = step + 1
	}
	return [decodeLatin1(bytes.subarray(start, end)), end]
}

/**
 * Parses a single hexadecimal digit byte into its 0..15 nibble value.
 *
 * @param byte - ASCII byte code
 * @returns Nibble value `0..15`, or `undefined` when not a hexadecimal digit
 *
 * @example
 * ```ts
 * parsePDFHexDigit(65) // 10
 * parsePDFHexDigit(71) // undefined
 * ```
 */
export function parsePDFHexDigit(byte: number): number | undefined {
	if (byte >= 48 && byte <= 57) return byte - 48
	if (byte >= 65 && byte <= 70) return byte - 55
	if (byte >= 97 && byte <= 102) return byte - 87
	return undefined
}

/**
 * Parses a PDF literal string `(...)` starting at its opening `(` byte.
 *
 * @param bytes - Source byte buffer
 * @param offset - Byte offset of the opening `(`
 * @returns Tuple `[stringBytes, nextOffset]`, or `undefined` when truncated before closing `)`
 *
 * @example
 * ```ts
 * parsePDFLiteralString(new TextEncoder().encode('(hi)'), 0)?.[0] // Uint8Array [104, 105]
 * ```
 */
export function parsePDFLiteralString(
	bytes: Uint8Array,
	offset: number,
): readonly [value: Uint8Array<ArrayBuffer>, nextOffset: number] | undefined {
	const out: number[] = []
	let parenDepth = 1
	let skip = 0
	let closed = false
	let end = offset + 1
	for (let step = offset + 1; step < bytes.length; step += 1) {
		if (skip > 0) {
			skip -= 1
			continue
		}
		const b = bytes[step] ?? 0
		if (b === 40) {
			parenDepth += 1
			out.push(40)
		} else if (b === 41) {
			parenDepth -= 1
			if (parenDepth === 0) {
				closed = true
				end = step + 1
				break
			}
			out.push(41)
		} else if (b === 92) {
			if (step + 1 >= bytes.length) break
			const esc = bytes[step + 1] ?? 0
			if (esc === 110) {
				out.push(10)
				skip = 1
			} else if (esc === 114) {
				out.push(13)
				skip = 1
			} else if (esc === 116) {
				out.push(9)
				skip = 1
			} else if (esc === 98) {
				out.push(8)
				skip = 1
			} else if (esc === 102) {
				out.push(12)
				skip = 1
			} else if (esc === 13) {
				skip = bytes[step + 2] === 10 ? 2 : 1
			} else if (esc === 10) {
				skip = 1
			} else if (esc >= 48 && esc <= 55) {
				const d2 = bytes[step + 2] ?? -1
				const d3 = bytes[step + 3] ?? -1
				if (d2 >= 48 && d2 <= 55 && d3 >= 48 && d3 <= 55) {
					out.push((((esc - 48) << 6) | ((d2 - 48) << 3) | (d3 - 48)) & 0xff)
					skip = 3
				} else if (d2 >= 48 && d2 <= 55) {
					out.push((((esc - 48) << 3) | (d2 - 48)) & 0xff)
					skip = 2
				} else {
					out.push((esc - 48) & 0xff)
					skip = 1
				}
			} else {
				out.push(esc)
				skip = 1
			}
		} else {
			out.push(b)
		}
	}
	if (!closed) return undefined
	return [new Uint8Array(out), end]
}

/**
 * Parses a PDF hex string `<...>` starting at its opening `<` byte.
 *
 * @param bytes - Source byte buffer
 * @param offset - Byte offset of the opening `<`
 * @returns Tuple `[hexBytes, nextOffset]`, or `undefined` when truncated before closing `>`
 * @throws {@link PDFError} When a non-whitespace byte inside `<...>` is not a hex digit
 *
 * @example
 * ```ts
 * parsePDFHexString(new TextEncoder().encode('<4142>'), 0)?.[0] // Uint8Array [65, 66]
 * ```
 */
export function parsePDFHexString(
	bytes: Uint8Array,
	offset: number,
): readonly [value: Uint8Array<ArrayBuffer>, nextOffset: number] | undefined {
	const nibbles: number[] = []
	let closed = false
	let end = offset + 1
	for (let step = offset + 1; step < bytes.length; step += 1) {
		const b = bytes[step] ?? 0
		if (b === 62) {
			closed = true
			end = step + 1
			break
		}
		if (b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32) {
			continue
		}
		const nibble = parsePDFHexDigit(b)
		if (nibble === undefined) {
			throw new PDFError(`Invalid hex digit byte ${b} in PDF hex string at offset ${step}.`, {
				code: 'FORMAT',
				context: { offset: step, byte: b },
			})
		}
		nibbles.push(nibble)
	}
	if (!closed) return undefined
	const byteCount = Math.ceil(nibbles.length / 2)
	const out = new Uint8Array(byteCount)
	for (let index = 0; index < byteCount; index += 1) {
		const hi = nibbles[index * 2] ?? 0
		const lo = nibbles[index * 2 + 1] ?? 0
		out[index] = (hi << 4) | lo
	}
	return [out, end]
}

/**
 * Parses a single PDF value starting at `offset`, returning `undefined` on buffer truncation.
 *
 * @param bytes - Source byte buffer
 * @param offset - Starting byte offset (default `0`)
 * @param maxDepth - Maximum nested array/dictionary depth (default {@link PDF_DEFAULT_LIMITS.depth.objects})
 * @param depth - Current recursion depth (default `0`)
 * @returns Tuple `[value, nextOffset]`, or `undefined` when the value runs past `bytes.length`
 * @throws {@link PDFError} With `LIMIT` when nesting exceeds `maxDepth`, or `FORMAT` on invalid syntax
 *
 * @example
 * ```ts
 * parsePDFValue(new TextEncoder().encode('[1 2 3]'))?.[0] // [1, 2, 3]
 * ```
 */
export function parsePDFValue(
	bytes: Uint8Array,
	offset = 0,
	maxDepth = PDF_DEFAULT_LIMITS.depth.objects,
	depth = 0,
): readonly [value: PDFObject, nextOffset: number] | undefined {
	if (depth > maxDepth) {
		throw new PDFError(`PDF object nesting depth exceeded ${maxDepth}.`, {
			code: 'LIMIT',
			context: { depth, maxDepth },
		})
	}
	const start = skipPDFTrivia(bytes, offset)
	if (start >= bytes.length) return undefined
	const first = bytes[start] ?? 0
	if (first === 47) return readPDFName(bytes, start)
	if (first === 40) return parsePDFLiteralString(bytes, start)
	if (first === 60 && bytes[start + 1] === 60) {
		const entries = new Map<string, PDFObject>()
		let cursor = start + 2
		let closed = false
		for (let step = 0; step <= bytes.length; step += 1) {
			const next = skipPDFTrivia(bytes, cursor)
			if (next >= bytes.length) break
			if (bytes[next] === 62 && bytes[next + 1] === 62) {
				cursor = next + 2
				closed = true
				break
			}
			const parsedKey = parsePDFValue(bytes, next, maxDepth, depth + 1)
			if (parsedKey === undefined) break
			const [keyObj, afterKey] = parsedKey
			if (!isPDFName(keyObj)) {
				throw new PDFError(`Expected PDF name key in dictionary at offset ${next}.`, {
					code: 'FORMAT',
					context: { offset: next },
				})
			}
			const parsedVal = parsePDFValue(bytes, afterKey, maxDepth, depth + 1)
			if (parsedVal === undefined) break
			entries.set(keyObj.value, parsedVal[0])
			cursor = parsedVal[1]
		}
		return closed ? [entries, cursor] : undefined
	}
	if (first === 60) return parsePDFHexString(bytes, start)
	if (first === 91) {
		const items: PDFObject[] = []
		let cursor = start + 1
		let closed = false
		for (let step = 0; step <= bytes.length; step += 1) {
			const next = skipPDFTrivia(bytes, cursor)
			if (next >= bytes.length) break
			if (bytes[next] === 93) {
				cursor = next + 1
				closed = true
				break
			}
			const parsedItem = parsePDFValue(bytes, next, maxDepth, depth + 1)
			if (parsedItem === undefined) break
			items.push(parsedItem[0])
			cursor = parsedItem[1]
		}
		return closed ? [items, cursor] : undefined
	}
	const parsedToken = parsePDFToken(bytes, start)
	if (parsedToken === undefined) return undefined
	const [token, afterToken] = parsedToken
	if (token === 'null') return [null, afterToken]
	if (token === 'true') return [true, afterToken]
	if (token === 'false') return [false, afterToken]
	if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(token)) {
		const num = Number(token)
		if (isPDFNonNegativeInteger(num)) {
			const genToken = parsePDFToken(bytes, afterToken)
			if (genToken !== undefined && /^\d+$/u.test(genToken[0])) {
				const generation = Number(genToken[0])
				const rToken = parsePDFToken(bytes, genToken[1])
				if (rToken !== undefined && rToken[0] === 'R' && isPDFNonNegativeInteger(generation)) {
					const ref: PDFRef = { category: 'ref', id: num, generation }
					return [ref, rToken[1]]
				}
			}
		}
		return [num, afterToken]
	}
	throw new PDFError(`Unexpected PDF token "${token}" at offset ${start}.`, {
		code: 'FORMAT',
		context: { offset: start, token },
	})
}

/**
 * Parses a four-number PDF rectangle array into a normalized `[x0, y0, x1, y1]` {@link PDFBox}.
 *
 * @param value - PDF array object representing `/MediaBox` or `/CropBox`
 * @returns Normalized rectangle tuple, or `undefined` when not a valid four-number array
 *
 * @example
 * ```ts
 * parsePDFBox([612, 792, 0, 0]) // [0, 0, 612, 792]
 * ```
 */
export function parsePDFBox(value: PDFObject): PDFBox | undefined {
	if (!Array.isArray(value) || value.length !== 4) return undefined
	const [a, b, c, d] = value
	if (!isFiniteNumber(a) || !isFiniteNumber(b) || !isFiniteNumber(c) || !isFiniteNumber(d)) {
		return undefined
	}
	return [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)]
}
