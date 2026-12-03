import type { PDFBox, PDFJobOperation, PDFJobRefusal, PDFObject } from './types.js'
import { decodeLatin1 } from '@orkestrel/codec'
import { isArray, isFiniteNumber, isNonNegativeInteger, isSafeInteger } from '@orkestrel/contract'
import { PDF_GLYPH_UNICODES, PDF_HEADER_SCAN_BYTES, PDF_JOB_REFUSAL_CODES } from './constants.js'
import { isPDFError } from './errors.js'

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
		!isSafeInteger(first) ||
		!isSafeInteger(last) ||
		!isSafeInteger(size) ||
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
	if (!isArray(value) || value.length !== 4) return undefined
	const [a, b, c, d] = value
	if (!isFiniteNumber(a) || !isFiniteNumber(b) || !isFiniteNumber(c) || !isFiniteNumber(d)) {
		return undefined
	}
	return [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)]
}

/**
 * Parses the `%PDF-M.N` header version from the leading bytes of a PDF file.
 *
 * @param bytes - Leading bytes of the file
 * @returns Version string such as `'1.7'`, or `undefined` when no `%PDF-` header leads the bytes
 *
 * @example
 * ```ts
 * parsePDFHeader(new TextEncoder().encode('%PDF-1.7\n')) // '1.7'
 * ```
 */
export function parsePDFHeader(bytes: Uint8Array): string | undefined {
	const text = decodeLatin1(bytes.subarray(0, Math.min(bytes.length, PDF_HEADER_SCAN_BYTES)))
	const match = /%PDF-(\d+\.\d+)/u.exec(text)
	return match?.[1]
}

/**
 * Parses the last `startxref` byte offset from a trailing window of a PDF file.
 *
 * @param bytes - Trailing bytes of the file
 * @returns Offset the last `startxref ... %%EOF` names, or `undefined` when none is present
 *
 * @example
 * ```ts
 * parsePDFStartXRef(new TextEncoder().encode('startxref\n116\n%%EOF')) // 116
 * ```
 */
export function parsePDFStartXRef(bytes: Uint8Array): number | undefined {
	const text = decodeLatin1(bytes)
	const matches = [...text.matchAll(/startxref\s+(\d+)\s*%%EOF/gu)]
	const last = matches.at(-1)
	if (last === undefined) return undefined
	const offset = Number(last[1])
	return isNonNegativeInteger(offset) && isSafeInteger(offset) ? offset : undefined
}

/**
 * Parses a glyph name into its Unicode code point through the Adobe Glyph List and its `uni` and `u` forms.
 *
 * @remarks
 * Drops a suffix after the first period (`one.oldstyle` reads as `one`), then looks the name up
 * in {@link PDF_GLYPH_UNICODES}. Failing that, `uniXXXX` reads exactly four hexadecimal digits
 * and `uXXXX` through `uXXXXXX` read four to six, outside the surrogate range and up to
 * `U+10FFFF`.
 *
 * @param name - Glyph name from an encoding `/Differences` array or a font program
 * @returns The code point, or `undefined` when the name maps to none
 *
 * @example
 * ```ts
 * parsePDFGlyphName('uni20AC') // 0x20AC
 * ```
 */
export function parsePDFGlyphName(name: string): number | undefined {
	const [base = ''] = name.split('.')
	const listed = PDF_GLYPH_UNICODES.get(base)
	if (listed !== undefined) return listed
	const digits =
		/^uni([0-9A-Fa-f]{4})$/u.exec(base)?.[1] ?? /^u([0-9A-Fa-f]{4,6})$/u.exec(base)?.[1]
	if (digits === undefined) return undefined
	const point = Number.parseInt(digits, 16)
	return point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) ? undefined : point
}

/**
 * Parses a caught failure into a {@link PDFJobRefusal} when it is a deterministic {@link PDFError}.
 *
 * @remarks
 * Answers a `PDFError` whose `code` is one of {@link PDF_JOB_REFUSAL_CODES}. An `ABORT` or `SOURCE`
 * error, any other error, and any non-error answer `undefined`, so the caller rethrows them.
 *
 * @param operation - Operation the failed job requested
 * @param error - Caught failure
 * @returns The refusal, or `undefined` when the failure is not a deterministic refusal
 *
 * @example
 * ```ts
 * parsePDFJobRefusal('count', new PDFError('Encrypted.', { code: 'ENCRYPTED' })) // { operation: 'count', code: 'ENCRYPTED', message: 'Encrypted.' }
 * parsePDFJobRefusal('count', new PDFError('Aborted.', { code: 'ABORT' })) // undefined
 * ```
 */
export function parsePDFJobRefusal(
	operation: PDFJobOperation,
	error: unknown,
): PDFJobRefusal | undefined {
	if (!isPDFError(error)) return undefined
	const code = PDF_JOB_REFUSAL_CODES.find((declared) => declared === error.code)
	return code === undefined ? undefined : { operation, code, message: error.message }
}
