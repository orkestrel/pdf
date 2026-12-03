import type {
	PDFClipRegion,
	PDFColorSpace,
	PDFContentToken,
	PDFContour,
	PDFDecodedImage,
	PDFDict,
	PDFDocumentInterface,
	PDFDrawCommand,
	PDFGraphicsState,
	PDFMatrix,
	PDFObject,
	PDFOutline,
	PDFPageInterface,
	PDFPoint,
	PDFRasterStrip,
	PDFResolvedFont,
	PDFStream,
} from '../types.js'
import { isFiniteNumber } from '@orkestrel/contract'
import { PDF_HELVETICA_WIDTHS, PDF_WINANSI_UNICODE } from '../constants.js'
import {
	buildPDFDecodedImage,
	checkPDFSignal,
	compositePDFImageIntoStrip,
	computePDFPageTransform,
	convertPDFColorToRGB,
	extractPDFGlyphOutline,
	extractPDFStandardContours,
	flattenPDFCubic,
	flattenPDFOutline,
	multiplyPDFMatrix,
	rasterizePDFContoursIntoStrip,
	resolvePDFEncodingMaps,
	strokePDFContours,
	transformPDFPoint,
} from '../helpers.js'
import { PDFJPEGDecoder } from '../images/PDFJPEGDecoder.js'
import {
	parsePDFBox,
	parsePDFCFFFont,
	parsePDFColorSpace,
	parsePDFContentTokens,
	parsePDFToUnicodeCMap,
	parsePDFTrueTypeFont,
	parsePDFType1Font,
} from '../parsers.js'
import { isPDFDict, isPDFName, isPDFRef, isPDFStream } from '../validators.js'

/**
 * Interprets PDF page content streams and rasterizes vector, text, and image commands in vertical strips.
 *
 * @example
 * ```ts
 * typeof PDFPageRenderer // 'function'
 * ```
 */
export class PDFPageRenderer {
	readonly #page: PDFPageInterface
	readonly #document: PDFDocumentInterface
	readonly #width: number
	readonly #height: number
	readonly #stripRows: number
	readonly #commands: PDFDrawCommand[] = []
	readonly #gsStack: PDFGraphicsState[] = []
	readonly #outlineCache = new Map<string, PDFOutline>()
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
	#pendingClipEvenOdd: boolean | undefined = undefined

	/**
	 * Creates a strip-streaming renderer for `page` targeting `width` by `height` pixels.
	 *
	 * @param page - Resolved PDF page handle
	 * @param width - Target pixel width
	 * @param height - Target pixel height
	 * @param stripRows - Number of pixel rows per strip window
	 */
	constructor(page: PDFPageInterface, width: number, height: number, stripRows: number) {
		this.#page = page
		this.#document = page.document
		this.#width = width
		this.#height = height
		this.#stripRows = stripRows
		this.#gs = {
			ctm: computePDFPageTransform(page.cropBox, page.rotate, width, height),
			fillRgb: [0, 0, 0],
			strokeRgb: [0, 0, 0],
			fillAlpha: 1,
			strokeAlpha: 1,
			lineWidth: 1,
			lineCap: 0,
			lineJoin: 0,
			miterLimit: 10,
			dashArray: [],
			dashPhase: 0,
			clips: [],
			fillColorSpace: { category: 'rgb' },
			strokeColorSpace: { category: 'rgb' },
			fontName: '',
			fontSize: 12,
			charSpace: 0,
			wordSpace: 0,
			horizScale: 100,
			leading: 0,
			renderMode: 0,
			rise: 0,
		}
	}

	/** Holds the peak working strip framebuffer byte size (`width * min(stripRows, height) * 3`). */
	get peakStripBytes(): number {
		return this.#width * Math.min(this.#stripRows, this.#height) * 3
	}

	/**
	 * Resolves page resources and interprets the page content stream into strip-sortable draw commands.
	 *
	 * @param signal - Optional abort signal cancelling preparation
	 */
	async prepare(signal?: AbortSignal): Promise<void> {
		checkPDFSignal(signal, 'Preparing PDF page render')
		const resources = await this.#page.resources(signal)
		const content = await this.#page.contents(signal)
		if (content.length === 0) return
		await this.#interpretStream(content, resources, 0, signal)
	}

	/**
	 * Yields opaque white-composited RGB24 horizontal strips of at most `stripRows` rows.
	 *
	 * @param signal - Optional abort signal cancelling strip generation
	 * @returns Async generator of {@link PDFRasterStrip} chunks
	 */
	async *strips(signal?: AbortSignal): AsyncGenerator<PDFRasterStrip, void, undefined> {
		const maxRows = Math.min(this.#stripRows, this.#height)
		const peakBytes = this.#width * maxRows * 3
		const strip = new Uint8Array(peakBytes)
		const coverage = new Float32Array(this.#width)
		const clipCoverage = new Float32Array(this.#width)
		for (let y0 = 0; y0 < this.#height; y0 += this.#stripRows) {
			checkPDFSignal(signal, 'Rendering PDF strip')
			const rows = Math.min(this.#stripRows, this.#height - y0)
			const usedBytes = rows * this.#width * 3
			strip.fill(255, 0, usedBytes)
			for (let idx = 0; idx < this.#commands.length; idx += 1) {
				const cmd = this.#commands[idx]
				if (cmd === undefined || cmd.maxY < y0 || cmd.minY >= y0 + rows) continue
				if (cmd.category === 'fill') {
					rasterizePDFContoursIntoStrip(
						cmd.contours,
						cmd.rgb,
						cmd.alpha,
						cmd.evenOdd,
						cmd.clips,
						this.#width,
						y0,
						rows,
						strip,
						coverage,
						clipCoverage,
					)
				} else {
					compositePDFImageIntoStrip(
						cmd.matrix,
						cmd.image,
						cmd.alpha,
						cmd.clips,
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
				peakStripBytes: peakBytes,
			}
		}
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
					const n = profile.dict.get('N')
					if (n === 1) return { category: 'gray' }
					if (n === 4) return { category: 'cmyk' }
					return { category: 'rgb' }
				}
			}
		}
		return parsePDFColorSpace(resolved, (stream) => this.#document.decode(stream))
	}

	async #loadFont(fontDict: PDFDict, signal?: AbortSignal): Promise<PDFResolvedFont> {
		const subtype = fontDict.get('Subtype')
		const baseFontObj = fontDict.get('BaseFont')
		const baseFont = isPDFName(baseFontObj) ? baseFontObj.value : 'Helvetica'
		const toUnicodeObj = await this.#resolveObject(fontDict.get('ToUnicode'), signal)
		const toUnicode = isPDFStream(toUnicodeObj)
			? parsePDFToUnicodeCMap(this.#document.decode(toUnicodeObj))
			: undefined

		if (isPDFName(subtype) && subtype.value === 'Type0') {
			const descArr = await this.#resolveObject(fontDict.get('DescendantFonts'), signal)
			const firstDesc = Array.isArray(descArr)
				? await this.#resolveObject(descArr[0], signal)
				: null
			const widths = new Map<number, number>()
			if (!isPDFDict(firstDesc)) {
				return {
					isTwoByte: true,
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
			const embedded = isPDFDict(fdObj) ? await this.#loadFontProgram(fdObj, signal) : {}
			return {
				isTwoByte: true,
				baseFont,
				defaultWidth,
				widths,
				...(toUnicode !== undefined ? { toUnicode } : {}),
				codeToName: new Map<number, string>(),
				codeToUnicode: new Map<number, number>(),
				...(cidToGid !== undefined ? { cidToGid } : {}),
				...(embedded.trueType !== undefined ? { trueType: embedded.trueType } : {}),
				...(embedded.cff !== undefined ? { cff: embedded.cff } : {}),
				...(embedded.type1 !== undefined ? { type1: embedded.type1 } : {}),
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
		const embedded = isPDFDict(fdObj) ? await this.#loadFontProgram(fdObj, signal) : {}
		const encObj = await this.#resolveObject(fontDict.get('Encoding'), signal)
		const { codeToName, codeToUnicode } = resolvePDFEncodingMaps(
			encObj === null ? undefined : encObj,
			embedded.type1?.encoding,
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
			isTwoByte: false,
			baseFont,
			defaultWidth: missingWidth,
			widths,
			...(toUnicode !== undefined ? { toUnicode } : {}),
			codeToName,
			codeToUnicode,
			...(embedded.trueType !== undefined ? { trueType: embedded.trueType } : {}),
			...(embedded.cff !== undefined ? { cff: embedded.cff } : {}),
			...(embedded.type1 !== undefined ? { type1: embedded.type1 } : {}),
			standardWidths,
		}
	}

	async #loadFontProgram(
		fd: PDFDict,
		signal?: AbortSignal,
	): Promise<{
		readonly trueType?: ReturnType<typeof parsePDFTrueTypeFont>
		readonly cff?: ReturnType<typeof parsePDFCFFFont>
		readonly type1?: ReturnType<typeof parsePDFType1Font>
	}> {
		const ff2 = await this.#resolveObject(fd.get('FontFile2'), signal)
		if (isPDFStream(ff2)) {
			const tt = parsePDFTrueTypeFont(this.#document.decode(ff2))
			if (tt !== undefined) return { trueType: tt }
		}
		const ff3 = await this.#resolveObject(fd.get('FontFile3'), signal)
		if (isPDFStream(ff3)) {
			const sub = ff3.dict.get('Subtype')
			const decoded = this.#document.decode(ff3)
			if (isPDFName(sub) && sub.value === 'OpenType') {
				const tt = parsePDFTrueTypeFont(decoded)
				if (tt !== undefined) return { trueType: tt }
			}
			const cff = parsePDFCFFFont(decoded)
			if (cff !== undefined) return { cff }
		}
		const ff1 = await this.#resolveObject(fd.get('FontFile'), signal)
		if (isPDFStream(ff1)) {
			const t1 = parsePDFType1Font(this.#document.decode(ff1))
			if (t1 !== undefined) return { type1: t1 }
		}
		return {}
	}

	async #decodeImageStream(
		stream: PDFStream,
		colorSpaces: ReadonlyMap<string, PDFColorSpace>,
		signal?: AbortSignal,
	): Promise<PDFDecodedImage | undefined> {
		const w = stream.dict.get('Width')
		const h = stream.dict.get('Height')
		if (!isFiniteNumber(w) || !isFiniteNumber(h) || w <= 0 || h <= 0) return undefined
		const width = Math.floor(w)
		const height = Math.floor(h)
		const isMask = stream.dict.get('ImageMask') === true
		const bpcRaw = stream.dict.get('BitsPerComponent')
		const bpc = isFiniteNumber(bpcRaw) ? Math.floor(bpcRaw) : isMask ? 1 : 8
		const csEntry = stream.dict.get('ColorSpace')
		const cs =
			isPDFName(csEntry) && colorSpaces.has(csEntry.value)
				? (colorSpaces.get(csEntry.value) ?? { category: 'rgb' })
				: await this.#resolveColorSpace(csEntry, signal)
		const decodeArr = await this.#resolveObject(stream.dict.get('Decode'), signal)
		const decode = Array.isArray(decodeArr)
			? decodeArr.filter((v): v is number => isFiniteNumber(v))
			: undefined
		const maskEntry = await this.#resolveObject(stream.dict.get('Mask'), signal)
		const maskColorRange = Array.isArray(maskEntry)
			? maskEntry.filter((v): v is number => isFiniteNumber(v))
			: undefined

		const smaskData = await this.#resolveImageMaskData(stream, maskEntry, signal)

		const rawFilter = stream.dict.get('Filter')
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
				this.#gs.fillRgb,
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
			this.#gs.fillRgb,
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
		const smaskObj = await this.#resolveObject(stream.dict.get('SMask'), signal)
		if (isPDFStream(smaskObj)) {
			const sw = smaskObj.dict.get('Width')
			const sh = smaskObj.dict.get('Height')
			if (isFiniteNumber(sw) && isFiniteNumber(sh) && sw > 0 && sh > 0) {
				return {
					width: Math.floor(sw),
					height: Math.floor(sh),
					samples: this.#decodeRawImagePayload(smaskObj),
				}
			}
		}
		if (isPDFStream(maskEntry)) {
			const mw = maskEntry.dict.get('Width')
			const mh = maskEntry.dict.get('Height')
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
		const rawFilter = stream.dict.get('Filter')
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
		const tokens = parsePDFContentTokens(bytes)
		const operands: PDFContentToken[] = []

		for (let i = 0; i < tokens.length; i += 1) {
			const tok = tokens[i]
			if (tok === undefined) continue
			if (tok.category === 'inline-image') {
				const imgStream: PDFStream = { category: 'stream', dict: tok.dict, raw: tok.raw }
				const decoded = await this.#decodeImageStream(imgStream, bundle.colorSpaces, signal)
				if (decoded !== undefined) this.#emitImage(decoded)
				operands.length = 0
				continue
			}
			if (tok.category !== 'op') {
				operands.push(tok)
				continue
			}
			const op = tok.value
			if (op === 'q') {
				this.#gsStack.push({
					...this.#gs,
					ctm: [...this.#gs.ctm],
					dashArray: [...this.#gs.dashArray],
					clips: [...this.#gs.clips],
				})
			} else if (op === 'Q') {
				const restored = this.#gsStack.pop()
				if (restored !== undefined) this.#gs = restored
			} else if (op === 'cm' && operands.length >= 6) {
				const m = this.#popNumbers(operands, 6)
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
				const wVal = this.#lastNumber(operands)
				if (wVal !== undefined) this.#gs = { ...this.#gs, lineWidth: Math.max(0, wVal) }
			} else if (op === 'J' && operands.length >= 1) {
				const cap = this.#lastNumber(operands)
				if (cap !== undefined) this.#gs = { ...this.#gs, lineCap: Math.floor(cap) }
			} else if (op === 'j' && operands.length >= 1) {
				const join = this.#lastNumber(operands)
				if (join !== undefined) this.#gs = { ...this.#gs, lineJoin: Math.floor(join) }
			} else if (op === 'M' && operands.length >= 1) {
				const miter = this.#lastNumber(operands)
				if (miter !== undefined) this.#gs = { ...this.#gs, miterLimit: Math.max(1, miter) }
			} else if (op === 'd' && operands.length >= 2) {
				const arrTok = operands[operands.length - 2]
				const phaseTok = operands[operands.length - 1]
				if (arrTok?.category === 'array' && phaseTok?.category === 'number') {
					const dashArray = arrTok.value
						.filter(
							(item): item is { readonly category: 'number'; readonly value: number } =>
								item.category === 'number',
						)
						.map((item) => item.value)
					this.#gs = { ...this.#gs, dashArray, dashPhase: phaseTok.value }
				}
			} else if (op === 'cs' || op === 'CS') {
				const nameTok = operands[operands.length - 1]
				if (nameTok?.category === 'name') {
					const cs =
						bundle.colorSpaces.get(nameTok.value) ??
						parsePDFColorSpace({ category: 'name', value: nameTok.value })
					this.#gs =
						op === 'cs'
							? { ...this.#gs, fillColorSpace: cs }
							: { ...this.#gs, strokeColorSpace: cs }
				}
			} else if (op === 'rg' && operands.length >= 3) {
				const nums = this.#popNumbers(operands, 3)
				if (nums !== undefined) {
					this.#gs = {
						...this.#gs,
						fillColorSpace: { category: 'rgb' },
						fillRgb: convertPDFColorToRGB({ category: 'rgb' }, nums),
					}
				}
			} else if (op === 'RG' && operands.length >= 3) {
				const nums = this.#popNumbers(operands, 3)
				if (nums !== undefined) {
					this.#gs = {
						...this.#gs,
						strokeColorSpace: { category: 'rgb' },
						strokeRgb: convertPDFColorToRGB({ category: 'rgb' }, nums),
					}
				}
			} else if (op === 'g' && operands.length >= 1) {
				const gVal = this.#lastNumber(operands)
				if (gVal !== undefined) {
					this.#gs = {
						...this.#gs,
						fillColorSpace: { category: 'gray' },
						fillRgb: convertPDFColorToRGB({ category: 'gray' }, [gVal]),
					}
				}
			} else if (op === 'G' && operands.length >= 1) {
				const gVal = this.#lastNumber(operands)
				if (gVal !== undefined) {
					this.#gs = {
						...this.#gs,
						strokeColorSpace: { category: 'gray' },
						strokeRgb: convertPDFColorToRGB({ category: 'gray' }, [gVal]),
					}
				}
			} else if (op === 'k' && operands.length >= 4) {
				const nums = this.#popNumbers(operands, 4)
				if (nums !== undefined) {
					this.#gs = {
						...this.#gs,
						fillColorSpace: { category: 'cmyk' },
						fillRgb: convertPDFColorToRGB({ category: 'cmyk' }, nums),
					}
				}
			} else if (op === 'K' && operands.length >= 4) {
				const nums = this.#popNumbers(operands, 4)
				if (nums !== undefined) {
					this.#gs = {
						...this.#gs,
						strokeColorSpace: { category: 'cmyk' },
						strokeRgb: convertPDFColorToRGB({ category: 'cmyk' }, nums),
					}
				}
			} else if (op === 'sc' || op === 'scn') {
				const nums = operands
					.filter(
						(item): item is { readonly category: 'number'; readonly value: number } =>
							item.category === 'number',
					)
					.map((item) => item.value)
				if (nums.length > 0) {
					this.#gs = {
						...this.#gs,
						fillRgb: convertPDFColorToRGB(this.#gs.fillColorSpace, nums),
					}
				}
			} else if (op === 'SC' || op === 'SCN') {
				const nums = operands
					.filter(
						(item): item is { readonly category: 'number'; readonly value: number } =>
							item.category === 'number',
					)
					.map((item) => item.value)
				if (nums.length > 0) {
					this.#gs = {
						...this.#gs,
						strokeRgb: convertPDFColorToRGB(this.#gs.strokeColorSpace, nums),
					}
				}
			} else if (op === 'm' && operands.length >= 2) {
				const nums = this.#popNumbers(operands, 2)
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
				const nums = this.#popNumbers(operands, 2)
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
				this.#pendingClipEvenOdd = op === 'W*'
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
					this.#gs = { ...this.#gs, fontName: fontTok.value, fontSize: sizeTok.value }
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
					if (op === 'TD') this.#gs = { ...this.#gs, leading: -ty }
					this.#tlm = multiplyPDFMatrix(this.#tlm, [1, 0, 0, 1, tx, ty])
					this.#tm = [...this.#tlm]
				}
			} else if (op === 'T*') {
				this.#tlm = multiplyPDFMatrix(this.#tlm, [1, 0, 0, 1, 0, -this.#gs.leading])
				this.#tm = [...this.#tlm]
			} else if (op === 'Tc' && operands.length >= 1) {
				const val = this.#lastNumber(operands)
				if (val !== undefined) this.#gs = { ...this.#gs, charSpace: val }
			} else if (op === 'Tw' && operands.length >= 1) {
				const val = this.#lastNumber(operands)
				if (val !== undefined) this.#gs = { ...this.#gs, wordSpace: val }
			} else if (op === 'Tz' && operands.length >= 1) {
				const val = this.#lastNumber(operands)
				if (val !== undefined) this.#gs = { ...this.#gs, horizScale: val }
			} else if (op === 'TL' && operands.length >= 1) {
				const val = this.#lastNumber(operands)
				if (val !== undefined) this.#gs = { ...this.#gs, leading: val }
			} else if (op === 'Tr' && operands.length >= 1) {
				const val = this.#lastNumber(operands)
				if (val !== undefined) this.#gs = { ...this.#gs, renderMode: Math.floor(val) }
			} else if (op === 'Ts' && operands.length >= 1) {
				const val = this.#lastNumber(operands)
				if (val !== undefined) this.#gs = { ...this.#gs, rise: val }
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
							const delta = (-item.value / 1000) * this.#gs.fontSize * (this.#gs.horizScale / 100)
							this.#tm = multiplyPDFMatrix(this.#tm, [1, 0, 0, 1, delta, 0])
						}
					}
				}
			} else if (op === "'" && operands.length >= 1) {
				this.#tlm = multiplyPDFMatrix(this.#tlm, [1, 0, 0, 1, 0, -this.#gs.leading])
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
					this.#gs = { ...this.#gs, wordSpace: aw.value, charSpace: ac.value }
					this.#tlm = multiplyPDFMatrix(this.#tlm, [1, 0, 0, 1, 0, -this.#gs.leading])
					this.#tm = [...this.#tlm]
					this.#drawTextBytes(strTok.value, bundle.fonts)
				}
			} else if (op === 'Do' && operands.length >= 1) {
				const nameTok = operands[operands.length - 1]
				if (nameTok?.category === 'name') {
					const xobj = bundle.xobjects.get(nameTok.value)
					if (xobj !== undefined) {
						const subtype = xobj.dict.get('Subtype')
						if (isPDFName(subtype) && subtype.value === 'Image') {
							const decoded = await this.#decodeImageStream(xobj, bundle.colorSpaces, signal)
							if (decoded !== undefined) this.#emitImage(decoded)
						} else if (isPDFName(subtype) && subtype.value === 'Form') {
							this.#gsStack.push({
								...this.#gs,
								ctm: [...this.#gs.ctm],
								dashArray: [...this.#gs.dashArray],
								clips: [...this.#gs.clips],
							})
							const formMatObj = xobj.dict.get('Matrix')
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
							const bbox = parsePDFBox(xobj.dict.get('BBox') ?? null)
							if (bbox !== undefined) {
								const rectContour: PDFContour = [
									transformPDFPoint(this.#gs.ctm, bbox[0], bbox[1]),
									transformPDFPoint(this.#gs.ctm, bbox[2], bbox[1]),
									transformPDFPoint(this.#gs.ctm, bbox[2], bbox[3]),
									transformPDFPoint(this.#gs.ctm, bbox[0], bbox[3]),
								]
								const clip = this.#buildClipRegion([rectContour], false)
								if (clip !== undefined) {
									this.#gs = { ...this.#gs, clips: [...this.#gs.clips, clip] }
								}
							}
							const formResObj = await this.#resolveObject(xobj.dict.get('Resources'), signal)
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
		this.#gs = {
			...this.#gs,
			...(isFiniteNumber(ca) ? { fillAlpha: Math.max(0, Math.min(1, ca)) } : {}),
			...(isFiniteNumber(capA) ? { strokeAlpha: Math.max(0, Math.min(1, capA)) } : {}),
			...(isFiniteNumber(lw) ? { lineWidth: Math.max(0, lw) } : {}),
			...(isFiniteNumber(lc) ? { lineCap: Math.floor(lc) } : {}),
			...(isFiniteNumber(lj) ? { lineJoin: Math.floor(lj) } : {}),
			...(isFiniteNumber(ml) ? { miterLimit: Math.max(1, ml) } : {}),
		}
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
		const p0 = transformPDFPoint(this.#gs.ctm, this.#curX, this.#curY)
		const p1 = transformPDFPoint(this.#gs.ctm, x1, y1)
		const p2 = transformPDFPoint(this.#gs.ctm, x2, y2)
		const p3 = transformPDFPoint(this.#gs.ctm, x3, y3)
		flattenPDFCubic(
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
		const evenOdd = op === 'f*' || op === 'B*' || op === 'b*'

		if (doFill && contours.length > 0) {
			this.#emitFill(contours, this.#gs.fillRgb, this.#gs.fillAlpha, evenOdd)
		}
		if (doStroke && contours.length > 0) {
			const ctmScale = Math.sqrt(
				Math.abs(this.#gs.ctm[0] * this.#gs.ctm[3] - this.#gs.ctm[1] * this.#gs.ctm[2]),
			)
			const scaledWidth = Math.max(0.5, this.#gs.lineWidth * ctmScale)
			const scaledDash = this.#gs.dashArray.map((d) => d * ctmScale)
			const stroked = strokePDFContours(
				contours,
				scaledWidth,
				this.#gs.lineCap,
				this.#gs.lineJoin,
				this.#gs.miterLimit,
				scaledDash,
				this.#gs.dashPhase * ctmScale,
				shouldClose,
			)
			if (stroked.length > 0) {
				this.#emitFill(stroked, this.#gs.strokeRgb, this.#gs.strokeAlpha, false)
			}
		}
		if (this.#pendingClipEvenOdd !== undefined && contours.length > 0) {
			const clip = this.#buildClipRegion(contours, this.#pendingClipEvenOdd)
			if (clip !== undefined) {
				this.#gs = { ...this.#gs, clips: [...this.#gs.clips, clip] }
			}
		}
		this.#pendingClipEvenOdd = undefined
		this.#pathContours = []
		this.#curClosed = false
	}

	#drawTextBytes(bytes: Uint8Array, fonts: ReadonlyMap<string, PDFResolvedFont>): void {
		const font = fonts.get(this.#gs.fontName)
		if (font === undefined) return
		const hScale = this.#gs.horizScale / 100
		const stepBytes = font.isTwoByte ? 2 : 1
		for (let i = 0; i + stepBytes - 1 < bytes.length; i += stepBytes) {
			const code = font.isTwoByte ? ((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0) : (bytes[i] ?? 0)
			const textMat = multiplyPDFMatrix(
				this.#gs.ctm,
				multiplyPDFMatrix(this.#tm, [
					this.#gs.fontSize * hScale,
					0,
					0,
					this.#gs.fontSize,
					0,
					this.#gs.rise,
				]),
			)
			const advanceEm =
				(font.widths.get(code) ?? font.standardWidths?.get(code) ?? font.defaultWidth) / 1000
			const hasEmbedded =
				font.trueType !== undefined || font.cff !== undefined || font.type1 !== undefined
			const outline = this.#getGlyphOutline(this.#gs.fontName, font, code)
			const contours =
				outline.length > 0
					? flattenPDFOutline(outline, textMat, 0.12)
					: !hasEmbedded
						? extractPDFStandardContours(
								font.codeToUnicode.get(code) ?? PDF_WINANSI_UNICODE[code] ?? code,
								textMat,
								advanceEm,
							)
						: []
			if (contours.length > 0) {
				const mode = this.#gs.renderMode
				if (mode === 0 || mode === 2 || mode === 4 || mode === 6) {
					this.#emitFill(contours, this.#gs.fillRgb, this.#gs.fillAlpha, false)
				}
				if (mode === 1 || mode === 2 || mode === 5 || mode === 6) {
					const ctmScale = Math.hypot(this.#gs.ctm[0], this.#gs.ctm[1])
					const stroked = strokePDFContours(
						contours,
						Math.max(0.5, this.#gs.lineWidth * ctmScale),
						this.#gs.lineCap,
						this.#gs.lineJoin,
						this.#gs.miterLimit,
						[],
						0,
						true,
					)
					if (stroked.length > 0) {
						this.#emitFill(stroked, this.#gs.strokeRgb, this.#gs.strokeAlpha, false)
					}
				}
			}
			const spaceExtra = !font.isTwoByte && code === 32 ? this.#gs.wordSpace : 0
			const tx = (advanceEm * this.#gs.fontSize + this.#gs.charSpace + spaceExtra) * hScale
			this.#tm = multiplyPDFMatrix(this.#tm, [1, 0, 0, 1, tx, 0])
		}
	}

	#getGlyphOutline(fontName: string, font: PDFResolvedFont, code: number): PDFOutline {
		const cacheKey = `${fontName}:${code}`
		const cached = this.#outlineCache.get(cacheKey)
		if (cached !== undefined) return cached
		const extracted = extractPDFGlyphOutline(font, code)
		this.#outlineCache.set(cacheKey, extracted)
		return extracted
	}

	#buildClipRegion(contours: readonly PDFContour[], evenOdd: boolean): PDFClipRegion | undefined {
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
		return {
			contours,
			evenOdd,
			...bounds,
			...(isAxisRect
				? { rect: [bounds.minX, bounds.minY, bounds.maxX, bounds.maxY] as const }
				: {}),
		}
	}

	#measureContours(
		contours: readonly PDFContour[],
	):
		| { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number }
		| undefined {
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
		return { minX, minY, maxX, maxY }
	}

	#emitFill(
		contours: readonly PDFContour[],
		rgb: readonly [number, number, number],
		alpha: number,
		evenOdd: boolean,
	): void {
		const bounds = this.#measureContours(contours)
		if (bounds === undefined) return
		this.#commands.push({
			category: 'fill',
			contours,
			rgb,
			alpha,
			evenOdd,
			clips: this.#gs.clips,
			minX: Math.floor(bounds.minX),
			minY: Math.floor(bounds.minY),
			maxX: Math.ceil(bounds.maxX),
			maxY: Math.ceil(bounds.maxY),
		})
	}

	#emitImage(image: PDFDecodedImage): void {
		const corners = [
			transformPDFPoint(this.#gs.ctm, 0, 0),
			transformPDFPoint(this.#gs.ctm, 1, 0),
			transformPDFPoint(this.#gs.ctm, 1, 1),
			transformPDFPoint(this.#gs.ctm, 0, 1),
		]
		const xs = corners.map((c) => c[0])
		const ys = corners.map((c) => c[1])
		this.#commands.push({
			category: 'image',
			matrix: [...this.#gs.ctm],
			image,
			alpha: this.#gs.fillAlpha,
			clips: this.#gs.clips,
			minX: Math.floor(Math.min(...xs)),
			minY: Math.floor(Math.min(...ys)),
			maxX: Math.ceil(Math.max(...xs)),
			maxY: Math.ceil(Math.max(...ys)),
		})
	}
}
