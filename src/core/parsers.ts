import type {
	PDFBox,
	PDFContentToken,
	PDFDecodeParms,
	PDFDict,
	PDFIndirectObjectResult,
	PDFObject,
	PDFRef,
	PDFXRefEntry,
	PDFXRefSection,
} from './types.js'
import { decodeLatin1 } from '@orkestrel/codec'
import { isFiniteNumber } from '@orkestrel/contract'
import { PDF_CFF_STANDARD_STRINGS, PDF_DEFAULT_LIMITS, PDF_HEADER_SCAN_BYTES } from './constants.js'
import { PDFError } from './errors.js'
import { parsePDFHexDigit, readPDFBigEndianUint, readPDFName, skipPDFTrivia } from './helpers.js'
import { isPDFDict, isPDFName, isPDFNonNegativeInteger } from './validators.js'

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
		for (let index = cursor; index < bytes.length; index = cursor) {
			const next = skipPDFTrivia(bytes, index)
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
		for (let index = cursor; index < bytes.length; index = cursor) {
			const next = skipPDFTrivia(bytes, index)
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
	return isPDFNonNegativeInteger(offset) ? offset : undefined
}

/**
 * Parses an indirect PDF object `<id> <gen> obj <value>` that starts at `offset`.
 *
 * @param bytes - Source byte buffer holding the object
 * @param offset - Byte offset of the object number
 * @param maxDepth - Maximum nested array and dictionary depth. Default: {@link PDF_DEFAULT_LIMITS}`.depth.objects`
 * @returns The parsed object, or `undefined` when the buffer ends before the object does
 * @throws {@link PDFError} With `FORMAT` on a malformed header, `endobj`, or `stream` keyword
 *
 * @example
 * ```ts
 * parsePDFIndirectObject(new TextEncoder().encode('4 0 obj 42 endobj'))?.value // 42
 * ```
 */
export function parsePDFIndirectObject(
	bytes: Uint8Array,
	offset = 0,
	maxDepth = PDF_DEFAULT_LIMITS.depth.objects,
): PDFIndirectObjectResult | undefined {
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
		const keywordStart = skipPDFTrivia(bytes, afterValue)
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
			return { id, generation, value, stream: streamOffset, next: streamOffset }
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
	return { id, generation, value, next: endTok[1] }
}

/**
 * Parses a classic PDF `xref` cross-reference table and its trailing `trailer` dictionary.
 *
 * @param bytes - Source byte buffer starting at the `xref` keyword
 * @param maxDepth - Maximum nested array and dictionary depth. Default: {@link PDF_DEFAULT_LIMITS}`.depth.objects`
 * @returns The entries and the trailer dictionary, or `undefined` when the buffer ends inside the table
 * @throws {@link PDFError} With `FORMAT` on a malformed subsection header, entry, or trailer
 *
 * @example
 * ```ts
 * const table = new TextEncoder().encode('xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 1 >>')
 * parsePDFXRefTable(table)?.entries.size // 1
 * ```
 */
export function parsePDFXRefTable(
	bytes: Uint8Array,
	maxDepth = PDF_DEFAULT_LIMITS.depth.objects,
): PDFXRefSection | undefined {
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
	for (let index = cursor; index < bytes.length; index = cursor) {
		const firstTok = parsePDFToken(bytes, index)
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
						: { category: 'free', next: value, generation },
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
 * Parses decoded PDF 1.5+ `/XRef` stream entries using the `/W`, `/Size`, and `/Index` entries of its dictionary.
 *
 * @param dict - The `/XRef` stream dictionary
 * @param decoded - The decoded stream bytes
 * @returns Cross-reference entries keyed by object number
 * @throws {@link PDFError} With `FORMAT` when `/W`, `/Size`, or `/Index` is invalid or the data is short
 *
 * @example
 * ```ts
 * const dict = new Map<string, PDFObject>([['W', [1, 1, 0]], ['Size', 1]])
 * parsePDFXRefStreamEntries(dict, Uint8Array.of(1, 15)).get(0) // { category: 'inuse', offset: 15, generation: 0 }
 * ```
 */
export function parsePDFXRefStreamEntries(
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
						throw new PDFError('/XRef stream /Index contains invalid integer.', {
							code: 'FORMAT',
						})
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
			const entryType = w0 === 0 ? 1 : readPDFBigEndianUint(decoded, cursor, w0)
			const f1 = readPDFBigEndianUint(decoded, cursor + w0, w1)
			const f2 = readPDFBigEndianUint(decoded, cursor + w0 + w1, w2)
			cursor += entryWidth
			if (!entries.has(id)) {
				if (entryType === 0) {
					entries.set(id, { category: 'free', next: f1, generation: f2 })
				} else if (entryType === 1) {
					entries.set(id, { category: 'inuse', offset: f1, generation: f2 })
				} else if (entryType === 2) {
					entries.set(id, { category: 'compressed', stream: f1, index: f2 })
				}
			}
		}
	}
	return entries
}

/**
 * Parses `/ObjStm` header object-number and offset pairs and slices each embedded object payload.
 *
 * @param bytes - Decoded object stream bytes
 * @param count - Declared number of embedded objects (`/N`)
 * @param first - Declared byte offset of the first object (`/First`)
 * @returns Embedded object payload slices keyed by object number
 * @throws {@link PDFError} With `FORMAT` when the header bounds, pairs, or offsets are invalid
 *
 * @example
 * ```ts
 * const bytes = new TextEncoder().encode('7 0 true')
 * parsePDFObjectStreamSlices(bytes, 1, 4).has(7) // true
 * ```
 */
export function parsePDFObjectStreamSlices(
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
			throw new PDFError('/ObjStm header ended before declared /N pairs.', {
				code: 'FORMAT',
				context: { index, count },
			})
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
 * Parses hexadecimal digit bytes into the raw bytes they spell, skipping every non-digit byte.
 *
 * @param bytes - Bytes holding hex digits and optional whitespace or other separators
 * @returns Decoded bytes, two digits per byte, dropping a trailing odd digit
 *
 * @example
 * ```ts
 * parsePDFHexBytes(new TextEncoder().encode('41 42 4')) // Uint8Array [65, 66]
 * ```
 */
export function parsePDFHexBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
	const digits = Array.from(bytes, (byte) => parsePDFHexDigit(byte)).filter(
		(digit): digit is number => digit !== undefined,
	)
	return Uint8Array.from(
		{ length: Math.floor(digits.length / 2) },
		(_, index) => ((digits[index * 2] ?? 0) << 4) | (digits[index * 2 + 1] ?? 0),
	)
}

/**
 * Parses a hex-encoded UTF-16BE string from a `/ToUnicode` CMap into a JavaScript string.
 *
 * @param hex - Hexadecimal digits of one or more UTF-16 code units
 * @returns The decoded string
 *
 * @example
 * ```ts
 * parsePDFToUnicodeHex('00480069') // 'Hi'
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
 * Parses a PDF `/ToUnicode` CMap stream into a map from character or CID codes to Unicode strings.
 *
 * @param bytes - Decoded CMap stream bytes
 * @returns Strings keyed by source code from the `bfchar` and `bfrange` blocks
 *
 * @example
 * ```ts
 * const cmap = new TextEncoder().encode('beginbfchar\n<01> <0041>\nendbfchar')
 * parsePDFToUnicodeCMap(cmap).get(1) // 'A'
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
 * Parses a CFF `INDEX` structure starting at `offset` into its item slices and the offset after it.
 *
 * @param bytes - CFF table bytes
 * @param offset - Byte offset of the `INDEX` count field
 * @returns Tuple `[items, nextOffset]`, or `undefined` when the structure is truncated or malformed
 *
 * @example
 * ```ts
 * parsePDFCFFIndex(Uint8Array.of(0, 1, 1, 1, 3, 65, 66), 0)?.[0].length // 1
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
		offsets.push(readPDFBigEndianUint(bytes, tableStart + index * offSize, offSize))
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
 * Parses a CFF DICT binary-coded real number whose `0x1e` marker byte sits at `offset`.
 *
 * @param bytes - CFF DICT bytes
 * @param offset - Byte offset of the `0x1e` marker
 * @returns Tuple `[value, nextOffset]`; the value is `0` when the digits do not spell a number
 *
 * @example
 * ```ts
 * parsePDFCFFReal(Uint8Array.of(0x1e, 0x0a, 0x20, 0x5f), 0) // [0.205, 4]
 * ```
 */
export function parsePDFCFFReal(
	bytes: Uint8Array,
	offset: number,
): readonly [value: number, nextOffset: number] {
	const nibbles = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'E', 'E-', '', '-', '']
	const chars: string[] = []
	let end = offset + 1
	for (let index = offset + 1; index < Math.min(bytes.length, offset + 65); index += 1) {
		const byte = bytes[index] ?? 0xff
		end = index + 1
		const high = byte >>> 4
		const low = byte & 0x0f
		if (high === 0x0f) break
		chars.push(nibbles[high] ?? '')
		if (low === 0x0f) break
		chars.push(nibbles[low] ?? '')
	}
	return [Number(chars.join('')) || 0, end]
}

/**
 * Parses a CFF DICT byte slice into operator-keyed numeric operand arrays.
 *
 * @param bytes - CFF DICT bytes
 * @returns Operands keyed by operator, with two-byte `12 x` operators keyed as `(12 << 8) | x`
 *
 * @example
 * ```ts
 * parsePDFCFFDict(Uint8Array.of(139, 17)).get(17) // [0]
 * ```
 */
export function parsePDFCFFDict(bytes: Uint8Array): ReadonlyMap<number, readonly number[]> {
	const dict = new Map<number, readonly number[]>()
	let operands: readonly number[] = []
	let cursor = 0
	for (let at = 0; at < bytes.length; at = cursor) {
		const b0 = bytes[at] ?? 0
		if (b0 <= 21) {
			const wide = b0 === 12 && at + 1 < bytes.length
			dict.set(wide ? (12 << 8) | (bytes[at + 1] ?? 0) : b0, operands)
			operands = []
			cursor = at + (wide ? 2 : 1)
		} else if (b0 === 28 && at + 2 < bytes.length) {
			const raw = ((bytes[at + 1] ?? 0) << 8) | (bytes[at + 2] ?? 0)
			operands = [...operands, raw >= 0x8000 ? raw - 0x10000 : raw]
			cursor = at + 3
		} else if (b0 === 29 && at + 4 < bytes.length) {
			const raw =
				((bytes[at + 1] ?? 0) << 24) |
				((bytes[at + 2] ?? 0) << 16) |
				((bytes[at + 3] ?? 0) << 8) |
				(bytes[at + 4] ?? 0)
			operands = [...operands, raw | 0]
			cursor = at + 5
		} else if (b0 === 30) {
			const [value, next] = parsePDFCFFReal(bytes, at)
			operands = [...operands, value]
			cursor = next
		} else if (b0 >= 32 && b0 <= 246) {
			operands = [...operands, b0 - 139]
			cursor = at + 1
		} else if (b0 >= 247 && b0 <= 250 && at + 1 < bytes.length) {
			operands = [...operands, (b0 - 247) * 256 + (bytes[at + 1] ?? 0) + 108]
			cursor = at + 2
		} else if (b0 >= 251 && b0 <= 254 && at + 1 < bytes.length) {
			operands = [...operands, -(b0 - 251) * 256 - (bytes[at + 1] ?? 0) - 108]
			cursor = at + 2
		} else {
			cursor = at + 1
		}
	}
	return dict
}

/**
 * Parses a content stream array literal `[...]` that starts at its opening `[` byte into an array token.
 *
 * @param bytes - Content stream bytes
 * @param offset - Byte offset of the opening `[`
 * @param depth - Number of arrays already open around this one. Default: `0`
 * @returns Tuple `[token, nextOffset]`, or `undefined` when the array is truncated before its `]` or nests more than 16 arrays deep
 *
 * @example
 * ```ts
 * parsePDFContentArray(new TextEncoder().encode('[(A) -20 (B)]'), 0)?.[0].category // 'array'
 * ```
 */
export function parsePDFContentArray(
	bytes: Uint8Array,
	offset: number,
	depth = 0,
): readonly [token: PDFContentToken, nextOffset: number] | undefined {
	if (depth > 16) return undefined
	const items: PDFContentToken[] = []
	let cursor = offset + 1
	let closed = false
	for (let index = cursor; index < bytes.length; index = cursor) {
		const next = skipPDFTrivia(bytes, index)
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
			const name = readPDFName(bytes, next)
			if (isPDFName(name[0])) items.push({ category: 'name', value: name[0].value })
			cursor = name[1]
		} else if (ch === 91) {
			const nested = parsePDFContentArray(bytes, next, depth + 1)
			if (nested === undefined) break
			items.push(nested[0])
			cursor = nested[1]
		} else {
			const tok = parsePDFToken(bytes, next)
			if (tok === undefined) break
			if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(tok[0])) {
				items.push({ category: 'number', value: Number(tok[0]) })
			} else {
				items.push({ category: 'operator', value: tok[0] })
			}
			cursor = tok[1]
		}
	}
	return closed ? [{ category: 'array', value: items }, cursor] : undefined
}

/**
 * Parses an inline image `BI ... ID <data> EI` block that starts right after the `BI` operator.
 *
 * @param bytes - Content stream bytes
 * @param offset - Byte offset right after `BI`
 * @returns Tuple `[imageToken, nextOffset]` with abbreviated keys and names expanded, or `undefined` when no `ID` keyword follows
 *
 * @example
 * ```ts
 * const bytes = new TextEncoder().encode(' /W 1 /H 1 ID \u0000 EI')
 * parsePDFInlineImage(bytes, 0)?.[0].category // 'image'
 * ```
 */
export function parsePDFInlineImage(
	bytes: Uint8Array,
	offset: number,
): readonly [token: PDFContentToken, nextOffset: number] | undefined {
	const rawDict = new Map<string, PDFObject>()
	let cursor = offset
	let sawId = false
	for (let index = offset; index < bytes.length && rawDict.size < 64; index = cursor) {
		const next = skipPDFTrivia(bytes, index)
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
		const mappedVal: PDFObject = isPDFName(value)
			? { category: 'name', value: valMap[value.value] ?? value.value }
			: Array.isArray(value)
				? value.map((entry) =>
						isPDFName(entry)
							? { category: 'name', value: valMap[entry.value] ?? entry.value }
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
	return [{ category: 'image', dictionary: normalized, raw }, afterEnd]
}

/**
 * Parses a PDF content stream buffer into a sequence of content tokens, inline images included.
 *
 * @param bytes - Decoded content stream bytes
 * @returns Tokens in stream order; parsing stops at the first truncated string, array, or dictionary
 *
 * @example
 * ```ts
 * parsePDFContentTokens(new TextEncoder().encode('1 0 0 rg')).map((token) => token.category) // ['number', 'number', 'number', 'operator']
 * ```
 */
export function parsePDFContentTokens(bytes: Uint8Array): readonly PDFContentToken[] {
	const tokens: PDFContentToken[] = []
	let cursor = 0
	for (let index = cursor; index < bytes.length; index = cursor) {
		const start = skipPDFTrivia(bytes, index)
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
			if (isPDFDict(dict[0])) tokens.push({ category: 'dictionary', value: dict[0] })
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
			const name = readPDFName(bytes, start)
			if (isPDFName(name[0])) tokens.push({ category: 'name', value: name[0].value })
			cursor = name[1]
		} else {
			const tok = parsePDFToken(bytes, start)
			if (tok === undefined) break
			const word = tok[0]
			const inline = word === 'BI' ? parsePDFInlineImage(bytes, tok[1]) : undefined
			if (inline !== undefined) {
				tokens.push(inline[0])
				cursor = inline[1]
				continue
			}
			if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(word)) {
				tokens.push({ category: 'number', value: Number(word) })
			} else {
				tokens.push({ category: 'operator', value: word })
			}
			cursor = tok[1]
		}
	}
	return tokens
}

/**
 * Parses a CFF string identifier into its name from the standard strings plus the font's own strings.
 *
 * @param sid - CFF string identifier
 * @param strings - Custom strings from the font's String INDEX
 * @returns The string, or `'.notdef'` when `sid` names none
 *
 * @example
 * ```ts
 * parsePDFCFFString(1, []) // 'space'
 * ```
 */
export function parsePDFCFFString(sid: number, strings: readonly string[]): string {
	if (sid < PDF_CFF_STANDARD_STRINGS.length) return PDF_CFF_STANDARD_STRINGS[sid] ?? '.notdef'
	return strings[sid - PDF_CFF_STANDARD_STRINGS.length] ?? '.notdef'
}

/**
 * Parses a stream `/DecodeParms` entry into predictor and LZW parameters.
 *
 * @param value - Resolved `/DecodeParms` object, or `undefined` or `null` when the entry is absent
 * @returns The numeric `Predictor`, `Colors`, `BitsPerComponent`, `Columns`, and `EarlyChange` entries that are present, or `undefined` when `value` is absent or `null`
 * @throws {@link PDFError} With `FORMAT` when `value` is neither a dictionary nor `null`
 *
 * @example
 * ```ts
 * parsePDFDecodeParms(new Map([['Predictor', 12], ['Columns', 4]])) // { predictor: 12, columns: 4 }
 * ```
 */
export function parsePDFDecodeParms(value: PDFObject | undefined): PDFDecodeParms | undefined {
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
