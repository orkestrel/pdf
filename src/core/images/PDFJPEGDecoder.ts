import type { PDFDecodedImage, PDFJPEGComponent, PDFJPEGHuffmanTable } from '../types.js'
import { PDF_JPEG_ZIGZAG } from '../constants.js'
import { PDFError } from '../errors.js'

/**
 * Decodes baseline, extended sequential, and progressive JPEG byte streams into RGB24 pixels.
 *
 * @example
 * ```ts
 * const decoded = new PDFJPEGDecoder(jpegBytes).decode()
 * decoded.rgb.length === decoded.width * decoded.height * 3 // true
 * ```
 */
export class PDFJPEGDecoder {
	readonly #bytes: Uint8Array
	#pos = 0
	#bitBuf = 0
	#bitCount = 0
	#width = 0
	#height = 0
	#progressive = false
	#maxH = 1
	#maxV = 1
	#restartInterval = 0
	#adobeTransform = -1
	#hasJFIF = false
	readonly #components: PDFJPEGComponent[] = []
	readonly #quantizers: Array<Int32Array | undefined> = [undefined, undefined, undefined, undefined]
	readonly #dcTables: Array<PDFJPEGHuffmanTable | undefined> = [
		undefined,
		undefined,
		undefined,
		undefined,
	]
	readonly #acTables: Array<PDFJPEGHuffmanTable | undefined> = [
		undefined,
		undefined,
		undefined,
		undefined,
	]
	#eobRun = 0
	#restartsRemaining = 0

	/**
	 * Creates a JPEG decoder over raw `DCTDecode` or standalone JPEG bytes.
	 *
	 * @param bytes - Encoded JPEG byte buffer
	 */
	constructor(bytes: Uint8Array) {
		this.#bytes = bytes
	}

	/**
	 * Parses JPEG markers, decodes all scans, applies IDCT, upsamples chroma, and outputs RGB24 pixels.
	 *
	 * @returns Decoded {@link PDFDecodedImage}
	 * @throws {@link PDFError} With `FORMAT` on invalid markers or truncated data, or `UNSUPPORTED` on arithmetic/12-bit JPEG
	 */
	decode(): PDFDecodedImage {
		if (this.#bytes.length < 4 || this.#bytes[0] !== 0xff || this.#bytes[1] !== 0xd8) {
			throw new PDFError('JPEG stream is missing SOI marker.', { code: 'FORMAT' })
		}
		this.#pos = 2
		const coefficients: Int16Array[] = []
		const blockDims: Array<readonly [cols: number, rows: number]> = []

		for (let step = 0; step < 10_000 && this.#pos < this.#bytes.length; step += 1) {
			const marker = this.#nextMarker()
			if (marker === -1 || marker === 0xd9) break
			if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) continue
			if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
				this.#parseSOF(marker === 0xc2)
				if (coefficients.length === 0) {
					const mcuCols = Math.ceil(this.#width / (this.#maxH * 8))
					const mcuRows = Math.ceil(this.#height / (this.#maxV * 8))
					for (const comp of this.#components) {
						const cols = mcuCols * comp.hSample
						const rows = mcuRows * comp.vSample
						blockDims.push([cols, rows])
						coefficients.push(new Int16Array(cols * rows * 64))
					}
				}
			} else if (marker === 0xc4) {
				this.#parseDHT()
			} else if (marker === 0xdb) {
				this.#parseDQT()
			} else if (marker === 0xdd) {
				this.#parseDRI()
			} else if (marker === 0xe0) {
				this.#parseAPP0()
			} else if (marker === 0xee) {
				this.#parseAPP14()
			} else if (marker === 0xda) {
				this.#decodeScan(coefficients, blockDims)
			} else if (marker === 0xc3 || marker === 0xc9 || marker === 0xca || marker === 0xcb) {
				throw new PDFError(`Unsupported JPEG SOF marker 0x${marker.toString(16)}.`, {
					code: 'UNSUPPORTED',
					context: { marker },
				})
			} else {
				this.#skipSegment()
			}
		}

		if (this.#width <= 0 || this.#height <= 0 || this.#components.length === 0) {
			throw new PDFError('JPEG stream contains no valid frame header.', { code: 'FORMAT' })
		}
		const planes = this.#components.map((comp, idx) => {
			const dims = blockDims[idx] ?? [1, 1]
			const planeW = dims[0] * 8
			const planeH = dims[1] * 8
			const plane = new Uint8Array(planeW * planeH)
			const quant = this.#quantizers[comp.quantizer] ?? new Int32Array(64).fill(1)
			const coeffs = coefficients[idx] ?? new Int16Array(0)
			for (let by = 0; by < dims[1]; by += 1) {
				for (let bx = 0; bx < dims[0]; bx += 1) {
					const blockIdx = (by * dims[0] + bx) * 64
					this.#computeJPEGIDCTBlock(
						coeffs.subarray(blockIdx, blockIdx + 64),
						quant,
						plane,
						by * 8 * planeW + bx * 8,
						planeW,
					)
				}
			}
			return { plane, planeW, planeH, hSample: comp.hSample, vSample: comp.vSample }
		})

		return {
			width: this.#width,
			height: this.#height,
			rgb: this.#assembleRGB(planes),
		}
	}

	#readUint16(): number {
		const hi = this.#bytes[this.#pos] ?? 0
		const lo = this.#bytes[this.#pos + 1] ?? 0
		this.#pos += 2
		return (hi << 8) | lo
	}

	#nextMarker(): number {
		for (let guard = 0; guard < this.#bytes.length && this.#pos < this.#bytes.length; guard += 1) {
			const b = this.#bytes[this.#pos] ?? 0
			this.#pos += 1
			if (b === 0xff) {
				for (let skip = 0; skip < 16 && this.#pos < this.#bytes.length; skip += 1) {
					const m = this.#bytes[this.#pos] ?? 0
					if (m !== 0xff) {
						this.#pos += 1
						return m
					}
					this.#pos += 1
				}
			}
		}
		return -1
	}

	#skipSegment(): void {
		if (this.#pos + 2 > this.#bytes.length) {
			this.#pos = this.#bytes.length
			return
		}
		const len = this.#readUint16()
		this.#pos = Math.min(this.#bytes.length, this.#pos + Math.max(0, len - 2))
	}

	#parseSOF(progressive: boolean): void {
		const len = this.#readUint16()
		const end = Math.min(this.#bytes.length, this.#pos + Math.max(0, len - 2))
		const precision = this.#bytes[this.#pos] ?? 0
		if (precision !== 8) {
			throw new PDFError(`Unsupported JPEG sample precision ${precision}.`, {
				code: 'UNSUPPORTED',
				context: { precision },
			})
		}
		this.#progressive = progressive
		this.#height = ((this.#bytes[this.#pos + 1] ?? 0) << 8) | (this.#bytes[this.#pos + 2] ?? 0)
		this.#width = ((this.#bytes[this.#pos + 3] ?? 0) << 8) | (this.#bytes[this.#pos + 4] ?? 0)
		const nComp = this.#bytes[this.#pos + 5] ?? 0
		this.#pos += 6
		this.#components.length = 0
		this.#maxH = 1
		this.#maxV = 1
		for (let i = 0; i < nComp && this.#pos + 3 <= end; i += 1) {
			const id = this.#bytes[this.#pos] ?? 0
			const hv = this.#bytes[this.#pos + 1] ?? 0x11
			const quantizer = this.#bytes[this.#pos + 2] ?? 0
			this.#pos += 3
			const hSample = Math.max(1, Math.min(4, hv >>> 4))
			const vSample = Math.max(1, Math.min(4, hv & 0x0f))
			if (hSample > this.#maxH) this.#maxH = hSample
			if (vSample > this.#maxV) this.#maxV = vSample
			this.#components.push({
				id,
				hSample,
				vSample,
				quantizer,
				dcTable: 0,
				acTable: 0,
			})
		}
		this.#pos = end
	}

	#parseDHT(): void {
		const len = this.#readUint16()
		const end = Math.min(this.#bytes.length, this.#pos + Math.max(0, len - 2))
		for (let guard = 0; guard < 16 && this.#pos + 17 <= end; guard += 1) {
			const info = this.#bytes[this.#pos] ?? 0
			this.#pos += 1
			const tableClass = info >>> 4
			const tableId = info & 0x0f
			const counts = this.#bytes.subarray(this.#pos, this.#pos + 16)
			this.#pos += 16
			const total = counts.reduce((sum, count) => sum + count, 0)
			if (this.#pos + total > end) break
			const values = this.#bytes.subarray(this.#pos, this.#pos + total)
			this.#pos += total
			const table = this.#buildJPEGHuffmanTable(counts, values)
			if (tableClass === 0 && tableId < 4) this.#dcTables[tableId] = table
			else if (tableClass === 1 && tableId < 4) this.#acTables[tableId] = table
		}
		this.#pos = end
	}

	#parseDQT(): void {
		const len = this.#readUint16()
		const end = Math.min(this.#bytes.length, this.#pos + Math.max(0, len - 2))
		for (let guard = 0; guard < 8 && this.#pos < end; guard += 1) {
			const info = this.#bytes[this.#pos] ?? 0
			this.#pos += 1
			const precision = info >>> 4
			const id = info & 0x0f
			const elemSize = precision === 0 ? 1 : 2
			if (this.#pos + 64 * elemSize > end) break
			const table = new Int32Array(64)
			for (let k = 0; k < 64; k += 1) {
				const val =
					precision === 0
						? (this.#bytes[this.#pos + k] ?? 1)
						: ((this.#bytes[this.#pos + k * 2] ?? 0) << 8) |
							(this.#bytes[this.#pos + k * 2 + 1] ?? 1)
				table[PDF_JPEG_ZIGZAG[k] ?? k] = val
			}
			this.#pos += 64 * elemSize
			if (id < 4) this.#quantizers[id] = table
		}
		this.#pos = end
	}

	#parseDRI(): void {
		const len = this.#readUint16()
		if (len >= 4 && this.#pos + 2 <= this.#bytes.length) {
			this.#restartInterval = this.#readUint16()
			this.#pos += Math.max(0, len - 4)
		} else {
			this.#pos = Math.min(this.#bytes.length, this.#pos + Math.max(0, len - 2))
		}
	}

	#parseAPP0(): void {
		const len = this.#readUint16()
		if (
			len >= 7 &&
			this.#bytes[this.#pos] === 0x4a &&
			this.#bytes[this.#pos + 1] === 0x46 &&
			this.#bytes[this.#pos + 2] === 0x49 &&
			this.#bytes[this.#pos + 3] === 0x46 &&
			this.#bytes[this.#pos + 4] === 0x00
		) {
			this.#hasJFIF = true
		}
		this.#pos = Math.min(this.#bytes.length, this.#pos + Math.max(0, len - 2))
	}

	#parseAPP14(): void {
		const len = this.#readUint16()
		if (
			len >= 14 &&
			this.#bytes[this.#pos] === 0x41 &&
			this.#bytes[this.#pos + 1] === 0x64 &&
			this.#bytes[this.#pos + 2] === 0x6f &&
			this.#bytes[this.#pos + 3] === 0x62 &&
			this.#bytes[this.#pos + 4] === 0x65
		) {
			this.#adobeTransform = this.#bytes[this.#pos + 11] ?? -1
		}
		this.#pos = Math.min(this.#bytes.length, this.#pos + Math.max(0, len - 2))
	}

	#decodeScan(
		coefficients: readonly Int16Array[],
		blockDims: ReadonlyArray<readonly [cols: number, rows: number]>,
	): void {
		const len = this.#readUint16()
		const headerEnd = Math.min(this.#bytes.length, this.#pos + Math.max(0, len - 2))
		const scanCompCount = this.#bytes[this.#pos] ?? 0
		this.#pos += 1
		const scanIndices: number[] = []
		for (let i = 0; i < scanCompCount && this.#pos + 2 <= headerEnd; i += 1) {
			const compId = this.#bytes[this.#pos] ?? 0
			const sel = this.#bytes[this.#pos + 1] ?? 0
			this.#pos += 2
			const compIdx = this.#components.findIndex((c) => c.id === compId)
			if (compIdx !== -1) {
				const existing = this.#components[compIdx]
				if (existing !== undefined) {
					this.#components[compIdx] = {
						...existing,
						dcTable: sel >>> 4,
						acTable: sel & 0x0f,
					}
				}
				scanIndices.push(compIdx)
			}
		}
		const ss = this.#bytes[this.#pos] ?? 0
		const se = this.#bytes[this.#pos + 1] ?? 63
		const approx = this.#bytes[this.#pos + 2] ?? 0
		const ah = approx >>> 4
		const al = approx & 0x0f
		this.#pos = headerEnd
		this.#bitBuf = 0
		this.#bitCount = 0
		this.#eobRun = 0
		this.#restartsRemaining = this.#restartInterval

		const dcPreds = new Int32Array(this.#components.length)
		if (scanIndices.length === 1 && this.#progressive) {
			const compIdx = scanIndices[0] ?? 0
			const comp = this.#components[compIdx]
			const dims = blockDims[compIdx]
			const coeffs = coefficients[compIdx]
			if (comp === undefined || dims === undefined || coeffs === undefined) return
			const blocksX = Math.ceil((this.#width * comp.hSample) / (this.#maxH * 8))
			const blocksY = Math.ceil((this.#height * comp.vSample) / (this.#maxV * 8))
			for (let by = 0; by < blocksY; by += 1) {
				for (let bx = 0; bx < blocksX; bx += 1) {
					this.#checkRestart(dcPreds)
					const offset = (by * dims[0] + bx) * 64
					this.#decodeProgBlock(comp, compIdx, coeffs, offset, ss, se, ah, al, dcPreds)
				}
			}
			return
		}

		const mcuCols = Math.ceil(this.#width / (this.#maxH * 8))
		const mcuRows = Math.ceil(this.#height / (this.#maxV * 8))
		for (let my = 0; my < mcuRows; my += 1) {
			for (let mx = 0; mx < mcuCols; mx += 1) {
				this.#checkRestart(dcPreds)
				for (const compIdx of scanIndices) {
					const comp = this.#components[compIdx]
					const dims = blockDims[compIdx]
					const coeffs = coefficients[compIdx]
					if (comp === undefined || dims === undefined || coeffs === undefined) continue
					const hRun = scanIndices.length === 1 ? 1 : comp.hSample
					const vRun = scanIndices.length === 1 ? 1 : comp.vSample
					for (let vy = 0; vy < vRun; vy += 1) {
						for (let hx = 0; hx < hRun; hx += 1) {
							const bx = mx * comp.hSample + hx
							const by = my * comp.vSample + vy
							const offset = (by * dims[0] + bx) * 64
							if (this.#progressive) {
								this.#decodeProgBlock(comp, compIdx, coeffs, offset, ss, se, ah, al, dcPreds)
							} else {
								this.#decodeBaselineBlock(comp, compIdx, coeffs, offset, dcPreds)
							}
						}
					}
				}
			}
		}
	}

	#checkRestart(dcPreds: Int32Array): void {
		if (this.#restartInterval <= 0) return
		if (this.#restartsRemaining === 0) {
			this.#restartsRemaining = this.#restartInterval
			dcPreds.fill(0)
			this.#eobRun = 0
			this.#bitBuf = 0
			this.#bitCount = 0
			if (
				this.#pos + 1 < this.#bytes.length &&
				this.#bytes[this.#pos] === 0xff &&
				(this.#bytes[this.#pos + 1] ?? 0) >= 0xd0 &&
				(this.#bytes[this.#pos + 1] ?? 0) <= 0xd7
			) {
				this.#pos += 2
			}
		}
		this.#restartsRemaining -= 1
	}

	#fillBits(): void {
		for (let guard = 0; guard < 4 && this.#bitCount <= 24; guard += 1) {
			if (this.#pos >= this.#bytes.length) {
				this.#bitBuf = (this.#bitBuf << 8) >>> 0
				this.#bitCount += 8
				continue
			}
			const byte = this.#bytes[this.#pos] ?? 0
			if (byte === 0xff) {
				const next = this.#bytes[this.#pos + 1] ?? 0
				if (next === 0x00) {
					this.#pos += 2
				} else {
					this.#bitBuf = (this.#bitBuf << 8) >>> 0
					this.#bitCount += 8
					continue
				}
			} else {
				this.#pos += 1
			}
			this.#bitBuf = (this.#bitBuf | (byte << (24 - this.#bitCount))) >>> 0
			this.#bitCount += 8
		}
	}

	#readBits(count: number): number {
		if (count === 0) return 0
		if (this.#bitCount < count) this.#fillBits()
		const val = this.#bitBuf >>> (32 - count)
		this.#bitBuf = (this.#bitBuf << count) >>> 0
		this.#bitCount = Math.max(0, this.#bitCount - count)
		return val
	}

	#extend(val: number, bits: number): number {
		if (bits === 0) return 0
		const threshold = 1 << (bits - 1)
		return val < threshold ? val + (-1 << bits) + 1 : val
	}

	#decodeHuffman(table: PDFJPEGHuffmanTable | undefined): number {
		if (table === undefined) return 0
		if (this.#bitCount < 16) this.#fillBits()
		const fastEntry = table.fast[this.#bitBuf >>> 24] ?? -1
		if (fastEntry >= 0) {
			const len = fastEntry & 15
			this.#bitBuf = (this.#bitBuf << len) >>> 0
			this.#bitCount = Math.max(0, this.#bitCount - len)
			return fastEntry >>> 4
		}
		const initialCode = this.#bitBuf >>> 24
		this.#bitBuf = (this.#bitBuf << 8) >>> 0
		this.#bitCount = Math.max(0, this.#bitCount - 8)
		let code = initialCode
		for (let bits = 9; bits <= 16; bits += 1) {
			if (this.#bitCount < 1) this.#fillBits()
			code = (code << 1) | (this.#bitBuf >>> 31)
			this.#bitBuf = (this.#bitBuf << 1) >>> 0
			this.#bitCount = Math.max(0, this.#bitCount - 1)
			const maxC = table.maxCode[bits] ?? -1
			if (maxC >= 0 && code <= maxC) {
				const idx = (table.valOffset[bits] ?? 0) + code
				return table.values[idx] ?? 0
			}
		}
		return 0
	}

	#decodeBaselineBlock(
		comp: PDFJPEGComponent,
		compIdx: number,
		coeffs: Int16Array,
		offset: number,
		dcPreds: Int32Array,
	): void {
		const dcTable = this.#dcTables[comp.dcTable]
		const acTable = this.#acTables[comp.acTable]
		const dcBits = this.#decodeHuffman(dcTable)
		const dcDiff = dcBits > 0 ? this.#extend(this.#readBits(dcBits), dcBits) : 0
		const dcVal = (dcPreds[compIdx] ?? 0) + dcDiff
		dcPreds[compIdx] = dcVal
		coeffs[offset] = dcVal

		let k = 1
		for (let step = 0; step < 64 && k < 64; step += 1) {
			const rs = this.#decodeHuffman(acTable)
			const run = rs >>> 4
			const size = rs & 0x0f
			if (size === 0) {
				if (run === 15) {
					k += 16
					continue
				}
				break
			}
			k += run
			if (k >= 64) break
			const acVal = this.#extend(this.#readBits(size), size)
			coeffs[offset + (PDF_JPEG_ZIGZAG[k] ?? k)] = acVal
			k += 1
		}
	}

	#decodeProgBlock(
		comp: PDFJPEGComponent,
		compIdx: number,
		coeffs: Int16Array,
		offset: number,
		ss: number,
		se: number,
		ah: number,
		al: number,
		dcPreds: Int32Array,
	): void {
		if (ss === 0) {
			if (ah === 0) {
				const bits = this.#decodeHuffman(this.#dcTables[comp.dcTable])
				const diff = bits > 0 ? this.#extend(this.#readBits(bits), bits) : 0
				const val = (dcPreds[compIdx] ?? 0) + diff
				dcPreds[compIdx] = val
				coeffs[offset] = val << al
			} else if (this.#readBits(1) !== 0) {
				coeffs[offset] = (coeffs[offset] ?? 0) | (1 << al)
			}
			return
		}
		const acTable = this.#acTables[comp.acTable]
		if (ah === 0) {
			if (this.#eobRun > 0) {
				this.#eobRun -= 1
				return
			}
			let k = ss
			for (let step = 0; step < 64 && k <= se; step += 1) {
				const rs = this.#decodeHuffman(acTable)
				const run = rs >>> 4
				const size = rs & 0x0f
				if (size === 0) {
					if (run === 15) {
						k += 16
						continue
					}
					this.#eobRun = (1 << run) + this.#readBits(run) - 1
					break
				}
				k += run
				if (k > se) break
				coeffs[offset + (PDF_JPEG_ZIGZAG[k] ?? k)] = this.#extend(this.#readBits(size), size) << al
				k += 1
			}
			return
		}
		const bit = 1 << al
		if (this.#eobRun > 0) {
			this.#eobRun -= 1
			for (let k = ss; k <= se; k += 1) {
				const z = PDF_JPEG_ZIGZAG[k] ?? k
				const cur = coeffs[offset + z] ?? 0
				if (cur !== 0 && this.#readBits(1) !== 0) {
					coeffs[offset + z] = cur + (cur > 0 ? bit : -bit)
				}
			}
			return
		}
		let k = ss
		for (let step = 0; step < 64 && k <= se; step += 1) {
			const rs = this.#decodeHuffman(acTable)
			const run = rs >>> 4
			const size = rs & 0x0f
			const newVal = size === 1 ? (this.#readBits(1) !== 0 ? bit : -bit) : 0
			if (size === 0 && run < 15) {
				this.#eobRun = (1 << run) + this.#readBits(run) - 1
				for (let j = k; j <= se; j += 1) {
					const z = PDF_JPEG_ZIGZAG[j] ?? j
					const cur = coeffs[offset + z] ?? 0
					if (cur !== 0 && this.#readBits(1) !== 0) {
						coeffs[offset + z] = cur + (cur > 0 ? bit : -bit)
					}
				}
				break
			}
			let zerosToSkip = run
			for (let sub = 0; sub < 64 && k <= se; sub += 1) {
				const z = PDF_JPEG_ZIGZAG[k] ?? k
				const cur = coeffs[offset + z] ?? 0
				if (cur !== 0) {
					if (this.#readBits(1) !== 0) {
						coeffs[offset + z] = cur + (cur > 0 ? bit : -bit)
					}
					k += 1
				} else if (zerosToSkip === 0) {
					if (size === 1) coeffs[offset + z] = newVal
					k += 1
					break
				} else {
					zerosToSkip -= 1
					k += 1
				}
			}
		}
	}

	#assembleRGB(
		planes: ReadonlyArray<{
			readonly plane: Uint8Array
			readonly planeW: number
			readonly planeH: number
			readonly hSample: number
			readonly vSample: number
		}>,
	): Uint8Array<ArrayBuffer> {
		const w = this.#width
		const h = this.#height
		const out = new Uint8Array(w * h * 3)
		const p0 = planes[0]
		if (p0 === undefined) return out
		if (planes.length === 1) {
			for (let y = 0; y < h; y += 1) {
				for (let x = 0; x < w; x += 1) {
					const v = p0.plane[y * p0.planeW + x] ?? 0
					const dst = (y * w + x) * 3
					out[dst] = v
					out[dst + 1] = v
					out[dst + 2] = v
				}
			}
			return out
		}
		const p1 = planes[1] ?? p0
		const p2 = planes[2] ?? p0
		const isRGB =
			this.#adobeTransform === 0 ||
			(!this.#hasJFIF &&
				this.#components[0]?.id === 82 &&
				this.#components[1]?.id === 71 &&
				this.#components[2]?.id === 66)
		const isCMYK = planes.length === 4
		const p3 = planes[3]
		const sx0 = p0.hSample / this.#maxH
		const sy0 = p0.vSample / this.#maxV
		const sx1 = p1.hSample / this.#maxH
		const sy1 = p1.vSample / this.#maxV
		const sx2 = p2.hSample / this.#maxH
		const sy2 = p2.vSample / this.#maxV
		const sx3 = p3 !== undefined ? p3.hSample / this.#maxH : 1
		const sy3 = p3 !== undefined ? p3.vSample / this.#maxV : 1

		for (let y = 0; y < h; y += 1) {
			const y0 = Math.floor(y * sy0) * p0.planeW
			const y1Pair = this.#chromaRowPair(y, sy1, p1.planeH)
			const y2Pair = this.#chromaRowPair(y, sy2, p2.planeH)
			const y3 = p3 !== undefined ? Math.floor(y * sy3) * p3.planeW : 0
			for (let x = 0; x < w; x += 1) {
				const c0 = p0.plane[y0 + Math.floor(x * sx0)] ?? 0
				const c1 = this.#sampleChroma(p1.plane, p1.planeW, x, sx1, y1Pair)
				const c2 = this.#sampleChroma(p2.plane, p2.planeW, x, sx2, y2Pair)
				const dst = (y * w + x) * 3
				if (isCMYK && p3 !== undefined) {
					const kVal = (p3.plane[y3 + Math.floor(x * sx3)] ?? 0) / 255
					if (this.#adobeTransform === 2) {
						const cb = c1 - 128
						const cr = c2 - 128
						const r = 255 - Math.max(0, Math.min(255, Math.round(c0 + 1.402 * cr)))
						const g =
							255 - Math.max(0, Math.min(255, Math.round(c0 - 0.344136 * cb - 0.714136 * cr)))
						const b = 255 - Math.max(0, Math.min(255, Math.round(c0 + 1.772 * cb)))
						out[dst] = Math.round(r * kVal)
						out[dst + 1] = Math.round(g * kVal)
						out[dst + 2] = Math.round(b * kVal)
					} else {
						out[dst] = Math.round(c0 * kVal)
						out[dst + 1] = Math.round(c1 * kVal)
						out[dst + 2] = Math.round(c2 * kVal)
					}
				} else if (isRGB && planes.length === 3) {
					out[dst] = c0
					out[dst + 1] = c1
					out[dst + 2] = c2
				} else {
					const cb = c1 - 128
					const cr = c2 - 128
					out[dst] = Math.max(0, Math.min(255, Math.round(c0 + 1.402 * cr)))
					out[dst + 1] = Math.max(0, Math.min(255, Math.round(c0 - 0.344136 * cb - 0.714136 * cr)))
					out[dst + 2] = Math.max(0, Math.min(255, Math.round(c0 + 1.772 * cb)))
				}
			}
		}
		return out
	}

	#chromaRowPair(
		y: number,
		scaleY: number,
		planeH: number,
	): readonly [nearRow: number, farRow: number] {
		if (scaleY >= 1) {
			const row = Math.min(planeH - 1, Math.floor(y))
			return [row, row]
		}
		if (scaleY === 0.5) {
			const near = Math.min(planeH - 1, y >> 1)
			const far = y === 0 ? 0 : y % 2 === 0 ? Math.max(0, near - 1) : Math.min(planeH - 1, near + 1)
			return [near, far]
		}
		const row = Math.min(planeH - 1, Math.floor(y * scaleY))
		return [row, row]
	}

	#sampleChroma(
		plane: Uint8Array,
		planeW: number,
		x: number,
		scaleX: number,
		rows: readonly [nearRow: number, farRow: number],
	): number {
		const [nearRow, farRow] = rows
		if (scaleX >= 1 && nearRow === farRow) {
			return plane[nearRow * planeW + Math.min(planeW - 1, x)] ?? 0
		}
		const chromaW = Math.ceil(this.#width * scaleX)
		const nearCol = Math.min(chromaW - 1, Math.floor(x * scaleX))
		const farCol =
			scaleX === 0.5
				? x === 0
					? 0
					: x % 2 === 0
						? Math.max(0, nearCol - 1)
						: Math.min(chromaW - 1, nearCol + 1)
				: nearCol
		if (nearRow === farRow && nearCol === farCol) {
			return plane[nearRow * planeW + nearCol] ?? 0
		}
		if (nearRow === farRow) {
			const n = plane[nearRow * planeW + nearCol] ?? 0
			const f = plane[nearRow * planeW + farCol] ?? 0
			return (3 * n + f + 2) >> 2
		}
		if (nearCol === farCol) {
			const n = plane[nearRow * planeW + nearCol] ?? 0
			const f = plane[farRow * planeW + nearCol] ?? 0
			return (3 * n + f + 2) >> 2
		}
		const nn = plane[nearRow * planeW + nearCol] ?? 0
		const nf = plane[nearRow * planeW + farCol] ?? 0
		const fn = plane[farRow * planeW + nearCol] ?? 0
		const ff = plane[farRow * planeW + farCol] ?? 0
		return (9 * nn + 3 * nf + 3 * fn + ff + 8) >> 4
	}

	// Builds a JPEG canonical Huffman lookup table from 16-bit-length counts and symbol values.
	#buildJPEGHuffmanTable(counts: Uint8Array, values: Uint8Array): PDFJPEGHuffmanTable {
		const fast = new Int32Array(256)
		fast.fill(-1)
		const maxCode = new Int32Array(17)
		maxCode.fill(-1)
		const valOffset = new Int32Array(17)
		const codes: number[] = []
		let code = 0
		let valIdx = 0
		for (let bits = 1; bits <= 16; bits += 1) {
			const cnt = counts[bits - 1] ?? 0
			valOffset[bits] = valIdx - code
			if (cnt > 0) {
				maxCode[bits] = code + cnt - 1
				for (let k = 0; k < cnt; k += 1) {
					const sym = values[valIdx] ?? 0
					codes.push(code)
					if (bits <= 8) {
						const pad = 8 - bits
						const base = code << pad
						const span = 1 << pad
						for (let s = 0; s < span; s += 1) {
							fast[base | s] = (sym << 4) | bits
						}
					}
					code += 1
					valIdx += 1
				}
			}
			code <<= 1
		}
		return {
			fast,
			codes,
			values: new Uint8Array(values),
			maxCode,
			valOffset,
		}
	}

	// Runs an 8x8 JPEG inverse discrete cosine transform over dequantized DCT coefficients into `out`.
	#computeJPEGIDCTBlock(
		coeffs: Int16Array,
		quant: Int32Array,
		out: Uint8Array,
		outOffset: number,
		stride: number,
	): void {
		const tmp = new Float64Array(64)
		for (let x = 0; x < 8; x += 1) {
			const s0 = (coeffs[x] ?? 0) * (quant[x] ?? 1)
			const s1 = (coeffs[8 + x] ?? 0) * (quant[8 + x] ?? 1)
			const s2 = (coeffs[16 + x] ?? 0) * (quant[16 + x] ?? 1)
			const s3 = (coeffs[24 + x] ?? 0) * (quant[24 + x] ?? 1)
			const s4 = (coeffs[32 + x] ?? 0) * (quant[32 + x] ?? 1)
			const s5 = (coeffs[40 + x] ?? 0) * (quant[40 + x] ?? 1)
			const s6 = (coeffs[48 + x] ?? 0) * (quant[48 + x] ?? 1)
			const s7 = (coeffs[56 + x] ?? 0) * (quant[56 + x] ?? 1)
			if (s1 === 0 && s2 === 0 && s3 === 0 && s4 === 0 && s5 === 0 && s6 === 0 && s7 === 0) {
				const dc = s0 * 0.3535533905932738
				for (let y = 0; y < 8; y += 1) tmp[y * 8 + x] = dc
				continue
			}
			for (let y = 0; y < 8; y += 1) {
				const angleBase = ((2 * y + 1) * Math.PI) / 16
				tmp[y * 8 + x] =
					s0 * 0.3535533905932738 +
					0.5 *
						(s1 * Math.cos(angleBase) +
							s2 * Math.cos(2 * angleBase) +
							s3 * Math.cos(3 * angleBase) +
							s4 * Math.cos(4 * angleBase) +
							s5 * Math.cos(5 * angleBase) +
							s6 * Math.cos(6 * angleBase) +
							s7 * Math.cos(7 * angleBase))
			}
		}
		for (let y = 0; y < 8; y += 1) {
			const rowOff = y * 8
			const dstOff = outOffset + y * stride
			const t0 = tmp[rowOff] ?? 0
			const t1 = tmp[rowOff + 1] ?? 0
			const t2 = tmp[rowOff + 2] ?? 0
			const t3 = tmp[rowOff + 3] ?? 0
			const t4 = tmp[rowOff + 4] ?? 0
			const t5 = tmp[rowOff + 5] ?? 0
			const t6 = tmp[rowOff + 6] ?? 0
			const t7 = tmp[rowOff + 7] ?? 0
			for (let x = 0; x < 8; x += 1) {
				const angleBase = ((2 * x + 1) * Math.PI) / 16
				const val =
					t0 * 0.3535533905932738 +
					0.5 *
						(t1 * Math.cos(angleBase) +
							t2 * Math.cos(2 * angleBase) +
							t3 * Math.cos(3 * angleBase) +
							t4 * Math.cos(4 * angleBase) +
							t5 * Math.cos(5 * angleBase) +
							t6 * Math.cos(6 * angleBase) +
							t7 * Math.cos(7 * angleBase))
				const clamped = Math.max(0, Math.min(255, Math.round(val + 128)))
				out[dstOff + x] = clamped
			}
		}
	}
}
