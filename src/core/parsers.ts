import type {
	PDFBox,
	PDFCFFFontData,
	PDFColorSpace,
	PDFContentToken,
	PDFDecodeParms,
	PDFDict,
	PDFIndirectObjectParse,
	PDFMatrix,
	PDFObject,
	PDFRef,
	PDFTrueTypeFontData,
	PDFType1FontData,
	PDFXRefEntry,
} from './types.js'
import { decodeLatin1, decodeUTF8 } from '@orkestrel/codec'
import { isFiniteNumber } from '@orkestrel/contract'
import {
	PDF_CFF_STANDARD_STRINGS,
	PDF_DEFAULT_MAX_OBJECT_DEPTH,
	PDF_HEADER_SCAN_BYTES,
} from './constants.js'
import { PDFError } from './errors.js'
import { isPDFNonNegativeInteger, isPDFDict, isPDFName } from './validators.js'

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
 * Parses the `%PDF-M.N` file header version from the leading bytes of a PDF file.
 *
 * @param bytes - Leading bytes of the PDF file
 * @returns Version string such as `'1.7'`, or `undefined` when no valid header appears in the first 1024 bytes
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
 * Parses the last `startxref` byte offset from a trailing PDF byte window.
 *
 * @param bytes - Trailing bytes from the end of a PDF file
 * @returns Non-negative safe integer byte offset, or `undefined` when absent or malformed
 *
 * @example
 * ```ts
 * parseStartXRef(new TextEncoder().encode('startxref\n128\n%%EOF\n')) // 128
 * ```
 */
export function parseStartXRef(bytes: Uint8Array): number | undefined {
	const text = decodeLatin1(bytes)
	const matches = [...text.matchAll(/startxref\s+(\d+)\s*%%EOF/gu)]
	const last = matches.at(-1)
	if (last === undefined) return undefined
	const offset = Number(last[1])
	return isPDFNonNegativeInteger(offset) ? offset : undefined
}

/**
 * Parses PDF whitespace and `%` comment runs starting at `offset`.
 *
 * @param bytes - Source byte buffer
 * @param offset - Starting byte offset
 * @returns Byte offset of the first non-whitespace, non-comment byte
 *
 * @example
 * ```ts
 * parsePDFTrivia(new TextEncoder().encode('  % c\n42'), 0) // 6
 * ```
 */
export function parsePDFTrivia(bytes: Uint8Array, offset: number): number {
	let pos = offset
	let inComment = false
	for (let step = offset; step < bytes.length; step += 1) {
		const byte = bytes[step] ?? 0
		if (inComment) {
			if (byte === 10 || byte === 13) inComment = false
			pos = step + 1
		} else if (
			byte === 0 ||
			byte === 9 ||
			byte === 10 ||
			byte === 12 ||
			byte === 13 ||
			byte === 32
		) {
			pos = step + 1
		} else if (byte === 37) {
			inComment = true
			pos = step + 1
		} else {
			break
		}
	}
	return pos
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
	const start = parsePDFTrivia(bytes, offset)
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
 * parseHexNibble(65) // 10
 * parseHexNibble(71) // undefined
 * ```
 */
export function parseHexNibble(byte: number): number | undefined {
	if (byte >= 48 && byte <= 57) return byte - 48
	if (byte >= 65 && byte <= 70) return byte - 55
	if (byte >= 97 && byte <= 102) return byte - 87
	return undefined
}

/**
 * Parses a PDF `/Name` token starting at its leading `/` byte.
 *
 * @param bytes - Source byte buffer
 * @param offset - Byte offset of the `/` delimiter
 * @returns Tuple `[nameObject, nextOffset]`
 * @throws {@link PDFError} When a `#XX` hex escape in the name is malformed
 *
 * @example
 * ```ts
 * parsePDFNameToken(new TextEncoder().encode('/A#20B '), 0) // [{ category: 'name', value: 'A B' }, 6]
 * ```
 */
export function parsePDFNameToken(
	bytes: Uint8Array,
	offset: number,
): readonly [value: PDFObject, nextOffset: number] {
	const rawBytes: number[] = []
	let end = offset + 1
	let skip = 0
	for (let step = offset + 1; step < bytes.length; step += 1) {
		if (skip > 0) {
			skip -= 1
			continue
		}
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
		if (b === 35) {
			const hi = parseHexNibble(bytes[step + 1] ?? -1)
			const lo = parseHexNibble(bytes[step + 2] ?? -1)
			if (hi === undefined || lo === undefined) {
				throw new PDFError(`Malformed hex escape in PDF name at offset ${step}.`, {
					code: 'FORMAT',
					context: { offset: step },
				})
			}
			rawBytes.push((hi << 4) | lo)
			skip = 2
			end = step + 3
		} else {
			rawBytes.push(b)
			end = step + 1
		}
	}
	const raw = new Uint8Array(rawBytes)
	const value = decodeUTF8(raw) ?? decodeLatin1(raw)
	return [{ category: 'name', value }, end]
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
		const nibble = parseHexNibble(b)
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
 * @param maxDepth - Maximum nested array/dictionary depth (default {@link PDF_DEFAULT_MAX_OBJECT_DEPTH})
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
	maxDepth = PDF_DEFAULT_MAX_OBJECT_DEPTH,
	depth = 0,
): readonly [value: PDFObject, nextOffset: number] | undefined {
	if (depth > maxDepth) {
		throw new PDFError(`PDF object nesting depth exceeded ${maxDepth}.`, {
			code: 'LIMIT',
			context: { depth, maxDepth },
		})
	}
	const start = parsePDFTrivia(bytes, offset)
	if (start >= bytes.length) return undefined
	const first = bytes[start] ?? 0
	if (first === 47) return parsePDFNameToken(bytes, start)
	if (first === 40) return parsePDFLiteralString(bytes, start)
	if (first === 60 && bytes[start + 1] === 60) {
		const entries = new Map<string, PDFObject>()
		let cursor = start + 2
		let closed = false
		for (let step = 0; step <= bytes.length; step += 1) {
			const next = parsePDFTrivia(bytes, cursor)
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
			const next = parsePDFTrivia(bytes, cursor)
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
 * Parses an indirect PDF object `<id> <gen> obj <value>` starting at `offset`.
 *
 * @param bytes - Source byte buffer starting at the indirect object
 * @param offset - Starting byte offset inside `bytes` (default `0`)
 * @param maxDepth - Maximum nested array/dictionary depth (default {@link PDF_DEFAULT_MAX_OBJECT_DEPTH})
 * @returns Parsed object details including `streamOffset` when followed by `stream`, or `undefined` on truncation
 * @throws {@link PDFError} On malformed object header or syntax
 *
 * @example
 * ```ts
 * parsePDFIndirectObject(new TextEncoder().encode('1 0 obj\n42\nendobj'))?.value // 42
 * ```
 */
export function parsePDFIndirectObject(
	bytes: Uint8Array,
	offset = 0,
	maxDepth = PDF_DEFAULT_MAX_OBJECT_DEPTH,
): PDFIndirectObjectParse | undefined {
	const idTok = parsePDFToken(bytes, offset)
	if (idTok === undefined) return undefined
	const genTok = parsePDFToken(bytes, idTok[1])
	if (genTok === undefined) return undefined
	const objTok = parsePDFToken(bytes, genTok[1])
	if (objTok === undefined) return undefined
	if (!/^\d+$/u.test(idTok[0]) || !/^\d+$/u.test(genTok[0]) || objTok[0] !== 'obj') {
		throw new PDFError(`Invalid indirect object header at offset ${offset}.`, {
			code: 'FORMAT',
			context: { offset },
		})
	}
	const id = Number(idTok[0])
	const generation = Number(genTok[0])
	const parsed = parsePDFValue(bytes, objTok[1], maxDepth, 0)
	if (parsed === undefined) return undefined
	const [value, afterValue] = parsed
	if (isPDFDict(value)) {
		const keywordStart = parsePDFTrivia(bytes, afterValue)
		if (keywordStart >= bytes.length) return undefined
		if (decodeLatin1(bytes.subarray(keywordStart, keywordStart + 6)) === 'stream') {
			const afterKeyword = keywordStart + 6
			if (afterKeyword >= bytes.length) return undefined
			const b0 = bytes[afterKeyword]
			const b1 = bytes[afterKeyword + 1]
			const eolLen = b0 === 13 && b1 === 10 ? 2 : b0 === 10 || b0 === 13 ? 1 : 0
			if (eolLen === 0) {
				if (b0 === 13 && afterKeyword + 1 >= bytes.length) return undefined
				throw new PDFError(`Stream keyword missing line break at offset ${keywordStart}.`, {
					code: 'FORMAT',
					context: { offset: keywordStart },
				})
			}
			const streamOffset = afterKeyword + eolLen
			return { id, generation, value, streamOffset, nextOffset: streamOffset }
		}
	}
	const endTok = parsePDFToken(bytes, afterValue)
	if (endTok === undefined) return undefined
	if (endTok[0] !== 'endobj') {
		throw new PDFError(`Expected "endobj" after object ${id} ${generation}.`, {
			code: 'FORMAT',
			context: { id, generation, token: endTok[0] },
		})
	}
	return { id, generation, value, streamOffset: undefined, nextOffset: endTok[1] }
}

/**
 * Parses a classic PDF `xref` cross-reference table and its following `trailer` dictionary.
 *
 * @param bytes - Buffer starting at the `xref` keyword
 * @param maxDepth - Maximum trailer dictionary nesting depth (default {@link PDF_DEFAULT_MAX_OBJECT_DEPTH})
 * @returns Parsed entries map and trailer dictionary, or `undefined` when the buffer truncates before trailer completion
 * @throws {@link PDFError} When table headers, entries, or trailer syntax are malformed
 *
 * @example
 * ```ts
 * const raw = new TextEncoder().encode('xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 1 >>')
 * parseXRefTable(raw)?.entries.size // 1
 * ```
 */
export function parseXRefTable(
	bytes: Uint8Array,
	maxDepth = PDF_DEFAULT_MAX_OBJECT_DEPTH,
): { readonly entries: ReadonlyMap<number, PDFXRefEntry>; readonly trailer: PDFDict } | undefined {
	const header = parsePDFToken(bytes, 0)
	if (header === undefined) return undefined
	if (header[0] !== 'xref') {
		throw new PDFError(`Expected "xref" table header, received "${header[0]}".`, {
			code: 'FORMAT',
			context: { token: header[0] },
		})
	}
	const entries = new Map<number, PDFXRefEntry>()
	let cursor = header[1]
	let foundTrailer = false
	for (let subsection = 0; subsection <= bytes.length; subsection += 1) {
		const firstTok = parsePDFToken(bytes, cursor)
		if (firstTok === undefined) break
		if (firstTok[0] === 'trailer') {
			cursor = firstTok[1]
			foundTrailer = true
			break
		}
		const countTok = parsePDFToken(bytes, firstTok[1])
		if (countTok === undefined) break
		if (!/^\d+$/u.test(firstTok[0]) || !/^\d+$/u.test(countTok[0])) {
			throw new PDFError(`Malformed xref subsection header "${firstTok[0]} ${countTok[0]}".`, {
				code: 'FORMAT',
			})
		}
		const startId = Number(firstTok[0])
		const count = Number(countTok[0])
		if (!isPDFNonNegativeInteger(startId) || !isPDFNonNegativeInteger(count)) {
			throw new PDFError('XRef subsection range exceeds safe integer bounds.', { code: 'FORMAT' })
		}
		cursor = countTok[1]
		for (let idx = 0; idx < count; idx += 1) {
			const offTok = parsePDFToken(bytes, cursor)
			const genTok = offTok === undefined ? undefined : parsePDFToken(bytes, offTok[1])
			const flagTok = genTok === undefined ? undefined : parsePDFToken(bytes, genTok[1])
			if (offTok === undefined || genTok === undefined || flagTok === undefined) {
				return undefined
			}
			if (!/^\d+$/u.test(offTok[0]) || !/^\d+$/u.test(genTok[0])) {
				throw new PDFError(`Invalid xref entry numbers "${offTok[0]} ${genTok[0]}".`, {
					code: 'FORMAT',
				})
			}
			const value = Number(offTok[0])
			const generation = Number(genTok[0])
			if (!isPDFNonNegativeInteger(value) || !isPDFNonNegativeInteger(generation)) {
				throw new PDFError('XRef entry offset or generation exceeds safe bounds.', {
					code: 'FORMAT',
				})
			}
			if (flagTok[0] !== 'n' && flagTok[0] !== 'f') {
				throw new PDFError(`Invalid xref entry flag "${flagTok[0]}".`, {
					code: 'FORMAT',
					context: { flag: flagTok[0] },
				})
			}
			const id = startId + idx
			if (!entries.has(id)) {
				entries.set(
					id,
					flagTok[0] === 'n'
						? { category: 'inuse', offset: value, generation }
						: { category: 'free', nextFree: value, generation },
				)
			}
			cursor = flagTok[1]
		}
	}
	if (!foundTrailer) return undefined
	const parsedTrailer = parsePDFValue(bytes, cursor, maxDepth, 0)
	if (parsedTrailer === undefined) return undefined
	if (!isPDFDict(parsedTrailer[0])) {
		throw new PDFError('Classic xref trailer is not a PDF dictionary.', { code: 'FORMAT' })
	}
	return { entries, trailer: parsedTrailer[0] }
}

/**
 * Parses an unsigned big-endian integer of `width` bytes (`0 <= width <= 6`) from `bytes`.
 *
 * @param bytes - Source byte buffer
 * @param offset - Starting byte offset
 * @param width - Number of bytes to read
 * @returns Non-negative integer value (`0` when `width === 0`)
 *
 * @example
 * ```ts
 * parseBigEndianUint(new Uint8Array([0x01, 0x02]), 0, 2) // 258
 * ```
 */
export function parseBigEndianUint(bytes: Uint8Array, offset: number, width: number): number {
	let value = 0
	for (let index = 0; index < width; index += 1) {
		value = value * 256 + (bytes[offset + index] ?? 0)
	}
	return value
}

/**
 * Parses decoded PDF 1.5+ `/XRef` cross-reference stream entries using `/W`, `/Size`, and `/Index`.
 *
 * @param dict - `/XRef` stream dictionary
 * @param decoded - Decoded `/XRef` stream payload bytes
 * @returns Map of object numbers to cross-reference entries
 * @throws {@link PDFError} With `FORMAT` when `/W`, `/Size`, `/Index`, or payload length is invalid
 *
 * @example
 * ```ts
 * const dict = new Map<string, PDFObject>([['Size', 1], ['W', [1, 2, 1]]])
 * parseXRefStreamEntries(dict, new Uint8Array([0, 0, 0, 255])).size // 1
 * ```
 */
export function parseXRefStreamEntries(
	dict: PDFDict,
	decoded: Uint8Array,
): ReadonlyMap<number, PDFXRefEntry> {
	const rawW = dict.get('W')
	if (!Array.isArray(rawW) || rawW.length !== 3) {
		throw new PDFError('/XRef stream missing valid 3-element /W array.', { code: 'FORMAT' })
	}
	const [w0, w1, w2] = rawW
	if (
		!isPDFNonNegativeInteger(w0) ||
		!isPDFNonNegativeInteger(w1) ||
		!isPDFNonNegativeInteger(w2) ||
		w0 > 6 ||
		w1 > 6 ||
		w2 > 6 ||
		w0 + w1 + w2 === 0
	) {
		throw new PDFError('/XRef stream /W widths are invalid.', { code: 'FORMAT' })
	}
	const sizeVal = dict.get('Size')
	if (!isPDFNonNegativeInteger(sizeVal)) {
		throw new PDFError('/XRef stream missing valid /Size.', { code: 'FORMAT' })
	}
	const rawIndex = dict.get('Index')
	if (rawIndex !== undefined && (!Array.isArray(rawIndex) || rawIndex.length % 2 !== 0)) {
		throw new PDFError('/XRef stream /Index must have an even number of entries.', {
			code: 'FORMAT',
		})
	}
	const indexArr: readonly number[] =
		rawIndex === undefined
			? [0, sizeVal]
			: rawIndex.map((entry) => {
					if (!isPDFNonNegativeInteger(entry)) {
						throw new PDFError('/XRef stream /Index contains invalid integer.', { code: 'FORMAT' })
					}
					return entry
				})
	const entryWidth = w0 + w1 + w2
	const entries = new Map<number, PDFXRefEntry>()
	let cursor = 0
	for (let pair = 0; pair < indexArr.length; pair += 2) {
		const firstId = indexArr[pair] ?? 0
		const count = indexArr[pair + 1] ?? 0
		if (cursor + count * entryWidth > decoded.length) {
			throw new PDFError('/XRef stream data shorter than declared /Index entries.', {
				code: 'FORMAT',
				context: { expected: cursor + count * entryWidth, actual: decoded.length },
			})
		}
		for (let offsetIdx = 0; offsetIdx < count; offsetIdx += 1) {
			const id = firstId + offsetIdx
			const entryType = w0 === 0 ? 1 : parseBigEndianUint(decoded, cursor, w0)
			const f1 = parseBigEndianUint(decoded, cursor + w0, w1)
			const f2 = parseBigEndianUint(decoded, cursor + w0 + w1, w2)
			cursor += entryWidth
			if (!entries.has(id)) {
				if (entryType === 0) {
					entries.set(id, { category: 'free', nextFree: f1, generation: f2 })
				} else if (entryType === 1) {
					entries.set(id, { category: 'inuse', offset: f1, generation: f2 })
				} else if (entryType === 2) {
					entries.set(id, { category: 'compressed', streamId: f1, index: f2 })
				}
			}
		}
	}
	return entries
}

/**
 * Parses `/ObjStm` header object-number/offset pairs and slices each embedded object payload.
 *
 * @param bytes - Decoded `/ObjStm` stream payload bytes
 * @param count - Declared `/N` object count
 * @param first - Declared `/First` byte offset of object 0
 * @returns Map from object id to its raw slice inside `bytes`
 * @throws {@link PDFError} With `FORMAT` when `/N`, `/First`, or header offsets are invalid
 *
 * @example
 * ```ts
 * const stm = new TextEncoder().encode('10 0 11 2 4299')
 * parseObjStmSlices(stm, 2, 9).get(10) // Uint8Array [52, 50]
 * ```
 */
export function parseObjStmSlices(
	bytes: Uint8Array,
	count: number,
	first: number,
): ReadonlyMap<number, Uint8Array<ArrayBuffer>> {
	if (!isPDFNonNegativeInteger(count) || !isPDFNonNegativeInteger(first) || first > bytes.length) {
		throw new PDFError('/ObjStm /N or /First header bounds are invalid.', {
			code: 'FORMAT',
			context: { count, first, length: bytes.length },
		})
	}
	const pairs: Array<readonly [id: number, start: number]> = []
	let cursor = 0
	for (let index = 0; index < count; index += 1) {
		const idTok = parsePDFToken(bytes, cursor)
		const offTok = idTok === undefined ? undefined : parsePDFToken(bytes, idTok[1])
		if (idTok === undefined || offTok === undefined) {
			throw new PDFError('/ObjStm header ended before declared /N pairs.', { code: 'FORMAT' })
		}
		if (!/^\d+$/u.test(idTok[0]) || !/^\d+$/u.test(offTok[0])) {
			throw new PDFError('/ObjStm header contains non-integer entry.', { code: 'FORMAT' })
		}
		const id = Number(idTok[0])
		const relOffset = Number(offTok[0])
		if (!isPDFNonNegativeInteger(id) || !isPDFNonNegativeInteger(relOffset)) {
			throw new PDFError('/ObjStm header entry exceeds safe bounds.', { code: 'FORMAT' })
		}
		if (first + relOffset > bytes.length) {
			throw new PDFError('/ObjStm entry offset runs past stream length.', {
				code: 'FORMAT',
				context: { id, relOffset, first, length: bytes.length },
			})
		}
		pairs.push([id, first + relOffset])
		cursor = offTok[1]
	}
	const slices = new Map<number, Uint8Array<ArrayBuffer>>()
	for (let index = 0; index < pairs.length; index += 1) {
		const entry = pairs[index]
		if (entry === undefined) continue
		const [id, start] = entry
		const end = index + 1 < pairs.length ? (pairs[index + 1]?.[1] ?? bytes.length) : bytes.length
		if (end < start) {
			throw new PDFError('/ObjStm offsets are not non-decreasing.', { code: 'FORMAT' })
		}
		slices.set(id, new Uint8Array(bytes.subarray(start, end)))
	}
	return slices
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

/**
 * Parses a stream `/DecodeParms` dictionary into {@link PDFDecodeParms}.
 *
 * @param value - Resolved `/DecodeParms` object
 * @returns Parsed parameters, or `undefined` when `value` is `null` or `undefined`
 * @throws {@link PDFError} With `FORMAT` when `value` is neither absent, `null`, nor a dictionary
 *
 * @example
 * ```ts
 * parseDecodeParms(new Map([['Predictor', 12], ['Colors', 3]])) // { predictor: 12, colors: 3 }
 * ```
 */
export function parseDecodeParms(value: PDFObject | undefined): PDFDecodeParms | undefined {
	if (value === undefined || value === null) return undefined
	if (!isPDFDict(value)) {
		throw new PDFError('Stream /DecodeParms entry must be a dictionary or null.', {
			code: 'FORMAT',
		})
	}
	const predictor = value.get('Predictor')
	const colors = value.get('Colors')
	const bitsPerComponent = value.get('BitsPerComponent')
	const columns = value.get('Columns')
	const earlyChange = value.get('EarlyChange')
	return {
		...(isFiniteNumber(predictor) ? { predictor } : {}),
		...(isFiniteNumber(colors) ? { colors } : {}),
		...(isFiniteNumber(bitsPerComponent) ? { bitsPerComponent } : {}),
		...(isFiniteNumber(columns) ? { columns } : {}),
		...(isFiniteNumber(earlyChange) ? { earlyChange } : {}),
	}
}

/**
 * Parses a hex-encoded UTF-16BE string from a `/ToUnicode` CMap into a JavaScript string.
 *
 * @param hex - Hexadecimal digits without angle brackets
 * @returns Decoded Unicode text
 *
 * @example
 * ```ts
 * parsePDFToUnicodeHex('00410042') // 'AB'
 * ```
 */
export function parsePDFToUnicodeHex(hex: string): string {
	const units: number[] = []
	for (let index = 0; index + 3 < hex.length; index += 4) {
		units.push(Number.parseInt(hex.slice(index, index + 4), 16))
	}
	if (units.length === 0 && hex.length > 0) {
		return String.fromCharCode(Number.parseInt(hex, 16))
	}
	return String.fromCharCode(...units)
}

/**
 * Parses a PDF `/ToUnicode` CMap stream into a map from character/CID codes to Unicode strings.
 *
 * @param bytes - Decoded `/ToUnicode` CMap stream bytes
 * @returns Map from numeric code to mapped Unicode string
 *
 * @example
 * ```ts
 * parsePDFToUnicodeCMap(new TextEncoder().encode('beginbfchar\n<0003> <0020>\nendbfchar')).get(3) // ' '
 * ```
 */
export function parsePDFToUnicodeCMap(bytes: Uint8Array): ReadonlyMap<number, string> {
	const text = decodeLatin1(bytes)
	const map = new Map<number, string>()
	for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/gu)) {
		const body = block[1] ?? ''
		for (const pair of body.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/gu)) {
			const code = Number.parseInt(pair[1] ?? '0', 16)
			map.set(code, parsePDFToUnicodeHex(pair[2] ?? ''))
		}
	}
	for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/gu)) {
		const body = block[1] ?? ''
		for (const line of body.split(/\r\n|\r|\n/u)) {
			const direct = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/u.exec(line)
			if (direct !== null) {
				const start = Number.parseInt(direct[1] ?? '0', 16)
				const end = Number.parseInt(direct[2] ?? '0', 16)
				const dstHex = direct[3] ?? '0000'
				const base = Number.parseInt(dstHex, 16)
				const span = Math.min(4096, end - start)
				for (let offset = 0; offset <= span; offset += 1) {
					map.set(start + offset, String.fromCodePoint(base + offset))
				}
				continue
			}
			const arr = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([\s\S]*?)\]/u.exec(line)
			if (arr !== null) {
				const start = Number.parseInt(arr[1] ?? '0', 16)
				const end = Number.parseInt(arr[2] ?? '0', 16)
				const entries = [...(arr[3] ?? '').matchAll(/<([0-9A-Fa-f]+)>/gu)]
				const count = Math.min(entries.length, end - start + 1)
				for (let offset = 0; offset < count; offset += 1) {
					const hex = entries[offset]?.[1]
					if (hex !== undefined) map.set(start + offset, parsePDFToUnicodeHex(hex))
				}
			}
		}
	}
	return map
}

/**
 * Parses a PDF content stream array literal `[...]` starting at `[` into content tokens.
 *
 * @param bytes - Content stream bytes
 * @param offset - Offset of opening `[`
 * @returns Tuple `[arrayToken, nextOffset]`, or `undefined` when truncated
 *
 * @example
 * ```ts
 * parsePDFContentArray(new TextEncoder().encode('[1 (a)]'), 0)?.[0].category // 'array'
 * ```
 */
export function parsePDFContentArray(
	bytes: Uint8Array,
	offset: number,
): readonly [token: PDFContentToken, nextOffset: number] | undefined {
	const items: PDFContentToken[] = []
	let cursor = offset + 1
	let closed = false
	for (let step = 0; step <= bytes.length; step += 1) {
		const next = parsePDFTrivia(bytes, cursor)
		if (next >= bytes.length) break
		const ch = bytes[next] ?? 0
		if (ch === 93) {
			cursor = next + 1
			closed = true
			break
		}
		if (ch === 40) {
			const str = parsePDFLiteralString(bytes, next)
			if (str === undefined) break
			items.push({ category: 'bytes', value: str[0] })
			cursor = str[1]
		} else if (ch === 60 && bytes[next + 1] !== 60) {
			const hex = parsePDFHexString(bytes, next)
			if (hex === undefined) break
			items.push({ category: 'bytes', value: hex[0] })
			cursor = hex[1]
		} else if (ch === 47) {
			const name = parsePDFNameToken(bytes, next)
			if (isPDFName(name[0])) items.push({ category: 'name', value: name[0].value })
			cursor = name[1]
		} else if (ch === 91) {
			const nested = parsePDFContentArray(bytes, next)
			if (nested === undefined) break
			items.push(nested[0])
			cursor = nested[1]
		} else {
			const tok = parsePDFToken(bytes, next)
			if (tok === undefined) break
			if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(tok[0])) {
				items.push({ category: 'number', value: Number(tok[0]) })
			} else {
				items.push({ category: 'op', value: tok[0] })
			}
			cursor = tok[1]
		}
	}
	return closed ? [{ category: 'array', value: items }, cursor] : undefined
}

/**
 * Parses an inline image `BI ... ID <raw> EI` block starting immediately after `BI`.
 *
 * @param bytes - Content stream bytes
 * @param offset - Offset immediately after the `BI` token
 * @returns Tuple `[inlineImageToken, nextOffset]`, or `undefined` when malformed
 *
 * @example
 * ```ts
 * parsePDFInlineImage(new TextEncoder().encode(' /W 1 /H 1 /BPC 8 /CS /G ID \x00\nEI'), 0)?.[0].category // 'inline-image'
 * ```
 */
export function parsePDFInlineImage(
	bytes: Uint8Array,
	offset: number,
): readonly [token: PDFContentToken, nextOffset: number] | undefined {
	const rawDict = new Map<string, PDFObject>()
	let cursor = offset
	let sawId = false
	for (let step = 0; step < 64; step += 1) {
		const next = parsePDFTrivia(bytes, cursor)
		if (next >= bytes.length) break
		if (
			bytes[next] === 73 &&
			bytes[next + 1] === 68 &&
			(next + 2 >= bytes.length ||
				bytes[next + 2] === 0 ||
				bytes[next + 2] === 9 ||
				bytes[next + 2] === 10 ||
				bytes[next + 2] === 12 ||
				bytes[next + 2] === 13 ||
				bytes[next + 2] === 32)
		) {
			cursor = next + 2
			sawId = true
			break
		}
		const parsedKey = parsePDFValue(bytes, next, 8, 0)
		if (parsedKey === undefined || !isPDFName(parsedKey[0])) break
		const parsedVal = parsePDFValue(bytes, parsedKey[1], 8, 0)
		if (parsedVal === undefined) break
		rawDict.set(parsedKey[0].value, parsedVal[0])
		cursor = parsedVal[1]
	}
	if (!sawId) return undefined
	const dataStart = cursor < bytes.length ? cursor + 1 : cursor
	const keyMap: Readonly<Record<string, string>> = {
		BPC: 'BitsPerComponent',
		CS: 'ColorSpace',
		D: 'Decode',
		DP: 'DecodeParms',
		F: 'Filter',
		H: 'Height',
		IM: 'ImageMask',
		I: 'Interpolate',
		W: 'Width',
	}
	const valMap: Readonly<Record<string, string>> = {
		G: 'DeviceGray',
		RGB: 'DeviceRGB',
		CMYK: 'DeviceCMYK',
		I: 'Indexed',
		AHx: 'ASCIIHexDecode',
		A85: 'ASCII85Decode',
		LZW: 'LZWDecode',
		Fl: 'FlateDecode',
		DCT: 'DCTDecode',
	}
	const normalized = new Map<string, PDFObject>()
	for (const [key, value] of rawDict) {
		const mappedKey = keyMap[key] ?? key
		const mappedVal = isPDFName(value)
			? { category: 'name' as const, value: valMap[value.value] ?? value.value }
			: Array.isArray(value)
				? value.map((entry) =>
						isPDFName(entry)
							? { category: 'name' as const, value: valMap[entry.value] ?? entry.value }
							: entry,
					)
				: value
		normalized.set(mappedKey, mappedVal)
	}
	let end = bytes.length
	let afterEnd = bytes.length
	for (let pos = dataStart; pos + 2 <= bytes.length; pos += 1) {
		const prev = pos > dataStart ? (bytes[pos - 1] ?? 0) : 32
		const prevIsWs =
			prev === 0 || prev === 9 || prev === 10 || prev === 12 || prev === 13 || prev === 32
		if (prevIsWs && bytes[pos] === 69 && bytes[pos + 1] === 73) {
			const next = pos + 2 < bytes.length ? (bytes[pos + 2] ?? 32) : 32
			const nextIsDelimOrWs =
				next === 0 ||
				next === 9 ||
				next === 10 ||
				next === 12 ||
				next === 13 ||
				next === 32 ||
				next === 47 ||
				next === 60 ||
				next === 91 ||
				next === 40
			if (nextIsDelimOrWs) {
				end = pos > dataStart ? pos - 1 : pos
				afterEnd = pos + 2
				break
			}
		}
	}
	const raw = new Uint8Array(bytes.subarray(dataStart, end))
	return [{ category: 'inline-image', dict: normalized, raw }, afterEnd]
}

/**
 * Parses a PDF content stream buffer into a sequence of {@link PDFContentToken} items.
 *
 * @param bytes - Decoded content stream bytes
 * @returns Ordered array of operand and operator tokens
 *
 * @example
 * ```ts
 * parsePDFContentTokens(new TextEncoder().encode('q 1 0 0 1 0 0 cm Q')).length // 9
 * ```
 */
export function parsePDFContentTokens(bytes: Uint8Array): readonly PDFContentToken[] {
	const tokens: PDFContentToken[] = []
	let cursor = 0
	for (let step = 0; step <= bytes.length; step += 1) {
		const start = parsePDFTrivia(bytes, cursor)
		if (start >= bytes.length) break
		const b = bytes[start] ?? 0
		if (b === 40) {
			const str = parsePDFLiteralString(bytes, start)
			if (str === undefined) break
			tokens.push({ category: 'bytes', value: str[0] })
			cursor = str[1]
		} else if (b === 60 && bytes[start + 1] === 60) {
			const dict = parsePDFValue(bytes, start, 16, 0)
			if (dict === undefined) break
			if (isPDFDict(dict[0])) tokens.push({ category: 'dict', value: dict[0] })
			cursor = dict[1]
		} else if (b === 60) {
			const hex = parsePDFHexString(bytes, start)
			if (hex === undefined) break
			tokens.push({ category: 'bytes', value: hex[0] })
			cursor = hex[1]
		} else if (b === 91) {
			const arr = parsePDFContentArray(bytes, start)
			if (arr === undefined) break
			tokens.push(arr[0])
			cursor = arr[1]
		} else if (b === 47) {
			const name = parsePDFNameToken(bytes, start)
			if (isPDFName(name[0])) tokens.push({ category: 'name', value: name[0].value })
			cursor = name[1]
		} else {
			const tok = parsePDFToken(bytes, start)
			if (tok === undefined) break
			const word = tok[0]
			if (word === 'BI') {
				const inline = parsePDFInlineImage(bytes, tok[1])
				if (inline !== undefined) {
					tokens.push(inline[0])
					cursor = inline[1]
					continue
				}
			}
			if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(word)) {
				tokens.push({ category: 'number', value: Number(word) })
			} else {
				tokens.push({ category: 'op', value: word })
			}
			cursor = tok[1]
		}
	}
	return tokens
}

/**
 * Parses a resolved PDF `/ColorSpace` entry into a {@link PDFColorSpace}.
 *
 * @param value - ColorSpace object (name or array)
 * @param resolveBytes - Optional decoder for `/Indexed` lookup stream
 * @returns Normalized {@link PDFColorSpace}, defaulting to `rgb` when unrecognized
 *
 * @example
 * ```ts
 * parsePDFColorSpace({ category: 'name', value: 'DeviceGray' }) // { category: 'gray' }
 * ```
 */
export function parsePDFColorSpace(
	value: PDFObject | undefined,
	decodeLookup?: (stream: {
		readonly category: 'stream'
		readonly dict: PDFDict
		readonly raw: Uint8Array<ArrayBuffer>
	}) => Uint8Array<ArrayBuffer>,
): PDFColorSpace {
	if (isPDFName(value)) {
		if (value.value === 'DeviceGray' || value.value === 'CalGray' || value.value === 'G') {
			return { category: 'gray' }
		}
		if (value.value === 'DeviceCMYK' || value.value === 'CMYK') {
			return { category: 'cmyk' }
		}
		return { category: 'rgb' }
	}
	if (Array.isArray(value) && value.length > 0 && isPDFName(value[0])) {
		const head = value[0].value
		if (head === 'CalGray') return { category: 'gray' }
		if (head === 'CalRGB') return { category: 'rgb' }
		if (head === 'ICCBased') {
			const profile = value[1]
			if (
				profile !== undefined &&
				profile !== null &&
				typeof profile === 'object' &&
				'category' in profile &&
				profile.category === 'stream'
			) {
				const n = profile.dict.get('N')
				if (n === 1) return { category: 'gray' }
				if (n === 4) return { category: 'cmyk' }
				const alt = profile.dict.get('Alternate')
				if (alt !== undefined) return parsePDFColorSpace(alt, decodeLookup)
			}
			return { category: 'rgb' }
		}
		if (head === 'Indexed' || head === 'I') {
			const base = parsePDFColorSpace(value[1], decodeLookup)
			const hival = isFiniteNumber(value[2])
				? Math.max(0, Math.min(255, Math.floor(value[2])))
				: 255
			const rawLookup = value[3]
			const lookup =
				rawLookup instanceof Uint8Array
					? new Uint8Array(rawLookup)
					: rawLookup !== undefined &&
						  rawLookup !== null &&
						  typeof rawLookup === 'object' &&
						  'category' in rawLookup &&
						  rawLookup.category === 'stream' &&
						  decodeLookup !== undefined
						? decodeLookup(rawLookup)
						: new Uint8Array(0)
			return { category: 'indexed', base, hival, lookup }
		}
		if (head === 'Separation' || head === 'DeviceN') {
			return parsePDFColorSpace(value[2], decodeLookup)
		}
	}
	return { category: 'rgb' }
}

/**
 * Parses a CFF `INDEX` structure starting at `offset` into slices and the next byte offset.
 *
 * @param bytes - CFF table bytes
 * @param offset - Starting byte offset of the INDEX
 * @returns Tuple `[items, nextOffset]`, or `undefined` when out of bounds
 *
 * @example
 * ```ts
 * parsePDFCFFIndex(new Uint8Array([0, 0]), 0)?.[1] // 2
 * ```
 */
export function parsePDFCFFIndex(
	bytes: Uint8Array,
	offset: number,
): readonly [items: ReadonlyArray<Uint8Array<ArrayBuffer>>, nextOffset: number] | undefined {
	if (offset + 2 > bytes.length) return undefined
	const count = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
	if (count === 0) return [[], offset + 2]
	if (offset + 3 > bytes.length) return undefined
	const offSize = bytes[offset + 2] ?? 0
	if (offSize < 1 || offSize > 4) return undefined
	const tableStart = offset + 3
	const dataStart = tableStart + (count + 1) * offSize - 1
	if (tableStart + (count + 1) * offSize > bytes.length) return undefined
	const offsets: number[] = []
	for (let index = 0; index <= count; index += 1) {
		offsets.push(parseBigEndianUint(bytes, tableStart + index * offSize, offSize))
	}
	const items: Array<Uint8Array<ArrayBuffer>> = []
	for (let index = 0; index < count; index += 1) {
		const start = dataStart + (offsets[index] ?? 1)
		const end = dataStart + (offsets[index + 1] ?? 1)
		if (end < start || end > bytes.length) return undefined
		items.push(new Uint8Array(bytes.subarray(start, end)))
	}
	const lastOff = offsets[count] ?? 1
	return [items, dataStart + lastOff]
}

/**
 * Parses a CFF DICT byte slice into operator-keyed numeric operand arrays.
 *
 * @param bytes - CFF Top DICT or Private DICT bytes
 * @returns Map from DICT operator key (`b0` or `(12 << 8) | b1`) to operand list
 *
 * @example
 * ```ts
 * parsePDFCFFDict(new Uint8Array([139, 17])).get(17)?.[0] // 0
 * ```
 */
export function parsePDFCFFDict(bytes: Uint8Array): ReadonlyMap<number, readonly number[]> {
	const dict = new Map<number, readonly number[]>()
	const stack: number[] = []
	let cursor = 0
	for (let step = 0; step < bytes.length; step += 1) {
		if (cursor >= bytes.length) break
		const b0 = bytes[cursor] ?? 0
		if (b0 <= 21) {
			if (b0 === 12 && cursor + 1 < bytes.length) {
				const b1 = bytes[cursor + 1] ?? 0
				dict.set((12 << 8) | b1, [...stack])
				cursor += 2
			} else {
				dict.set(b0, [...stack])
				cursor += 1
			}
			stack.length = 0
		} else if (b0 === 28 && cursor + 2 < bytes.length) {
			const raw = ((bytes[cursor + 1] ?? 0) << 8) | (bytes[cursor + 2] ?? 0)
			stack.push(raw >= 0x8000 ? raw - 0x10000 : raw)
			cursor += 3
		} else if (b0 === 29 && cursor + 4 < bytes.length) {
			const raw =
				((bytes[cursor + 1] ?? 0) << 24) |
				((bytes[cursor + 2] ?? 0) << 16) |
				((bytes[cursor + 3] ?? 0) << 8) |
				(bytes[cursor + 4] ?? 0)
			stack.push(raw | 0)
			cursor += 5
		} else if (b0 === 30) {
			// BCD real number terminated by 0xf nibble
			const chars: string[] = []
			let pos = cursor + 1
			let done = false
			const nibs = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'E', 'E-', '', '-', '']
			for (let j = 0; j < 64 && pos < bytes.length && !done; j += 1) {
				const byte = bytes[pos] ?? 0xff
				pos += 1
				const hi = byte >>> 4
				const lo = byte & 0x0f
				if (hi === 0x0f) {
					done = true
				} else {
					chars.push(nibs[hi] ?? '')
					if (lo === 0x0f) done = true
					else chars.push(nibs[lo] ?? '')
				}
			}
			stack.push(Number(chars.join('')) || 0)
			cursor = pos
		} else if (b0 >= 32 && b0 <= 246) {
			stack.push(b0 - 139)
			cursor += 1
		} else if (b0 >= 247 && b0 <= 250 && cursor + 1 < bytes.length) {
			stack.push((b0 - 247) * 256 + (bytes[cursor + 1] ?? 0) + 108)
			cursor += 2
		} else if (b0 >= 251 && b0 <= 254 && cursor + 1 < bytes.length) {
			stack.push(-(b0 - 251) * 256 - (bytes[cursor + 1] ?? 0) - 108)
			cursor += 2
		} else {
			cursor += 1
		}
	}
	return dict
}

/**
 * Parses a CFF SID to its glyph name using standard strings plus custom String INDEX entries.
 *
 * @param sid - CFF String ID
 * @param strings - Custom String INDEX decoded strings
 * @returns Glyph name string
 *
 * @example
 * ```ts
 * parsePDFCFFString(34, []) // 'A'
 * ```
 */
export function parsePDFCFFString(sid: number, strings: readonly string[]): string {
	if (sid < PDF_CFF_STANDARD_STRINGS.length) return PDF_CFF_STANDARD_STRINGS[sid] ?? '.notdef'
	return strings[sid - PDF_CFF_STANDARD_STRINGS.length] ?? '.notdef'
}

/**
 * Parses a Compact Font Format (CFF) font table into charstrings, subroutines, and encodings.
 *
 * @param cff - Raw CFF or `/FontFile3` Type1C/CIDFontType0C byte stream
 * @returns Parsed {@link PDFCFFFontData}, or `undefined` when malformed
 *
 * @example
 * ```ts
 * parsePDFCFFFont(new Uint8Array([0, 0])) // undefined
 * ```
 */
export function parsePDFCFFFont(cff: Uint8Array): PDFCFFFontData | undefined {
	if (cff.length < 4) return undefined
	const hdrSize = cff[2] ?? 4
	const nameIdx = parsePDFCFFIndex(cff, hdrSize)
	if (nameIdx === undefined) return undefined
	const topIdx = parsePDFCFFIndex(cff, nameIdx[1])
	if (topIdx === undefined || topIdx[0].length === 0) return undefined
	const strIdx = parsePDFCFFIndex(cff, topIdx[1])
	if (strIdx === undefined) return undefined
	const gsubrIdx = parsePDFCFFIndex(cff, strIdx[1])
	if (gsubrIdx === undefined) return undefined
	const customStrings = strIdx[0].map((slice) => decodeLatin1(slice))
	const topDict = parsePDFCFFDict(topIdx[0][0] ?? new Uint8Array(0))
	const charStringsOff = topDict.get(17)?.[0]
	if (charStringsOff === undefined || charStringsOff <= 0) return undefined
	const charIdx = parsePDFCFFIndex(cff, charStringsOff)
	if (charIdx === undefined) return undefined
	const charStrings = charIdx[0]
	const glyphCount = charStrings.length
	const matrixVals = topDict.get((12 << 8) | 7)
	const fontMatrix: PDFMatrix =
		matrixVals !== undefined && matrixVals.length >= 6
			? [
					matrixVals[0] ?? 0.001,
					matrixVals[1] ?? 0,
					matrixVals[2] ?? 0,
					matrixVals[3] ?? 0.001,
					matrixVals[4] ?? 0,
					matrixVals[5] ?? 0,
				]
			: [0.001, 0, 0, 0.001, 0, 0]

	const privEntry = topDict.get(18)
	const privSize = privEntry?.[0] ?? 0
	const privOff = privEntry?.[1] ?? 0
	const privDict =
		privSize > 0 && privOff > 0 && privOff + privSize <= cff.length
			? parsePDFCFFDict(cff.subarray(privOff, privOff + privSize))
			: new Map<number, readonly number[]>()
	const subrRel = privDict.get(19)?.[0] ?? 0
	const localSubrs =
		subrRel > 0 && privOff + subrRel < cff.length
			? (parsePDFCFFIndex(cff, privOff + subrRel)?.[0] ?? [])
			: []
	const defaultWidthX = privDict.get(20)?.[0] ?? 0
	const nominalWidthX = privDict.get(21)?.[0] ?? 0

	// Parse Charset for name -> GID
	const nameToGid = new Map<string, number>([['.notdef', 0]])
	const charsetOff = topDict.get(15)?.[0] ?? 0
	if (charsetOff > 2 && charsetOff < cff.length) {
		const fmt = cff[charsetOff] ?? 0
		if (fmt === 0) {
			for (
				let gid = 1;
				gid < glyphCount && charsetOff + 1 + (gid - 1) * 2 + 2 <= cff.length;
				gid += 1
			) {
				const sid =
					((cff[charsetOff + 1 + (gid - 1) * 2] ?? 0) << 8) |
					(cff[charsetOff + 2 + (gid - 1) * 2] ?? 0)
				nameToGid.set(parsePDFCFFString(sid, customStrings), gid)
			}
		} else if (fmt === 1 || fmt === 2) {
			const entrySize = fmt === 1 ? 3 : 4
			let pos = charsetOff + 1
			let gid = 1
			for (
				let step = 0;
				step < glyphCount && gid < glyphCount && pos + entrySize <= cff.length;
				step += 1
			) {
				const firstSid = ((cff[pos] ?? 0) << 8) | (cff[pos + 1] ?? 0)
				const nLeft =
					fmt === 1 ? (cff[pos + 2] ?? 0) : ((cff[pos + 2] ?? 0) << 8) | (cff[pos + 3] ?? 0)
				pos += entrySize
				for (let k = 0; k <= nLeft && gid < glyphCount; k += 1) {
					nameToGid.set(parsePDFCFFString(firstSid + k, customStrings), gid)
					gid += 1
				}
			}
		}
	}

	// Parse CFF internal Encoding
	const codeToGid = new Map<number, number>()
	const encOff = topDict.get(16)?.[0] ?? 0
	if (encOff > 1 && encOff < cff.length) {
		const fmt = (cff[encOff] ?? 0) & 0x7f
		if (fmt === 0) {
			const nCodes = cff[encOff + 1] ?? 0
			for (let i = 0; i < nCodes && encOff + 2 + i < cff.length; i += 1) {
				codeToGid.set(cff[encOff + 2 + i] ?? 0, i + 1)
			}
		} else if (fmt === 1) {
			const nRanges = cff[encOff + 1] ?? 0
			let gid = 1
			for (let r = 0; r < nRanges && encOff + 2 + r * 2 + 2 <= cff.length; r += 1) {
				const first = cff[encOff + 2 + r * 2] ?? 0
				const nLeft = cff[encOff + 3 + r * 2] ?? 0
				for (let k = 0; k <= nLeft; k += 1) {
					codeToGid.set(first + k, gid)
					gid += 1
				}
			}
		}
	}

	// CID-keyed FDArray & FDSelect
	const fdPrivates: Array<{
		readonly localSubrs: ReadonlyArray<Uint8Array<ArrayBuffer>>
		readonly defaultWidthX: number
		readonly nominalWidthX: number
	}> = []
	const fdArrayOff = topDict.get((12 << 8) | 36)?.[0]
	if (fdArrayOff !== undefined && fdArrayOff > 0) {
		const fdIdx = parsePDFCFFIndex(cff, fdArrayOff)
		if (fdIdx !== undefined) {
			for (const fdBytes of fdIdx[0]) {
				const fdDict = parsePDFCFFDict(fdBytes)
				const fPriv = fdDict.get(18)
				const fSize = fPriv?.[0] ?? 0
				const fOff = fPriv?.[1] ?? 0
				const fpDict =
					fSize > 0 && fOff > 0 && fOff + fSize <= cff.length
						? parsePDFCFFDict(cff.subarray(fOff, fOff + fSize))
						: new Map<number, readonly number[]>()
				const fSubrRel = fpDict.get(19)?.[0] ?? 0
				const fSubrs =
					fSubrRel > 0 && fOff + fSubrRel < cff.length
						? (parsePDFCFFIndex(cff, fOff + fSubrRel)?.[0] ?? [])
						: []
				fdPrivates.push({
					localSubrs: fSubrs,
					defaultWidthX: fpDict.get(20)?.[0] ?? 0,
					nominalWidthX: fpDict.get(21)?.[0] ?? 0,
				})
			}
		}
	}
	const fdSelectMap = new Map<number, number>()
	const fdSelectOff = topDict.get((12 << 8) | 37)?.[0]
	if (fdSelectOff !== undefined && fdSelectOff > 0 && fdSelectOff < cff.length) {
		const fmt = cff[fdSelectOff] ?? 0
		if (fmt === 0) {
			for (let gid = 0; gid < glyphCount && fdSelectOff + 1 + gid < cff.length; gid += 1) {
				fdSelectMap.set(gid, cff[fdSelectOff + 1 + gid] ?? 0)
			}
		} else if (fmt === 3 && fdSelectOff + 3 <= cff.length) {
			const nRanges = ((cff[fdSelectOff + 1] ?? 0) << 8) | (cff[fdSelectOff + 2] ?? 0)
			for (let r = 0; r < nRanges && fdSelectOff + 3 + r * 3 + 5 <= cff.length; r += 1) {
				const base = fdSelectOff + 3 + r * 3
				const firstGid = ((cff[base] ?? 0) << 8) | (cff[base + 1] ?? 0)
				const fd = cff[base + 2] ?? 0
				const nextGid = ((cff[base + 3] ?? 0) << 8) | (cff[base + 4] ?? 0)
				for (let gid = firstGid; gid < nextGid; gid += 1) {
					fdSelectMap.set(gid, fd)
				}
			}
		}
	}

	return {
		cff: new Uint8Array(cff),
		glyphCount,
		charStrings,
		globalSubrs: gsubrIdx[0],
		localSubrs,
		defaultWidthX,
		nominalWidthX,
		fontMatrix,
		nameToGid,
		codeToGid,
		fdPrivates,
		...(fdSelectMap.size > 0 ? { fdSelect: fdSelectMap } : {}),
	}
}

/**
 * Decrypts PostScript Type 1 `eexec` or charstring cipher bytes using the standard R=55665/4330 key.
 *
 * @param bytes - Encrypted byte buffer
 * @param initialKey - Initial 16-bit cipher key (`55665` for eexec, `4330` for charstrings)
 * @param skipBytes - Leading random salt bytes to discard (for example `4`)
 * @returns Decrypted byte payload
 *
 * @example
 * ```ts
 * parsePDFType1Cipher(new Uint8Array([0, 0, 0, 0]), 4330, 4).length // 0
 * ```
 */
export function parsePDFType1Cipher(
	bytes: Uint8Array,
	initialKey: number,
	skipBytes: number,
): Uint8Array<ArrayBuffer> {
	if (bytes.length <= skipBytes) return new Uint8Array(0)
	const out = new Uint8Array(bytes.length - skipBytes)
	let key = initialKey
	for (let index = 0; index < bytes.length; index += 1) {
		const cipher = bytes[index] ?? 0
		const plain = cipher ^ (key >>> 8)
		key = ((cipher + key) * 52845 + 22719) & 0xffff
		if (index >= skipBytes) out[index - skipBytes] = plain
	}
	return out
}

/**
 * Parses hexadecimal digits from `bytes` (skipping whitespace) into raw decoded bytes.
 *
 * @param bytes - ASCII hex byte slice
 * @returns Decoded byte array
 *
 * @example
 * ```ts
 * parsePDFHexBytes(new TextEncoder().encode('41 42')) // Uint8Array [65, 66]
 * ```
 */
export function parsePDFHexBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
	const hexChars = decodeLatin1(bytes).replace(/[^0-9A-Fa-f]/gu, '')
	const out = new Uint8Array(Math.floor(hexChars.length / 2))
	for (let i = 0; i < out.length; i += 1) {
		out[i] = Number.parseInt(hexChars.slice(i * 2, i * 2 + 2), 16)
	}
	return out
}

/**
 * Parses an embedded Type 1 `/FontFile` (PFB or PFA) into charstrings, subroutines, and encoding.
 *
 * @param bytes - Raw or decoded Type 1 font program bytes
 * @returns Parsed {@link PDFType1FontData}, or `undefined` when unparseable
 *
 * @example
 * ```ts
 * parsePDFType1Font(new Uint8Array(0)) // undefined
 * ```
 */
export function parsePDFType1Font(bytes: Uint8Array): PDFType1FontData | undefined {
	if (bytes.length < 16) return undefined
	const parts: Uint8Array[] = []
	if (bytes[0] === 0x80) {
		let pos = 0
		for (let seg = 0; seg < 16 && pos + 2 <= bytes.length; seg += 1) {
			if (bytes[pos] !== 0x80) break
			const segType = bytes[pos + 1] ?? 0
			if (segType === 3) break
			if (pos + 6 > bytes.length) break
			const len =
				(bytes[pos + 2] ?? 0) |
				((bytes[pos + 3] ?? 0) << 8) |
				((bytes[pos + 4] ?? 0) << 16) |
				((bytes[pos + 5] ?? 0) << 24)
			const start = pos + 6
			const end = Math.min(bytes.length, start + Math.max(0, len))
			parts.push(bytes.subarray(start, end))
			pos = end
		}
	} else {
		parts.push(bytes)
	}
	const totalLen = parts.reduce((sum, part) => sum + part.length, 0)
	const flat = new Uint8Array(totalLen)
	let writePos = 0
	for (let i = 0; i < parts.length; i += 1) {
		const part = parts[i]
		if (part === undefined) continue
		flat.set(part, writePos)
		writePos += part.length
	}
	const headText = decodeLatin1(flat.subarray(0, Math.min(flat.length, 65_536)))
	const fmMatch =
		/\/FontMatrix\s*\[\s*([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s*\]/u.exec(
			headText,
		)
	const fontMatrix: PDFMatrix =
		fmMatch !== null
			? [
					Number(fmMatch[1]),
					Number(fmMatch[2]),
					Number(fmMatch[3]),
					Number(fmMatch[4]),
					Number(fmMatch[5]),
					Number(fmMatch[6]),
				]
			: [0.001, 0, 0, 0.001, 0, 0]
	const encoding = new Map<number, string>()
	for (const match of headText.matchAll(/dup\s+(\d+)\s+\/([^\s/[\]{}()<>%]+)\s+put/gu)) {
		const code = Number(match[1])
		const name = match[2]
		if (name !== undefined && code >= 0 && code <= 255) encoding.set(code, name)
	}
	const eexecIdx = headText.indexOf('eexec')
	if (eexecIdx === -1) return undefined
	const afterEexec = eexecIdx + 5
	const eexecStart =
		flat[afterEexec] === 13 && flat[afterEexec + 1] === 10
			? afterEexec + 2
			: flat[afterEexec] === 10 || flat[afterEexec] === 13 || flat[afterEexec] === 32
				? afterEexec + 1
				: afterEexec
	const encryptedSlice = flat.subarray(eexecStart)
	const isHex = /^[0-9A-Fa-f\s]{16,}/u.test(decodeLatin1(encryptedSlice.subarray(0, 32)))
	const cipherBytes = isHex ? parsePDFHexBytes(encryptedSlice) : encryptedSlice
	const plain = parsePDFType1Cipher(cipherBytes, 55_665, 4)
	const plainText = decodeLatin1(plain)
	const lenIVMatch = /\/lenIV\s+(\d+)/u.exec(plainText)
	const lenIV = lenIVMatch !== null ? Number(lenIVMatch[1]) : 4
	const subrs: Array<Uint8Array<ArrayBuffer> | undefined> = []
	const subrsMatch =
		/\/Subrs\s+(\d+)\s+array([\s\S]*?)ND|\/Subrs\s+(\d+)\s+array([\s\S]*?)\|-/u.exec(plainText)
	if (subrsMatch !== null) {
		for (const m of plainText.matchAll(/dup\s+(\d+)\s+(\d+)\s+(?:RD|-\|)\s/gu)) {
			const idx = Number(m[1])
			const len = Number(m[2])
			const start = (m.index ?? 0) + m[0].length
			if (start + len <= plain.length) {
				subrs[idx] = parsePDFType1Cipher(plain.subarray(start, start + len), 4330, lenIV)
			}
		}
	}
	const charStrings = new Map<string, Uint8Array<ArrayBuffer>>()
	const csStart = plainText.indexOf('/CharStrings')
	if (csStart !== -1) {
		const csTail = plainText.slice(csStart)
		for (const m of csTail.matchAll(/\/([^\s/[\]{}()<>%]+)\s+(\d+)\s+(?:RD|-\|)\s/gu)) {
			const glyphName = m[1]
			const len = Number(m[2])
			const start = csStart + (m.index ?? 0) + m[0].length
			if (glyphName !== undefined && start + len <= plain.length) {
				charStrings.set(
					glyphName,
					parsePDFType1Cipher(plain.subarray(start, start + len), 4330, lenIV),
				)
			}
		}
	}
	return { lenIV, fontMatrix, subrs, charStrings, encoding }
}

/**
 * Parses a TrueType/OpenType SFNT font stream into table offsets and `cmap` glyph mappings.
 *
 * @param sfnt - Raw decoded SFNT font bytes
 * @returns Parsed {@link PDFTrueTypeFontData}, or `undefined` when invalid
 *
 * @example
 * ```ts
 * parsePDFTrueTypeFont(new Uint8Array(0)) // undefined
 * ```
 */
export function parsePDFTrueTypeFont(sfnt: Uint8Array): PDFTrueTypeFontData | undefined {
	if (sfnt.length < 12) return undefined
	const dv = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength)
	const numTables = dv.getUint16(4, false)
	if (12 + numTables * 16 > sfnt.length) return undefined
	const tables = new Map<string, readonly [offset: number, length: number]>()
	for (let i = 0; i < numTables; i += 1) {
		const rec = 12 + i * 16
		const tag = decodeLatin1(sfnt.subarray(rec, rec + 4))
		const off = dv.getUint32(rec + 8, false)
		const len = dv.getUint32(rec + 12, false)
		if (off + len <= sfnt.length) tables.set(tag, [off, len])
	}
	const head = tables.get('head')
	const unitsPerEm =
		head !== undefined && head[0] + 52 <= sfnt.length
			? dv.getUint16(head[0] + 18, false) || 1000
			: 1000
	const indexToLocFormat =
		head !== undefined && head[0] + 52 <= sfnt.length ? dv.getInt16(head[0] + 50, false) : 0
	const maxp = tables.get('maxp')
	const numGlyphs =
		maxp !== undefined && maxp[0] + 6 <= sfnt.length ? dv.getUint16(maxp[0] + 4, false) : 0
	const hhea = tables.get('hhea')
	const numberOfHMetrics =
		hhea !== undefined && hhea[0] + 36 <= sfnt.length ? dv.getUint16(hhea[0] + 34, false) : 0
	const glyfOffset = tables.get('glyf')?.[0] ?? 0
	const locaOffset = tables.get('loca')?.[0] ?? 0
	const hmtxOffset = tables.get('hmtx')?.[0] ?? 0

	const unicodeToGid = new Map<number, number>()
	const codeToGid = new Map<number, number>()
	const cmap = tables.get('cmap')
	if (cmap !== undefined && cmap[0] + 4 <= sfnt.length) {
		const cmapOff = cmap[0]
		const numSub = dv.getUint16(cmapOff + 2, false)
		for (let i = 0; i < numSub && cmapOff + 4 + (i + 1) * 8 <= sfnt.length; i += 1) {
			const rec = cmapOff + 4 + i * 8
			const platformId = dv.getUint16(rec, false)
			const encodingId = dv.getUint16(rec + 2, false)
			const subOff = cmapOff + dv.getUint32(rec + 4, false)
			if (subOff + 6 > sfnt.length) continue
			const fmt = dv.getUint16(subOff, false)
			const isUnicode =
				platformId === 0 || (platformId === 3 && (encodingId === 1 || encodingId === 10))
			const target = isUnicode ? unicodeToGid : codeToGid
			if (fmt === 0 && subOff + 262 <= sfnt.length) {
				for (let c = 0; c < 256; c += 1) {
					const gid = sfnt[subOff + 6 + c] ?? 0
					if (gid !== 0 && !target.has(c)) target.set(c, gid)
				}
			} else if (fmt === 4 && subOff + 14 <= sfnt.length) {
				const segCount = dv.getUint16(subOff + 6, false) >>> 1
				const endCodesOff = subOff + 14
				const startCodesOff = endCodesOff + segCount * 2 + 2
				const deltasOff = startCodesOff + segCount * 2
				const rangeOffsOff = deltasOff + segCount * 2
				if (rangeOffsOff + segCount * 2 <= sfnt.length) {
					for (let s = 0; s < segCount; s += 1) {
						const startCode = dv.getUint16(startCodesOff + s * 2, false)
						const endCode = dv.getUint16(endCodesOff + s * 2, false)
						const idDelta = dv.getInt16(deltasOff + s * 2, false)
						const rangeOff = dv.getUint16(rangeOffsOff + s * 2, false)
						if (startCode === 0xffff && endCode === 0xffff) break
						for (let c = startCode; c <= endCode; c += 1) {
							const ptr = rangeOffsOff + s * 2 + rangeOff + (c - startCode) * 2
							const rawGlyph =
								rangeOff !== 0 && ptr + 2 <= sfnt.length ? dv.getUint16(ptr, false) : 0
							const gid =
								rangeOff === 0
									? (c + idDelta) & 0xffff
									: rawGlyph === 0
										? 0
										: (rawGlyph + idDelta) & 0xffff
							if (gid !== 0 && !target.has(c)) target.set(c, gid)
						}
					}
				}
			} else if (fmt === 6 && subOff + 10 <= sfnt.length) {
				const firstCode = dv.getUint16(subOff + 6, false)
				const entryCount = dv.getUint16(subOff + 8, false)
				for (let k = 0; k < entryCount && subOff + 10 + k * 2 + 2 <= sfnt.length; k += 1) {
					const gid = dv.getUint16(subOff + 10 + k * 2, false)
					if (gid !== 0 && !target.has(firstCode + k)) target.set(firstCode + k, gid)
				}
			} else if (fmt === 12 && subOff + 16 <= sfnt.length) {
				const numGroups = dv.getUint32(subOff + 12, false)
				for (let g = 0; g < numGroups && subOff + 16 + (g + 1) * 12 <= sfnt.length; g += 1) {
					const base = subOff + 16 + g * 12
					const startChar = dv.getUint32(base, false)
					const endChar = dv.getUint32(base + 4, false)
					const startGid = dv.getUint32(base + 8, false)
					const span = Math.min(65_536, endChar - startChar)
					for (let k = 0; k <= span; k += 1) {
						if (!target.has(startChar + k)) target.set(startChar + k, startGid + k)
					}
				}
			}
		}
	}
	const cffTable = tables.get('CFF ')
	const cff =
		cffTable !== undefined
			? parsePDFCFFFont(sfnt.subarray(cffTable[0], cffTable[0] + cffTable[1]))
			: undefined

	return {
		sfnt: new Uint8Array(sfnt),
		unitsPerEm,
		indexToLocFormat,
		glyfOffset,
		locaOffset,
		numGlyphs,
		hmtxOffset,
		numberOfHMetrics,
		unicodeToGid,
		codeToGid,
		...(cff !== undefined ? { cff } : {}),
	}
}
