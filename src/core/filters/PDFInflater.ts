import type {
	PDFDecodeParms,
	PDFInflaterInterface,
	PDFLimits,
	PDFObject,
	PDFStream,
} from '../types.js'
import { isFiniteNumber } from '@orkestrel/contract'
import {
	PDF_CODE_ORDER,
	PDF_DISTANCE_CODES,
	PDF_FIXED_DISTANCE_LENGTHS,
	PDF_FIXED_LITERAL_LENGTHS,
	PDF_LENGTH_CODES,
} from '../constants.js'
import { PDFError } from '../errors.js'
import { parsePDFHexDigit } from '../parsers.js'
import { isPDFDict, isPDFName, isPDFPositiveInteger } from '../validators.js'

/**
 * Decodes PDF stream filters synchronously under byte and expansion-ratio caps.
 *
 * @remarks
 * Implements `FlateDecode`, `LZWDecode`, `ASCIIHexDecode`, and `ASCII85Decode` with PNG and TIFF
 * predictors. The native `DecompressionStream` is asynchronous and cannot stop mid-stream at a byte
 * or ratio cap, so a hostile stream would inflate fully before any check; this inflater refuses with
 * `LIMIT` as soon as its output passes `min(bytes, max(floor, input * ratio))`.
 *
 * @example
 * ```ts
 * const inflater = new PDFInflater({ bytes: 1_048_576, ratio: 100, floor: 262_144 })
 * inflater.decode({ category: 'stream', dictionary: new Map(), raw: new Uint8Array([65]) }) // Uint8Array [65]
 * ```
 */
export class PDFInflater implements PDFInflaterInterface {
	readonly #limits: PDFLimits['stream']

	/**
	 * Creates a stream decoder bound to one set of decompression caps.
	 *
	 * @param limits - Output byte cap, expansion ratio cap, and small-stream floor
	 */
	constructor(limits: PDFLimits['stream']) {
		this.#limits = limits
	}

	/** Holds the output byte cap, expansion ratio cap, and small-stream floor this inflater enforces. */
	get limits(): PDFLimits['stream'] {
		return this.#limits
	}

	/**
	 * Decodes a stream through its `/Filter` pipeline and `/DecodeParms` predictors under the caps.
	 *
	 * @param stream - Parsed PDF stream object
	 * @returns Decoded stream bytes
	 * @throws {@link PDFError} With `LIMIT` past a cap, `FORMAT` on malformed data, or `UNSUPPORTED` on an unknown filter or predictor
	 */
	decode(stream: PDFStream): Uint8Array<ArrayBuffer> {
		const rawFilter = stream.dictionary.get('Filter')
		const filters: readonly PDFObject[] =
			rawFilter === undefined ? [] : Array.isArray(rawFilter) ? rawFilter : [rawFilter]
		if (filters.length === 0) {
			if (stream.raw.length > this.#limits.bytes) {
				throw new PDFError(
					`Uncompressed stream size ${stream.raw.length} exceeds limit of ${this.#limits.bytes} bytes.`,
					{ code: 'LIMIT', context: { bytes: stream.raw.length, limit: this.#limits.bytes } },
				)
			}
			return new Uint8Array(stream.raw)
		}
		const rawParms = stream.dictionary.get('DecodeParms')
		const parmsList: readonly PDFObject[] = Array.isArray(rawParms)
			? rawParms
			: rawParms !== undefined
				? [rawParms]
				: []
		return filters.reduce<Uint8Array<ArrayBuffer>>(
			(data, filter, index) => this.#applyFilter(data, filter, parmsList[index]),
			new Uint8Array(stream.raw),
		)
	}

	// Applies one `/Filter` stage and its `/DecodeParms` predictor to the bytes of the previous stage.
	#applyFilter(
		data: Uint8Array<ArrayBuffer>,
		filter: PDFObject,
		rawParms: PDFObject | undefined,
	): Uint8Array<ArrayBuffer> {
		if (!isPDFName(filter)) {
			throw new PDFError('PDF stream /Filter entry must be a name.', { code: 'FORMAT' })
		}
		const parms = this.#parseDecodeParms(rawParms)
		const name = filter.value
		if (name === 'FlateDecode' || name === 'Fl') {
			return this.#applyPredictor(this.#inflateZlib(data), parms)
		}
		if (name === 'LZWDecode' || name === 'LZW') {
			return this.#applyPredictor(this.#decodeLZW(data, parms?.earlyChange ?? 1), parms)
		}
		if (name === 'ASCIIHexDecode' || name === 'AHx') return this.#decodeASCIIHex(data)
		if (name === 'ASCII85Decode' || name === 'A85') return this.#decodeASCII85(data)
		throw new PDFError(`Unsupported PDF stream filter /${name}.`, {
			code: 'UNSUPPORTED',
			context: { filter: name },
		})
	}

	// Computes the decoded byte ceiling `min(bytes, max(floor, input * ratio))` for one input length.
	#computeStreamLimit(compressedLength: number): number {
		const ratioCap = Math.max(this.#limits.floor, Math.floor(compressedLength * this.#limits.ratio))
		return Math.min(this.#limits.bytes, ratioCap)
	}

	// Reads up to 24 LSB-first bits from a deflate stream, zero-padding past the end.
	#peekInflateBits(bytes: Uint8Array, position: number, count: number): number {
		const index = Math.floor(position / 8)
		const word =
			((bytes[index] ?? 0) |
				((bytes[index + 1] ?? 0) << 8) |
				((bytes[index + 2] ?? 0) << 16) |
				((bytes[index + 3] ?? 0) << 24)) >>>
			0
		return (word >>> (position % 8)) & ((1 << count) - 1)
	}

	// Reads `count` LSB-first bits from a deflate stream, refusing reads past the stream end.
	#readInflateBits(bytes: Uint8Array, position: number, count: number): number {
		if (position + count > bytes.length * 8) {
			throw new PDFError(
				`Deflate stream truncated at bit ${position} reading ${count} bits of ${bytes.length * 8}.`,
				{ code: 'FORMAT', context: { position, count, length: bytes.length } },
			)
		}
		return this.#peekInflateBits(bytes, position, count)
	}

	// Builds an RFC 1951 canonical Huffman lookup table from symbol bit lengths.
	#buildInflateTable(lengths: ArrayLike<number>): Int32Array {
		const sizes = Array.from(lengths)
		const counts = Array.from({ length: 16 }, (_, bits) =>
			bits === 0 ? 0 : sizes.filter((size) => size === bits).length,
		)
		const firsts = new Int32Array(16)
		for (let bits = 2; bits < 16; bits += 1) {
			firsts[bits] = ((firsts[bits - 1] ?? 0) + (counts[bits - 1] ?? 0)) << 1
		}
		const crowded = counts.findIndex(
			(count, bits) => count > 0 && (firsts[bits] ?? 0) + count > 1 << bits,
		)
		if (crowded !== -1) {
			throw new PDFError(
				`Deflate Huffman table oversubscribed at bit length ${crowded} (${counts[crowded] ?? 0} codes).`,
				{ code: 'FORMAT', context: { length: crowded, count: counts[crowded] ?? 0 } },
			)
		}
		const order = sizes
			.flatMap((size, symbol) => (size > 0 ? [symbol] : []))
			.sort((left, right) => (sizes[left] ?? 0) - (sizes[right] ?? 0))
		const table = new Int32Array(1 << Math.max(1, ...sizes))
		for (let rank = 0; rank < order.length; rank += 1) {
			const symbol = order[rank] ?? 0
			const bits = sizes[symbol] ?? 0
			const code =
				(firsts[bits] ?? 0) + rank - counts.slice(0, bits).reduce((sum, count) => sum + count, 0)
			const pairs = ((code & 0xaaaa) >>> 1) | ((code & 0x5555) << 1)
			const nibbles = ((pairs & 0xcccc) >>> 2) | ((pairs & 0x3333) << 2)
			const octets = ((nibbles & 0xf0f0) >>> 4) | ((nibbles & 0x0f0f) << 4)
			const reversed = (((octets & 0xff00) >>> 8) | ((octets & 0x00ff) << 8)) >>> (16 - bits)
			for (let slot = reversed; slot < table.length; slot += 1 << bits) {
				table[slot] = (symbol << 4) | bits
			}
		}
		return table
	}

	// Decodes the next Huffman symbol entry `(symbol << 4) | bitLength` at bit offset `position`.
	#readInflateSymbol(bytes: Uint8Array, position: number, table: Int32Array): number {
		const entry = table[this.#peekInflateBits(bytes, position, 31 - Math.clz32(table.length))] ?? 0
		if ((entry & 15) === 0) {
			throw new PDFError(`Deflate stream holds undefined Huffman code at bit ${position}.`, {
				code: 'FORMAT',
				context: { position },
			})
		}
		if (position + (entry & 15) > bytes.length * 8) {
			throw new PDFError(`Deflate stream truncated inside Huffman code at bit ${position}.`, {
				code: 'FORMAT',
				context: { position, length: bytes.length },
			})
		}
		return entry
	}

	// Grows an inflate output buffer without exceeding `limit` bytes.
	#growInflateOutput(
		output: Uint8Array<ArrayBuffer>,
		length: number,
		need: number,
		limit: number,
	): Uint8Array<ArrayBuffer> {
		if (length + need <= output.length) return output
		const target = Math.min(limit, Math.max(output.length * 2, length + need, 64))
		const grown = new Uint8Array(target)
		grown.set(output.subarray(0, length))
		return grown
	}

	// Inflates one uncompressed RFC 1951 stored deflate block while enforcing `limit` before allocation.
	#inflateStored(
		bytes: Uint8Array,
		position: number,
		history: Uint8Array<ArrayBuffer>,
		limit: number,
	): readonly [position: number, output: Uint8Array<ArrayBuffer>] {
		const start = Math.ceil(position / 8)
		const size = this.#readInflateBits(bytes, start * 8, 16)
		const check = this.#readInflateBits(bytes, start * 8 + 16, 16)
		if (check !== (size ^ 0xffff)) {
			throw new PDFError(`Deflate stored block length ${size} and complement ${check} mismatch.`, {
				code: 'FORMAT',
				context: { size, check },
			})
		}
		if (history.length + size > limit) {
			throw new PDFError(
				`Decompressed stream exceeded limit of ${limit} bytes in stored block (${history.length + size} bytes).`,
				{ code: 'LIMIT', context: { bytes: history.length + size, limit } },
			)
		}
		const end = start + 4 + size
		if (end > bytes.length) {
			throw new PDFError(
				`Deflate stored block of ${size} bytes runs past stream length ${bytes.length}.`,
				{ code: 'FORMAT', context: { size, length: bytes.length } },
			)
		}
		const output = new Uint8Array(history.length + size)
		output.set(history)
		output.set(bytes.subarray(start + 4, end), history.length)
		return [end * 8, output]
	}

	// Reads an RFC 1951 dynamic Huffman block's literal/length and distance tables.
	#readInflateTables(
		bytes: Uint8Array,
		position: number,
	): readonly [position: number, literals: Int32Array, distances: Int32Array] {
		const literalCount = this.#readInflateBits(bytes, position, 5) + 257
		const distanceCount = this.#readInflateBits(bytes, position + 5, 5) + 1
		const codeCount = this.#readInflateBits(bytes, position + 10, 4) + 4
		const codes = this.#buildInflateTable(
			Array.from({ length: 19 }, (_, symbol) => {
				const rank = PDF_CODE_ORDER.findIndex((entry) => entry === symbol)
				return rank < codeCount ? this.#readInflateBits(bytes, position + 14 + rank * 3, 3) : 0
			}),
		)
		const total = literalCount + distanceCount
		const lengths = new Uint8Array(total)
		let cursor = position + 14 + codeCount * 3
		let filled = 0
		for (let step = 0; step < total; step += 1) {
			const entry = this.#readInflateSymbol(bytes, cursor, codes)
			const symbol = entry >>> 4
			cursor += entry & 15
			if (symbol < 16) {
				lengths[filled] = symbol
				filled += 1
			} else {
				const extra = symbol === 16 ? 2 : symbol === 17 ? 3 : 7
				const repeat = (symbol === 18 ? 11 : 3) + this.#readInflateBits(bytes, cursor, extra)
				cursor += extra
				if ((symbol === 16 && filled === 0) || filled + repeat > total) {
					throw new PDFError(
						`Deflate dynamic Huffman code lengths overflow at ${filled}/${total}.`,
						{
							code: 'FORMAT',
							context: { filled, repeat, total },
						},
					)
				}
				const value = symbol === 16 ? (lengths[filled - 1] ?? 0) : 0
				for (let index = 0; index < repeat; index += 1) {
					lengths[filled + index] = value
				}
				filled += repeat
			}
			if (filled === total) {
				return [
					cursor,
					this.#buildInflateTable(lengths.subarray(0, literalCount)),
					this.#buildInflateTable(lengths.subarray(literalCount)),
				]
			}
		}
		throw new PDFError('Deflate dynamic Huffman code lengths ended prematurely.', {
			code: 'FORMAT',
			context: { filled, total },
		})
	}

	// Inflates one Huffman-coded deflate block, throwing `LIMIT` mid-stream before exceeding `limit`.
	#inflateBlock(
		bytes: Uint8Array,
		position: number,
		literals: Int32Array,
		distances: Int32Array,
		history: Uint8Array<ArrayBuffer>,
		limit: number,
	): readonly [position: number, output: Uint8Array<ArrayBuffer>] {
		const initialSize = Math.min(
			limit,
			Math.max(history.length, Math.min(limit, Math.max(1024, history.length * 2))),
		)
		const initialOutput = new Uint8Array(initialSize)
		initialOutput.set(history)
		let cursor = position
		let output: Uint8Array<ArrayBuffer> = initialOutput
		let end = history.length
		const steps = bytes.length * 8 - position
		for (let step = 0; step <= steps; step += 1) {
			const entry = this.#readInflateSymbol(bytes, cursor, literals)
			const symbol = entry >>> 4
			cursor += entry & 15
			if (symbol === 256) return [cursor, output.slice(0, end)]
			if (symbol < 256) {
				if (end + 1 > limit) {
					throw new PDFError(`Decompressed stream exceeded limit of ${limit} bytes.`, {
						code: 'LIMIT',
						context: { bytes: end + 1, limit },
					})
				}
				output = this.#growInflateOutput(output, end, 1, limit)
				output[end] = symbol
				end += 1
			} else {
				const [base, extra] = PDF_LENGTH_CODES[symbol - 257] ?? [0, -1]
				if (base === undefined || extra === undefined || extra < 0) {
					throw new PDFError(`Deflate stream holds invalid length symbol ${symbol}.`, {
						code: 'FORMAT',
						context: { symbol, position: cursor },
					})
				}
				const size = base + this.#readInflateBits(bytes, cursor, extra)
				cursor += extra
				const code = this.#readInflateSymbol(bytes, cursor, distances)
				cursor += code & 15
				const [start, more] = PDF_DISTANCE_CODES[code >>> 4] ?? [0, -1]
				if (start === undefined || more === undefined || more < 0) {
					throw new PDFError(`Deflate stream holds invalid distance symbol ${code >>> 4}.`, {
						code: 'FORMAT',
						context: { symbol: code >>> 4, position: cursor },
					})
				}
				const distance = start + this.#readInflateBits(bytes, cursor, more)
				cursor += more
				if (distance > end) {
					throw new PDFError(
						`Deflate back-reference distance ${distance} precedes start of ${end}-byte output.`,
						{ code: 'FORMAT', context: { distance, written: end } },
					)
				}
				if (end + size > limit) {
					throw new PDFError(
						`Decompressed stream exceeded limit of ${limit} bytes (${end + size} bytes).`,
						{ code: 'LIMIT', context: { bytes: end + size, limit } },
					)
				}
				output = this.#growInflateOutput(output, end, size, limit)
				for (let index = 0; index < size; index += 1) {
					output[end + index] = output[end + index - distance] ?? 0
				}
				end += size
			}
		}
		throw new PDFError('Deflate stream ended before end-of-block symbol.', {
			code: 'FORMAT',
			context: { position: cursor },
		})
	}

	// Inflates an RFC 1951 raw deflate stream while enforcing byte and expansion-ratio limits mid-stream.
	#inflateRaw(bytes: Uint8Array, limit: number): Uint8Array<ArrayBuffer> {
		const fixedLiterals = this.#buildInflateTable(PDF_FIXED_LITERAL_LENGTHS)
		const fixedDistances = this.#buildInflateTable(PDF_FIXED_DISTANCE_LENGTHS)
		let position = 0
		let output: Uint8Array<ArrayBuffer> = new Uint8Array(0)
		for (let block = 0; block <= bytes.length * 8; block += 1) {
			const final = this.#readInflateBits(bytes, position, 1)
			const encoding = this.#readInflateBits(bytes, position + 1, 2)
			if (encoding === 3) {
				throw new PDFError(`Deflate stream holds reserved block type 3 at bit ${position}.`, {
					code: 'FORMAT',
					context: { position },
				})
			}
			if (encoding === 0) {
				const [after, inflated] = this.#inflateStored(bytes, position + 3, output, limit)
				position = after
				output = inflated
			} else if (encoding === 1) {
				const [after, inflated] = this.#inflateBlock(
					bytes,
					position + 3,
					fixedLiterals,
					fixedDistances,
					output,
					limit,
				)
				position = after
				output = inflated
			} else {
				const [start, literals, distances] = this.#readInflateTables(bytes, position + 3)
				const [after, inflated] = this.#inflateBlock(
					bytes,
					start,
					literals,
					distances,
					output,
					limit,
				)
				position = after
				output = inflated
			}
			if (final === 1) return output
		}
		throw new PDFError('Deflate stream holds no final block.', {
			code: 'FORMAT',
			context: { length: bytes.length },
		})
	}

	// Inflates an RFC 1950 zlib stream while enforcing byte and expansion-ratio limits mid-stream.
	#inflateZlib(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
		const method = bytes[0] ?? 0
		const flags = bytes[1] ?? 0
		if (
			bytes.length <= 2 ||
			(method * 256 + flags) % 31 !== 0 ||
			(flags & 32) !== 0 ||
			(method & 15) !== 8 ||
			method >>> 4 > 7
		) {
			throw new PDFError(
				`Invalid zlib stream header (${method}, ${flags}) over ${bytes.length} bytes.`,
				{ code: 'FORMAT', context: { method, flags, length: bytes.length } },
			)
		}
		return this.#inflateRaw(bytes.subarray(2), this.#computeStreamLimit(bytes.length))
	}

	// Decodes a PDF `ASCIIHexDecode` byte stream up to its `>` marker under configured limits.
	#decodeASCIIHex(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
		const limit = this.#computeStreamLimit(bytes.length)
		const nibbles: number[] = []
		for (let index = 0; index < bytes.length; index += 1) {
			const b = bytes[index] ?? 0
			if (b === 62) break
			if (b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32) continue
			const val = parsePDFHexDigit(b)
			if (val === undefined) {
				throw new PDFError(`Invalid ASCIIHexDecode byte ${b} at offset ${index}.`, {
					code: 'FORMAT',
					context: { offset: index, byte: b },
				})
			}
			if (Math.ceil((nibbles.length + 1) / 2) > limit) {
				throw new PDFError(`ASCIIHexDecode output exceeded limit of ${limit} bytes.`, {
					code: 'LIMIT',
					context: { limit },
				})
			}
			nibbles.push(val)
		}
		const outLength = Math.ceil(nibbles.length / 2)
		const out = new Uint8Array(outLength)
		for (let index = 0; index < outLength; index += 1) {
			out[index] = ((nibbles[index * 2] ?? 0) << 4) | (nibbles[index * 2 + 1] ?? 0)
		}
		return out
	}

	// Decodes a PDF `ASCII85Decode` byte stream up to its `~>` marker under configured limits.
	#decodeASCII85(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
		const limit = this.#computeStreamLimit(bytes.length)
		const out: number[] = []
		const group: number[] = []
		let sawTilde = false
		for (let index = 0; index < bytes.length; index += 1) {
			const b = bytes[index] ?? 0
			if (sawTilde) {
				if (b === 62) break
				throw new PDFError(`Unexpected byte ${b} after "~" in ASCII85Decode at offset ${index}.`, {
					code: 'FORMAT',
					context: { offset: index, byte: b },
				})
			}
			if (b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32) continue
			if (b === 126) {
				sawTilde = true
				continue
			}
			if (b === 122) {
				if (group.length !== 0) {
					throw new PDFError(
						`ASCII85Decode "z" shortcut inside partial tuple at offset ${index}.`,
						{
							code: 'FORMAT',
							context: { offset: index },
						},
					)
				}
				if (out.length + 4 > limit) {
					throw new PDFError(`ASCII85Decode output exceeded limit of ${limit} bytes.`, {
						code: 'LIMIT',
						context: { limit },
					})
				}
				out.push(0, 0, 0, 0)
				continue
			}
			if (b < 33 || b > 117) {
				throw new PDFError(`Invalid ASCII85Decode byte ${b} at offset ${index}.`, {
					code: 'FORMAT',
					context: { offset: index, byte: b },
				})
			}
			group.push(b - 33)
			if (group.length === 5) {
				const value =
					((((group[0] ?? 0) * 85 + (group[1] ?? 0)) * 85 + (group[2] ?? 0)) * 85 +
						(group[3] ?? 0)) *
						85 +
					(group[4] ?? 0)
				if (value > 0xffffffff) {
					throw new PDFError(`ASCII85Decode 5-tuple overflow at offset ${index}.`, {
						code: 'FORMAT',
						context: { offset: index },
					})
				}
				if (out.length + 4 > limit) {
					throw new PDFError(`ASCII85Decode output exceeded limit of ${limit} bytes.`, {
						code: 'LIMIT',
						context: { limit },
					})
				}
				out.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
				group.length = 0
			}
		}
		if (group.length === 1) {
			throw new PDFError('ASCII85Decode stream ended with a single dangling digit.', {
				code: 'FORMAT',
			})
		}
		if (group.length > 1) {
			const emit = group.length - 1
			if (out.length + emit > limit) {
				throw new PDFError(`ASCII85Decode output exceeded limit of ${limit} bytes.`, {
					code: 'LIMIT',
					context: { limit },
				})
			}
			const padded = [group[0] ?? 84, group[1] ?? 84, group[2] ?? 84, group[3] ?? 84, 84]
			const value =
				((((padded[0] ?? 84) * 85 + (padded[1] ?? 84)) * 85 + (padded[2] ?? 84)) * 85 +
					(padded[3] ?? 84)) *
					85 +
				84
			if (value > 0xffffffff) {
				throw new PDFError('ASCII85Decode final tuple overflow.', { code: 'FORMAT' })
			}
			if (emit >= 1) out.push((value >>> 24) & 0xff)
			if (emit >= 2) out.push((value >>> 16) & 0xff)
			if (emit >= 3) out.push((value >>> 8) & 0xff)
		}
		return new Uint8Array(out)
	}

	// Reads `bitCount` MSB-first bits from `bytes` starting at bit offset `bitPosition`.
	#readBigEndianBits(bytes: Uint8Array, bitPosition: number, bitCount: number): number {
		const byteIdx = Math.floor(bitPosition / 8)
		const shift = bitPosition % 8
		const raw =
			((bytes[byteIdx] ?? 0) << 16) | ((bytes[byteIdx + 1] ?? 0) << 8) | (bytes[byteIdx + 2] ?? 0)
		return (raw >>> (24 - shift - bitCount)) & ((1 << bitCount) - 1)
	}

	// Decodes a PDF/TIFF `LZWDecode` byte stream supporting `EarlyChange` `0` and `1` under limits.
	#decodeLZW(bytes: Uint8Array, earlyChange: number): Uint8Array<ArrayBuffer> {
		if (earlyChange !== 0 && earlyChange !== 1) {
			throw new PDFError(`Invalid LZW EarlyChange parameter ${String(earlyChange)}.`, {
				code: 'FORMAT',
				context: { earlyChange },
			})
		}
		if (bytes.length === 0) return new Uint8Array(0)
		const limit = this.#computeStreamLimit(bytes.length)
		const prefix = new Int32Array(4096)
		const suffix = new Uint8Array(4096)
		const lengths = new Uint16Array(4096)
		for (let i = 0; i < 256; i += 1) {
			prefix[i] = -1
			suffix[i] = i
			lengths[i] = 1
		}
		const totalBits = bytes.length * 8
		let bitPos = 0
		let codeBits = 9
		let nextCode = 258
		let prevCode = -1
		let outPos = 0
		let out: Uint8Array<ArrayBuffer> = new Uint8Array(
			Math.min(limit, Math.max(64, bytes.length * 2)),
		)
		let done = false
		for (let step = 0; step <= totalBits; step += 1) {
			if (bitPos + codeBits > totalBits) break
			const code = this.#readBigEndianBits(bytes, bitPos, codeBits)
			bitPos += codeBits
			if (code === 257) {
				done = true
				break
			}
			if (code === 256) {
				codeBits = 9
				nextCode = 258
				prevCode = -1
				continue
			}
			if (code > nextCode || (code === nextCode && prevCode === -1)) {
				throw new PDFError(`Invalid LZW code ${code} (table size ${nextCode}).`, {
					code: 'FORMAT',
					context: { code, nextCode },
				})
			}
			const isSpecial = code === nextCode
			const entryLen = isSpecial ? (lengths[prevCode] ?? 0) + 1 : (lengths[code] ?? 0)
			if (outPos + entryLen > limit) {
				throw new PDFError(
					`LZWDecode output exceeded limit of ${limit} bytes (${outPos + entryLen} bytes).`,
					{ code: 'LIMIT', context: { bytes: outPos + entryLen, limit } },
				)
			}
			out = this.#growInflateOutput(out, outPos, entryLen, limit)
			const walkStart = isSpecial ? prevCode : code
			const walkLen = isSpecial ? entryLen - 1 : entryLen
			let cur = walkStart
			for (let back = walkLen - 1; back >= 0; back -= 1) {
				out[outPos + back] = suffix[cur] ?? 0
				cur = prefix[cur] ?? -1
			}
			const firstByte = out[outPos] ?? 0
			if (isSpecial) out[outPos + walkLen] = firstByte
			outPos += entryLen
			if (prevCode !== -1 && nextCode < 4096) {
				prefix[nextCode] = prevCode
				suffix[nextCode] = firstByte
				lengths[nextCode] = (lengths[prevCode] ?? 0) + 1
				nextCode += 1
			}
			prevCode = code
			if (codeBits < 12 && nextCode === (1 << codeBits) - 1 - earlyChange) {
				codeBits += 1
			}
		}
		if (!done) {
			throw new PDFError('LZWDecode stream ended before EOD code 257.', { code: 'FORMAT' })
		}
		return out.slice(0, outPos)
	}

	// Reverses PNG scanline filtering (`Predictor` `10` through `15`) on decoded stream bytes.
	#applyPNGPredictor(bytes: Uint8Array, parms?: PDFDecodeParms): Uint8Array<ArrayBuffer> {
		const colors = parms?.colors ?? 1
		const bpc = parms?.bitsPerComponent ?? 8
		const columns = parms?.columns ?? 1
		if (
			!isPDFPositiveInteger(colors) ||
			!isPDFPositiveInteger(bpc) ||
			!isPDFPositiveInteger(columns)
		) {
			throw new PDFError('Invalid PNG predictor /DecodeParms geometry.', { code: 'FORMAT' })
		}
		const bpp = Math.max(1, Math.ceil((colors * bpc) / 8))
		const rowBytes = Math.ceil((colors * bpc * columns) / 8)
		const stride = 1 + rowBytes
		const rows = Math.floor(bytes.length / stride)
		const out = new Uint8Array(rows * rowBytes)
		for (let y = 0; y < rows; y += 1) {
			const filterType = bytes[y * stride] ?? 0
			if (filterType > 4) {
				throw new PDFError(`Invalid PNG row predictor type ${filterType} at row ${y}.`, {
					code: 'FORMAT',
					context: { filterType, row: y },
				})
			}
			const src = y * stride + 1
			const dst = y * rowBytes
			for (let x = 0; x < rowBytes; x += 1) {
				const raw = bytes[src + x] ?? 0
				const a = x >= bpp ? (out[dst + x - bpp] ?? 0) : 0
				const b = y > 0 ? (out[dst - rowBytes + x] ?? 0) : 0
				const c = y > 0 && x >= bpp ? (out[dst - rowBytes + x - bpp] ?? 0) : 0
				if (filterType === 0) {
					out[dst + x] = raw
				} else if (filterType === 1) {
					out[dst + x] = (raw + a) & 0xff
				} else if (filterType === 2) {
					out[dst + x] = (raw + b) & 0xff
				} else if (filterType === 3) {
					out[dst + x] = (raw + ((a + b) >> 1)) & 0xff
				} else {
					const p = a + b - c
					const pa = Math.abs(p - a)
					const pb = Math.abs(p - b)
					const pc = Math.abs(p - c)
					const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
					out[dst + x] = (raw + pr) & 0xff
				}
			}
		}
		return out
	}

	// Reverses TIFF Predictor 2 horizontal differencing on decoded stream bytes.
	#applyTIFFPredictor(bytes: Uint8Array, parms?: PDFDecodeParms): Uint8Array<ArrayBuffer> {
		const colors = parms?.colors ?? 1
		const bpc = parms?.bitsPerComponent ?? 8
		const columns = parms?.columns ?? 1
		if (!isPDFPositiveInteger(colors) || !isPDFPositiveInteger(columns)) {
			throw new PDFError('Invalid TIFF predictor /DecodeParms geometry.', { code: 'FORMAT' })
		}
		if (bpc !== 1 && bpc !== 2 && bpc !== 4 && bpc !== 8 && bpc !== 16) {
			throw new PDFError(`Unsupported TIFF predictor BitsPerComponent ${String(bpc)}.`, {
				code: 'UNSUPPORTED',
				context: { bpc },
			})
		}
		const samplesPerRow = colors * columns
		const rowBytes = Math.ceil((samplesPerRow * bpc) / 8)
		const rows = Math.floor(bytes.length / rowBytes)
		const out = new Uint8Array(bytes)
		if (bpc === 8) {
			for (let y = 0; y < rows; y += 1) {
				const rowStart = y * rowBytes
				for (let x = colors; x < rowBytes; x += 1) {
					out[rowStart + x] = ((out[rowStart + x] ?? 0) + (out[rowStart + x - colors] ?? 0)) & 0xff
				}
			}
			return out
		}
		if (bpc === 16) {
			for (let y = 0; y < rows; y += 1) {
				const rowStart = y * rowBytes
				for (let s = colors; s < samplesPerRow; s += 1) {
					const curOff = rowStart + s * 2
					const prevOff = rowStart + (s - colors) * 2
					const curVal = ((out[curOff] ?? 0) << 8) | (out[curOff + 1] ?? 0)
					const prevVal = ((out[prevOff] ?? 0) << 8) | (out[prevOff + 1] ?? 0)
					const sum = (curVal + prevVal) & 0xffff
					out[curOff] = sum >>> 8
					out[curOff + 1] = sum & 0xff
				}
			}
			return out
		}
		const mask = (1 << bpc) - 1
		const perByte = 8 / bpc
		for (let y = 0; y < rows; y += 1) {
			const rowStart = y * rowBytes
			const samples = new Uint8Array(samplesPerRow)
			for (let s = 0; s < samplesPerRow; s += 1) {
				const byteIdx = rowStart + Math.floor(s / perByte)
				const shift = (perByte - 1 - (s % perByte)) * bpc
				const raw = ((out[byteIdx] ?? 0) >>> shift) & mask
				const prev = s >= colors ? (samples[s - colors] ?? 0) : 0
				samples[s] = (raw + prev) & mask
			}
			for (let b = 0; b < rowBytes; b += 1) out[rowStart + b] = 0
			for (let s = 0; s < samplesPerRow; s += 1) {
				const byteIdx = rowStart + Math.floor(s / perByte)
				const shift = (perByte - 1 - (s % perByte)) * bpc
				out[byteIdx] = (out[byteIdx] ?? 0) | ((samples[s] ?? 0) << shift)
			}
		}
		return out
	}

	// Applies a PDF `/Predictor` transform (`1` none, `2` TIFF, `10..15` PNG) to decoded bytes.
	#applyPredictor(bytes: Uint8Array<ArrayBuffer>, parms?: PDFDecodeParms): Uint8Array<ArrayBuffer> {
		const predictor = parms?.predictor ?? 1
		if (predictor === 1) return bytes
		if (predictor === 2) return this.#applyTIFFPredictor(bytes, parms)
		if (predictor >= 10 && predictor <= 15) return this.#applyPNGPredictor(bytes, parms)
		throw new PDFError(`Unsupported PDF stream /Predictor ${predictor}.`, {
			code: 'UNSUPPORTED',
			context: { predictor },
		})
	}

	// Parses a stream `/DecodeParms` dictionary into {@link PDFDecodeParms}.
	#parseDecodeParms(value: PDFObject | undefined): PDFDecodeParms | undefined {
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
}
