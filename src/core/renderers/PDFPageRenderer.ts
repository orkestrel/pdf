import type { JPEGRaster } from '@orkestrel/image'
import type {
	PDFColor,
	PDFColorSpace,
	PDFContentToken,
	PDFContour,
	PDFDecodedImage,
	PDFDictionary,
	PDFDocumentInterface,
	PDFDrawCommand,
	PDFFillRule,
	PDFGraphicsState,
	PDFImageMask,
	PDFLimitPolicy,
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
	PDFScanOptions,
	PDFScanResult,
	PDFScannedImage,
	PDFScannedJPEG,
	PDFStream,
	PDFTextState,
} from '../types.js'
import {
	defaultOption,
	INTRINSICS,
	isBoolean,
	isFiniteNumber,
	isInstance,
	isNonNegativeInteger,
	isRecord,
	optionFaultToError,
	resolveOptionFields,
} from '@orkestrel/contract'
import { createJPEGDecoder, encodePNGStream, isImageError, readJPEGHeader } from '@orkestrel/image'
import {
	PDF_DEFAULT_LIMIT_POLICY,
	PDF_FORM_DEPTH_LIMIT,
	PDF_GRAPHICS_DEPTH_LIMIT,
	PDF_SCAN_INITIAL,
	PDF_TEXT_INITIAL,
	PDF_WINANSI_UNICODE,
} from '../constants.js'
import { PDFError } from '../errors.js'
import { PDFFontProgram } from '../fonts/PDFFontProgram.js'
import {
	advancePDFScan,
	advancePDFText,
	applyPDFFormMatrix,
	buildPDFClipRegion,
	buildPDFDecodedImage,
	checkPDFPageExtent,
	checkPDFSignal,
	colorToPDFRGB,
	compositePDFImageIntoStrip,
	computePDFPageTransform,
	describePDFReceivedValue,
	extractPDFStandardContours,
	findPDFLastNumber,
	flattenPDFCubic,
	flattenPDFOutline,
	groupPDFContentTokens,
	measurePDFContours,
	measurePDFUnitSquare,
	multiplyPDFMatrix,
	rasterizePDFContoursIntoStrip,
	readPDFColorSpace,
	readPDFContentTokens,
	readPDFNumberSlice,
	readPDFObject,
	readPDFResources,
	resolvePDFColorSpace,
	strokePDFContours,
	transformPDFPoint,
} from '../helpers.js'
import { parsePDFBox } from '../parsers.js'
import { isPDFDictionary, isPDFName, isPDFPositiveInteger, isPDFStream } from '../validators.js'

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
	readonly #limits: PDFLimitPolicy
	readonly #width: number
	readonly #height: number
	readonly #rows: number
	readonly #commands: PDFDrawCommand[] = []
	readonly #gsStack: PDFGraphicsState[] = []
	readonly #outlineCache = new WeakMap<PDFResolvedFont, Map<number, PDFOutline>>()
	readonly #imageCache = new WeakMap<PDFStream, PDFDecodedImage>()
	readonly #bundles = new WeakMap<PDFDictionary, PDFResourceBundle>()
	#prepared: Promise<void> | undefined = undefined
	#gs: PDFGraphicsState
	#text: PDFTextState = PDF_TEXT_INITIAL
	#pathContours: PDFContour[] = []
	#pathClosed: boolean[] = []
	#curContour: PDFPoint[] = []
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
	 * @throws {@link PDFError} With `FORMAT` when `width`, `height`, or `rows` is not a positive integer, or the page has no positive finite extent
	 */
	constructor(page: PDFPageInterface, options: PDFPageRendererOptions) {
		const { width, height, rows } = options
		if (
			!isPDFPositiveInteger(width) ||
			!isPDFPositiveInteger(height) ||
			!isPDFPositiveInteger(rows)
		) {
			throw new PDFError(
				`A page renderer needs positive integer width, height, and rows; it received ${describePDFReceivedValue(width)}, ${describePDFReceivedValue(height)}, and ${describePDFReceivedValue(rows)}.`,
				{ code: 'FORMAT', context: { width, height, rows } },
			)
		}
		checkPDFPageExtent(page.width, page.height)
		this.#page = page
		this.#document = page.document
		this.#limits = page.limits ?? PDF_DEFAULT_LIMIT_POLICY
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
		const stripRows = Math.min(this.#rows, this.#height)
		this.#checkPixelExtent(this.#width, this.#height, 'Rendering PDF strips')
		this.#checkPixelBudget(this.#width, stripRows, 3, 'Rendering PDF strips')
		const totalBytes = this.#width * this.#height * 3
		if (!Number.isSafeInteger(totalBytes) || totalBytes > 1_073_741_824) {
			throw new PDFError(`PDF raster byte size ${totalBytes} exceeds limit of 1073741824 bytes.`, {
				code: 'LIMIT',
				context: { width: this.#width, height: this.#height, bytes: totalBytes },
			})
		}
		await this.#prepare(signal)
		const peak = this.#width * stripRows * 3
		const strip = new Uint8Array(peak)
		const coverage = new Float32Array(this.#width)
		const clipCoverage = new Float32Array(this.#width)
		for (let y0 = 0; y0 < this.#height; y0 += this.#rows) {
			checkPDFSignal(signal, 'Rendering PDF strip')
			const rows = Math.min(this.#rows, this.#height - y0)
			const usedBytes = rows * this.#width * 3
			this.#rasterizeStripInto(y0, rows, strip, coverage, clipCoverage, signal)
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
		checkPDFSignal(signal, 'Rendering PDF page')
		const width = this.#width
		const height = this.#height
		this.#checkPixelBudget(width, height, 3, 'Rendering PDF page')
		await this.#prepare(signal)
		const pixels = new Uint8Array(width * height * 3)
		const coverage = new Float32Array(width)
		const clipCoverage = new Float32Array(width)
		for (let y0 = 0; y0 < height; y0 += this.#rows) {
			checkPDFSignal(signal, 'Rendering PDF strip')
			const rows = Math.min(this.#rows, height - y0)
			this.#rasterizeStripInto(
				y0,
				rows,
				pixels.subarray(y0 * width * 3),
				coverage,
				clipCoverage,
				signal,
			)
		}
		return {
			width,
			height,
			channels: 3,
			pixels,
			peak: width * Math.min(this.#rows, height) * 3,
			png: () => this.#encodePNG(width, height, pixels, signal),
		}
	}

	// Rasterizes all draw commands intersecting `[y0, y0 + rows)` directly into `target`.
	#rasterizeStripInto(
		y0: number,
		rows: number,
		target: Uint8Array,
		coverage: Float32Array,
		clipCoverage: Float32Array,
		signal?: AbortSignal,
	): void {
		const usedBytes = rows * this.#width * 3
		target.fill(255, 0, usedBytes)
		for (let cmdIdx = 0; cmdIdx < this.#commands.length; cmdIdx += 1) {
			if ((cmdIdx & 1023) === 1023) checkPDFSignal(signal, 'Rendering PDF strip')
			const command = this.#commands[cmdIdx]
			if (command === undefined || command.bounds[3] < y0 || command.bounds[1] >= y0 + rows) {
				continue
			}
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
					target,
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
					target,
					clipCoverage,
				)
			}
		}
	}

	/**
	 * Extracts the one dominant image of a scanned page without re-encoding eligible JPEG bytes.
	 *
	 * @remarks
	 * Answers `undefined` when the page draws visible text or vector paths, draws more or fewer than
	 * one image, or covers less than half the page with it. Invisible OCR text (`Tr 3`) is permitted,
	 * and a single wrapping Form XObject is unwrapped. A JPEG drawn unrotated, unclipped, opaque, and
	 * unmasked over the whole crop box returns as `'jpeg'` and carries the original DCTDecode JPEG
	 * bytes; when `decoded` is `true` (default) it also decodes RGB24 `pixels`, and when `decoded` is
	 * `false` it omits `pixels`. Any other image renders at its native resolution and returns as `'raw'`.
	 *
	 * @param signal - Optional abort signal cancelling reads and decoding
	 * @returns The scanned image, or `undefined` for a page that is not a single scanned image
	 * @throws {@link PDFError} With `FORMAT`, `LIMIT`, `UNSUPPORTED`, or `ABORT` on failure
	 */
	scan(signal?: AbortSignal): Promise<PDFScannedImage | undefined>
	scan(
		options: { readonly decoded?: true },
		signal?: AbortSignal,
	): Promise<PDFScannedImage | undefined>
	scan(
		options: { readonly decoded: false },
		signal?: AbortSignal,
	): Promise<PDFScannedJPEG | Extract<PDFScannedImage, { readonly format: 'raw' }> | undefined>
	scan(options?: PDFScanOptions, signal?: AbortSignal): Promise<PDFScanResult | undefined>
	async scan(
		optionsOrSignal?: PDFScanOptions | AbortSignal,
		maybeSignal?: AbortSignal,
	): Promise<PDFScanResult | undefined> {
		const isSignal = isInstance(optionsOrSignal, AbortSignal)
		const rawOptions = isSignal ? undefined : optionsOrSignal
		const signal = isSignal ? optionsOrSignal : maybeSignal
		checkPDFSignal(signal, 'Extracting scanned PDF page')
		const { decoded } = resolveOptionFields(
			rawOptions ?? {},
			{ decoded: defaultOption(isBoolean, true) },
			{
				door: 'PDFPageRenderer.scan',
				refuse: (fault) =>
					new PDFError(optionFaultToError(fault, 'PDFPageRenderer.scan').message, {
						code: 'FORMAT',
						context: { path: fault.path, reason: fault.reason },
					}),
			},
		)
		const page = this.#page
		const pageResources = await page.resources(signal)
		const pageContent = await page.contents(signal)
		if (pageContent.length === 0) return undefined
		const resolved = await this.#unwrapScannedImage(
			pageContent,
			pageResources,
			[1, 0, 0, 1, 0, 0],
			false,
			false,
			0,
			signal,
		)
		if (resolved === undefined) return undefined
		const { stream: xobjEntry, ctm: imageCtm, resources, clipped, transparent } = resolved

		const imgW = xobjEntry.dictionary.get('Width')
		const imgH = xobjEntry.dictionary.get('Height')
		if (!isPDFPositiveInteger(imgW) || !isPDFPositiveInteger(imgH)) return undefined
		this.#checkPixelBudget(imgW, imgH, 3, 'Scanning PDF image')

		const drawnW = Math.hypot(imageCtm[0], imageCtm[1])
		const drawnH = Math.hypot(imageCtm[2], imageCtm[3])
		const pageArea = page.width * page.height
		if (drawnW * drawnH < pageArea * 0.5) return undefined

		const rawFilter = xobjEntry.dictionary.get('Filter')
		const filters: readonly PDFObject[] =
			rawFilter === undefined ? [] : Array.isArray(rawFilter) ? rawFilter : [rawFilter]
		const singleDct =
			filters.length === 1 &&
			isPDFName(filters[0]) &&
			(filters[0].value === 'DCTDecode' || filters[0].value === 'DCT')
		const isMask = xobjEntry.dictionary.get('ImageMask') === true
		const decodeObj = await readPDFObject(
			this.#document,
			xobjEntry.dictionary.get('Decode'),
			signal,
		)
		const decode = Array.isArray(decodeObj)
			? decodeObj.filter((v): v is number => isFiniteNumber(v))
			: undefined
		const csEntry = xobjEntry.dictionary.get('ColorSpace')
		const csSpaces =
			resources !== undefined
				? await readPDFObject(this.#document, resources.get('ColorSpace'), signal)
				: null
		const csRef =
			isPDFName(csEntry) && isPDFDictionary(csSpaces) ? csSpaces.get(csEntry.value) : csEntry
		const cs = await readPDFColorSpace(this.#document, csRef ?? csEntry, signal)
		const adobeTransform = singleDct ? this.#readJPEGAdobeTransform(xobjEntry.raw) : undefined
		const defaultDecode = this.#isDefaultDCTDecode(cs, decode, adobeTransform)
		const cmykSafe = cs.category !== 'cmyk' || adobeTransform === 0 || adobeTransform === 2

		const isDirectJpeg =
			singleDct &&
			!isMask &&
			!clipped &&
			!transparent &&
			defaultDecode &&
			cmykSafe &&
			xobjEntry.dictionary.get('SMask') === undefined &&
			xobjEntry.dictionary.get('Mask') === undefined

		const [cx0, cy0, cx1, cy1] = page.cropBox
		const cropWidth = cx1 - cx0
		const cropHeight = cy1 - cy0
		const cropMatchesImage =
			page.rotate === 0 &&
			Math.abs(imageCtm[0] - cropWidth) < 0.5 &&
			Math.abs(imageCtm[1]) < 0.01 &&
			Math.abs(imageCtm[2]) < 0.01 &&
			Math.abs(imageCtm[3] - cropHeight) < 0.5 &&
			Math.abs(imageCtm[4] - cx0) < 0.5 &&
			Math.abs(imageCtm[5] - cy0) < 0.5

		if (isDirectJpeg && cropMatchesImage) {
			if (!decoded) {
				const frame = this.#readJPEGFrame(xobjEntry.raw)
				return {
					format: 'jpeg',
					width: frame.width,
					height: frame.height,
					jpeg: xobjEntry.raw,
				}
			}
			const decodedImage = this.#decodeJPEG(xobjEntry.raw)
			return {
				format: 'jpeg',
				width: decodedImage.width,
				height: decodedImage.height,
				pixels: decodedImage.rgb,
				jpeg: xobjEntry.raw,
			}
		}

		const pxPerPtX = drawnW > 0 ? imgW / drawnW : 1
		const pxPerPtY = drawnH > 0 ? imgH / drawnH : 1
		const swapped = page.rotate === 90 || page.rotate === 270
		const targetW = Math.max(1, Math.round(page.width * (swapped ? pxPerPtY : pxPerPtX)))
		const targetH = Math.max(1, Math.round(page.height * (swapped ? pxPerPtX : pxPerPtY)))
		this.#checkPixelBudget(targetW, targetH, 3, 'Scanning PDF page')
		const rendered = await new PDFPageRenderer(page, {
			width: targetW,
			height: targetH,
			rows: this.#rows,
		}).render(signal)
		return {
			format: 'raw',
			width: rendered.width,
			height: rendered.height,
			pixels: rendered.pixels,
		}
	}

	// Unwraps a scanned page content stream and up to `PDF_FORM_DEPTH_LIMIT` single wrapping Form XObjects.
	async #unwrapScannedImage(
		content: Uint8Array,
		resources: PDFDictionary | undefined,
		baseCtm: PDFMatrix,
		priorClipped: boolean,
		priorTransparent: boolean,
		depth: number,
		signal: AbortSignal | undefined,
	): Promise<
		| {
				readonly stream: PDFStream
				readonly ctm: PDFMatrix
				readonly resources: PDFDictionary | undefined
				readonly clipped: boolean
				readonly transparent: boolean
		  }
		| undefined
	> {
		if (depth > PDF_FORM_DEPTH_LIMIT) return undefined
		const tokens = readPDFContentTokens(content)
		const initial = { ...PDF_SCAN_INITIAL, ctm: baseCtm, drawn: baseCtm }
		const scanned = tokens.reduce(advancePDFScan, initial)
		if (scanned.blocked === true || scanned.count !== 1) return undefined

		const clipped = priorClipped || scanned.clipped === true
		const extTransparent = await this.#hasNonOpaqueExtGState(resources, scanned.extGStates, signal)
		const transparent = priorTransparent || extTransparent

		const xobjects =
			scanned.inline === undefined
				? await readPDFObject(this.#document, resources?.get('XObject'), signal)
				: null
		const named =
			isPDFDictionary(xobjects) && scanned.name !== undefined
				? await readPDFObject(this.#document, xobjects.get(scanned.name), signal)
				: null
		const xobjEntry = scanned.inline ?? (isPDFStream(named) ? named : undefined)
		if (xobjEntry === undefined) return undefined
		if (scanned.inline !== undefined) {
			return { stream: xobjEntry, ctm: scanned.drawn, resources, clipped, transparent }
		}
		const subtype = xobjEntry.dictionary.get('Subtype')
		if (isPDFName(subtype) && subtype.value === 'Image') {
			return { stream: xobjEntry, ctm: scanned.drawn, resources, clipped, transparent }
		}
		if (isPDFName(subtype) && subtype.value === 'Form') {
			const formMatrixObj = await readPDFObject(
				this.#document,
				xobjEntry.dictionary.get('Matrix'),
				signal,
			)
			const formCtm = applyPDFFormMatrix(scanned.drawn, formMatrixObj)
			const formResObj = await readPDFObject(
				this.#document,
				xobjEntry.dictionary.get('Resources'),
				signal,
			)
			const formRes = isPDFDictionary(formResObj) ? formResObj : resources
			const formBBox = parsePDFBox(xobjEntry.dictionary.get('BBox') ?? null)
			const formClipped =
				clipped || (formBBox !== undefined && !this.#formBBoxCoversCrop(formBBox, formCtm))
			const decodedForm = this.#document.decode(xobjEntry)
			return this.#unwrapScannedImage(
				decodedForm,
				formRes,
				formCtm,
				formClipped,
				transparent,
				depth + 1,
				signal,
			)
		}
		return undefined
	}

	// Checks whether any referenced `/ExtGState` dictionary sets fill opacity `ca !== 1`.
	async #hasNonOpaqueExtGState(
		resources: PDFDictionary | undefined,
		names: readonly string[] | undefined,
		signal: AbortSignal | undefined,
	): Promise<boolean> {
		if (names === undefined || names.length === 0 || resources === undefined) return false
		const gsMap = await readPDFObject(this.#document, resources.get('ExtGState'), signal)
		if (!isPDFDictionary(gsMap)) return false
		for (const name of names) {
			const entry = await readPDFObject(this.#document, gsMap.get(name), signal)
			if (isPDFDictionary(entry)) {
				const ca = entry.get('ca')
				if (isFiniteNumber(ca) && ca !== 1) return true
			}
		}
		return false
	}

	// Checks whether a Form XObject's transformed `/BBox` covers the page `/CropBox`.
	#formBBoxCoversCrop(bbox: readonly [number, number, number, number], ctm: PDFMatrix): boolean {
		const corners = [
			transformPDFPoint(ctm, bbox[0], bbox[1]),
			transformPDFPoint(ctm, bbox[2], bbox[1]),
			transformPDFPoint(ctm, bbox[2], bbox[3]),
			transformPDFPoint(ctm, bbox[0], bbox[3]),
		]
		const minX = Math.min(...corners.map((p) => p[0]))
		const maxX = Math.max(...corners.map((p) => p[0]))
		const minY = Math.min(...corners.map((p) => p[1]))
		const maxY = Math.max(...corners.map((p) => p[1]))
		const [cx0, cy0, cx1, cy1] = this.#page.cropBox
		return minX <= cx0 + 0.5 && minY <= cy0 + 0.5 && maxX >= cx1 - 0.5 && maxY >= cy1 - 0.5
	}

	// Checks whether a `/DCTDecode` `/Decode` array is absent or matches the color space default.
	#isDefaultDCTDecode(
		cs: PDFColorSpace,
		decode: readonly number[] | undefined,
		adobeTransform: number | undefined,
	): boolean {
		if (decode === undefined || decode.length === 0) return true
		if (cs.category === 'gray') {
			return decode.length >= 2 && decode[0] === 0 && decode[1] === 1
		}
		if (cs.category === 'cmyk' && this.#countColorComponents(cs) === 4) {
			const expected =
				adobeTransform === 0 || adobeTransform === 2
					? [1, 0, 1, 0, 1, 0, 1, 0]
					: [0, 1, 0, 1, 0, 1, 0, 1]
			return decode.length >= 8 && expected.every((v, idx) => decode[idx] === v)
		}
		return (
			decode.length >= 6 &&
			decode[0] === 0 &&
			decode[1] === 1 &&
			decode[2] === 0 &&
			decode[3] === 1 &&
			decode[4] === 0 &&
			decode[5] === 1
		)
	}

	// Validates raster width and height against the document `extent` cap.
	#checkPixelExtent(width: number, height: number, subject: string): void {
		if (width > this.#limits.extent || height > this.#limits.extent) {
			throw new PDFError(
				`${subject} dimensions ${width}x${height} exceed extent limit of ${this.#limits.extent}.`,
				{ code: 'LIMIT', context: { width, height, limit: this.#limits.extent } },
			)
		}
	}

	// Validates pixel dimensions and byte allocation against document limits before allocating.
	#checkPixelBudget(width: number, height: number, channels: number, subject: string): void {
		this.#checkPixelExtent(width, height, subject)
		const maxBytes = Math.min(1_073_741_824, this.#limits.stream.bytes * 4)
		const bytes = width * height * channels
		if (!Number.isSafeInteger(bytes) || bytes > maxBytes) {
			throw new PDFError(
				`${subject} allocation of ${bytes} bytes (${width}x${height}x${channels}) exceeds limit of ${maxBytes} bytes.`,
				{ code: 'LIMIT', context: { width, height, channels, bytes, limit: maxBytes } },
			)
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
		resources: PDFDictionary | undefined,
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
		spaces: ReadonlyMap<string, PDFColorSpace>,
		signal?: AbortSignal,
	): Promise<PDFDecodedImage | undefined> {
		const isMask = stream.dictionary.get('ImageMask') === true
		if (!isMask) {
			const cached = this.#imageCache.get(stream)
			if (cached !== undefined) return cached
		}
		const w = stream.dictionary.get('Width')
		const h = stream.dictionary.get('Height')
		if (!isFiniteNumber(w) || !isFiniteNumber(h) || w <= 0 || h <= 0) return undefined
		const width = Math.floor(w)
		const height = Math.floor(h)
		this.#checkPixelBudget(width, height, 3, 'Decoding PDF image')
		const bpcRaw = stream.dictionary.get('BitsPerComponent')
		const bpc = isFiniteNumber(bpcRaw) ? Math.floor(bpcRaw) : isMask ? 1 : 8
		if (bpc !== 1 && bpc !== 2 && bpc !== 4 && bpc !== 8 && bpc !== 16) {
			throw new PDFError(`Unsupported image BitsPerComponent ${bpc}.`, {
				code: 'UNSUPPORTED',
				context: { bpc },
			})
		}
		const csEntry = stream.dictionary.get('ColorSpace')
		const cs =
			isPDFName(csEntry) && spaces.has(csEntry.value)
				? (spaces.get(csEntry.value) ?? { category: 'rgb' })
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

		const dctBytes = this.#extractDCTPayload(stream)
		if (dctBytes !== undefined) {
			const decoded = this.#decodeDCTImage(dctBytes, cs, decode, isMask, maskColorRange, smaskData)
			if (!isMask) this.#imageCache.set(stream, decoded)
			return decoded
		}

		const decodedSamples = this.#document.decode(stream)
		const compCount = isMask ? 1 : this.#countColorComponents(cs)
		const expectedBytes = Math.ceil((width * compCount * bpc) / 8) * height
		if (decodedSamples.length < expectedBytes) {
			throw new PDFError(
				`Decoded image stream length ${decodedSamples.length} is shorter than expected ${expectedBytes} bytes for ${width}x${height} (${compCount}x${bpc}-bit).`,
				{
					code: 'FORMAT',
					context: { width, height, expected: expectedBytes, actual: decodedSamples.length },
				},
			)
		}
		const decoded = buildPDFDecodedImage(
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
		if (!isMask) this.#imageCache.set(stream, decoded)
		return decoded
	}

	// Decodes a `/DCTDecode` (optionally filter-chained) image honoring color space, `/Decode`, color-key `/Mask`, `/SMask`, and `/Matte`.
	#decodeDCTImage(
		dctBytes: Uint8Array<ArrayBuffer>,
		cs: PDFColorSpace,
		decode: readonly number[] | undefined,
		isMask: boolean,
		maskColorRange: readonly number[] | undefined,
		smaskData: PDFImageMask | undefined,
	): PDFDecodedImage {
		if (cs.category === 'cmyk' && this.#countColorComponents(cs) === 4) {
			const adobeTransform = this.#readJPEGAdobeTransform(dctBytes)
			const isAdobeDecode =
				decode !== undefined &&
				decode.length >= 8 &&
				decode[0] === 1 &&
				decode[1] === 0 &&
				decode[2] === 1 &&
				decode[3] === 0 &&
				decode[4] === 1 &&
				decode[5] === 0 &&
				decode[6] === 1 &&
				decode[7] === 0
			if (
				(adobeTransform === 0 || adobeTransform === 2) &&
				isAdobeDecode &&
				maskColorRange === undefined &&
				smaskData?.matte === undefined
			) {
				const decodedJpeg = this.#decodeJPEG(dctBytes)
				if (smaskData === undefined) return decodedJpeg
				return buildPDFDecodedImage(
					decodedJpeg.rgb,
					decodedJpeg.width,
					decodedJpeg.height,
					{ category: 'rgb' },
					8,
					undefined,
					false,
					this.#gs.fill.color,
					undefined,
					smaskData,
				)
			}
			const raster = this.#decodeJPEGRaster(dctBytes)
			if (raster.channels === 4) {
				const effectiveDecode =
					(decode === undefined || decode.length === 0) && raster.inverted
						? [1, 0, 1, 0, 1, 0, 1, 0]
						: decode
				return buildPDFDecodedImage(
					raster.samples,
					raster.width,
					raster.height,
					{ category: 'cmyk' },
					8,
					effectiveDecode,
					false,
					this.#gs.fill.color,
					maskColorRange,
					smaskData,
				)
			}
		}
		const decodedJpeg = this.#decodeJPEG(dctBytes)
		if (
			cs.category === 'gray' &&
			(decode !== undefined || maskColorRange !== undefined || smaskData !== undefined || isMask)
		) {
			const count = decodedJpeg.width * decodedJpeg.height
			const gray = new Uint8Array(count)
			for (let idx = 0; idx < count; idx += 1) {
				gray[idx] = decodedJpeg.rgb[idx * 3] ?? 0
			}
			return buildPDFDecodedImage(
				gray,
				decodedJpeg.width,
				decodedJpeg.height,
				{ category: 'gray' },
				8,
				decode,
				isMask,
				this.#gs.fill.color,
				maskColorRange,
				smaskData,
			)
		}
		if (
			decode === undefined &&
			smaskData === undefined &&
			maskColorRange === undefined &&
			!isMask
		) {
			return decodedJpeg
		}
		return buildPDFDecodedImage(
			decodedJpeg.rgb,
			decodedJpeg.width,
			decodedJpeg.height,
			{ category: 'rgb' },
			8,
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
	): Promise<PDFImageMask | undefined> {
		const smaskObj = await readPDFObject(this.#document, stream.dictionary.get('SMask'), signal)
		if (isPDFStream(smaskObj)) {
			const sw = smaskObj.dictionary.get('Width')
			const sh = smaskObj.dictionary.get('Height')
			if (isFiniteNumber(sw) && isFiniteNumber(sh) && sw > 0 && sh > 0) {
				const width = Math.floor(sw)
				const height = Math.floor(sh)
				this.#checkPixelBudget(width, height, 1, 'Decoding PDF soft mask')
				const decodeObj = await readPDFObject(
					this.#document,
					smaskObj.dictionary.get('Decode'),
					signal,
				)
				const decode = Array.isArray(decodeObj)
					? decodeObj.filter((v): v is number => isFiniteNumber(v))
					: undefined
				const matteObj = await readPDFObject(
					this.#document,
					smaskObj.dictionary.get('Matte'),
					signal,
				)
				const matte = Array.isArray(matteObj)
					? matteObj.filter((v): v is number => isFiniteNumber(v))
					: undefined
				const d0 = decode?.[0] ?? 0
				const d1 = decode?.[1] ?? 1
				const dctBytes = this.#extractDCTPayload(smaskObj)
				if (dctBytes !== undefined) {
					const jpeg = this.#decodeJPEG(dctBytes)
					const pixelCount = jpeg.width * jpeg.height
					const samples = new Uint8Array(pixelCount)
					for (let idx = 0; idx < pixelCount; idx += 1) {
						const off = idx * 3
						const r = jpeg.rgb[off] ?? 0
						const g = jpeg.rgb[off + 1] ?? 0
						const b = jpeg.rgb[off + 2] ?? 0
						const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
						const mapped = d0 + lum * (d1 - d0)
						samples[idx] = Math.max(0, Math.min(255, Math.round(mapped * 255)))
					}
					return {
						width: jpeg.width,
						height: jpeg.height,
						samples,
						...(matte !== undefined && matte.length > 0 ? { matte } : {}),
					}
				}
				const bpcRaw = smaskObj.dictionary.get('BitsPerComponent')
				const bpc = isFiniteNumber(bpcRaw) ? Math.floor(bpcRaw) : 8
				if (bpc !== 1 && bpc !== 2 && bpc !== 4 && bpc !== 8 && bpc !== 16) {
					throw new PDFError(`Unsupported /SMask BitsPerComponent ${bpc}.`, {
						code: 'UNSUPPORTED',
						context: { bpc },
					})
				}
				const rawSmask = this.#document.decode(smaskObj)
				const rowBytes = Math.ceil((width * bpc) / 8)
				const expectedBytes = rowBytes * height
				if (rawSmask.length < expectedBytes) {
					throw new PDFError(
						`Decoded /SMask length ${rawSmask.length} is shorter than expected ${expectedBytes} bytes.`,
						{
							code: 'FORMAT',
							context: { width, height, expected: expectedBytes, actual: rawSmask.length },
						},
					)
				}
				const samples = new Uint8Array(width * height)
				const maxVal = bpc === 16 ? 65_535 : (1 << bpc) - 1
				const sampleMask = (1 << bpc) - 1
				const perByte = bpc < 8 ? 8 / bpc : 1
				const scale = (d1 - d0) / maxVal
				for (let y = 0; y < height; y += 1) {
					const rowStart = y * rowBytes
					const dstRow = y * width
					for (let x = 0; x < width; x += 1) {
						const rawVal =
							bpc === 8
								? (rawSmask[rowStart + x] ?? 0)
								: bpc === 16
									? ((rawSmask[rowStart + x * 2] ?? 0) << 8) | (rawSmask[rowStart + x * 2 + 1] ?? 0)
									: ((rawSmask[rowStart + Math.floor(x / perByte)] ?? 0) >>>
											((perByte - 1 - (x % perByte)) * bpc)) &
										sampleMask
						const mapped = d0 + rawVal * scale
						samples[dstRow + x] = Math.max(0, Math.min(255, Math.round(mapped * 255)))
					}
				}
				return {
					width,
					height,
					samples,
					...(matte !== undefined && matte.length > 0 ? { matte } : {}),
				}
			}
		}
		if (isPDFStream(maskEntry)) {
			const mw = maskEntry.dictionary.get('Width')
			const mh = maskEntry.dictionary.get('Height')
			if (isFiniteNumber(mw) && isFiniteNumber(mh) && mw > 0 && mh > 0) {
				const w = Math.floor(mw)
				const h = Math.floor(mh)
				this.#checkPixelBudget(w, h, 1, 'Decoding PDF image mask')
				const decodeObj = await readPDFObject(
					this.#document,
					maskEntry.dictionary.get('Decode'),
					signal,
				)
				const decode = Array.isArray(decodeObj)
					? decodeObj.filter((v): v is number => isFiniteNumber(v))
					: undefined
				const d0 = decode?.[0] ?? 0
				const d1 = decode?.[1] ?? 1
				const rawMask = this.#document.decode(maskEntry)
				const rowBytes = Math.ceil(w / 8)
				const expectedBytes = rowBytes * h
				if (rawMask.length < expectedBytes) {
					throw new PDFError(
						`Decoded /Mask length ${rawMask.length} is shorter than expected ${expectedBytes} bytes.`,
						{
							code: 'FORMAT',
							context: { width: w, height: h, expected: expectedBytes, actual: rawMask.length },
						},
					)
				}
				const unpacked = new Uint8Array(w * h)
				for (let y = 0; y < h; y += 1) {
					const rowStart = y * rowBytes
					const dstRow = y * w
					for (let x = 0; x < w; x += 1) {
						const bit = ((rawMask[rowStart + (x >>> 3)] ?? 0) >>> (7 - (x & 7))) & 1
						const mapped = d0 + bit * (d1 - d0)
						unpacked[dstRow + x] = mapped < 0.5 ? 0 : 1
					}
				}
				return { width: w, height: h, samples: unpacked, binary: true }
			}
		}
		return undefined
	}

	// Returns raw JPEG bytes when a stream's filter pipeline ends with `/DCTDecode` (decoding any preceding filters first).
	#extractDCTPayload(stream: PDFStream): Uint8Array<ArrayBuffer> | undefined {
		const rawFilter = stream.dictionary.get('Filter')
		const filters: readonly PDFObject[] =
			rawFilter === undefined ? [] : Array.isArray(rawFilter) ? rawFilter : [rawFilter]
		const tail = filters.at(-1)
		if (!isPDFName(tail) || (tail.value !== 'DCTDecode' && tail.value !== 'DCT')) {
			return undefined
		}
		if (filters.length === 1) return stream.raw
		const prefixFilters = filters.slice(0, -1)
		const rawParms = stream.dictionary.get('DecodeParms')
		const prefixDict = new Map<string, PDFObject>(stream.dictionary)
		prefixDict.set(
			'Filter',
			prefixFilters.length === 1 ? (prefixFilters[0] ?? null) : prefixFilters,
		)
		if (Array.isArray(rawParms)) {
			const prefixParms = rawParms.slice(0, prefixFilters.length)
			prefixDict.set(
				'DecodeParms',
				prefixParms.length === 1 ? (prefixParms[0] ?? null) : prefixParms,
			)
		} else {
			prefixDict.delete('DecodeParms')
		}
		return this.#document.decode({ category: 'stream', dictionary: prefixDict, raw: stream.raw })
	}

	// Scans JPEG markers before `SOS` for an Adobe `APP14` color-transform byte (`0` CMYK, `2` YCCK).
	#readJPEGAdobeTransform(bytes: Uint8Array): number | undefined {
		if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined
		let pos = 2
		for (let at = 2; at + 3 < bytes.length; at = pos) {
			if (bytes[at] !== 0xff) break
			let markerPos = at + 1
			for (let m = markerPos; m < bytes.length && bytes[m] === 0xff; m += 1) {
				markerPos = m + 1
			}
			const marker = bytes[markerPos]
			if (marker === undefined || marker === 0xd9 || marker === 0xda) break
			if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
				pos = markerPos + 1
				continue
			}
			if (markerPos + 2 >= bytes.length) break
			const segLen = ((bytes[markerPos + 1] ?? 0) << 8) | (bytes[markerPos + 2] ?? 0)
			if (segLen < 2 || markerPos + 1 + segLen > bytes.length) break
			if (
				marker === 0xee &&
				segLen >= 14 &&
				bytes[markerPos + 3] === 65 &&
				bytes[markerPos + 4] === 100 &&
				bytes[markerPos + 5] === 111 &&
				bytes[markerPos + 6] === 98 &&
				bytes[markerPos + 7] === 101 &&
				bytes[markerPos + 8] === 0
			) {
				return bytes[markerPos + 14]
			}
			pos = markerPos + 1 + segLen
		}
		return undefined
	}

	// Parses a JPEG frame header under document limits, mapping `ImageError` to `PDFError`.
	#readJPEGFrame(bytes: Uint8Array): ReturnType<typeof readJPEGHeader> {
		return this.#runImageCodec(() =>
			readJPEGHeader(bytes, {
				side: this.#limits.extent,
				bytes: this.#limits.stream.bytes,
			}),
		)
	}

	// Decodes one embedded `DCTDecode` JPEG stream through `@orkestrel/image` under document bounds.
	#decodeJPEG(bytes: Uint8Array): PDFDecodedImage {
		return this.#runImageCodec(() => {
			const decoded = createJPEGDecoder(bytes, {
				complete: false,
				fallback: 'cmyk',
				limits: {
					side: this.#limits.extent,
					bytes: this.#limits.stream.bytes,
				},
			}).decode()
			return {
				width: decoded.width,
				height: decoded.height,
				rgb: decoded.samples,
			}
		})
	}

	// Decodes upsampled JPEG component samples through `@orkestrel/image` under document bounds without blending CMYK.
	#decodeJPEGRaster(bytes: Uint8Array): JPEGRaster {
		return this.#runImageCodec(() =>
			createJPEGDecoder(bytes, {
				complete: false,
				fallback: 'cmyk',
				limits: {
					side: this.#limits.extent,
					bytes: this.#limits.stream.bytes,
				},
			}).raster(),
		)
	}

	// Runs one synchronous `@orkestrel/image` codec step and maps any `ImageError` to `PDFError`.
	#runImageCodec<T>(operation: () => T): T {
		try {
			return operation()
		} catch (error) {
			if (isImageError(error)) {
				throw new PDFError(error.message, {
					code:
						error.code === 'LIMIT'
							? 'LIMIT'
							: error.code === 'UNSUPPORTED'
								? 'UNSUPPORTED'
								: 'FORMAT',
					...(error.context !== undefined ? { context: error.context } : {}),
					cause: error,
				})
			}
			throw error
		}
	}

	// Encodes an RGB24 raster into PNG bytes in strip-sized chunks through `@orkestrel/image`.
	async #encodePNG(
		width: number,
		height: number,
		pixels: Uint8Array,
		signal?: AbortSignal,
	): Promise<Uint8Array<ArrayBuffer>> {
		checkPDFSignal(signal, 'Encoding PNG')
		const stride = width * 3
		const step = this.#rows
		const strips = Array.from({ length: Math.ceil(height / step) }, (_, index) => {
			const start = index * step
			const rows = Math.min(step, height - start)
			return {
				width,
				height: rows,
				samples: pixels.subarray(start * stride, (start + rows) * stride),
			}
		})
		try {
			return await encodePNGStream(width, height, strips, signal)
		} catch (error) {
			if (isImageError(error)) {
				throw new PDFError(error.message, {
					code: error.code === 'ABORT' ? 'ABORT' : error.code === 'LIMIT' ? 'LIMIT' : 'FORMAT',
					...(error.context !== undefined ? { context: error.context } : {}),
					cause: error,
				})
			}
			throw error
		}
	}

	async #interpretStream(
		bytes: Uint8Array,
		resources: PDFDictionary | undefined,
		depth: number,
		signal?: AbortSignal,
	): Promise<void> {
		if (depth > PDF_FORM_DEPTH_LIMIT) return
		checkPDFSignal(signal, 'Interpreting PDF page content')
		const bundle = await this.#resolveResourcesBundle(resources, signal)
		const steps = groupPDFContentTokens(readPDFContentTokens(bytes))
		for (let stepIdx = 0; stepIdx < steps.length; stepIdx += 1) {
			if ((stepIdx & 1023) === 1023) checkPDFSignal(signal, 'Interpreting PDF page content')
			const step = steps[stepIdx]
			if (step === undefined) continue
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
				const decoded = await this.#decodeImageStream(imgStream, bundle.spaces, signal)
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
				const m = readPDFNumberSlice(operands, 6)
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
					const gsDict = bundle.states.get(nameTok.value)
					if (gsDict !== undefined) this.#applyExtGState(gsDict)
				}
			} else if (op === 'w' && operands.length >= 1) {
				const wVal = findPDFLastNumber(operands)
				if (wVal !== undefined) this.#setStroke({ width: Math.max(0, wVal) })
			} else if (op === 'J' && operands.length >= 1) {
				const cap = findPDFLastNumber(operands)
				if (cap !== undefined) this.#setStroke({ cap: Math.floor(cap) })
			} else if (op === 'j' && operands.length >= 1) {
				const join = findPDFLastNumber(operands)
				if (join !== undefined) this.#setStroke({ join: Math.floor(join) })
			} else if (op === 'M' && operands.length >= 1) {
				const miter = findPDFLastNumber(operands)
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
						bundle.spaces.get(nameTok.value) ??
						resolvePDFColorSpace({ category: 'name', value: nameTok.value })
					if (op === 'cs') this.#setFill({ space })
					else this.#setStroke({ space })
				}
			} else if ((op === 'rg' || op === 'RG') && operands.length >= 3) {
				this.#setDeviceColor(op === 'rg', { category: 'rgb' }, readPDFNumberSlice(operands, 3))
			} else if ((op === 'g' || op === 'G') && operands.length >= 1) {
				const gVal = findPDFLastNumber(operands)
				this.#setDeviceColor(
					op === 'g',
					{ category: 'gray' },
					gVal === undefined ? undefined : [gVal],
				)
			} else if ((op === 'k' || op === 'K') && operands.length >= 4) {
				this.#setDeviceColor(op === 'k', { category: 'cmyk' }, readPDFNumberSlice(operands, 4))
			} else if (op === 'sc' || op === 'scn' || op === 'SC' || op === 'SCN') {
				const nums = operands
					.filter(
						(item): item is { readonly category: 'number'; readonly value: number } =>
							item.category === 'number',
					)
					.map((item) => item.value)
				if (nums.length > 0 && (op === 'sc' || op === 'scn')) {
					this.#setFill({ color: colorToPDFRGB(this.#gs.fill.space, nums) })
				} else if (nums.length > 0) {
					this.#setStroke({ color: colorToPDFRGB(this.#gs.stroke.space, nums) })
				}
			} else if (op === 'm' && operands.length >= 2) {
				const nums = readPDFNumberSlice(operands, 2)
				if (nums !== undefined) {
					if (this.#curContour.length > 0) {
						this.#pathContours.push(this.#curContour)
						this.#pathClosed.push(false)
					}
					this.#curX = nums[0] ?? 0
					this.#curY = nums[1] ?? 0
					this.#startX = this.#curX
					this.#startY = this.#curY
					this.#curContour = [transformPDFPoint(this.#gs.ctm, this.#curX, this.#curY)]
				}
			} else if (op === 'l' && operands.length >= 2) {
				const nums = readPDFNumberSlice(operands, 2)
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
					this.#pathClosed.push(true)
					this.#curContour = []
					this.#curX = this.#startX
					this.#curY = this.#startY
				}
			} else if (op === 're' && operands.length >= 4) {
				const nums = readPDFNumberSlice(operands, 4)
				if (nums !== undefined) {
					if (this.#curContour.length > 0) {
						this.#pathContours.push(this.#curContour)
						this.#pathClosed.push(false)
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
					this.#pathClosed.push(true)
					this.#curX = x
					this.#curY = y
					this.#startX = x
					this.#startY = y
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
							const decoded = await this.#decodeImageStream(xobj, bundle.spaces, signal)
							if (decoded !== undefined) this.#emitImage(decoded)
						} else if (isPDFName(subtype) && subtype.value === 'Form') {
							this.#saveGraphics()
							const formMatrix = await readPDFObject(
								this.#document,
								xobj.dictionary.get('Matrix'),
								signal,
							)
							this.#gs = { ...this.#gs, ctm: applyPDFFormMatrix(this.#gs.ctm, formMatrix) }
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
							const formRes = isPDFDictionary(formResObj) ? formResObj : resources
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
		if (this.#gsStack.length >= PDF_GRAPHICS_DEPTH_LIMIT) {
			throw new PDFError(
				`Graphics state nesting passed the limit of ${PDF_GRAPHICS_DEPTH_LIMIT} saved states.`,
				{ code: 'LIMIT', context: { limit: PDF_GRAPHICS_DEPTH_LIMIT } },
			)
		}
		this.#gsStack.push(this.#gs)
	}

	#applyExtGState(dict: PDFDictionary): void {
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
		const color = colorToPDFRGB(space, nums)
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
		const nums = readPDFNumberSlice(operands, op === 'c' ? 6 : 4)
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
		this.#curContour.push(...flattenPDFCubic(p0, p1, p2, p3, 0.15))
		this.#curX = x3
		this.#curY = y3
	}

	// Fills, strokes, and clips the current path as one painting operator directs.
	#paintPath(op: string): void {
		const closeCurrent = op === 's' || op === 'b' || op === 'b*'
		if (this.#curContour.length > 0) {
			this.#pathContours.push(this.#curContour)
			this.#pathClosed.push(closeCurrent)
			this.#curContour = []
		}
		const contours = this.#pathContours
		const closedFlags = this.#pathClosed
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
				closedFlags,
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
		this.#pathClosed = []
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
			const outline = this.#getGlyphOutline(font, code)
			const contours =
				outline.length > 0
					? flattenPDFOutline(outline, textMat, 0.12)
					: font.program === undefined
						? extractPDFStandardContours(
								font.encoding.unicodes.get(code) ?? PDF_WINANSI_UNICODE[code] ?? code,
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

	// Returns a glyph outline from the font program, memoized per resolved font instance and code.
	#getGlyphOutline(font: PDFResolvedFont, code: number): PDFOutline {
		const existing = this.#outlineCache.get(font)
		const table = existing ?? new Map<number, PDFOutline>()
		if (existing === undefined) this.#outlineCache.set(font, table)
		const cached = table.get(code)
		if (cached !== undefined) return cached
		const extracted = font.program?.outline(font, code) ?? []
		table.set(code, extracted)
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

	// Returns the expected raw sample component count for a resolved color space.
	#countColorComponents(space: PDFColorSpace): number {
		const tint: unknown = INTRINSICS.describe(space, Symbol.for('@orkestrel/pdf.colorTint'))?.value
		if (isRecord(tint) && isNonNegativeInteger(tint.inputs) && tint.inputs > 0) {
			return tint.inputs
		}
		return space.category === 'gray' || space.category === 'indexed'
			? 1
			: space.category === 'cmyk'
				? 4
				: 3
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
}
