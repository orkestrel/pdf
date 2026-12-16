import type {
	PDFDecodePolicy,
	PDFLimitPolicy,
	PDFObject,
	PDFStream,
	PDFStreamDecoderInterface,
	PDFStreamDecoderOptions,
	PDFStreamInflateFunction,
} from '../types.js'
import {
	isArray,
	isFunction,
	optionalOption,
	optionFaultToError,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { createInflateDecoder, isImageError } from '@orkestrel/image'
import { isPDFError, PDFError } from '../errors.js'
import {
	applyPDFPNGPredictor,
	applyPDFTIFFPredictor,
	describePDFReceivedValue,
	readPDFBigEndianBits,
	readPDFDecodePolicy,
} from '../helpers.js'
import { parsePDFHexDigit } from '../parsers.js'
import { isPDFByteArray, isPDFName, isPDFStreamLimits } from '../validators.js'

/**
 * Decodes PDF stream filters synchronously under byte and expansion-ratio caps.
 *
 * @remarks
 * Implements `FlateDecode`, `LZWDecode`, `ASCIIHexDecode`, and `ASCII85Decode` with PNG and TIFF
 * predictors. The native `DecompressionStream` is asynchronous and cannot stop mid-stream at a byte
 * or ratio cap, so an untrusted stream would inflate fully before any check; this decoder refuses
 * with `LIMIT` as soon as its output passes `min(bytes, max(floor, input * ratio))`.
 *
 * @example
 * ```ts
 * const decoder = new PDFStreamDecoder({ limits: { bytes: 1_048_576, ratio: 100, floor: 262_144 } })
 * decoder.decode({ category: 'stream', dictionary: new Map(), raw: new Uint8Array([65]) }) // Uint8Array [65]
 * ```
 */
export class PDFStreamDecoder implements PDFStreamDecoderInterface {
	readonly #limits: PDFLimitPolicy['stream']
	readonly #inflate: PDFStreamInflateFunction | undefined

	/**
	 * Creates a stream decoder bound to one set of decompression caps.
	 *
	 * @param options - Output byte cap, expansion ratio cap, small-stream floor, and optional raw inflater
	 * @throws {@link PDFError} With `FORMAT` when `inflate` is defined and not a function
	 */
	constructor(options: PDFStreamDecoderOptions) {
		const resolved = resolveOptionFields(
			options,
			{
				limits: requiredOption(isPDFStreamLimits),
				inflate: optionalOption((value): value is PDFStreamInflateFunction => isFunction(value)),
			},
			{
				door: 'PDFStreamDecoder',
				refuse: (fault) =>
					new PDFError(optionFaultToError(fault, 'PDFStreamDecoder').message, {
						code: 'FORMAT',
						context: { path: fault.path, reason: fault.reason },
					}),
			},
		)
		this.#limits = resolved.limits
		this.#inflate = resolved.inflate
	}

	/** Holds the output byte cap, expansion ratio cap, and small-stream floor this decoder enforces. */
	get limits(): PDFLimitPolicy['stream'] {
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
			rawFilter === undefined ? [] : isArray(rawFilter) ? rawFilter : [rawFilter]
		if (filters.length === 0) {
			if (stream.raw.length > this.#limits.bytes) {
				throw new PDFError(
					`Uncompressed stream size ${stream.raw.length} exceeds limit of ${this.#limits.bytes} bytes.`,
					{ code: 'LIMIT', context: { bytes: stream.raw.length, limit: this.#limits.bytes } },
				)
			}
			return new Uint8Array(stream.raw)
		}
		if (filters.length > 8) {
			throw new PDFError(`PDF stream /Filter chain length ${filters.length} exceeds limit of 8.`, {
				code: 'LIMIT',
				context: { filters: filters.length, limit: 8 },
			})
		}
		const rawParameters = stream.dictionary.get('DecodeParms')
		const parameterList: readonly PDFObject[] = isArray(rawParameters)
			? rawParameters
			: rawParameters !== undefined
				? [rawParameters]
				: []
		const pipelineLimit = this.#computeStreamLimit(stream.raw.length)
		const firstFilter = filters[0]
		if (firstFilter === undefined) return new Uint8Array(stream.raw)
		let current = this.#applyFilter(stream.raw, firstFilter, parameterList[0], pipelineLimit)
		for (let index = 1; index < filters.length; index += 1) {
			const filter = filters[index]
			if (filter !== undefined) {
				current = this.#applyFilter(current, filter, parameterList[index], pipelineLimit)
			}
		}
		return current
	}

	// Applies one `/Filter` stage and its `/DecodeParms` predictor to the bytes of the previous stage.
	#applyFilter(
		data: Uint8Array,
		filter: PDFObject,
		rawParameters: PDFObject | undefined,
		limit: number,
	): Uint8Array<ArrayBuffer> {
		if (!isPDFName(filter)) {
			throw new PDFError('PDF stream /Filter entry must be a name.', { code: 'FORMAT' })
		}
		const parameters = readPDFDecodePolicy(rawParameters)
		const name = filter.value
		if (name === 'FlateDecode' || name === 'Fl') {
			return this.#applyPredictor(this.#decodeFlate(data, limit), parameters)
		}
		if (name === 'LZWDecode' || name === 'LZW') {
			return this.#applyPredictor(
				this.#decodeLZW(data, parameters?.earlyChange ?? 1, limit),
				parameters,
			)
		}
		if (name === 'ASCIIHexDecode' || name === 'AHx') return this.#decodeASCIIHex(data, limit)
		if (name === 'ASCII85Decode' || name === 'A85') return this.#decodeASCII85(data, limit)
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

	// Validates the RFC 1950 zlib header and inflates the stream through `@orkestrel/image` under caps.
	#decodeFlate(bytes: Uint8Array, limit: number): Uint8Array<ArrayBuffer> {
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
		try {
			const inflated =
				this.#inflate !== undefined
					? this.#inflate(bytes.subarray(2), limit)
					: createInflateDecoder(bytes, { limit, checksum: false }).decompress()
			if (!isPDFByteArray(inflated)) {
				throw new PDFError(
					`FlateDecode custom inflate must return a Uint8Array backed by an ArrayBuffer; received ${describePDFReceivedValue(inflated)}.`,
					{ code: 'FORMAT', context: { key: 'inflate' } },
				)
			}
			if (inflated.length > limit) {
				throw new PDFError(
					`FlateDecode output (${inflated.length} bytes) exceeds limit of ${limit} bytes.`,
					{ code: 'LIMIT', context: { bytes: inflated.length, limit } },
				)
			}
			return inflated
		} catch (error) {
			if (isPDFError(error)) throw error
			if (isImageError(error)) {
				throw new PDFError(error.message, {
					code: error.code === 'LIMIT' ? 'LIMIT' : 'FORMAT',
					...(error.context !== undefined ? { context: error.context } : {}),
					cause: error,
				})
			}
			throw new PDFError(
				error instanceof Error ? error.message : 'FlateDecode custom inflate failed.',
				{ code: 'FORMAT', cause: error },
			)
		}
	}

	// Decodes a PDF `ASCIIHexDecode` byte stream up to its `>` marker under configured limits.
	#decodeASCIIHex(bytes: Uint8Array, limit: number): Uint8Array<ArrayBuffer> {
		const out = new Uint8Array(Math.min(limit, Math.ceil(bytes.length / 2)))
		let outLength = 0
		let pending = -1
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
			if (pending < 0) {
				if (outLength + 1 > limit) {
					throw new PDFError(`ASCIIHexDecode output exceeded limit of ${limit} bytes.`, {
						code: 'LIMIT',
						context: { limit },
					})
				}
				pending = val
			} else {
				out[outLength] = (pending << 4) | val
				outLength += 1
				pending = -1
			}
		}
		const finalLength = pending >= 0 ? outLength + 1 : outLength
		if (pending >= 0) {
			out[outLength] = pending << 4
		}
		return finalLength === out.length ? out : out.subarray(0, finalLength)
	}

	// Decodes a PDF `ASCII85Decode` byte stream up to its `~>` marker under configured limits.
	#decodeASCII85(bytes: Uint8Array, limit: number): Uint8Array<ArrayBuffer> {
		let out: Uint8Array<ArrayBuffer> = new Uint8Array(Math.min(limit, Math.max(64, bytes.length)))
		let outPos = 0
		let tuple = 0
		let count = 0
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
				if (count !== 0) {
					throw new PDFError(
						`ASCII85Decode "z" shortcut inside partial tuple at offset ${index}.`,
						{
							code: 'FORMAT',
							context: { offset: index },
						},
					)
				}
				if (outPos + 4 > limit) {
					throw new PDFError(`ASCII85Decode output exceeded limit of ${limit} bytes.`, {
						code: 'LIMIT',
						context: { limit },
					})
				}
				if (outPos + 4 > out.length) {
					const grown = new Uint8Array(Math.min(limit, Math.max(out.length * 2, outPos + 4, 64)))
					grown.set(out.subarray(0, outPos))
					out = grown
				}
				out[outPos] = 0
				out[outPos + 1] = 0
				out[outPos + 2] = 0
				out[outPos + 3] = 0
				outPos += 4
				continue
			}
			if (b < 33 || b > 117) {
				throw new PDFError(`Invalid ASCII85Decode byte ${b} at offset ${index}.`, {
					code: 'FORMAT',
					context: { offset: index, byte: b },
				})
			}
			tuple = tuple * 85 + (b - 33)
			count += 1
			if (count === 5) {
				if (tuple > 0xffffffff) {
					throw new PDFError(`ASCII85Decode 5-tuple overflow at offset ${index}.`, {
						code: 'FORMAT',
						context: { offset: index },
					})
				}
				if (outPos + 4 > limit) {
					throw new PDFError(`ASCII85Decode output exceeded limit of ${limit} bytes.`, {
						code: 'LIMIT',
						context: { limit },
					})
				}
				if (outPos + 4 > out.length) {
					const grown = new Uint8Array(Math.min(limit, Math.max(out.length * 2, outPos + 4, 64)))
					grown.set(out.subarray(0, outPos))
					out = grown
				}
				out[outPos] = (tuple >>> 24) & 0xff
				out[outPos + 1] = (tuple >>> 16) & 0xff
				out[outPos + 2] = (tuple >>> 8) & 0xff
				out[outPos + 3] = tuple & 0xff
				outPos += 4
				tuple = 0
				count = 0
			}
		}
		if (count === 1) {
			throw new PDFError('ASCII85Decode stream ended with a single dangling digit.', {
				code: 'FORMAT',
			})
		}
		if (count > 1) {
			const emit = count - 1
			if (outPos + emit > limit) {
				throw new PDFError(`ASCII85Decode output exceeded limit of ${limit} bytes.`, {
					code: 'LIMIT',
					context: { limit },
				})
			}
			const padded =
				count === 2
					? ((tuple * 85 + 84) * 85 + 84) * 85 + 84
					: count === 3
						? (tuple * 85 + 84) * 85 + 84
						: tuple * 85 + 84
			if (padded > 0xffffffff) {
				throw new PDFError('ASCII85Decode final tuple overflow.', { code: 'FORMAT' })
			}
			if (outPos + emit <= out.length) {
				if (emit >= 1) out[outPos] = (padded >>> 24) & 0xff
				if (emit >= 2) out[outPos + 1] = (padded >>> 16) & 0xff
				if (emit >= 3) out[outPos + 2] = (padded >>> 8) & 0xff
				return outPos + emit === out.length ? out : out.subarray(0, outPos + emit)
			}
			const finalOut = new Uint8Array(outPos + emit)
			finalOut.set(out.subarray(0, outPos))
			if (emit >= 1) finalOut[outPos] = (padded >>> 24) & 0xff
			if (emit >= 2) finalOut[outPos + 1] = (padded >>> 16) & 0xff
			if (emit >= 3) finalOut[outPos + 2] = (padded >>> 8) & 0xff
			return finalOut
		}
		return outPos === out.length ? out : out.subarray(0, outPos)
	}

	// Decodes a PDF/TIFF `LZWDecode` byte stream supporting `EarlyChange` `0` and `1` under limits.
	#decodeLZW(bytes: Uint8Array, earlyChange: number, limit: number): Uint8Array<ArrayBuffer> {
		if (earlyChange !== 0 && earlyChange !== 1) {
			throw new PDFError(`Invalid LZW EarlyChange parameter ${String(earlyChange)}.`, {
				code: 'FORMAT',
				context: { earlyChange },
			})
		}
		if (bytes.length === 0) return new Uint8Array(0)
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
		for (let at = 0; at < totalBits; at = bitPos) {
			if (at + codeBits > totalBits) break
			const code = readPDFBigEndianBits(bytes, at, codeBits)
			bitPos = at + codeBits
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
			if (outPos + entryLen > out.length) {
				const grown = new Uint8Array(
					Math.min(limit, Math.max(out.length * 2, outPos + entryLen, 64)),
				)
				grown.set(out.subarray(0, outPos))
				out = grown
			}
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
			if (codeBits < 12 && nextCode === (1 << codeBits) - earlyChange) {
				codeBits += 1
			}
		}
		if (!done) {
			throw new PDFError('LZWDecode stream ended before EOD code 257.', { code: 'FORMAT' })
		}
		return out.slice(0, outPos)
	}

	// Applies a PDF `/Predictor` transform (`1` none, `2` TIFF, `10..15` PNG) to decoded bytes.
	#applyPredictor(
		bytes: Uint8Array<ArrayBuffer>,
		parameters?: PDFDecodePolicy,
	): Uint8Array<ArrayBuffer> {
		const predictor = parameters?.predictor ?? 1
		if (predictor === 1) return bytes
		if (predictor === 2) return applyPDFTIFFPredictor(bytes, parameters)
		if (predictor >= 10 && predictor <= 15) return applyPDFPNGPredictor(bytes, parameters)
		throw new PDFError(`Unsupported PDF stream /Predictor ${predictor}.`, {
			code: 'UNSUPPORTED',
			context: { predictor },
		})
	}
}
