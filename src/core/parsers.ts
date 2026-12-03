import type {
	PDFBox,
	PDFDecodeParms,
	PDFDict,
	PDFIndirectObjectParse,
	PDFObject,
	PDFRef,
	PDFXRefEntry,
} from './types.js'
import { decodeLatin1, decodeUTF8 } from '@orkestrel/codec'
import { isFiniteNumber } from '@orkestrel/contract'
import { PDF_DEFAULT_MAX_OBJECT_DEPTH, PDF_HEADER_SCAN_BYTES } from './constants.js'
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
