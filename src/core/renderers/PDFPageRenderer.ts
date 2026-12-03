import type {
	PDFBox,
	PDFClipRegion,
	PDFColor,
	PDFColorSpace,
	PDFContentToken,
	PDFContour,
	PDFDecodedImage,
	PDFDict,
	PDFDocumentInterface,
	PDFDrawCommand,
	PDFFillRule,
	PDFGraphicsState,
	PDFMatrix,
	PDFObject,
	PDFOutline,
	PDFPageInterface,
	PDFPageRendererInterface,
	PDFPageRendererOptions,
	PDFPoint,
	PDFRasterResult,
	PDFRasterStrip,
	PDFResolvedFont,
	PDFScannedImage,
	PDFStream,
} from '../types.js'
import { decodeLatin1 } from '@orkestrel/codec'
import { isFiniteNumber } from '@orkestrel/contract'
import {
	PDF_GLYPH_NAME_UNICODE,
	PDF_HELVETICA_WIDTHS,
	PDF_MACROMAN_UNICODE,
	PDF_STANDARD_ENCODING_NAMES,
	PDF_STANDARD_GLYPH_STROKES,
	PDF_WINANSI_UNICODE,
} from '../constants.js'
import { PDFError, isPDFError } from '../errors.js'
import { PDFFontProgram } from '../fonts/PDFFontProgram.js'
import {
	checkPDFSignal,
	encodePDFPNG,
	readPDFName,
	renderPDFReceivedValue,
	skipPDFTrivia,
} from '../helpers.js'
import { PDFJPEGDecoder } from '../images/PDFJPEGDecoder.js'
import {
	parsePDFBox,
	parsePDFHexString,
	parsePDFLiteralString,
	parsePDFToken,
	parsePDFValue,
} from '../parsers.js'
import { isPDFDict, isPDFName, isPDFPositiveInteger, isPDFRef, isPDFStream } from '../validators.js'

/**
 * Interprets a page's content streams and rasterizes its vector, text, and image commands in strips.
 *
 * @remarks
 * Interprets the page once, on the first call to `strips`, `render`, or `scan` that needs draw
 * commands, and keeps the commands for later calls; an interpretation that fails or aborts leaves the
 * renderer refusing with the same error, so create a fresh renderer to retry. Peak raster memory is
 * one strip of `width * min(rows, height) * 3` bytes. Construct through {@link createPDFPageRenderer}
 * to size the raster from grid, DPI, or explicit pixel options.
 *
 * @example
 * ```ts
 * const renderer = new PDFPageRenderer(page, { width: 640, height: 800, rows: 64 })
 * const raster = await renderer.render()
 * raster.peak // 122880
 * ```
 */
export class PDFPageRenderer implements PDFPageRendererInterface {
	readonly #page: PDFPageInterface
	readonly #document: PDFDocumentInterface
	readonly #width: number
	readonly #height: number
	readonly #rows: number
	readonly #commands: PDFDrawCommand[] = []
	readonly #gsStack: PDFGraphicsState[] = []
	readonly #outlineCache = new Map<string, PDFOutline>()
	readonly #glyphUnicodes: ReadonlyMap<string, number> = new Map(PDF_GLYPH_NAME_UNICODE)
	readonly #standardNames: ReadonlyMap<number, string> = new Map(PDF_STANDARD_ENCODING_NAMES)
	readonly #standardStrokes: ReadonlyMap<
		number,
		ReadonlyArray<ReadonlyArray<readonly [number, number]>>
	> = new Map(PDF_STANDARD_GLYPH_STROKES)
	#prepared: Promise<void> | undefined = undefined
	#gs: PDFGraphicsState
	#tm: PDFMatrix = [1, 0, 0, 1, 0, 0]
	#tlm: PDFMatrix = [1, 0, 0, 1, 0, 0]
	#pathContours: PDFContour[] = []
	#curContour: PDFPoint[] = []
	#curClosed = false
	#curX = 0
	#curY = 0
	#startX = 0
	#startY = 0
	#pendingClipRule: PDFFillRule | undefined = undefined

	/**
	 * Creates a strip-streaming renderer for one page at a resolved raster size.
	 *
	 * @param page - Resolved PDF page handle
	 * @param options - Raster width and height in pixels and strip height in rows
	 * @throws {@link PDFError} With `FORMAT` when `width`, `height`, or `rows` is not a positive integer
	 */
	constructor(page: PDFPageInterface, options: PDFPageRendererOptions) {
		const { width, height, rows } = options
		if (
			!isPDFPositiveInteger(width) ||
			!isPDFPositiveInteger(height) ||
			!isPDFPositiveInteger(rows)
		) {
			throw new PDFError(
				`A page renderer needs positive integer width, height, and rows; it received ${renderPDFReceivedValue(width)}, ${renderPDFReceivedValue(height)}, and ${renderPDFReceivedValue(rows)}.`,
				{ code: 'FORMAT', context: { width, height, rows } },
			)
		}
		this.#page = page
		this.#document = page.document
		this.#width = width
		this.#height = height
		this.#rows = rows
		this.#gs = {
			ctm: this.#computePageTransform(page.cropBox, page.rotate, width, height),
			clips: [],
			fill: { color: [0, 0, 0], alpha: 1, space: { category: 'rgb' } },
			stroke: {
				color: [0, 0, 0],
				alpha: 1,
				space: { category: 'rgb' },
				width: 1,
				cap: 0,
				join: 0,
				miter: 10,
				dash: { pattern: [], phase: 0 },
			},
			text: {
				font: '',
				size: 12,
				character: 0,
				word: 0,
				scale: 100,
				leading: 0,
				mode: 0,
				rise: 0,
			},
		}
	}

	/** Holds the raster width in pixels. */
	get width(): number {
		return this.#width
	}

	/** Holds the raster height in pixels. */
	get height(): number {
		return this.#height
	}

	/** Holds the number of pixel rows per strip window. */
	get rows(): number {
		return this.#rows
	}

	/**
	 * Yields opaque white-composited RGB24 strips of at most `rows` rows, top to bottom.
	 *
	 * @param signal - Optional abort signal cancelling interpretation and rasterization
	 * @returns Async generator of {@link PDFRasterStrip} windows
	 * @throws {@link PDFError} With `FORMAT`, `LIMIT`, `UNSUPPORTED`, or `ABORT` on failure
	 */
	async *strips(signal?: AbortSignal): AsyncGenerator<PDFRasterStrip, void, undefined> {
		checkPDFSignal(signal, 'Rendering PDF strips')
		await this.#prepare(signal)
		const peak = this.#width * Math.min(this.#rows, this.#height) * 3
		const strip = new Uint8Array(peak)
		const coverage = new Float32Array(this.#width)
		const clipCoverage = new Float32Array(this.#width)
		for (let y0 = 0; y0 < this.#height; y0 += this.#rows) {
			checkPDFSignal(signal, 'Rendering PDF strip')
			const rows = Math.min(this.#rows, this.#height - y0)
			const usedBytes = rows * this.#width * 3
			strip.fill(255, 0, usedBytes)
			for (const command of this.#commands) {
				if (command.bounds[3] < y0 || command.bounds[1] >= y0 + rows) continue
				if (command.category === 'fill') {
					this.#rasterizeContoursIntoStrip(
						command.contours,
						command.color,
						command.alpha,
						command.rule === 'evenodd',
						command.clips,
						this.#width,
						y0,
						rows,
						strip,
						coverage,
						clipCoverage,
					)
				} else {
					this.#compositeImageIntoStrip(
						command.matrix,
						command.image,
						command.alpha,
						command.clips,
						this.#width,
						y0,
						rows,
						strip,
					)
				}
			}
			yield {
				y: y0,
				width: this.#width,
				height: rows,
				channels: 3,
				pixels: strip.slice(0, usedBytes),
				peak,
			}
		}
	}

	/**
	 * Assembles every strip into one RGB24 raster with a PNG encoder.
	 *
	 * @param signal - Optional abort signal cancelling interpretation, rasterization, and PNG encoding
	 * @returns The assembled raster and its peak strip size
	 * @throws {@link PDFError} With `FORMAT`, `LIMIT`, `UNSUPPORTED`, or `ABORT` on failure
	 */
	async render(signal?: AbortSignal): Promise<PDFRasterResult> {
		const width = this.#width
		const height = this.#height
		const pixels = new Uint8Array(width * height * 3)
		for await (const strip of this.strips(signal)) {
			pixels.set(strip.pixels, strip.y * width * 3)
		}
		return {
			width,
			height,
			channels: 3,
			pixels,
			peak: width * Math.min(this.#rows, height) * 3,
			png: () => encodePDFPNG(width, height, pixels, signal),
		}
	}

	// Interprets the page content once and shares the result with every later call.
	#prepare(signal: AbortSignal | undefined): Promise<void> {
		this.#prepared ??= this.#interpretPage(signal)
		return this.#prepared
	}

	// Resolves page resources and interprets the page content stream into strip-sortable draw commands.
	async #interpretPage(signal: AbortSignal | undefined): Promise<void> {
		const resources = await this.#page.resources(signal)
		const content = await this.#page.contents(signal)
		if (content.length === 0) return
		await this.#interpretStream(content, resources, 0, signal)
	}

	async #resolveObject(value: PDFObject | undefined, signal?: AbortSignal): Promise<PDFObject> {
		if (value === undefined || value === null) return null
		return isPDFRef(value) ? this.#document.resolve(value, signal) : value
	}

	async #resolveResourcesBundle(
		resources: PDFDict | undefined,
		signal?: AbortSignal,
	): Promise<{
		readonly fonts: ReadonlyMap<string, PDFResolvedFont>
		readonly xobjects: ReadonlyMap<string, PDFStream>
		readonly extGStates: ReadonlyMap<string, PDFDict>
		readonly colorSpaces: ReadonlyMap<string, PDFColorSpace>
	}> {
		const fonts = new Map<string, PDFResolvedFont>()
		const xobjects = new Map<string, PDFStream>()
		const extGStates = new Map<string, PDFDict>()
		const colorSpaces = new Map<string, PDFColorSpace>()
		if (resources === undefined) return { fonts, xobjects, extGStates, colorSpaces }

		const fontDict = await this.#resolveObject(resources.get('Font'), signal)
		if (isPDFDict(fontDict)) {
			for (const [name, refOrDict] of fontDict) {
				const resolved = await this.#resolveObject(refOrDict, signal)
				if (isPDFDict(resolved)) {
					fonts.set(name, await this.#loadFont(resolved, signal))
				}
			}
		}

		const xobjDict = await this.#resolveObject(resources.get('XObject'), signal)
		if (isPDFDict(xobjDict)) {
			for (const [name, refOrStream] of xobjDict) {
				const resolved = await this.#resolveObject(refOrStream, signal)
				if (isPDFStream(resolved)) xobjects.set(name, resolved)
			}
		}

		const gsDict = await this.#resolveObject(resources.get('ExtGState'), signal)
		if (isPDFDict(gsDict)) {
			for (const [name, refOrDict] of gsDict) {
				const resolved = await this.#resolveObject(refOrDict, signal)
				if (isPDFDict(resolved)) extGStates.set(name, resolved)
			}
		}

		const csDict = await this.#resolveObject(resources.get('ColorSpace'), signal)
		if (isPDFDict(csDict)) {
			for (const [name, refOrCs] of csDict) {
				colorSpaces.set(name, await this.#resolveColorSpace(refOrCs, signal))
			}
		}

		return { fonts, xobjects, extGStates, colorSpaces }
	}

	async #resolveColorSpace(
		raw: PDFObject | undefined,
		signal?: AbortSignal,
	): Promise<PDFColorSpace> {
		const resolved = await this.#resolveObject(raw, signal)
		if (Array.isArray(resolved) && resolved.length > 0 && isPDFName(resolved[0])) {
			const head = resolved[0].value
			if (head === 'Indexed' || head === 'I') {
				const base = await this.#resolveColorSpace(resolved[1], signal)
				const hival = isFiniteNumber(resolved[2])
					? Math.max(0, Math.min(255, Math.floor(resolved[2])))
					: 255
				const lookupObj = await this.#resolveObject(resolved[3], signal)
				const lookup =
					lookupObj instanceof Uint8Array
						? new Uint8Array(lookupObj)
						: isPDFStream(lookupObj)
							? this.#document.decode(lookupObj)
							: new Uint8Array(0)
				return { category: 'indexed', base, hival, lookup }
			}
			if (head === 'ICCBased') {
				const profile = await this.#resolveObject(resolved[1], signal)
				if (isPDFStream(profile)) {
					const n = profile.dictionary.get('N')
					if (n === 1) return { category: 'gray' }
					if (n === 4) return { category: 'cmyk' }
					return { category: 'rgb' }
				}
			}
		}
		return this.#parseColorSpace(resolved, (stream) => this.#document.decode(stream))
	}

	async #loadFont(fontDict: PDFDict, signal?: AbortSignal): Promise<PDFResolvedFont> {
		const subtype = fontDict.get('Subtype')
		const baseFontObj = fontDict.get('BaseFont')
		const baseFont = isPDFName(baseFontObj) ? baseFontObj.value : 'Helvetica'
		const toUnicodeObj = await this.#resolveObject(fontDict.get('ToUnicode'), signal)
		const toUnicode = isPDFStream(toUnicodeObj)
			? this.#parseToUnicodeCMap(this.#document.decode(toUnicodeObj))
			: undefined

		if (isPDFName(subtype) && subtype.value === 'Type0') {
			const descArr = await this.#resolveObject(fontDict.get('DescendantFonts'), signal)
			const firstDesc = Array.isArray(descArr)
				? await this.#resolveObject(descArr[0], signal)
				: null
			const widths = new Map<number, number>()
			if (!isPDFDict(firstDesc)) {
				return {
					composite: true,
					baseFont,
					defaultWidth: 1000,
					widths,
					...(toUnicode !== undefined ? { toUnicode } : {}),
					codeToName: new Map(),
					codeToUnicode: new Map(),
				}
			}
			const dwObj = firstDesc.get('DW')
			const defaultWidth = isFiniteNumber(dwObj) ? dwObj : 1000
			const wObj = await this.#resolveObject(firstDesc.get('W'), signal)
			if (Array.isArray(wObj)) {
				let wIdx = 0
				for (let step = 0; step < wObj.length && wIdx < wObj.length; step += 1) {
					const c0 = wObj[wIdx]
					const next = wObj[wIdx + 1]
					if (!isFiniteNumber(c0)) {
						wIdx += 1
						continue
					}
					if (Array.isArray(next)) {
						for (let k = 0; k < next.length; k += 1) {
							const wVal = next[k]
							if (isFiniteNumber(wVal)) widths.set(c0 + k, wVal)
						}
						wIdx += 2
					} else if (isFiniteNumber(next) && isFiniteNumber(wObj[wIdx + 2])) {
						const c1 = next
						const wVal = wObj[wIdx + 2]
						if (isFiniteNumber(wVal)) {
							for (let c = c0; c <= Math.min(c0 + 65_535, c1); c += 1) {
								widths.set(c, wVal)
							}
						}
						wIdx += 3
					} else {
						wIdx += 1
					}
				}
			}
			const cidToGidObj = await this.#resolveObject(firstDesc.get('CIDToGIDMap'), signal)
			const cidToGid = isPDFStream(cidToGidObj) ? this.#document.decode(cidToGidObj) : undefined
			const fdObj = await this.#resolveObject(firstDesc.get('FontDescriptor'), signal)
			const program = isPDFDict(fdObj) ? await this.#loadFontProgram(fdObj, signal) : undefined
			return {
				composite: true,
				baseFont,
				defaultWidth,
				widths,
				...(toUnicode !== undefined ? { toUnicode } : {}),
				codeToName: new Map<number, string>(),
				codeToUnicode: new Map<number, number>(),
				...(cidToGid !== undefined ? { cidToGid } : {}),
				...(program !== undefined ? { program } : {}),
			}
		}

		// Simple single-byte font (/Type1, /TrueType, /MMType1)
		const firstCharObj = fontDict.get('FirstChar')
		const firstChar = isFiniteNumber(firstCharObj) ? firstCharObj : 0
		const widthsObj = await this.#resolveObject(fontDict.get('Widths'), signal)
		const widths = new Map<number, number>()
		if (Array.isArray(widthsObj)) {
			for (let i = 0; i < widthsObj.length; i += 1) {
				const wVal = widthsObj[i]
				if (isFiniteNumber(wVal)) widths.set(firstChar + i, wVal)
			}
		}
		const fdObj = await this.#resolveObject(fontDict.get('FontDescriptor'), signal)
		const program = isPDFDict(fdObj) ? await this.#loadFontProgram(fdObj, signal) : undefined
		const encObj = await this.#resolveObject(fontDict.get('Encoding'), signal)
		const { codeToName, codeToUnicode } = this.#resolveEncodingMaps(
			encObj === null ? undefined : encObj,
			program?.encoding,
		)
		const missingWidth =
			isPDFDict(fdObj) && isFiniteNumber(fdObj.get('MissingWidth'))
				? Number(fdObj.get('MissingWidth'))
				: 500
		const standardWidths = new Map<number, number>()
		for (let c = 0; c < 256; c += 1) {
			const w = PDF_HELVETICA_WIDTHS[c]
			if (w !== undefined) standardWidths.set(c, w)
		}
		return {
			composite: false,
			baseFont,
			defaultWidth: missingWidth,
			widths,
			...(toUnicode !== undefined ? { toUnicode } : {}),
			codeToName,
			codeToUnicode,
			...(program !== undefined ? { program } : {}),
			standardWidths,
		}
	}

	// Loads the first embedded `/FontFile2`, `/FontFile3`, or `/FontFile` program a descriptor names.
	async #loadFontProgram(
		descriptor: PDFDict,
		signal: AbortSignal | undefined,
	): Promise<PDFFontProgram | undefined> {
		for (const key of ['FontFile2', 'FontFile3', 'FontFile']) {
			const file = await this.#resolveObject(descriptor.get(key), signal)
			const program = isPDFStream(file)
				? this.#createFontProgram(this.#document.decode(file))
				: undefined
			if (program !== undefined) return program
		}
		return undefined
	}

	// Parses one font program, answering `undefined` when no supported format accepts its bytes.
	#createFontProgram(bytes: Uint8Array): PDFFontProgram | undefined {
		try {
			return new PDFFontProgram(bytes)
		} catch (error) {
			if (isPDFError(error) && error.code === 'UNSUPPORTED') return undefined
			throw error
		}
	}

	async #decodeImageStream(
		stream: PDFStream,
		colorSpaces: ReadonlyMap<string, PDFColorSpace>,
		signal?: AbortSignal,
	): Promise<PDFDecodedImage | undefined> {
		const w = stream.dictionary.get('Width')
		const h = stream.dictionary.get('Height')
		if (!isFiniteNumber(w) || !isFiniteNumber(h) || w <= 0 || h <= 0) return undefined
		const width = Math.floor(w)
		const height = Math.floor(h)
		const isMask = stream.dictionary.get('ImageMask') === true
		const bpcRaw = stream.dictionary.get('BitsPerComponent')
		const bpc = isFiniteNumber(bpcRaw) ? Math.floor(bpcRaw) : isMask ? 1 : 8
		const csEntry = stream.dictionary.get('ColorSpace')
		const cs =
			isPDFName(csEntry) && colorSpaces.has(csEntry.value)
				? (colorSpaces.get(csEntry.value) ?? { category: 'rgb' })
				: await this.#resolveColorSpace(csEntry, signal)
		const decodeArr = await this.#resolveObject(stream.dictionary.get('Decode'), signal)
		const decode = Array.isArray(decodeArr)
			? decodeArr.filter((v): v is number => isFiniteNumber(v))
			: undefined
		const maskEntry = await this.#resolveObject(stream.dictionary.get('Mask'), signal)
		const maskColorRange = Array.isArray(maskEntry)
			? maskEntry.filter((v): v is number => isFiniteNumber(v))
			: undefined

		const smaskData = await this.#resolveImageMaskData(stream, maskEntry, signal)

		const rawFilter = stream.dictionary.get('Filter')
		const firstFilter = Array.isArray(rawFilter) ? rawFilter[0] : rawFilter
		if (
			isPDFName(firstFilter) &&
			(firstFilter.value === 'DCTDecode' || firstFilter.value === 'DCT')
		) {
			const decodedJpeg = new PDFJPEGDecoder(stream.raw).decode()
			if (smaskData === undefined && maskColorRange === undefined) return decodedJpeg
			return this.#buildDecodedImage(
				decodedJpeg.rgb,
				decodedJpeg.width,
				decodedJpeg.height,
				{ category: 'rgb' },
				8,
				undefined,
				false,
				this.#gs.fill.color,
				maskColorRange,
				smaskData,
			)
		}

		const decodedSamples = this.#decodeRawImagePayload(stream)
		return this.#buildDecodedImage(
			decodedSamples,
			width,
			height,
			cs,
			bpc,
			decode,
			isMask,
			this.#gs.fill.color,
			maskColorRange,
			smaskData,
		)
	}

	async #resolveImageMaskData(
		stream: PDFStream,
		maskEntry: PDFObject,
		signal?: AbortSignal,
	): Promise<
		| {
				readonly width: number
				readonly height: number
				readonly samples: Uint8Array
				readonly binaryMask?: boolean
		  }
		| undefined
	> {
		const smaskObj = await this.#resolveObject(stream.dictionary.get('SMask'), signal)
		if (isPDFStream(smaskObj)) {
			const sw = smaskObj.dictionary.get('Width')
			const sh = smaskObj.dictionary.get('Height')
			if (isFiniteNumber(sw) && isFiniteNumber(sh) && sw > 0 && sh > 0) {
				return {
					width: Math.floor(sw),
					height: Math.floor(sh),
					samples: this.#decodeRawImagePayload(smaskObj),
				}
			}
		}
		if (isPDFStream(maskEntry)) {
			const mw = maskEntry.dictionary.get('Width')
			const mh = maskEntry.dictionary.get('Height')
			if (isFiniteNumber(mw) && isFiniteNumber(mh) && mw > 0 && mh > 0) {
				const w = Math.floor(mw)
				const h = Math.floor(mh)
				const rawMask = this.#decodeRawImagePayload(maskEntry)
				const unpacked = new Uint8Array(w * h)
				const rowBytes = Math.ceil(w / 8)
				for (let y = 0; y < h; y += 1) {
					for (let x = 0; x < w; x += 1) {
						unpacked[y * w + x] = ((rawMask[y * rowBytes + (x >>> 3)] ?? 0) >>> (7 - (x & 7))) & 1
					}
				}
				return { width: w, height: h, samples: unpacked, binaryMask: true }
			}
		}
		return undefined
	}

	#decodeRawImagePayload(stream: PDFStream): Uint8Array<ArrayBuffer> {
		const rawFilter = stream.dictionary.get('Filter')
		const filters: readonly PDFObject[] =
			rawFilter === undefined ? [] : Array.isArray(rawFilter) ? rawFilter : [rawFilter]
		if (
			filters.length === 1 &&
			isPDFName(filters[0]) &&
			(filters[0].value === 'DCTDecode' || filters[0].value === 'DCT')
		) {
			return new PDFJPEGDecoder(stream.raw).decode().rgb
		}
		return this.#document.decode(stream)
	}

	async #interpretStream(
		bytes: Uint8Array,
		resources: PDFDict | undefined,
		depth: number,
		signal?: AbortSignal,
	): Promise<void> {
		if (depth > 8) return
		const bundle = await this.#resolveResourcesBundle(resources, signal)
		const tokens = this.#parseContentTokens(bytes)
		const operands: PDFContentToken[] = []

		for (let i = 0; i < tokens.length; i += 1) {
			const tok = tokens[i]
			if (tok === undefined) continue
			if (tok.category === 'image') {
				const imgStream: PDFStream = {
					category: 'stream',
					dictionary: tok.dictionary,
					raw: tok.raw,
				}
				const decoded = await this.#decodeImageStream(imgStream, bundle.colorSpaces, signal)
				if (decoded !== undefined) this.#emitImage(decoded)
				operands.length = 0
				continue
			}
			if (tok.category !== 'operator') {
				operands.push(tok)
				continue
			}
			const op = tok.value
			if (op === 'q') {
				this.#gsStack.push(this.#gs)
			} else if (op === 'Q') {
				const restored = this.#gsStack.pop()
				if (restored !== undefined) this.#gs = restored
			} else if (op === 'cm' && operands.length >= 6) {
				const m = this.#popNumbers(operands, 6)
				if (m !== undefined) {
					this.#gs = {
						...this.#gs,
						ctm: this.#multiplyMatrix(this.#gs.ctm, [
							m[0] ?? 1,
							m[1] ?? 0,
							m[2] ?? 0,
							m[3] ?? 1,
							m[4] ?? 0,
							m[5] ?? 0,
						]),
					}
				}
			} else if (op === 'gs' && operands.length >= 1) {
				const nameTok = operands[operands.length - 1]
				if (nameTok?.category === 'name') {
					const gsDict = bundle.extGStates.get(nameTok.value)
					if (gsDict !== undefined) this.#applyExtGState(gsDict)
				}
			} else if (op === 'w' && operands.length >= 1) {
				const wVal = this.#lastNumber(operands)
				if (wVal !== undefined) this.#setStroke({ width: Math.max(0, wVal) })
			} else if (op === 'J' && operands.length >= 1) {
				const cap = this.#lastNumber(operands)
				if (cap !== undefined) this.#setStroke({ cap: Math.floor(cap) })
			} else if (op === 'j' && operands.length >= 1) {
				const join = this.#lastNumber(operands)
				if (join !== undefined) this.#setStroke({ join: Math.floor(join) })
			} else if (op === 'M' && operands.length >= 1) {
				const miter = this.#lastNumber(operands)
				if (miter !== undefined) this.#setStroke({ miter: Math.max(1, miter) })
			} else if (op === 'd' && operands.length >= 2) {
				const arrTok = operands[operands.length - 2]
				const phaseTok = operands[operands.length - 1]
				if (arrTok?.category === 'array' && phaseTok?.category === 'number') {
					const pattern = arrTok.value
						.filter(
							(item): item is { readonly category: 'number'; readonly value: number } =>
								item.category === 'number',
						)
						.map((item) => item.value)
					this.#setStroke({ dash: { pattern, phase: phaseTok.value } })
				}
			} else if (op === 'cs' || op === 'CS') {
				const nameTok = operands[operands.length - 1]
				if (nameTok?.category === 'name') {
					const space =
						bundle.colorSpaces.get(nameTok.value) ??
						this.#parseColorSpace({ category: 'name', value: nameTok.value })
					if (op === 'cs') this.#setFill({ space })
					else this.#setStroke({ space })
				}
			} else if ((op === 'rg' || op === 'RG') && operands.length >= 3) {
				this.#setDeviceColor(op === 'rg', { category: 'rgb' }, this.#popNumbers(operands, 3))
			} else if ((op === 'g' || op === 'G') && operands.length >= 1) {
				const gVal = this.#lastNumber(operands)
				this.#setDeviceColor(
					op === 'g',
					{ category: 'gray' },
					gVal === undefined ? undefined : [gVal],
				)
			} else if ((op === 'k' || op === 'K') && operands.length >= 4) {
				this.#setDeviceColor(op === 'k', { category: 'cmyk' }, this.#popNumbers(operands, 4))
			} else if (op === 'sc' || op === 'scn' || op === 'SC' || op === 'SCN') {
				const nums = operands
					.filter(
						(item): item is { readonly category: 'number'; readonly value: number } =>
							item.category === 'number',
					)
					.map((item) => item.value)
				if (nums.length > 0 && (op === 'sc' || op === 'scn')) {
					this.#setFill({ color: this.#convertColorToRGB(this.#gs.fill.space, nums) })
				} else if (nums.length > 0) {
					this.#setStroke({ color: this.#convertColorToRGB(this.#gs.stroke.space, nums) })
				}
			} else if (op === 'm' && operands.length >= 2) {
				const nums = this.#popNumbers(operands, 2)
				if (nums !== undefined) {
					if (this.#curContour.length > 0) this.#pathContours.push(this.#curContour)
					this.#curX = nums[0] ?? 0
					this.#curY = nums[1] ?? 0
					this.#startX = this.#curX
					this.#startY = this.#curY
					this.#curContour = [this.#transformPoint(this.#gs.ctm, this.#curX, this.#curY)]
					this.#curClosed = false
				}
			} else if (op === 'l' && operands.length >= 2) {
				const nums = this.#popNumbers(operands, 2)
				if (nums !== undefined) {
					this.#curX = nums[0] ?? 0
					this.#curY = nums[1] ?? 0
					this.#curContour.push(this.#transformPoint(this.#gs.ctm, this.#curX, this.#curY))
				}
			} else if (
				(op === 'c' || op === 'v' || op === 'y') &&
				operands.length >= (op === 'c' ? 6 : 4)
			) {
				this.#appendCubicPath(op, operands)
			} else if (op === 'h') {
				if (this.#curContour.length > 0) {
					this.#pathContours.push(this.#curContour)
					this.#curContour = []
					this.#curX = this.#startX
					this.#curY = this.#startY
					this.#curClosed = true
				}
			} else if (op === 're' && operands.length >= 4) {
				const nums = this.#popNumbers(operands, 4)
				if (nums !== undefined) {
					if (this.#curContour.length > 0) {
						this.#pathContours.push(this.#curContour)
						this.#curContour = []
					}
					const x = nums[0] ?? 0
					const y = nums[1] ?? 0
					const w = nums[2] ?? 0
					const h = nums[3] ?? 0
					this.#pathContours.push([
						this.#transformPoint(this.#gs.ctm, x, y),
						this.#transformPoint(this.#gs.ctm, x + w, y),
						this.#transformPoint(this.#gs.ctm, x + w, y + h),
						this.#transformPoint(this.#gs.ctm, x, y + h),
					])
					this.#curX = x
					this.#curY = y
					this.#startX = x
					this.#startY = y
					this.#curClosed = true
				}
			} else if (op === 'W' || op === 'W*') {
				this.#pendingClipRule = op === 'W*' ? 'evenodd' : 'nonzero'
			} else if (
				op === 'f' ||
				op === 'F' ||
				op === 'f*' ||
				op === 'S' ||
				op === 's' ||
				op === 'B' ||
				op === 'B*' ||
				op === 'b' ||
				op === 'b*' ||
				op === 'n'
			) {
				this.#paintPath(op)
			} else if (op === 'BT') {
				this.#tm = [1, 0, 0, 1, 0, 0]
				this.#tlm = [1, 0, 0, 1, 0, 0]
			} else if (op === 'Tf' && operands.length >= 2) {
				const fontTok = operands[operands.length - 2]
				const sizeTok = operands[operands.length - 1]
				if (fontTok?.category === 'name' && sizeTok?.category === 'number') {
					this.#setText({ font: fontTok.value, size: sizeTok.value })
				}
			} else if (op === 'Tm' && operands.length >= 6) {
				const nums = this.#popNumbers(operands, 6)
				if (nums !== undefined) {
					this.#tm = [
						nums[0] ?? 1,
						nums[1] ?? 0,
						nums[2] ?? 0,
						nums[3] ?? 1,
						nums[4] ?? 0,
						nums[5] ?? 0,
					]
					this.#tlm = [...this.#tm]
				}
			} else if ((op === 'Td' || op === 'TD') && operands.length >= 2) {
				const nums = this.#popNumbers(operands, 2)
				if (nums !== undefined) {
					const tx = nums[0] ?? 0
					const ty = nums[1] ?? 0
					if (op === 'TD') this.#setText({ leading: -ty })
					this.#tlm = this.#multiplyMatrix(this.#tlm, [1, 0, 0, 1, tx, ty])
					this.#tm = [...this.#tlm]
				}
			} else if (op === 'T*') {
				this.#tlm = this.#multiplyMatrix(this.#tlm, [1, 0, 0, 1, 0, -this.#gs.text.leading])
				this.#tm = [...this.#tlm]
			} else if (op === 'Tc' && operands.length >= 1) {
				const val = this.#lastNumber(operands)
				if (val !== undefined) this.#setText({ character: val })
			} else if (op === 'Tw' && operands.length >= 1) {
				const val = this.#lastNumber(operands)
				if (val !== undefined) this.#setText({ word: val })
			} else if (op === 'Tz' && operands.length >= 1) {
				const val = this.#lastNumber(operands)
				if (val !== undefined) this.#setText({ scale: val })
			} else if (op === 'TL' && operands.length >= 1) {
				const val = this.#lastNumber(operands)
				if (val !== undefined) this.#setText({ leading: val })
			} else if (op === 'Tr' && operands.length >= 1) {
				const val = this.#lastNumber(operands)
				if (val !== undefined) this.#setText({ mode: Math.floor(val) })
			} else if (op === 'Ts' && operands.length >= 1) {
				const val = this.#lastNumber(operands)
				if (val !== undefined) this.#setText({ rise: val })
			} else if (op === 'Tj' && operands.length >= 1) {
				const strTok = operands[operands.length - 1]
				if (strTok?.category === 'bytes') {
					this.#drawTextBytes(strTok.value, bundle.fonts)
				}
			} else if (op === 'TJ' && operands.length >= 1) {
				const arrTok = operands[operands.length - 1]
				if (arrTok?.category === 'array') {
					for (const item of arrTok.value) {
						if (item.category === 'bytes') {
							this.#drawTextBytes(item.value, bundle.fonts)
						} else if (item.category === 'number') {
							const delta = (-item.value / 1000) * this.#gs.text.size * (this.#gs.text.scale / 100)
							this.#tm = this.#multiplyMatrix(this.#tm, [1, 0, 0, 1, delta, 0])
						}
					}
				}
			} else if (op === "'" && operands.length >= 1) {
				this.#tlm = this.#multiplyMatrix(this.#tlm, [1, 0, 0, 1, 0, -this.#gs.text.leading])
				this.#tm = [...this.#tlm]
				const strTok = operands[operands.length - 1]
				if (strTok?.category === 'bytes') {
					this.#drawTextBytes(strTok.value, bundle.fonts)
				}
			} else if (op === '"' && operands.length >= 3) {
				const aw = operands[operands.length - 3]
				const ac = operands[operands.length - 2]
				const strTok = operands[operands.length - 1]
				if (
					aw?.category === 'number' &&
					ac?.category === 'number' &&
					strTok?.category === 'bytes'
				) {
					this.#setText({ word: aw.value, character: ac.value })
					this.#tlm = this.#multiplyMatrix(this.#tlm, [1, 0, 0, 1, 0, -this.#gs.text.leading])
					this.#tm = [...this.#tlm]
					this.#drawTextBytes(strTok.value, bundle.fonts)
				}
			} else if (op === 'Do' && operands.length >= 1) {
				const nameTok = operands[operands.length - 1]
				if (nameTok?.category === 'name') {
					const xobj = bundle.xobjects.get(nameTok.value)
					if (xobj !== undefined) {
						const subtype = xobj.dictionary.get('Subtype')
						if (isPDFName(subtype) && subtype.value === 'Image') {
							const decoded = await this.#decodeImageStream(xobj, bundle.colorSpaces, signal)
							if (decoded !== undefined) this.#emitImage(decoded)
						} else if (isPDFName(subtype) && subtype.value === 'Form') {
							this.#gsStack.push(this.#gs)
							const formMatObj = xobj.dictionary.get('Matrix')
							if (Array.isArray(formMatObj) && formMatObj.length === 6) {
								const m = formMatObj.map((v) => (isFiniteNumber(v) ? v : 0))
								this.#gs = {
									...this.#gs,
									ctm: this.#multiplyMatrix(this.#gs.ctm, [
										m[0] ?? 1,
										m[1] ?? 0,
										m[2] ?? 0,
										m[3] ?? 1,
										m[4] ?? 0,
										m[5] ?? 0,
									]),
								}
							}
							const bbox = parsePDFBox(xobj.dictionary.get('BBox') ?? null)
							if (bbox !== undefined) {
								const rectContour: PDFContour = [
									this.#transformPoint(this.#gs.ctm, bbox[0], bbox[1]),
									this.#transformPoint(this.#gs.ctm, bbox[2], bbox[1]),
									this.#transformPoint(this.#gs.ctm, bbox[2], bbox[3]),
									this.#transformPoint(this.#gs.ctm, bbox[0], bbox[3]),
								]
								const clip = this.#buildClipRegion([rectContour], 'nonzero')
								if (clip !== undefined) {
									this.#gs = { ...this.#gs, clips: [...this.#gs.clips, clip] }
								}
							}
							const formResObj = await this.#resolveObject(xobj.dictionary.get('Resources'), signal)
							const formRes = isPDFDict(formResObj) ? formResObj : resources
							await this.#interpretStream(this.#document.decode(xobj), formRes, depth + 1, signal)
							const restored = this.#gsStack.pop()
							if (restored !== undefined) this.#gs = restored
						}
					}
				}
			}
			operands.length = 0
		}
	}

	#applyExtGState(dict: PDFDict): void {
		const ca = dict.get('ca')
		const capA = dict.get('CA')
		const lw = dict.get('LW')
		const lc = dict.get('LC')
		const lj = dict.get('LJ')
		const ml = dict.get('ML')
		if (isFiniteNumber(ca)) this.#setFill({ alpha: Math.max(0, Math.min(1, ca)) })
		this.#setStroke({
			...(isFiniteNumber(capA) ? { alpha: Math.max(0, Math.min(1, capA)) } : {}),
			...(isFiniteNumber(lw) ? { width: Math.max(0, lw) } : {}),
			...(isFiniteNumber(lc) ? { cap: Math.floor(lc) } : {}),
			...(isFiniteNumber(lj) ? { join: Math.floor(lj) } : {}),
			...(isFiniteNumber(ml) ? { miter: Math.max(1, ml) } : {}),
		})
	}

	// Selects a device color space and sets the non-stroking (`fill` true) or stroking color from operands.
	#setDeviceColor(fill: boolean, space: PDFColorSpace, nums: readonly number[] | undefined): void {
		if (nums === undefined) return
		const color = this.#convertColorToRGB(space, nums)
		if (fill) this.#setFill({ space, color })
		else this.#setStroke({ space, color })
	}

	// Replaces members of the non-stroking graphics state.
	#setFill(patch: Partial<PDFGraphicsState['fill']>): void {
		this.#gs = { ...this.#gs, fill: { ...this.#gs.fill, ...patch } }
	}

	// Replaces members of the stroking graphics state.
	#setStroke(patch: Partial<PDFGraphicsState['stroke']>): void {
		this.#gs = { ...this.#gs, stroke: { ...this.#gs.stroke, ...patch } }
	}

	// Replaces members of the text state.
	#setText(patch: Partial<PDFGraphicsState['text']>): void {
		this.#gs = { ...this.#gs, text: { ...this.#gs.text, ...patch } }
	}

	#lastNumber(operands: readonly PDFContentToken[]): number | undefined {
		const last = operands[operands.length - 1]
		return last?.category === 'number' ? last.value : undefined
	}

	#popNumbers(operands: readonly PDFContentToken[], count: number): readonly number[] | undefined {
		if (operands.length < count) return undefined
		const slice = operands.slice(operands.length - count)
		const nums: number[] = []
		for (const item of slice) {
			if (item.category !== 'number') return undefined
			nums.push(item.value)
		}
		return nums
	}

	#appendCubicPath(op: 'c' | 'v' | 'y', operands: readonly PDFContentToken[]): void {
		const nums = this.#popNumbers(operands, op === 'c' ? 6 : 4)
		if (nums === undefined) return
		const x1 = op === 'v' ? this.#curX : (nums[0] ?? 0)
		const y1 = op === 'v' ? this.#curY : (nums[1] ?? 0)
		const x2 = op === 'c' ? (nums[2] ?? 0) : op === 'v' ? (nums[0] ?? 0) : (nums[2] ?? 0)
		const y2 = op === 'c' ? (nums[3] ?? 0) : op === 'v' ? (nums[1] ?? 0) : (nums[3] ?? 0)
		const x3 = op === 'c' ? (nums[4] ?? 0) : (nums[2] ?? 0)
		const y3 = op === 'c' ? (nums[5] ?? 0) : (nums[3] ?? 0)
		const p0 = this.#transformPoint(this.#gs.ctm, this.#curX, this.#curY)
		const p1 = this.#transformPoint(this.#gs.ctm, x1, y1)
		const p2 = this.#transformPoint(this.#gs.ctm, x2, y2)
		const p3 = this.#transformPoint(this.#gs.ctm, x3, y3)
		this.#flattenCubic(
			p0[0],
			p0[1],
			p1[0],
			p1[1],
			p2[0],
			p2[1],
			p3[0],
			p3[1],
			0.15,
			0,
			this.#curContour,
		)
		this.#curX = x3
		this.#curY = y3
	}

	// Fills, strokes, and clips the current path as one painting operator directs.
	#paintPath(op: string): void {
		if (this.#curContour.length > 0) {
			this.#pathContours.push(this.#curContour)
			this.#curContour = []
		}
		const contours = this.#pathContours
		const shouldClose = op === 's' || op === 'b' || op === 'b*' || this.#curClosed
		const doFill =
			op === 'f' ||
			op === 'F' ||
			op === 'f*' ||
			op === 'B' ||
			op === 'B*' ||
			op === 'b' ||
			op === 'b*'
		const doStroke =
			op === 'S' || op === 's' || op === 'B' || op === 'B*' || op === 'b' || op === 'b*'
		const rule: PDFFillRule = op === 'f*' || op === 'B*' || op === 'b*' ? 'evenodd' : 'nonzero'
		const { fill, stroke } = this.#gs
		if (doFill && contours.length > 0) {
			this.#emitFill(contours, fill.color, fill.alpha, rule)
		}
		if (doStroke && contours.length > 0) {
			const ctm = this.#gs.ctm
			const ctmScale = Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]))
			const stroked = this.#strokeContours(
				contours,
				Math.max(0.5, stroke.width * ctmScale),
				stroke.cap,
				stroke.join,
				stroke.miter,
				stroke.dash.pattern.map((length) => length * ctmScale),
				stroke.dash.phase * ctmScale,
				shouldClose,
			)
			if (stroked.length > 0) this.#emitFill(stroked, stroke.color, stroke.alpha, 'nonzero')
		}
		if (this.#pendingClipRule !== undefined && contours.length > 0) {
			const clip = this.#buildClipRegion(contours, this.#pendingClipRule)
			if (clip !== undefined) {
				this.#gs = { ...this.#gs, clips: [...this.#gs.clips, clip] }
			}
		}
		this.#pendingClipRule = undefined
		this.#pathContours = []
		this.#curClosed = false
	}

	// Draws the glyphs of one string operand and advances the text matrix.
	#drawTextBytes(bytes: Uint8Array, fonts: ReadonlyMap<string, PDFResolvedFont>): void {
		const { text, fill, stroke } = this.#gs
		const font = fonts.get(text.font)
		if (font === undefined) return
		const hScale = text.scale / 100
		const stepBytes = font.composite ? 2 : 1
		for (let i = 0; i + stepBytes - 1 < bytes.length; i += stepBytes) {
			const code = font.composite ? ((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0) : (bytes[i] ?? 0)
			const textMat = this.#multiplyMatrix(
				this.#gs.ctm,
				this.#multiplyMatrix(this.#tm, [text.size * hScale, 0, 0, text.size, 0, text.rise]),
			)
			const advanceEm =
				(font.widths.get(code) ?? font.standardWidths?.get(code) ?? font.defaultWidth) / 1000
			const outline = this.#getGlyphOutline(text.font, font, code)
			const contours =
				outline.length > 0
					? this.#flattenOutline(outline, textMat, 0.12)
					: font.program === undefined
						? this.#extractStandardContours(
								font.codeToUnicode.get(code) ?? PDF_WINANSI_UNICODE[code] ?? code,
								textMat,
								advanceEm,
							)
						: []
			if (contours.length > 0) {
				const mode = text.mode
				if (mode === 0 || mode === 2 || mode === 4 || mode === 6) {
					this.#emitFill(contours, fill.color, fill.alpha, 'nonzero')
				}
				if (mode === 1 || mode === 2 || mode === 5 || mode === 6) {
					const ctmScale = Math.hypot(this.#gs.ctm[0], this.#gs.ctm[1])
					const stroked = this.#strokeContours(
						contours,
						Math.max(0.5, stroke.width * ctmScale),
						stroke.cap,
						stroke.join,
						stroke.miter,
						[],
						0,
						true,
					)
					if (stroked.length > 0) this.#emitFill(stroked, stroke.color, stroke.alpha, 'nonzero')
				}
			}
			const spaceExtra = !font.composite && code === 32 ? text.word : 0
			const tx = (advanceEm * text.size + text.character + spaceExtra) * hScale
			this.#tm = this.#multiplyMatrix(this.#tm, [1, 0, 0, 1, tx, 0])
		}
	}

	// Returns a glyph outline from the font program, memoized per font resource and code.
	#getGlyphOutline(fontName: string, font: PDFResolvedFont, code: number): PDFOutline {
		const cacheKey = `${fontName}:${code}`
		const cached = this.#outlineCache.get(cacheKey)
		if (cached !== undefined) return cached
		const extracted = font.program?.outline(font, code) ?? []
		this.#outlineCache.set(cacheKey, extracted)
		return extracted
	}

	// Builds a clip region with its bounds and, for an axis-aligned rectangle, its exact rectangle.
	#buildClipRegion(contours: readonly PDFContour[], rule: PDFFillRule): PDFClipRegion | undefined {
		const bounds = this.#measureContours(contours)
		if (bounds === undefined) return undefined
		const first = contours[0]
		const isAxisRect =
			contours.length === 1 &&
			first !== undefined &&
			first.length === 4 &&
			((Math.abs((first[0]?.[0] ?? 0) - (first[1]?.[0] ?? 0)) < 1e-4 &&
				Math.abs((first[2]?.[0] ?? 0) - (first[3]?.[0] ?? 0)) < 1e-4 &&
				Math.abs((first[1]?.[1] ?? 0) - (first[2]?.[1] ?? 0)) < 1e-4 &&
				Math.abs((first[3]?.[1] ?? 0) - (first[0]?.[1] ?? 0)) < 1e-4) ||
				(Math.abs((first[0]?.[1] ?? 0) - (first[1]?.[1] ?? 0)) < 1e-4 &&
					Math.abs((first[2]?.[1] ?? 0) - (first[3]?.[1] ?? 0)) < 1e-4 &&
					Math.abs((first[1]?.[0] ?? 0) - (first[2]?.[0] ?? 0)) < 1e-4 &&
					Math.abs((first[3]?.[0] ?? 0) - (first[0]?.[0] ?? 0)) < 1e-4))
		return { contours, rule, bounds, ...(isAxisRect ? { rect: bounds } : {}) }
	}

	// Measures the pixel bounds `[x0, y0, x1, y1]` of contours, or `undefined` when they hold no point.
	#measureContours(contours: readonly PDFContour[]): PDFBox | undefined {
		let minX = Number.POSITIVE_INFINITY
		let minY = Number.POSITIVE_INFINITY
		let maxX = Number.NEGATIVE_INFINITY
		let maxY = Number.NEGATIVE_INFINITY
		for (let c = 0; c < contours.length; c += 1) {
			const poly = contours[c]
			if (poly === undefined) continue
			for (let p = 0; p < poly.length; p += 1) {
				const pt = poly[p]
				if (pt === undefined) continue
				if (pt[0] < minX) minX = pt[0]
				if (pt[0] > maxX) maxX = pt[0]
				if (pt[1] < minY) minY = pt[1]
				if (pt[1] > maxY) maxY = pt[1]
			}
		}
		if (minX > maxX || minY > maxY) return undefined
		return [minX, minY, maxX, maxY]
	}

	// Records one fill command clipped by the current clip stack.
	#emitFill(
		contours: readonly PDFContour[],
		color: PDFColor,
		alpha: number,
		rule: PDFFillRule,
	): void {
		const bounds = this.#measureContours(contours)
		if (bounds === undefined) return
		this.#commands.push({
			category: 'fill',
			contours,
			color,
			alpha,
			rule,
			clips: this.#gs.clips,
			bounds: [
				Math.floor(bounds[0]),
				Math.floor(bounds[1]),
				Math.ceil(bounds[2]),
				Math.ceil(bounds[3]),
			],
		})
	}

	// Records one image command mapping the unit square through the current transformation matrix.
	#emitImage(image: PDFDecodedImage): void {
		const corners = [
			this.#transformPoint(this.#gs.ctm, 0, 0),
			this.#transformPoint(this.#gs.ctm, 1, 0),
			this.#transformPoint(this.#gs.ctm, 1, 1),
			this.#transformPoint(this.#gs.ctm, 0, 1),
		]
		const xs = corners.map((c) => c[0])
		const ys = corners.map((c) => c[1])
		this.#commands.push({
			category: 'image',
			matrix: [...this.#gs.ctm],
			image,
			alpha: this.#gs.fill.alpha,
			clips: this.#gs.clips,
			bounds: [
				Math.floor(Math.min(...xs)),
				Math.floor(Math.min(...ys)),
				Math.ceil(Math.max(...xs)),
				Math.ceil(Math.max(...ys)),
			],
		})
	}

	// Computes stroked polygon contours from open or closed polylines with caps, joins, and dash patterns.
	#strokeContours(
		contours: readonly PDFContour[],
		lineWidth: number,
		lineCap: number,
		lineJoin: number,
		miterLimit: number,
		dashArray: readonly number[],
		dashPhase: number,
		closed: boolean,
	): readonly PDFContour[] {
		const halfW = Math.max(0.35, lineWidth * 0.5)
		const out: PDFContour[] = []
		const dashedContours =
			dashArray.length > 0 && dashArray.some((d) => d > 0)
				? this.#dashContours(contours, dashArray, dashPhase, closed)
				: contours.map((poly) => ({ poly, closed }))

		for (const { poly, closed: isClosed } of dashedContours) {
			if (poly.length < 2) continue
			const segCount = isClosed ? poly.length : poly.length - 1
			for (let i = 0; i < segCount; i += 1) {
				const p0 = poly[i]
				const p1 = poly[(i + 1) % poly.length]
				if (p0 === undefined || p1 === undefined) continue
				const dx = p1[0] - p0[0]
				const dy = p1[1] - p0[1]
				const len = Math.hypot(dx, dy)
				if (len < 1e-4) continue
				const ux = dx / len
				const uy = dy / len
				const nx = -uy * halfW
				const ny = ux * halfW
				const extendStart = !isClosed && i === 0 && lineCap === 2 ? halfW : 0
				const extendEnd = !isClosed && i === segCount - 1 && lineCap === 2 ? halfW : 0
				const sx = p0[0] - ux * extendStart
				const sy = p0[1] - uy * extendStart
				const ex = p1[0] + ux * extendEnd
				const ey = p1[1] + uy * extendEnd
				out.push([
					[sx - nx, sy - ny],
					[ex - nx, ey - ny],
					[ex + nx, ey + ny],
					[sx + nx, sy + ny],
				])
				if (!isClosed && lineCap === 1) {
					if (i === 0) out.push(this.#buildCircleContour(p0[0], p0[1], halfW, 8))
					if (i === segCount - 1) out.push(this.#buildCircleContour(p1[0], p1[1], halfW, 8))
				}
				// Corner join between segment i and next segment
				const hasNext = isClosed || i + 1 < segCount
				if (hasNext && lineWidth > 0.75) {
					const p2 = poly[(i + 2) % poly.length]
					if (p2 !== undefined) {
						const dx2 = p2[0] - p1[0]
						const dy2 = p2[1] - p1[1]
						const len2 = Math.hypot(dx2, dy2)
						if (len2 >= 1e-4) {
							const ux2 = dx2 / len2
							const uy2 = dy2 / len2
							const nx2 = -uy2 * halfW
							const ny2 = ux2 * halfW
							const cross = ux * uy2 - uy * ux2
							if (Math.abs(cross) > 1e-3) {
								if (lineJoin === 1) {
									out.push(this.#buildCircleContour(p1[0], p1[1], halfW, 8))
								} else {
									const sign = cross > 0 ? -1 : 1
									const ax = p1[0] + sign * nx
									const ay = p1[1] + sign * ny
									const bx = p1[0] + sign * nx2
									const by = p1[1] + sign * ny2
									const dot = ux * ux2 + uy * uy2
									const sinHalf = Math.sqrt(Math.max(0, (1 - dot) * 0.5))
									if (lineJoin === 0 && sinHalf > 1e-4 && 1 / sinHalf <= miterLimit) {
										const mx = ax + bx - p1[0]
										const my = ay + by - p1[1]
										const denom = (ax - p1[0]) * (mx - p1[0]) + (ay - p1[1]) * (my - p1[1])
										const t = denom !== 0 ? (halfW * halfW) / denom : 1
										out.push([
											p1,
											[ax, ay],
											[p1[0] + (mx - p1[0]) * t, p1[1] + (my - p1[1]) * t],
											[bx, by],
										])
									} else {
										out.push([p1, [ax, ay], [bx, by]])
									}
								}
							}
						}
					}
				}
			}
		}
		return out
	}

	// Computes the starting dash pattern index and remaining segment length for `dashPhase`.
	#resolveDashStart(
		pattern: readonly number[],
		dashPhase: number,
	): { readonly index: number; readonly remaining: number } {
		const cycle = pattern.reduce((sum, v) => sum + Math.max(0, v), 0)
		const startOffset = ((dashPhase % cycle) + cycle) % cycle
		let patIdx = 0
		let rem = startOffset
		for (let step = 0; step < pattern.length; step += 1) {
			const len = Math.max(0, pattern[patIdx] ?? 0)
			if (rem < len) return { index: patIdx, remaining: len - rem }
			rem -= len
			patIdx = (patIdx + 1) % pattern.length
		}
		return { index: 0, remaining: Math.max(1e-4, pattern[0] ?? 1) }
	}

	// Splits polylines according to a PDF dash pattern `[on, off, ...]` and `dashPhase`.
	#dashContours(
		contours: readonly PDFContour[],
		dashArray: readonly number[],
		dashPhase: number,
		closed: boolean,
	): ReadonlyArray<{ readonly poly: PDFContour; readonly closed: boolean }> {
		const pattern = dashArray.length % 2 === 1 ? [...dashArray, ...dashArray] : dashArray
		const cycle = pattern.reduce((sum, v) => sum + Math.max(0, v), 0)
		if (cycle <= 1e-4) return contours.map((poly) => ({ poly, closed }))
		const result: Array<{ readonly poly: PDFContour; readonly closed: boolean }> = []
		for (const poly of contours) {
			if (poly.length < 2) continue
			const startDash = this.#resolveDashStart(pattern, dashPhase)
			const initialCurrent: PDFPoint[] =
				startDash.index % 2 === 0 && poly[0] !== undefined ? [poly[0]] : []
			const dashState = {
				patIdx: startDash.index,
				rem: startDash.remaining,
				drawing: startDash.index % 2 === 0,
				current: initialCurrent,
			}
			const segCount = closed ? poly.length : poly.length - 1
			for (let i = 0; i < segCount; i += 1) {
				const a = poly[i]
				const b = poly[(i + 1) % poly.length]
				if (a === undefined || b === undefined) continue
				const segLen = Math.hypot(b[0] - a[0], b[1] - a[1])
				if (segLen < 1e-5) continue
				let pos = 0
				for (let guard = 0; guard < 10_000 && pos < segLen - 1e-5; guard += 1) {
					const stepLen = Math.min(dashState.rem, segLen - pos)
					const nextPos = pos + stepLen
					const t = nextPos / segLen
					const pt: PDFPoint = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
					if (dashState.drawing) {
						if (dashState.current.length === 0) {
							const t0 = pos / segLen
							dashState.current.push([a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0])
						}
						dashState.current.push(pt)
					}
					pos = nextPos
					dashState.rem -= stepLen
					if (dashState.rem <= 1e-5) {
						if (dashState.drawing && dashState.current.length >= 2) {
							result.push({ poly: dashState.current, closed: false })
						}
						dashState.current = []
						dashState.patIdx = (dashState.patIdx + 1) % pattern.length
						dashState.drawing = dashState.patIdx % 2 === 0
						dashState.rem = Math.max(1e-4, pattern[dashState.patIdx] ?? 1)
					}
				}
			}
			if (dashState.drawing && dashState.current.length >= 2) {
				result.push({ poly: dashState.current, closed: false })
			}
		}
		return result
	}

	// Builds an N-sided polygonal circle contour centered at `(cx, cy)` with radius `r`.
	#buildCircleContour(cx: number, cy: number, radius: number, sides: number): PDFContour {
		return Array.from({ length: sides }, (_, idx) => {
			const theta = (idx / sides) * Math.PI * 2
			return [cx + Math.cos(theta) * radius, cy + Math.sin(theta) * radius] as const
		})
	}

	// Builds stroked filled contours for a printable ASCII code point from Standard-14 stroke tables.
	#extractStandardContours(
		codePoint: number,
		matrix: PDFMatrix,
		advanceEm: number,
	): readonly PDFContour[] {
		const strokes = this.#standardStrokes.get(codePoint)
		if (strokes === undefined) return []
		const widthFactor = Math.max(0.35, Math.min(1.1, advanceEm))
		const transformed = strokes.map((poly) =>
			poly.map(([gx, gy]) => this.#transformPoint(matrix, gx * widthFactor, gy)),
		)
		const strokePx = Math.max(0.75, Math.hypot(matrix[0], matrix[1]) * 0.085)
		return this.#strokeContours(transformed, strokePx, 1, 1, 4, [], 0, false)
	}

	// Flattens a quadratic Bézier curve adaptively into `out` within pixel flatness `tolerance`.
	#flattenQuadratic(
		p0x: number,
		p0y: number,
		p1x: number,
		p1y: number,
		p2x: number,
		p2y: number,
		tolerance: number,
		depth: number,
		out: PDFPoint[],
	): void {
		const midChordX = (p0x + p2x) * 0.5
		const midChordY = (p0y + p2y) * 0.5
		const qx = (p0x + 2 * p1x + p2x) * 0.25
		const qy = (p0y + 2 * p1y + p2y) * 0.25
		if (depth >= 6 || Math.hypot(qx - midChordX, qy - midChordY) <= tolerance) {
			out.push([p2x, p2y])
			return
		}
		const m01x = (p0x + p1x) * 0.5
		const m01y = (p0y + p1y) * 0.5
		const m12x = (p1x + p2x) * 0.5
		const m12y = (p1y + p2y) * 0.5
		this.#flattenQuadratic(p0x, p0y, m01x, m01y, qx, qy, tolerance, depth + 1, out)
		this.#flattenQuadratic(qx, qy, m12x, m12y, p2x, p2y, tolerance, depth + 1, out)
	}

	// Flattens a cubic Bézier curve adaptively into `out` within pixel flatness `tolerance`.
	#flattenCubic(
		p0x: number,
		p0y: number,
		p1x: number,
		p1y: number,
		p2x: number,
		p2y: number,
		p3x: number,
		p3y: number,
		tolerance: number,
		depth: number,
		out: PDFPoint[],
	): void {
		const dx = p3x - p0x
		const dy = p3y - p0y
		const d2 = Math.abs((p1x - p3x) * dy - (p1y - p3y) * dx)
		const d3 = Math.abs((p2x - p3x) * dy - (p2y - p3y) * dx)
		const lenSq = dx * dx + dy * dy
		if (depth >= 6 || (d2 + d3) * (d2 + d3) <= tolerance * tolerance * (lenSq + 1)) {
			out.push([p3x, p3y])
			return
		}
		const p01x = (p0x + p1x) * 0.5
		const p01y = (p0y + p1y) * 0.5
		const p12x = (p1x + p2x) * 0.5
		const p12y = (p1y + p2y) * 0.5
		const p23x = (p2x + p3x) * 0.5
		const p23y = (p2y + p3y) * 0.5
		const p012x = (p01x + p12x) * 0.5
		const p012y = (p01y + p12y) * 0.5
		const p123x = (p12x + p23x) * 0.5
		const p123y = (p12y + p23y) * 0.5
		const midX = (p012x + p123x) * 0.5
		const midY = (p012y + p123y) * 0.5
		this.#flattenCubic(p0x, p0y, p01x, p01y, p012x, p012y, midX, midY, tolerance, depth + 1, out)
		this.#flattenCubic(midX, midY, p123x, p123y, p23x, p23y, p3x, p3y, tolerance, depth + 1, out)
	}

	// Transforms and adaptively flattens a {@link PDFOutline} into pixel-space polyline contours.
	#flattenOutline(outline: PDFOutline, matrix: PDFMatrix, tolerance = 0.15): readonly PDFContour[] {
		const contours: PDFContour[] = []
		let current: PDFPoint[] = []
		let curX = 0
		let curY = 0
		for (let i = 0; i < outline.length; i += 1) {
			const seg = outline[i]
			if (seg === undefined) continue
			if (seg.command === 'M') {
				if (current.length >= 3) contours.push(current)
				const pt = this.#transformPoint(matrix, seg.x, seg.y)
				curX = pt[0]
				curY = pt[1]
				current = [pt]
			} else if (seg.command === 'L') {
				const pt = this.#transformPoint(matrix, seg.x, seg.y)
				curX = pt[0]
				curY = pt[1]
				current.push(pt)
			} else if (seg.command === 'Q') {
				const c1 = this.#transformPoint(matrix, seg.x1, seg.y1)
				const end = this.#transformPoint(matrix, seg.x, seg.y)
				this.#flattenQuadratic(curX, curY, c1[0], c1[1], end[0], end[1], tolerance, 0, current)
				curX = end[0]
				curY = end[1]
			} else if (seg.command === 'C') {
				const c1 = this.#transformPoint(matrix, seg.x1, seg.y1)
				const c2 = this.#transformPoint(matrix, seg.x2, seg.y2)
				const end = this.#transformPoint(matrix, seg.x, seg.y)
				this.#flattenCubic(
					curX,
					curY,
					c1[0],
					c1[1],
					c2[0],
					c2[1],
					end[0],
					end[1],
					tolerance,
					0,
					current,
				)
				curX = end[0]
				curY = end[1]
			} else if (seg.command === 'Z') {
				if (current.length >= 3) contours.push(current)
				current = []
			}
		}
		if (current.length >= 3) contours.push(current)
		return contours
	}

	// Computes fractional scanline coverage for one sub-scanline over `contours` into `coverage`.
	#accumulateScanlineCoverage(
		contours: readonly PDFContour[],
		scanY: number,
		weight: number,
		evenOdd: boolean,
		width: number,
		coverage: Float32Array,
		crossings: Array<readonly [x: number, dir: number]>,
	): void {
		crossings.length = 0
		for (let c = 0; c < contours.length; c += 1) {
			const poly = contours[c]
			if (poly === undefined || poly.length < 3) continue
			const n = poly.length
			for (let i = 0; i < n; i += 1) {
				const p1 = poly[i]
				const p2 = poly[(i + 1) % n]
				if (p1 === undefined || p2 === undefined) continue
				const y1 = p1[1]
				const y2 = p2[1]
				if (y1 <= scanY && y2 > scanY) {
					const x = p1[0] + ((scanY - y1) * (p2[0] - p1[0])) / (y2 - y1)
					crossings.push([x, 1])
				} else if (y2 <= scanY && y1 > scanY) {
					const x = p1[0] + ((scanY - y1) * (p2[0] - p1[0])) / (y2 - y1)
					crossings.push([x, -1])
				}
			}
		}
		if (crossings.length < 2) return
		crossings.sort((a, b) => a[0] - b[0])
		if (evenOdd) {
			for (let i = 0; i + 1 < crossings.length; i += 2) {
				const x0 = Math.max(0, crossings[i]?.[0] ?? 0)
				const x1 = Math.min(width, crossings[i + 1]?.[0] ?? 0)
				if (x1 <= x0) continue
				const px0 = Math.floor(x0)
				const px1 = Math.floor(Math.max(x0, x1 - 1e-6))
				if (px0 === px1) {
					if (px0 >= 0 && px0 < width) coverage[px0] = (coverage[px0] ?? 0) + (x1 - x0) * weight
				} else {
					if (px0 >= 0 && px0 < width) {
						coverage[px0] = (coverage[px0] ?? 0) + (px0 + 1 - x0) * weight
					}
					for (let px = px0 + 1; px < px1; px += 1) {
						if (px >= 0 && px < width) coverage[px] = (coverage[px] ?? 0) + weight
					}
					if (px1 >= 0 && px1 < width) {
						coverage[px1] = (coverage[px1] ?? 0) + (x1 - px1) * weight
					}
				}
			}
			return
		}
		let winding = 0
		for (let i = 0; i + 1 < crossings.length; i += 1) {
			winding += crossings[i]?.[1] ?? 0
			if (winding === 0) continue
			const x0 = Math.max(0, crossings[i]?.[0] ?? 0)
			const x1 = Math.min(width, crossings[i + 1]?.[0] ?? 0)
			if (x1 <= x0) continue
			const px0 = Math.floor(x0)
			const px1 = Math.floor(Math.max(x0, x1 - 1e-6))
			if (px0 === px1) {
				if (px0 >= 0 && px0 < width) coverage[px0] = (coverage[px0] ?? 0) + (x1 - x0) * weight
			} else {
				if (px0 >= 0 && px0 < width) {
					coverage[px0] = (coverage[px0] ?? 0) + (px0 + 1 - x0) * weight
				}
				for (let px = px0 + 1; px < px1; px += 1) {
					if (px >= 0 && px < width) coverage[px] = (coverage[px] ?? 0) + weight
				}
				if (px1 >= 0 && px1 < width) {
					coverage[px1] = (coverage[px1] ?? 0) + (x1 - px1) * weight
				}
			}
		}
	}

	// Rasterizes filled polygon `contours` into an RGB24 `strip` buffer with 4x sub-scanline analytic coverage antialiasing.
	#rasterizeContoursIntoStrip(
		contours: readonly PDFContour[],
		rgb: readonly [number, number, number],
		alpha: number,
		evenOdd: boolean,
		clips: readonly PDFClipRegion[],
		width: number,
		y0: number,
		rows: number,
		strip: Uint8Array,
		coverage: Float32Array,
		clipCoverage: Float32Array,
	): void {
		if (contours.length === 0 || alpha <= 0) return
		const clipBounds = clips.reduce(
			(acc, clip) => ({
				minX: Math.max(acc.minX, clip.bounds[0]),
				minY: Math.max(acc.minY, clip.bounds[1]),
				maxX: Math.min(acc.maxX, clip.bounds[2]),
				maxY: Math.min(acc.maxY, clip.bounds[3]),
			}),
			{ minX: 0, minY: y0, maxX: width, maxY: y0 + rows },
		)
		const startY = Math.max(0, Math.floor(clipBounds.minY) - y0)
		const endY = Math.min(rows - 1, Math.ceil(clipBounds.maxY) - 1 - y0)
		const startX = Math.max(0, Math.floor(clipBounds.minX))
		const endX = Math.min(width - 1, Math.ceil(clipBounds.maxX) - 1)
		if (startY > endY || startX > endX) return

		const hasPolyClips = clips.some((clip) => clip.rect === undefined)
		const singleRect =
			clips.length === 1 && clips[0]?.rect !== undefined ? clips[0].rect : undefined
		const polyClips = hasPolyClips ? clips.filter((clip) => clip.rect === undefined) : []
		const rectClips =
			singleRect === undefined && clips.length > 0
				? clips.filter((clip) => clip.rect !== undefined)
				: []
		const crossings: Array<readonly [x: number, dir: number]> = []
		const [r, g, b] = rgb

		for (let row = startY; row <= endY; row += 1) {
			const py = y0 + row
			coverage.fill(0, startX, endX + 1)
			for (let sub = 0; sub < 4; sub += 1) {
				this.#accumulateScanlineCoverage(
					contours,
					py + (sub + 0.5) * 0.25,
					0.25,
					evenOdd,
					width,
					coverage,
					crossings,
				)
			}
			if (hasPolyClips) {
				for (const clip of polyClips) {
					clipCoverage.fill(0, startX, endX + 1)
					for (let sub = 0; sub < 4; sub += 1) {
						this.#accumulateScanlineCoverage(
							clip.contours,
							py + (sub + 0.5) * 0.25,
							0.25,
							clip.rule === 'evenodd',
							width,
							clipCoverage,
							crossings,
						)
					}
					for (let px = startX; px <= endX; px += 1) {
						coverage[px] = (coverage[px] ?? 0) * Math.min(1, clipCoverage[px] ?? 0)
					}
				}
			}
			const rowClipFactor =
				singleRect !== undefined
					? Math.max(0, Math.min(py + 1, singleRect[3]) - Math.max(py, singleRect[1]))
					: rectClips.length === 0
						? 1
						: rectClips.reduce((acc, clip) => {
								const rect = clip.rect
								if (rect === undefined) return acc
								return acc * Math.max(0, Math.min(py + 1, rect[3]) - Math.max(py, rect[1]))
							}, 1)
			if (rowClipFactor <= 0) continue
			const rowOffset = row * width * 3
			for (let px = startX; px <= endX; px += 1) {
				const rawCov = coverage[px] ?? 0
				if (rawCov <= 0) continue
				const pxClipFactor =
					singleRect !== undefined
						? px >= singleRect[0] && px + 1 <= singleRect[2]
							? rowClipFactor
							: rowClipFactor *
								Math.max(0, Math.min(px + 1, singleRect[2]) - Math.max(px, singleRect[0]))
						: rectClips.length === 0
							? rowClipFactor
							: rectClips.reduce((acc, clip) => {
									const rect = clip.rect
									if (rect === undefined || (px >= rect[0] && px + 1 <= rect[2])) return acc
									return acc * Math.max(0, Math.min(px + 1, rect[2]) - Math.max(px, rect[0]))
								}, rowClipFactor)
				const effAlpha = Math.min(1, rawCov) * pxClipFactor * alpha
				if (effAlpha <= 0) continue
				const dstIdx = rowOffset + px * 3
				if (effAlpha >= 0.999) {
					strip[dstIdx] = r
					strip[dstIdx + 1] = g
					strip[dstIdx + 2] = b
				} else {
					const inv = 1 - effAlpha
					strip[dstIdx] = Math.round((strip[dstIdx] ?? 255) * inv + r * effAlpha)
					strip[dstIdx + 1] = Math.round((strip[dstIdx + 1] ?? 255) * inv + g * effAlpha)
					strip[dstIdx + 2] = Math.round((strip[dstIdx + 2] ?? 255) * inv + b * effAlpha)
				}
			}
		}
	}

	// Composites an image XObject into an RGB24 `strip` buffer using its affine pixel `matrix` and `clips`.
	#compositeImageIntoStrip(
		matrix: PDFMatrix,
		image: PDFDecodedImage,
		alpha: number,
		clips: readonly PDFClipRegion[],
		width: number,
		y0: number,
		rows: number,
		strip: Uint8Array,
	): void {
		const inv = this.#invertMatrix(matrix)
		if (inv === undefined || image.width <= 0 || image.height <= 0 || alpha <= 0) return
		const corners = [
			this.#transformPoint(matrix, 0, 0),
			this.#transformPoint(matrix, 1, 0),
			this.#transformPoint(matrix, 1, 1),
			this.#transformPoint(matrix, 0, 1),
		]
		const minX = Math.min(...corners.map((c) => c[0]))
		const maxX = Math.max(...corners.map((c) => c[0]))
		const minY = Math.min(...corners.map((c) => c[1]))
		const maxY = Math.max(...corners.map((c) => c[1]))
		const clipBounds = clips.reduce(
			(acc, clip) => ({
				minX: Math.max(acc.minX, clip.bounds[0]),
				minY: Math.max(acc.minY, clip.bounds[1]),
				maxX: Math.min(acc.maxX, clip.bounds[2]),
				maxY: Math.min(acc.maxY, clip.bounds[3]),
			}),
			{ minX, minY, maxX, maxY },
		)
		const startY = Math.max(0, Math.floor(clipBounds.minY) - y0)
		const endY = Math.min(rows - 1, Math.ceil(clipBounds.maxY) - 1 - y0)
		const startX = Math.max(0, Math.floor(clipBounds.minX))
		const endX = Math.min(width - 1, Math.ceil(clipBounds.maxX) - 1)
		if (startY > endY || startX > endX) return

		for (let row = startY; row <= endY; row += 1) {
			const py = y0 + row + 0.5
			const rowOffset = row * width * 3
			for (let px = startX; px <= endX; px += 1) {
				const [u, v] = this.#transformPoint(inv, px + 0.5, py)
				if (u < 0 || u >= 1 || v < 0 || v >= 1) continue
				const ix = Math.min(image.width - 1, Math.floor(u * image.width))
				const iy = Math.min(image.height - 1, Math.floor((1 - v) * image.height))
				const srcIdx = iy * image.width + ix
				const imgAlpha = image.alpha !== undefined ? (image.alpha[srcIdx] ?? 255) / 255 : 1
				const effAlpha = imgAlpha * alpha
				if (effAlpha <= 0) continue
				const sr = image.rgb[srcIdx * 3] ?? 0
				const sg = image.rgb[srcIdx * 3 + 1] ?? 0
				const sb = image.rgb[srcIdx * 3 + 2] ?? 0
				const dstIdx = rowOffset + px * 3
				if (effAlpha >= 0.999) {
					strip[dstIdx] = sr
					strip[dstIdx + 1] = sg
					strip[dstIdx + 2] = sb
				} else {
					const invA = 1 - effAlpha
					strip[dstIdx] = Math.round((strip[dstIdx] ?? 255) * invA + sr * effAlpha)
					strip[dstIdx + 1] = Math.round((strip[dstIdx + 1] ?? 255) * invA + sg * effAlpha)
					strip[dstIdx + 2] = Math.round((strip[dstIdx + 2] ?? 255) * invA + sb * effAlpha)
				}
			}
		}
	}

	// Multiplies two 6-element PDF 2D affine matrices `left * right`.
	#multiplyMatrix(left: PDFMatrix, right: PDFMatrix): PDFMatrix {
		return [
			left[0] * right[0] + left[2] * right[1],
			left[1] * right[0] + left[3] * right[1],
			left[0] * right[2] + left[2] * right[3],
			left[1] * right[2] + left[3] * right[3],
			left[0] * right[4] + left[2] * right[5] + left[4],
			left[1] * right[4] + left[3] * right[5] + left[5],
		]
	}

	// Transforms a 2D point `(x, y)` by a 6-element PDF affine matrix.
	#transformPoint(matrix: PDFMatrix, x: number, y: number): PDFPoint {
		return [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]]
	}

	// Inverts a 6-element 2D affine matrix, returning `undefined` when singular.
	#invertMatrix(matrix: PDFMatrix): PDFMatrix | undefined {
		const [a, b, c, d, e, f] = matrix
		const det = a * d - b * c
		if (Math.abs(det) < 1e-12) return undefined
		const invDet = 1 / det
		return [
			d * invDet,
			-b * invDet,
			-c * invDet,
			a * invDet,
			(c * f - d * e) * invDet,
			(b * e - a * f) * invDet,
		]
	}

	// Computes the initial page-to-pixel transformation matrix for `cropBox`, `rotate`, and target buffer size.
	#computePageTransform(
		cropBox: PDFBox,
		rotate: number,
		targetWidth: number,
		targetHeight: number,
		isotropic = false,
	): PDFMatrix {
		const [cx0, cy0, cx1, cy1] = cropBox
		const rawW = cx1 - cx0
		const rawH = cy1 - cy0
		const pageW = rotate === 90 || rotate === 270 ? rawH : rawW
		const pageH = rotate === 90 || rotate === 270 ? rawW : rawH
		const sxRaw = targetWidth / pageW
		const syRaw = targetHeight / pageH
		const sx = isotropic ? Math.min(sxRaw, syRaw) : sxRaw
		const sy = isotropic ? Math.min(sxRaw, syRaw) : syRaw
		const tx = isotropic ? (targetWidth - pageW * sx) * 0.5 : 0
		const ty = isotropic ? (targetHeight - pageH * sy) * 0.5 : 0
		const scaleMat: PDFMatrix = [sx, 0, 0, sy, tx, ty]
		const rotMat: PDFMatrix =
			rotate === 90
				? [0, 1, 1, 0, -cy0, -cx0]
				: rotate === 180
					? [-1, 0, 0, 1, cx1, -cy0]
					: rotate === 270
						? [0, -1, -1, 0, cy1, cx1]
						: [1, 0, 0, -1, -cx0, cy1]
		return this.#multiplyMatrix(scaleMat, rotMat)
	}

	// Maps a raw PDF color tuple in `[0..1]` under `space` to 8-bit `[r, g, b]`.
	#convertColorToRGB(
		space: PDFColorSpace,
		values: readonly number[],
	): readonly [number, number, number] {
		if (space.category === 'gray') {
			const v = Math.max(0, Math.min(255, Math.round((values[0] ?? 0) * 255)))
			return [v, v, v]
		}
		if (space.category === 'cmyk') {
			const c = values[0] ?? 0
			const m = values[1] ?? 0
			const y = values[2] ?? 0
			const k = values[3] ?? 0
			return [
				Math.max(0, Math.min(255, Math.round(255 * (1 - c) * (1 - k)))),
				Math.max(0, Math.min(255, Math.round(255 * (1 - m) * (1 - k)))),
				Math.max(0, Math.min(255, Math.round(255 * (1 - y) * (1 - k)))),
			]
		}
		if (space.category === 'indexed') {
			const idx = Math.max(0, Math.min(space.hival, Math.round(values[0] ?? 0)))
			const compCount = space.base.category === 'gray' ? 1 : space.base.category === 'cmyk' ? 4 : 3
			const baseOffset = idx * compCount
			const baseValues: number[] = []
			for (let c = 0; c < compCount; c += 1) {
				baseValues.push((space.lookup[baseOffset + c] ?? 0) / 255)
			}
			return this.#convertColorToRGB(space.base, baseValues)
		}
		return [
			Math.max(0, Math.min(255, Math.round((values[0] ?? 0) * 255))),
			Math.max(0, Math.min(255, Math.round((values[1] ?? 0) * 255))),
			Math.max(0, Math.min(255, Math.round((values[2] ?? 0) * 255))),
		]
	}

	// Extracts raw decoded pixel samples for an Image XObject or inline image into RGB24 and optional alpha.
	#buildDecodedImage(
		rawSamples: Uint8Array,
		width: number,
		height: number,
		space: PDFColorSpace,
		bpc: number,
		decode?: readonly number[],
		isMask = false,
		maskFillRgb: readonly [number, number, number] = [0, 0, 0],
		maskColorRange?: readonly number[],
		smask?: {
			readonly width: number
			readonly height: number
			readonly samples: Uint8Array
			readonly binaryMask?: boolean
		},
	): PDFDecodedImage {
		const compCount = isMask
			? 1
			: space.category === 'gray' || space.category === 'indexed'
				? 1
				: space.category === 'cmyk'
					? 4
					: 3
		const pixelCount = width * height
		const rgb = new Uint8Array(pixelCount * 3)
		const needsAlpha = isMask || maskColorRange !== undefined || smask !== undefined
		const alpha = needsAlpha ? new Uint8Array(pixelCount).fill(255) : undefined
		const rowBits = width * compCount * bpc
		const rowBytes = Math.ceil(rowBits / 8)
		const maxSampleVal = bpc === 16 ? 65_535 : (1 << bpc) - 1
		const sampleMask = (1 << bpc) - 1
		const perByte = bpc < 8 ? 8 / bpc : 1

		for (let y = 0; y < height; y += 1) {
			const rowStart = y * rowBytes
			for (let x = 0; x < width; x += 1) {
				const pixIdx = y * width + x
				const rawComps: number[] = []
				const normComps: number[] = []
				for (let c = 0; c < compCount; c += 1) {
					const sampleIdx = x * compCount + c
					const rawVal =
						bpc === 8
							? (rawSamples[rowStart + sampleIdx] ?? 0)
							: bpc === 16
								? ((rawSamples[rowStart + sampleIdx * 2] ?? 0) << 8) |
									(rawSamples[rowStart + sampleIdx * 2 + 1] ?? 0)
								: ((rawSamples[rowStart + Math.floor(sampleIdx / perByte)] ?? 0) >>>
										((perByte - 1 - (sampleIdx % perByte)) * bpc)) &
									sampleMask
					rawComps.push(rawVal)
					const dMin = decode?.[c * 2] ?? 0
					const dMax = decode?.[c * 2 + 1] ?? (space.category === 'indexed' ? (1 << bpc) - 1 : 1)
					const mapped =
						space.category === 'indexed'
							? dMin + (rawVal / maxSampleVal) * (dMax - dMin)
							: dMin + (rawVal / maxSampleVal) * (dMax - dMin)
					normComps.push(mapped)
				}
				if (isMask) {
					const painted = (normComps[0] ?? 0) < 0.5
					rgb[pixIdx * 3] = maskFillRgb[0]
					rgb[pixIdx * 3 + 1] = maskFillRgb[1]
					rgb[pixIdx * 3 + 2] = maskFillRgb[2]
					if (alpha !== undefined) alpha[pixIdx] = painted ? 255 : 0
				} else {
					const [r, g, b] = this.#convertColorToRGB(space, normComps)
					rgb[pixIdx * 3] = r
					rgb[pixIdx * 3 + 1] = g
					rgb[pixIdx * 3 + 2] = b
					if (alpha !== undefined && maskColorRange !== undefined) {
						const masked = rawComps.every((val, idx) => {
							const lo = maskColorRange[idx * 2] ?? 0
							const hi = maskColorRange[idx * 2 + 1] ?? -1
							return val >= lo && val <= hi
						})
						if (masked) alpha[pixIdx] = 0
					}
				}
			}
		}
		if (alpha !== undefined && smask !== undefined) {
			for (let y = 0; y < height; y += 1) {
				const sy = Math.min(smask.height - 1, Math.floor((y * smask.height) / height))
				for (let x = 0; x < width; x += 1) {
					const sx = Math.min(smask.width - 1, Math.floor((x * smask.width) / width))
					const maskVal = smask.samples[sy * smask.width + sx] ?? 255
					const effAlpha = smask.binaryMask === true ? (maskVal > 0 ? 255 : 0) : maskVal
					const idx = y * width + x
					alpha[idx] = Math.round(((alpha[idx] ?? 255) * effAlpha) / 255)
				}
			}
		}
		return {
			width,
			height,
			rgb,
			...(alpha !== undefined ? { alpha } : {}),
		}
	}

	// Resolves a single-byte PDF font encoding dictionary or name into code-to-name and code-to-Unicode maps.
	#resolveEncodingMaps(
		encoding: PDFObject | undefined,
		fallbackCodeToName?: ReadonlyMap<number, string>,
	): {
		readonly codeToName: ReadonlyMap<number, string>
		readonly codeToUnicode: ReadonlyMap<number, number>
	} {
		const codeToName = new Map<number, string>()
		const codeToUnicode = new Map<number, number>()
		const baseEncoding = isPDFDict(encoding) ? encoding.get('BaseEncoding') : undefined
		const baseName = isPDFName(encoding)
			? encoding.value
			: isPDFName(baseEncoding)
				? baseEncoding.value
				: undefined

		if (baseName === 'MacRomanEncoding') {
			for (let c = 0; c < 256; c += 1) {
				const uni = PDF_MACROMAN_UNICODE[c]
				if (uni !== undefined) codeToUnicode.set(c, uni)
			}
		} else if (baseName === 'StandardEncoding') {
			for (const [c, name] of this.#standardNames) {
				codeToName.set(c, name)
				const uni = this.#glyphUnicodes.get(name)
				if (uni !== undefined) codeToUnicode.set(c, uni)
			}
		} else if (
			baseName === 'WinAnsiEncoding' ||
			(encoding === undefined && fallbackCodeToName === undefined)
		) {
			for (let c = 0; c < 256; c += 1) {
				const uni = PDF_WINANSI_UNICODE[c]
				if (uni !== undefined) codeToUnicode.set(c, uni)
			}
		} else if (fallbackCodeToName !== undefined) {
			for (const [c, name] of fallbackCodeToName) {
				codeToName.set(c, name)
				const uni = this.#glyphUnicodes.get(name)
				if (uni !== undefined) codeToUnicode.set(c, uni)
			}
		}

		if (isPDFDict(encoding)) {
			const diffs = encoding.get('Differences')
			if (Array.isArray(diffs)) {
				let curCode = 0
				for (let i = 0; i < diffs.length; i += 1) {
					const entry = diffs[i]
					if (isFiniteNumber(entry)) {
						curCode = Math.floor(entry)
					} else if (isPDFName(entry)) {
						codeToName.set(curCode, entry.value)
						const uni = this.#glyphUnicodes.get(entry.value)
						if (uni !== undefined) codeToUnicode.set(curCode, uni)
						curCode += 1
					}
				}
			}
		}
		return { codeToName, codeToUnicode }
	}

	// Resolves a named `/Image` XObject stream from a page's `/Resources` dictionary.
	async #resolvePageImageXObject(
		page: PDFPageInterface,
		resources: PDFDict | undefined,
		imageName: string | undefined,
		signal?: AbortSignal,
	): Promise<PDFStream | undefined> {
		if (resources === undefined || imageName === undefined) return undefined
		const rawXObjs = resources.get('XObject')
		const xobjDict = isPDFRef(rawXObjs) ? await page.document.resolve(rawXObjs, signal) : rawXObjs
		if (!isPDFDict(xobjDict)) return undefined
		const rawRef = xobjDict.get(imageName)
		const resolved = isPDFRef(rawRef) ? await page.document.resolve(rawRef, signal) : rawRef
		return isPDFStream(resolved) ? resolved : undefined
	}

	/**
	 * Extracts the one dominant image of a scanned page, keeping eligible `DCTDecode` bytes unencoded.
	 *
	 * @remarks
	 * Answers `undefined` when the page draws text or vector paths, draws more or fewer than one image,
	 * or covers less than half the page with it. A JPEG drawn unrotated at its native size over the
	 * whole crop box returns as `'jpeg'` with its original bytes; any other image renders at its native
	 * resolution and returns as `'decoded'`.
	 *
	 * @param signal - Optional abort signal cancelling reads and decoding
	 * @returns The scanned image, or `undefined` for a page that is not a single scanned image
	 * @throws {@link PDFError} With `FORMAT`, `LIMIT`, `UNSUPPORTED`, or `ABORT` on failure
	 */
	async scan(signal?: AbortSignal): Promise<PDFScannedImage | undefined> {
		checkPDFSignal(signal, 'Extracting scanned PDF page')
		const page = this.#page
		const resources = await page.resources(signal)
		const content = await page.contents(signal)
		if (content.length === 0) return undefined
		const tokens = this.#parseContentTokens(content)
		const textOrVectorOps = new Set([
			'Tj',
			'TJ',
			"'",
			'"',
			'f',
			'F',
			'f*',
			'S',
			's',
			'B',
			'B*',
			'b',
			'b*',
		])
		let imageCount = 0
		let imageName: string | undefined = undefined
		let inlineStream: PDFStream | undefined = undefined
		let activeCtm: PDFMatrix = [1, 0, 0, 1, 0, 0]
		let imageCtm: PDFMatrix = [1, 0, 0, 1, 0, 0]
		const ctmStack: PDFMatrix[] = []
		const numStack: number[] = []
		let lastName: string | undefined = undefined

		for (let i = 0; i < tokens.length; i += 1) {
			const tok = tokens[i]
			if (tok === undefined) continue
			if (tok.category === 'number') {
				numStack.push(tok.value)
				continue
			}
			if (tok.category === 'name') {
				lastName = tok.value
				continue
			}
			if (tok.category === 'image') {
				imageCount += 1
				inlineStream = { category: 'stream', dictionary: tok.dictionary, raw: tok.raw }
				imageCtm = activeCtm
				numStack.length = 0
				lastName = undefined
				continue
			}
			if (tok.category !== 'operator') {
				numStack.length = 0
				lastName = undefined
				continue
			}
			const op = tok.value
			if (textOrVectorOps.has(op)) return undefined
			if (op === 'q') {
				ctmStack.push(activeCtm)
			} else if (op === 'Q') {
				activeCtm = ctmStack.pop() ?? activeCtm
			} else if (op === 'cm' && numStack.length >= 6) {
				const tail = numStack.slice(numStack.length - 6)
				activeCtm = this.#multiplyMatrix(activeCtm, [
					tail[0] ?? 1,
					tail[1] ?? 0,
					tail[2] ?? 0,
					tail[3] ?? 1,
					tail[4] ?? 0,
					tail[5] ?? 0,
				])
			} else if (op === 'Do' && lastName !== undefined) {
				imageCount += 1
				imageName = lastName
				imageCtm = activeCtm
			}
			numStack.length = 0
			lastName = undefined
		}
		if (imageCount !== 1) return undefined

		const xobjEntry =
			inlineStream !== undefined
				? inlineStream
				: await this.#resolvePageImageXObject(page, resources, imageName, signal)
		if (xobjEntry === undefined) return undefined
		const subtype = xobjEntry.dictionary.get('Subtype')
		if (inlineStream === undefined && (!isPDFName(subtype) || subtype.value !== 'Image')) {
			return undefined
		}
		const imgW = xobjEntry.dictionary.get('Width')
		const imgH = xobjEntry.dictionary.get('Height')
		if (!isPDFPositiveInteger(imgW) || !isPDFPositiveInteger(imgH)) return undefined

		const drawnW = Math.hypot(imageCtm[0], imageCtm[1])
		const drawnH = Math.hypot(imageCtm[2], imageCtm[3])
		const pageArea = page.width * page.height
		if (drawnW * drawnH < pageArea * 0.5) return undefined

		const filter = xobjEntry.dictionary.get('Filter')
		const isDirectJpeg =
			isPDFName(filter) &&
			(filter.value === 'DCTDecode' || filter.value === 'DCT') &&
			xobjEntry.dictionary.get('SMask') === undefined &&
			xobjEntry.dictionary.get('Mask') === undefined &&
			xobjEntry.dictionary.get('Decode') === undefined

		const cropMatchesImage =
			page.rotate === 0 &&
			Math.abs(page.cropBox[0]) < 0.5 &&
			Math.abs(page.cropBox[1]) < 0.5 &&
			Math.abs(page.cropBox[2] - imgW) < 0.5 &&
			Math.abs(page.cropBox[3] - imgH) < 0.5 &&
			Math.abs(imageCtm[0] - imgW) < 0.5 &&
			Math.abs(imageCtm[1]) < 0.1 &&
			Math.abs(imageCtm[2]) < 0.1 &&
			Math.abs(imageCtm[3] - imgH) < 0.5 &&
			Math.abs(imageCtm[4]) < 0.5 &&
			Math.abs(imageCtm[5]) < 0.5

		if (isDirectJpeg && cropMatchesImage) {
			const decoded = new PDFJPEGDecoder(xobjEntry.raw).decode()
			return {
				encoding: 'jpeg',
				width: decoded.width,
				height: decoded.height,
				pixels: decoded.rgb,
				jpeg: xobjEntry.raw,
			}
		}

		const pxPerPtX = drawnW > 0 ? imgW / drawnW : 1
		const pxPerPtY = drawnH > 0 ? imgH / drawnH : 1
		const swapped = page.rotate === 90 || page.rotate === 270
		const targetW = Math.max(1, Math.round(page.width * (swapped ? pxPerPtY : pxPerPtX)))
		const targetH = Math.max(1, Math.round(page.height * (swapped ? pxPerPtX : pxPerPtY)))
		const rendered = await new PDFPageRenderer(page, {
			width: targetW,
			height: targetH,
			rows: this.#rows,
		}).render(signal)
		return {
			encoding: 'decoded',
			width: rendered.width,
			height: rendered.height,
			pixels: rendered.pixels,
		}
	}

	// Parses a hex-encoded UTF-16BE string from a `/ToUnicode` CMap into a JavaScript string.
	#parseToUnicodeHex(hex: string): string {
		const units: number[] = []
		for (let index = 0; index + 3 < hex.length; index += 4) {
			units.push(Number.parseInt(hex.slice(index, index + 4), 16))
		}
		if (units.length === 0 && hex.length > 0) {
			return String.fromCharCode(Number.parseInt(hex, 16))
		}
		return String.fromCharCode(...units)
	}

	// Parses a PDF `/ToUnicode` CMap stream into a map from character/CID codes to Unicode strings.
	#parseToUnicodeCMap(bytes: Uint8Array): ReadonlyMap<number, string> {
		const text = decodeLatin1(bytes)
		const map = new Map<number, string>()
		for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/gu)) {
			const body = block[1] ?? ''
			for (const pair of body.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/gu)) {
				const code = Number.parseInt(pair[1] ?? '0', 16)
				map.set(code, this.#parseToUnicodeHex(pair[2] ?? ''))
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
						if (hex !== undefined) map.set(start + offset, this.#parseToUnicodeHex(hex))
					}
				}
			}
		}
		return map
	}

	// Parses a PDF content stream array literal `[...]` starting at `[` into content tokens.
	#parseContentArray(
		bytes: Uint8Array,
		offset: number,
	): readonly [token: PDFContentToken, nextOffset: number] | undefined {
		const items: PDFContentToken[] = []
		let cursor = offset + 1
		let closed = false
		for (let step = 0; step <= bytes.length; step += 1) {
			const next = skipPDFTrivia(bytes, cursor)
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
				const nested = this.#parseContentArray(bytes, next)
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

	// Parses an inline image `BI ... ID <raw> EI` block starting immediately after `BI`.
	#parseInlineImage(
		bytes: Uint8Array,
		offset: number,
	): readonly [token: PDFContentToken, nextOffset: number] | undefined {
		const rawDict = new Map<string, PDFObject>()
		let cursor = offset
		let sawId = false
		for (let step = 0; step < 64; step += 1) {
			const next = skipPDFTrivia(bytes, cursor)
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
		return [{ category: 'image', dictionary: normalized, raw }, afterEnd]
	}

	// Parses a PDF content stream buffer into a sequence of {@link PDFContentToken} items.
	#parseContentTokens(bytes: Uint8Array): readonly PDFContentToken[] {
		const tokens: PDFContentToken[] = []
		let cursor = 0
		for (let step = 0; step <= bytes.length; step += 1) {
			const start = skipPDFTrivia(bytes, cursor)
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
				const arr = this.#parseContentArray(bytes, start)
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
				if (word === 'BI') {
					const inline = this.#parseInlineImage(bytes, tok[1])
					if (inline !== undefined) {
						tokens.push(inline[0])
						cursor = inline[1]
						continue
					}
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

	// Parses a resolved PDF `/ColorSpace` entry into a {@link PDFColorSpace}.
	#parseColorSpace(
		value: PDFObject | undefined,
		decodeLookup?: (stream: {
			readonly category: 'stream'
			readonly dictionary: PDFDict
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
					const n = profile.dictionary.get('N')
					if (n === 1) return { category: 'gray' }
					if (n === 4) return { category: 'cmyk' }
					const alt = profile.dictionary.get('Alternate')
					if (alt !== undefined) return this.#parseColorSpace(alt, decodeLookup)
				}
				return { category: 'rgb' }
			}
			if (head === 'Indexed' || head === 'I') {
				const base = this.#parseColorSpace(value[1], decodeLookup)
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
				return this.#parseColorSpace(value[2], decodeLookup)
			}
		}
		return { category: 'rgb' }
	}
}
