import type {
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
	PDFResourceBundle,
	PDFScannedImage,
	PDFStream,
	PDFTextState,
} from '../types.js'
import { isFiniteNumber } from '@orkestrel/contract'
import {
	PDF_MAX_FORM_DEPTH,
	PDF_MAX_GRAPHICS_DEPTH,
	PDF_SCAN_INITIAL,
	PDF_SCAN_SAFE_OPERATORS,
	PDF_STANDARD_GLYPH_STROKES,
	PDF_TEXT_INITIAL,
	PDF_WINANSI_UNICODE,
} from '../constants.js'
import { PDFError } from '../errors.js'
import { PDFFontProgram } from '../fonts/PDFFontProgram.js'
import {
	advancePDFScan,
	advancePDFText,
	buildPDFClipRegion,
	buildPDFDecodedImage,
	checkPDFSignal,
	compositePDFImageIntoStrip,
	computePDFPageTransform,
	convertPDFColorToRGB,
	encodePDFPNG,
	groupPDFContentTokens,
	measurePDFContours,
	measurePDFUnitSquare,
	multiplyPDFMatrix,
	popPDFNumbers,
	rasterizePDFContoursIntoStrip,
	readPDFColorSpace,
	readPDFLastNumber,
	readPDFObject,
	readPDFResources,
	renderPDFReceivedValue,
	strokePDFContours,
	transformPDFPoint,
} from '../helpers.js'
import { PDFJPEGDecoder } from '../images/PDFJPEGDecoder.js'
import { parsePDFBox, parsePDFColorSpace, parsePDFContentTokens } from '../parsers.js'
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
	readonly #bundles = new WeakMap<PDFDict, PDFResourceBundle>()
	readonly #standardStrokes: ReadonlyMap<
		number,
		ReadonlyArray<ReadonlyArray<readonly [number, number]>>
	> = new Map(PDF_STANDARD_GLYPH_STROKES)
	#prepared: Promise<void> | undefined = undefined
	#gs: PDFGraphicsState
	#text: PDFTextState = PDF_TEXT_INITIAL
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
			ctm: computePDFPageTransform(page.cropBox, page.rotate, width, height),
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
					rasterizePDFContoursIntoStrip(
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
					compositePDFImageIntoStrip(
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
		const tokens = parsePDFContentTokens(content)
		const paints = tokens.some(
			(token) => token.category === 'operator' && PDF_SCAN_SAFE_OPERATORS.includes(token.value),
		)
		if (paints) return undefined
		const scanned = tokens.reduce(advancePDFScan, PDF_SCAN_INITIAL)
		if (scanned.count !== 1) return undefined
		const imageCtm = scanned.drawn

		const xobjEntry =
			scanned.inline !== undefined
				? scanned.inline
				: await this.#resolvePageImageXObject(page, resources, scanned.name, signal)
		if (xobjEntry === undefined) return undefined
		const subtype = xobjEntry.dictionary.get('Subtype')
		if (scanned.inline === undefined && (!isPDFName(subtype) || subtype.value !== 'Image')) {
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

	// Reads a resource dictionary once per render, so repeated `Do` calls reuse its fonts and images.
	async #resolveResourcesBundle(
		resources: PDFDict | undefined,
		signal?: AbortSignal,
	): Promise<PDFResourceBundle> {
		const cached = resources === undefined ? undefined : this.#bundles.get(resources)
		if (cached !== undefined) return cached
		const bundle = await readPDFResources(
			this.#document,
			resources,
			(bytes) => new PDFFontProgram(bytes),
			signal,
		)
		if (resources !== undefined) this.#bundles.set(resources, bundle)
		return bundle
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
				: await readPDFColorSpace(this.#document, csEntry, signal)
		const decodeArr = await readPDFObject(this.#document, stream.dictionary.get('Decode'), signal)
		const decode = Array.isArray(decodeArr)
			? decodeArr.filter((v): v is number => isFiniteNumber(v))
			: undefined
		const maskEntry = await readPDFObject(this.#document, stream.dictionary.get('Mask'), signal)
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
			return buildPDFDecodedImage(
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
		return buildPDFDecodedImage(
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
		const smaskObj = await readPDFObject(this.#document, stream.dictionary.get('SMask'), signal)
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
		if (depth > PDF_MAX_FORM_DEPTH) return
		const bundle = await this.#resolveResourcesBundle(resources, signal)
		for (const step of groupPDFContentTokens(parsePDFContentTokens(bytes))) {
			this.#text = advancePDFText(this.#text, step, bundle.fonts)
			if (this.#text.glyphs.length > 0) {
				this.#drawGlyphs(bundle.fonts)
				continue
			}
			const { token: tok, operands } = step
			if (tok.category === 'image') {
				const imgStream: PDFStream = {
					category: 'stream',
					dictionary: tok.dictionary,
					raw: tok.raw,
				}
				const decoded = await this.#decodeImageStream(imgStream, bundle.colorSpaces, signal)
				if (decoded !== undefined) this.#emitImage(decoded)
				continue
			}
			const op = tok.value
			if (op === 'q') {
				this.#saveGraphics()
			} else if (op === 'Q') {
				const restored = this.#gsStack.pop()
				if (restored !== undefined) this.#gs = restored
			} else if (op === 'cm' && operands.length >= 6) {
				const m = popPDFNumbers(operands, 6)
				if (m !== undefined) {
					this.#gs = {
						...this.#gs,
						ctm: multiplyPDFMatrix(this.#gs.ctm, [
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
				const wVal = readPDFLastNumber(operands)
				if (wVal !== undefined) this.#setStroke({ width: Math.max(0, wVal) })
			} else if (op === 'J' && operands.length >= 1) {
				const cap = readPDFLastNumber(operands)
				if (cap !== undefined) this.#setStroke({ cap: Math.floor(cap) })
			} else if (op === 'j' && operands.length >= 1) {
				const join = readPDFLastNumber(operands)
				if (join !== undefined) this.#setStroke({ join: Math.floor(join) })
			} else if (op === 'M' && operands.length >= 1) {
				const miter = readPDFLastNumber(operands)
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
						parsePDFColorSpace({ category: 'name', value: nameTok.value })
					if (op === 'cs') this.#setFill({ space })
					else this.#setStroke({ space })
				}
			} else if ((op === 'rg' || op === 'RG') && operands.length >= 3) {
				this.#setDeviceColor(op === 'rg', { category: 'rgb' }, popPDFNumbers(operands, 3))
			} else if ((op === 'g' || op === 'G') && operands.length >= 1) {
				const gVal = readPDFLastNumber(operands)
				this.#setDeviceColor(
					op === 'g',
					{ category: 'gray' },
					gVal === undefined ? undefined : [gVal],
				)
			} else if ((op === 'k' || op === 'K') && operands.length >= 4) {
				this.#setDeviceColor(op === 'k', { category: 'cmyk' }, popPDFNumbers(operands, 4))
			} else if (op === 'sc' || op === 'scn' || op === 'SC' || op === 'SCN') {
				const nums = operands
					.filter(
						(item): item is { readonly category: 'number'; readonly value: number } =>
							item.category === 'number',
					)
					.map((item) => item.value)
				if (nums.length > 0 && (op === 'sc' || op === 'scn')) {
					this.#setFill({ color: convertPDFColorToRGB(this.#gs.fill.space, nums) })
				} else if (nums.length > 0) {
					this.#setStroke({ color: convertPDFColorToRGB(this.#gs.stroke.space, nums) })
				}
			} else if (op === 'm' && operands.length >= 2) {
				const nums = popPDFNumbers(operands, 2)
				if (nums !== undefined) {
					if (this.#curContour.length > 0) this.#pathContours.push(this.#curContour)
					this.#curX = nums[0] ?? 0
					this.#curY = nums[1] ?? 0
					this.#startX = this.#curX
					this.#startY = this.#curY
					this.#curContour = [transformPDFPoint(this.#gs.ctm, this.#curX, this.#curY)]
					this.#curClosed = false
				}
			} else if (op === 'l' && operands.length >= 2) {
				const nums = popPDFNumbers(operands, 2)
				if (nums !== undefined) {
					this.#curX = nums[0] ?? 0
					this.#curY = nums[1] ?? 0
					this.#curContour.push(transformPDFPoint(this.#gs.ctm, this.#curX, this.#curY))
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
				const nums = popPDFNumbers(operands, 4)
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
						transformPDFPoint(this.#gs.ctm, x, y),
						transformPDFPoint(this.#gs.ctm, x + w, y),
						transformPDFPoint(this.#gs.ctm, x + w, y + h),
						transformPDFPoint(this.#gs.ctm, x, y + h),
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
							this.#saveGraphics()
							const formMatObj = xobj.dictionary.get('Matrix')
							if (Array.isArray(formMatObj) && formMatObj.length === 6) {
								const m = formMatObj.map((v) => (isFiniteNumber(v) ? v : 0))
								this.#gs = {
									...this.#gs,
									ctm: multiplyPDFMatrix(this.#gs.ctm, [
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
									transformPDFPoint(this.#gs.ctm, bbox[0], bbox[1]),
									transformPDFPoint(this.#gs.ctm, bbox[2], bbox[1]),
									transformPDFPoint(this.#gs.ctm, bbox[2], bbox[3]),
									transformPDFPoint(this.#gs.ctm, bbox[0], bbox[3]),
								]
								const clip = buildPDFClipRegion([rectContour], 'nonzero')
								if (clip !== undefined) {
									this.#gs = { ...this.#gs, clips: [...this.#gs.clips, clip] }
								}
							}
							const formResObj = await readPDFObject(
								this.#document,
								xobj.dictionary.get('Resources'),
								signal,
							)
							const formRes = isPDFDict(formResObj) ? formResObj : resources
							const text = this.#text
							await this.#interpretStream(this.#document.decode(xobj), formRes, depth + 1, signal)
							this.#text = text
							const restored = this.#gsStack.pop()
							if (restored !== undefined) this.#gs = restored
						}
					}
				}
			}
		}
	}

	// Saves the current graphics state, refusing nesting past the depth cap.
	#saveGraphics(): void {
		if (this.#gsStack.length >= PDF_MAX_GRAPHICS_DEPTH) {
			throw new PDFError(
				`Graphics state nesting passed the limit of ${PDF_MAX_GRAPHICS_DEPTH} saved states.`,
				{ code: 'LIMIT', context: { limit: PDF_MAX_GRAPHICS_DEPTH } },
			)
		}
		this.#gsStack.push(this.#gs)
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
		const color = convertPDFColorToRGB(space, nums)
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

	#appendCubicPath(op: 'c' | 'v' | 'y', operands: readonly PDFContentToken[]): void {
		const nums = popPDFNumbers(operands, op === 'c' ? 6 : 4)
		if (nums === undefined) return
		const x1 = op === 'v' ? this.#curX : (nums[0] ?? 0)
		const y1 = op === 'v' ? this.#curY : (nums[1] ?? 0)
		const x2 = op === 'c' ? (nums[2] ?? 0) : op === 'v' ? (nums[0] ?? 0) : (nums[2] ?? 0)
		const y2 = op === 'c' ? (nums[3] ?? 0) : op === 'v' ? (nums[1] ?? 0) : (nums[3] ?? 0)
		const x3 = op === 'c' ? (nums[4] ?? 0) : (nums[2] ?? 0)
		const y3 = op === 'c' ? (nums[5] ?? 0) : (nums[3] ?? 0)
		const p0 = transformPDFPoint(this.#gs.ctm, this.#curX, this.#curY)
		const p1 = transformPDFPoint(this.#gs.ctm, x1, y1)
		const p2 = transformPDFPoint(this.#gs.ctm, x2, y2)
		const p3 = transformPDFPoint(this.#gs.ctm, x3, y3)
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
			const stroked = strokePDFContours(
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
			const clip = buildPDFClipRegion(contours, this.#pendingClipRule)
			if (clip !== undefined) {
				this.#gs = { ...this.#gs, clips: [...this.#gs.clips, clip] }
			}
		}
		this.#pendingClipRule = undefined
		this.#pathContours = []
		this.#curClosed = false
	}

	// Draws the glyphs the last text step placed in the current text rendering mode.
	#drawGlyphs(fonts: ReadonlyMap<string, PDFResolvedFont>): void {
		const { style, glyphs } = this.#text
		const { fill, stroke } = this.#gs
		const font = fonts.get(style.font)
		if (font === undefined) return
		for (const glyph of glyphs) {
			const code = glyph.code
			const textMat = multiplyPDFMatrix(this.#gs.ctm, glyph.matrix)
			const outline = this.#getGlyphOutline(style.font, font, code)
			const contours =
				outline.length > 0
					? this.#flattenOutline(outline, textMat, 0.12)
					: font.program === undefined
						? this.#extractStandardContours(
								font.codeToUnicode.get(code) ?? PDF_WINANSI_UNICODE[code] ?? code,
								textMat,
								glyph.width,
							)
						: []
			if (contours.length > 0) {
				const mode = style.mode
				if (mode === 0 || mode === 2 || mode === 4 || mode === 6) {
					this.#emitFill(contours, fill.color, fill.alpha, 'nonzero')
				}
				if (mode === 1 || mode === 2 || mode === 5 || mode === 6) {
					const ctmScale = Math.hypot(this.#gs.ctm[0], this.#gs.ctm[1])
					const stroked = strokePDFContours(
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

	// Records one fill command clipped by the current clip stack.
	#emitFill(
		contours: readonly PDFContour[],
		color: PDFColor,
		alpha: number,
		rule: PDFFillRule,
	): void {
		const bounds = measurePDFContours(contours)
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
		const box = measurePDFUnitSquare(this.#gs.ctm)
		this.#commands.push({
			category: 'image',
			matrix: [...this.#gs.ctm],
			image,
			alpha: this.#gs.fill.alpha,
			clips: this.#gs.clips,
			bounds: [Math.floor(box[0]), Math.floor(box[1]), Math.ceil(box[2]), Math.ceil(box[3])],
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
			poly.map(([gx, gy]) => transformPDFPoint(matrix, gx * widthFactor, gy)),
		)
		const strokePx = Math.max(0.75, Math.hypot(matrix[0], matrix[1]) * 0.085)
		return strokePDFContours(transformed, strokePx, 1, 1, 4, [], 0, false)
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
				const pt = transformPDFPoint(matrix, seg.x, seg.y)
				curX = pt[0]
				curY = pt[1]
				current = [pt]
			} else if (seg.command === 'L') {
				const pt = transformPDFPoint(matrix, seg.x, seg.y)
				curX = pt[0]
				curY = pt[1]
				current.push(pt)
			} else if (seg.command === 'Q') {
				const c1 = transformPDFPoint(matrix, seg.x1, seg.y1)
				const end = transformPDFPoint(matrix, seg.x, seg.y)
				this.#flattenQuadratic(curX, curY, c1[0], c1[1], end[0], end[1], tolerance, 0, current)
				curX = end[0]
				curY = end[1]
			} else if (seg.command === 'C') {
				const c1 = transformPDFPoint(matrix, seg.x1, seg.y1)
				const c2 = transformPDFPoint(matrix, seg.x2, seg.y2)
				const end = transformPDFPoint(matrix, seg.x, seg.y)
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
}
