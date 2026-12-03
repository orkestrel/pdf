import type {
	PDFBox,
	PDFDict,
	PDFDocumentInterface,
	PDFDocumentOptions,
	PDFDocumentState,
	PDFIndirectObjectResult,
	PDFLimits,
	PDFObject,
	PDFPageInherited,
	PDFPageInterface,
	PDFReadMetrics,
	PDFRef,
	PDFSourceInterface,
	PDFStream,
	PDFXRefEntry,
} from '../types.js'
import { decodeLatin1 } from '@orkestrel/codec'
import { isFiniteNumber } from '@orkestrel/contract'
import {
	PDF_DEFAULT_LIMITS,
	PDF_HEADER_SCAN_BYTES,
	PDF_OBJECT_STREAM_CACHE_LIMIT,
	PDF_TAIL_INITIAL_BYTES,
	PDF_TAIL_SCAN_BYTES,
	PDF_WINDOW_BYTES,
	PDF_XREF_WINDOW_BYTES,
} from '../constants.js'
import { PDFError } from '../errors.js'
import { PDFInflater } from '../filters/PDFInflater.js'
import {
	checkPDFSignal,
	readPDFBigEndianUint,
	resolvePDFLimits,
	skipPDFTrivia,
} from '../helpers.js'
import { parsePDFBox, parsePDFToken, parsePDFValue } from '../parsers.js'
import { PDFMeteredSource } from '../sources/PDFMeteredSource.js'
import { isPDFDict, isPDFName, isPDFNonNegativeInteger, isPDFRef } from '../validators.js'
import { PDFPage } from './PDFPage.js'

/**
 * Provides random-access indirect object resolution, bounded stream decoding, and lazy `/Pages`
 * traversal over a PDF byte source.
 *
 * @remarks
 * Construction reads nothing. {@link PDFDocument.open} reads the header, the tail `startxref`, the
 * `/Prev` cross-reference chain, the catalog, and the page count; every other member refuses with
 * `STATE` until it settles. {@link createPDFDocument} returns an opened document.
 *
 * @example
 * ```ts
 * const document = new PDFDocument(createPDFMemorySource(bytes))
 * await document.open()
 * document.count // 1
 * ```
 */
export class PDFDocument implements PDFDocumentInterface {
	readonly #source: PDFMeteredSource
	readonly #limits: PDFLimits
	readonly #inflater: PDFInflater
	readonly #signal: AbortSignal | undefined
	readonly #objectCache = new Map<number, PDFObject>()
	readonly #objectStreamCache = new Map<number, ReadonlyMap<number, Uint8Array<ArrayBuffer>>>()
	readonly #pageCache = new Map<number, PDFPage>()
	#opening: Promise<void> | undefined = undefined
	#xref: ReadonlyMap<number, PDFXRefEntry> | undefined = undefined
	#state: PDFDocumentState | undefined = undefined

	/**
	 * Creates an unopened document over a random-access byte source.
	 *
	 * @param source - Random-access byte source holding the PDF
	 * @param options - Optional safety cap overrides and the signal that cancels {@link PDFDocument.open}
	 * @throws {@link PDFError} With `LIMIT` when the cap overrides are malformed
	 */
	constructor(source: PDFSourceInterface, options?: PDFDocumentOptions) {
		this.#source = new PDFMeteredSource(source)
		this.#limits = resolvePDFLimits(options?.limits)
		this.#inflater = new PDFInflater(this.#limits.stream)
		this.#signal = options?.signal
	}

	/** Holds the PDF header version string. */
	get version(): string {
		return this.#current().version
	}

	/** Holds the declared page count from the `/Pages` root. */
	get count(): number {
		return this.#current().count
	}

	/** Holds the primary trailer dictionary. */
	get trailer(): PDFDict {
		return this.#current().trailer
	}

	/** Holds the resolved `/Root` catalog dictionary. */
	get catalog(): PDFDict {
		return this.#current().catalog
	}

	/** Holds cumulative byte-read metrics recorded for this document. */
	get reads(): PDFReadMetrics {
		return this.#source.metrics
	}

	/**
	 * Reads the header, cross-reference chain, catalog, and page count; repeated calls share one read.
	 *
	 * @param signal - Optional abort signal; defaults to the signal the options supplied
	 * @throws {@link PDFError} With `FORMAT`, `LIMIT`, `CYCLE`, `ENCRYPTED`, `ABORT`, or `SOURCE` on failure
	 */
	open(signal?: AbortSignal): Promise<void> {
		this.#opening ??= this.#open(signal ?? this.#signal)
		return this.#opening
	}

	/**
	 * Lazily traverses the `/Pages` tree to resolve the page at zero-based `index`.
	 *
	 * @param index - Zero-based page index (`0 <= index < count`)
	 * @param signal - Optional abort signal cancelling reads
	 * @returns Resolved {@link PDFPageInterface}
	 */
	async page(index: number, signal?: AbortSignal): Promise<PDFPageInterface> {
		checkPDFSignal(signal, 'Reading a PDF page')
		const state = this.#current()
		if (!isPDFNonNegativeInteger(index) || index >= state.count) {
			throw new PDFError(`Page index ${String(index)} is out of bounds for ${state.count} pages.`, {
				code: 'FORMAT',
				context: { index, count: state.count },
			})
		}
		const cached = this.#pageCache.get(index)
		if (cached !== undefined) return cached
		const resolved = await this.#findPage(
			state.pages,
			index,
			index,
			{},
			new Set<number>(),
			0,
			signal,
		)
		this.#pageCache.set(index, resolved)
		return resolved
	}

	/**
	 * Resolves an indirect reference from the source or an object stream, caching results.
	 *
	 * @param ref - Indirect reference to resolve
	 * @param signal - Optional abort signal cancelling reads
	 * @returns Resolved object value, or `null` when free or absent
	 */
	async resolve(ref: PDFRef, signal?: AbortSignal): Promise<PDFObject> {
		checkPDFSignal(signal, 'Resolving an indirect PDF object')
		this.#current()
		return this.#resolveWithPath(ref, new Set<number>(), signal)
	}

	/**
	 * Decodes a {@link PDFStream} through its `/Filter` chain and `/DecodeParms` predictors under the stream caps.
	 *
	 * @param stream - Parsed PDF stream object
	 * @returns Decoded byte array
	 */
	decode(stream: PDFStream): Uint8Array<ArrayBuffer> {
		return this.#inflater.decode(stream)
	}

	// Returns the opened state, refusing with `STATE` before `open` settles.
	#current(): PDFDocumentState {
		if (this.#state === undefined) {
			throw new PDFError('The PDF document is not open; await open() before reading it.', {
				code: 'STATE',
			})
		}
		return this.#state
	}

	// Returns the merged cross-reference map, refusing with `STATE` before the chain is read.
	#entries(): ReadonlyMap<number, PDFXRefEntry> {
		if (this.#xref === undefined) {
			throw new PDFError('The PDF cross-reference table is not read yet.', { code: 'STATE' })
		}
		return this.#xref
	}

	async #resolveWithPath(
		ref: PDFRef,
		active: ReadonlySet<number>,
		signal: AbortSignal | undefined,
	): Promise<PDFObject> {
		if (active.has(ref.id)) {
			throw new PDFError(`Cyclic indirect reference chain at object ${ref.id}.`, {
				code: 'CYCLE',
				context: { id: ref.id },
			})
		}
		const cached = this.#readCachedObject(ref.id)
		if (cached !== undefined) return cached
		const entry = this.#entries().get(ref.id)
		if (entry === undefined || entry.category === 'free') return null
		const nextActive = new Set(active)
		nextActive.add(ref.id)
		if (entry.category === 'compressed') {
			return this.#resolveCompressed(ref.id, entry.stream, nextActive, signal)
		}
		const { parsed, window } = await this.#readIndirectAtOffset(
			this.#source,
			entry.offset,
			this.#limits,
			signal,
		)
		if (isPDFDict(parsed.value) && parsed.stream !== undefined) {
			const rawLength = parsed.value.get('Length')
			const resolvedLength = isPDFRef(rawLength)
				? await this.#resolveWithPath(rawLength, nextActive, signal)
				: rawLength
			if (!isPDFNonNegativeInteger(resolvedLength)) {
				throw new PDFError(`Stream object ${ref.id} is missing a valid integer /Length.`, {
					code: 'FORMAT',
					context: { id: ref.id },
				})
			}
			if (resolvedLength > this.#limits.stream.bytes) {
				throw new PDFError(
					`Stream object ${ref.id} length ${resolvedLength} exceeds limit of ${this.#limits.stream.bytes} bytes.`,
					{ code: 'LIMIT', context: { id: ref.id, bytes: resolvedLength } },
				)
			}
			const streamStart = entry.offset + parsed.stream
			if (streamStart + resolvedLength > this.#source.size) {
				throw new PDFError(`Stream object ${ref.id} runs past source end.`, {
					code: 'FORMAT',
					context: { id: ref.id, streamStart, length: resolvedLength, size: this.#source.size },
				})
			}
			const raw =
				parsed.stream + resolvedLength <= window.length
					? new Uint8Array(window.subarray(parsed.stream, parsed.stream + resolvedLength))
					: await this.#source.read(streamStart, resolvedLength, signal)
			const streamObj: PDFStream = { category: 'stream', dictionary: parsed.value, raw }
			if (raw.length <= 65_536) this.#writeCachedObject(ref.id, streamObj)
			return streamObj
		}
		this.#writeCachedObject(ref.id, parsed.value)
		return parsed.value
	}

	async #resolveCompressed(
		targetId: number,
		streamId: number,
		active: ReadonlySet<number>,
		signal: AbortSignal | undefined,
	): Promise<PDFObject> {
		const cachedStm = this.#readCachedObjectStream(streamId)
		const slices =
			cachedStm !== undefined ? cachedStm : await this.#loadObjectStream(streamId, active, signal)
		const slice = slices.get(targetId)
		if (slice === undefined) return null
		const parsed = parsePDFValue(slice, 0, this.#limits.depth.objects, 0)
		if (parsed === undefined) {
			throw new PDFError(`Compressed object ${targetId} in /ObjStm ${streamId} is truncated.`, {
				code: 'FORMAT',
				context: { id: targetId, streamId },
			})
		}
		this.#writeCachedObject(targetId, parsed[0])
		return parsed[0]
	}

	async #loadObjectStream(
		streamId: number,
		active: ReadonlySet<number>,
		signal: AbortSignal | undefined,
	): Promise<ReadonlyMap<number, Uint8Array<ArrayBuffer>>> {
		const stmObj = await this.#resolveWithPath(
			{ category: 'ref', id: streamId, generation: 0 },
			active,
			signal,
		)
		if (
			stmObj === null ||
			stmObj === undefined ||
			typeof stmObj !== 'object' ||
			!('category' in stmObj) ||
			stmObj.category !== 'stream'
		) {
			throw new PDFError(`Compressed object container ${streamId} is not a stream.`, {
				code: 'FORMAT',
				context: { streamId },
			})
		}
		const stmType = stmObj.dictionary.get('Type')
		if (stmType !== undefined && (!isPDFName(stmType) || stmType.value !== 'ObjStm')) {
			throw new PDFError(`Object stream ${streamId} carries unexpected /Type.`, {
				code: 'FORMAT',
				context: { streamId },
			})
		}
		const rawN = stmObj.dictionary.get('N')
		const rawFirst = stmObj.dictionary.get('First')
		const nVal = isPDFRef(rawN) ? await this.#resolveWithPath(rawN, active, signal) : rawN
		const firstVal = isPDFRef(rawFirst)
			? await this.#resolveWithPath(rawFirst, active, signal)
			: rawFirst
		if (!isPDFNonNegativeInteger(nVal) || !isPDFNonNegativeInteger(firstVal)) {
			throw new PDFError(`/ObjStm ${streamId} missing valid /N or /First.`, {
				code: 'FORMAT',
				context: { streamId },
			})
		}
		const decoded = this.#inflater.decode(stmObj)
		const slices = this.#parseObjectStreamSlices(decoded, nVal, firstVal)
		this.#writeCachedObjectStream(streamId, slices)
		return slices
	}

	async #findPage(
		nodeRef: PDFRef,
		pageIndex: number,
		targetOffset: number,
		inherited: PDFPageInherited,
		ancestors: ReadonlySet<number>,
		depth: number,
		signal: AbortSignal | undefined,
	): Promise<PDFPage> {
		if (ancestors.has(nodeRef.id)) {
			throw new PDFError(`Cyclic /Pages tree reference at object ${nodeRef.id}.`, {
				code: 'CYCLE',
				context: { id: nodeRef.id },
			})
		}
		if (depth > this.#limits.depth.pages) {
			throw new PDFError(`PDF /Pages tree depth exceeded limit of ${this.#limits.depth.pages}.`, {
				code: 'LIMIT',
				context: { depth, maxPagesDepth: this.#limits.depth.pages },
			})
		}
		const nextAncestors = new Set(ancestors)
		nextAncestors.add(nodeRef.id)
		const node = await this.resolve(nodeRef, signal)
		if (!isPDFDict(node)) {
			throw new PDFError(`PDF /Pages or /Page node ${nodeRef.id} is not a dictionary.`, {
				code: 'FORMAT',
				context: { id: nodeRef.id },
			})
		}
		await this.#verifyParentChain(nodeRef.id, node, signal)
		const nextInherited = await this.#mergeInherited(node, inherited, signal)
		const rawKids = node.get('Kids')
		const kids = isPDFRef(rawKids) ? await this.resolve(rawKids, signal) : rawKids
		if (kids === undefined) {
			if (targetOffset !== 0) {
				throw new PDFError(`Page index ${pageIndex} could not be located in /Pages tree.`, {
					code: 'FORMAT',
					context: { index: pageIndex },
				})
			}
			const mediaBox = this.#validateBox(
				nextInherited.mediaBox ?? [0, 0, 612, 792],
				this.#limits.extent,
			)
			const cropBox =
				nextInherited.cropBox !== undefined
					? this.#intersectBox(
							mediaBox,
							this.#validateBox(nextInherited.cropBox, this.#limits.extent),
						)
					: mediaBox
			const rotate = nextInherited.rotate ?? 0
			return new PDFPage(this, {
				index: pageIndex,
				reference: nodeRef,
				mediaBox,
				cropBox,
				rotate,
				dictionary: node,
				...(nextInherited.resources !== undefined ? { resources: nextInherited.resources } : {}),
				limits: this.#limits,
			})
		}
		if (!Array.isArray(kids)) {
			throw new PDFError(`PDF /Pages node ${nodeRef.id} /Kids is not an array.`, {
				code: 'FORMAT',
				context: { id: nodeRef.id },
			})
		}
		let remaining = targetOffset
		for (let idx = 0; idx < kids.length; idx += 1) {
			const kid = kids[idx]
			if (!isPDFRef(kid)) {
				throw new PDFError(`PDF /Pages node ${nodeRef.id} /Kids entry is not a reference.`, {
					code: 'FORMAT',
					context: { id: nodeRef.id },
				})
			}
			if (nextAncestors.has(kid.id)) {
				throw new PDFError(`Cyclic /Pages /Kids reference to object ${kid.id}.`, {
					code: 'CYCLE',
					context: { id: kid.id },
				})
			}
			const kidDict = await this.resolve(kid, signal)
			if (!isPDFDict(kidDict)) {
				throw new PDFError(`PDF /Pages child ${kid.id} is not a dictionary.`, {
					code: 'FORMAT',
					context: { id: kid.id },
				})
			}
			const kidType = kidDict.get('Type')
			const isIntermediate =
				kidDict.get('Kids') !== undefined || (isPDFName(kidType) && kidType.value === 'Pages')
			if (isIntermediate) {
				const rawSubCount = kidDict.get('Count')
				const subCount = isPDFRef(rawSubCount)
					? await this.resolve(rawSubCount, signal)
					: rawSubCount
				if (!isPDFNonNegativeInteger(subCount)) {
					throw new PDFError(`PDF /Pages node ${kid.id} is missing valid integer /Count.`, {
						code: 'FORMAT',
						context: { id: kid.id },
					})
				}
				if (remaining < subCount) {
					return this.#findPage(
						kid,
						pageIndex,
						remaining,
						nextInherited,
						nextAncestors,
						depth + 1,
						signal,
					)
				}
				remaining -= subCount
			} else if (remaining === 0) {
				return this.#findPage(kid, pageIndex, 0, nextInherited, nextAncestors, depth + 1, signal)
			} else {
				remaining -= 1
			}
		}
		throw new PDFError(`Page index ${pageIndex} exceeded /Pages /Count.`, {
			code: 'FORMAT',
			context: { index: pageIndex },
		})
	}

	async #verifyParentChain(
		nodeId: number,
		node: PDFDict,
		signal: AbortSignal | undefined,
	): Promise<void> {
		const seen = new Set<number>([nodeId])
		let currentParent = node.get('Parent')
		for (let hop = 0; hop <= this.#limits.depth.pages; hop += 1) {
			if (currentParent === undefined || currentParent === null) return
			if (!isPDFRef(currentParent)) {
				throw new PDFError(`PDF /Pages node ${nodeId} carries non-reference /Parent.`, {
					code: 'FORMAT',
					context: { id: nodeId },
				})
			}
			if (seen.has(currentParent.id)) {
				throw new PDFError(`Cyclic /Parent pointer at object ${currentParent.id}.`, {
					code: 'CYCLE',
					context: { id: currentParent.id },
				})
			}
			seen.add(currentParent.id)
			const parentDict = await this.resolve(currentParent, signal)
			if (!isPDFDict(parentDict)) {
				throw new PDFError(`PDF /Parent object ${currentParent.id} is not a dictionary.`, {
					code: 'FORMAT',
					context: { id: currentParent.id },
				})
			}
			currentParent = parentDict.get('Parent')
		}
		throw new PDFError(`PDF /Parent chain exceeded depth limit of ${this.#limits.depth.pages}.`, {
			code: 'LIMIT',
			context: { id: nodeId },
		})
	}

	async #mergeInherited(
		node: PDFDict,
		inherited: PDFPageInherited,
		signal: AbortSignal | undefined,
	): Promise<PDFPageInherited> {
		const rawMedia = node.get('MediaBox')
		const resolvedMedia = isPDFRef(rawMedia) ? await this.resolve(rawMedia, signal) : rawMedia
		const mediaBox = resolvedMedia !== undefined ? parsePDFBox(resolvedMedia) : inherited.mediaBox
		if (resolvedMedia !== undefined && mediaBox === undefined) {
			throw new PDFError('Invalid PDF /MediaBox array.', { code: 'FORMAT' })
		}
		const rawCrop = node.get('CropBox')
		const resolvedCrop = isPDFRef(rawCrop) ? await this.resolve(rawCrop, signal) : rawCrop
		const cropBox = resolvedCrop !== undefined ? parsePDFBox(resolvedCrop) : inherited.cropBox
		if (resolvedCrop !== undefined && cropBox === undefined) {
			throw new PDFError('Invalid PDF /CropBox array.', { code: 'FORMAT' })
		}
		const rawRotate = node.get('Rotate')
		const resolvedRotate = isPDFRef(rawRotate) ? await this.resolve(rawRotate, signal) : rawRotate
		const rotate = this.#normalizeRotate(resolvedRotate, inherited.rotate ?? 0)
		const resources = node.get('Resources') ?? inherited.resources
		return {
			...(mediaBox !== undefined ? { mediaBox } : {}),
			...(cropBox !== undefined ? { cropBox } : {}),
			rotate,
			...(resources !== undefined ? { resources } : {}),
		}
	}

	#readCachedObject(id: number): PDFObject | undefined {
		const value = this.#objectCache.get(id)
		if (value === undefined) return undefined
		this.#objectCache.delete(id)
		this.#objectCache.set(id, value)
		return value
	}

	#writeCachedObject(id: number, value: PDFObject): void {
		if (this.#objectCache.has(id)) this.#objectCache.delete(id)
		while (this.#objectCache.size >= this.#limits.cache) {
			const oldest = this.#objectCache.keys().next().value
			if (oldest === undefined) break
			this.#objectCache.delete(oldest)
		}
		this.#objectCache.set(id, value)
	}

	#readCachedObjectStream(id: number): ReadonlyMap<number, Uint8Array<ArrayBuffer>> | undefined {
		const value = this.#objectStreamCache.get(id)
		if (value === undefined) return undefined
		this.#objectStreamCache.delete(id)
		this.#objectStreamCache.set(id, value)
		return value
	}

	#writeCachedObjectStream(id: number, value: ReadonlyMap<number, Uint8Array<ArrayBuffer>>): void {
		if (this.#objectStreamCache.has(id)) this.#objectStreamCache.delete(id)
		while (this.#objectStreamCache.size >= PDF_OBJECT_STREAM_CACHE_LIMIT) {
			const oldest = this.#objectStreamCache.keys().next().value
			if (oldest === undefined) break
			this.#objectStreamCache.delete(oldest)
		}
		this.#objectStreamCache.set(id, value)
	}

	// Validates that a {@link PDFBox} has positive extent and stays within `maxExtent`.
	#validateBox(box: PDFBox, maxExtent: number): PDFBox {
		const width = box[2] - box[0]
		const height = box[3] - box[1]
		if (!(width > 0 && height > 0)) {
			throw new PDFError(`Invalid non-positive PDF page box dimensions ${width}x${height}.`, {
				code: 'FORMAT',
				context: { box },
			})
		}
		if (width > maxExtent || height > maxExtent) {
			throw new PDFError(
				`PDF page box extent ${width}x${height} exceeds limit of ${maxExtent} pt.`,
				{
					code: 'LIMIT',
					context: { width, height, maxExtent },
				},
			)
		}
		return box
	}

	// Intersects `/CropBox` with `/MediaBox` and validates the resulting rectangle.
	#intersectBox(mediaBox: PDFBox, cropBox: PDFBox): PDFBox {
		const clipped: PDFBox = [
			Math.max(mediaBox[0], cropBox[0]),
			Math.max(mediaBox[1], cropBox[1]),
			Math.min(mediaBox[2], cropBox[2]),
			Math.min(mediaBox[3], cropBox[3]),
		]
		if (clipped[2] - clipped[0] <= 0 || clipped[3] - clipped[1] <= 0) {
			throw new PDFError('PDF /CropBox intersection with /MediaBox is empty.', {
				code: 'FORMAT',
				context: { mediaBox, cropBox },
			})
		}
		return clipped
	}

	// Normalizes a PDF `/Rotate` value to `0`, `90`, `180`, or `270`.
	#normalizeRotate(value: PDFObject | undefined, fallback: number): number {
		if (value === undefined) return fallback
		if (!isFiniteNumber(value) || !Number.isInteger(value) || value % 90 !== 0) {
			throw new PDFError(`Invalid PDF /Rotate value ${String(value)}.`, {
				code: 'FORMAT',
				context: { rotate: value },
			})
		}
		return ((value % 360) + 360) % 360
	}

	// Reads an indirect object at `offset` from `source`, growing the read window if truncated before `endobj`.
	async #readIndirectAtOffset(
		source: PDFSourceInterface,
		offset: number,
		limits: PDFLimits,
		signal?: AbortSignal,
	): Promise<{
		readonly parsed: PDFIndirectObjectResult
		readonly window: Uint8Array<ArrayBuffer>
	}> {
		if (!isPDFNonNegativeInteger(offset) || offset >= source.size) {
			throw new PDFError(
				`Indirect object offset ${offset} is outside ${source.size}-byte source.`,
				{
					code: 'FORMAT',
					context: { offset, size: source.size },
				},
			)
		}
		const maxWindow = Math.min(
			source.size - offset,
			Math.max(PDF_WINDOW_BYTES, limits.stream.bytes),
		)
		let winLen = Math.min(PDF_WINDOW_BYTES, maxWindow)
		for (let attempt = 0; attempt < 24; attempt += 1) {
			const window = await source.read(offset, winLen, signal)
			const parsed = this.#parseIndirectObject(window, 0, limits.depth.objects)
			if (parsed !== undefined) return { parsed, window }
			if (winLen >= maxWindow) break
			winLen = Math.min(maxWindow, winLen * 2)
		}
		throw new PDFError(
			`Indirect object at offset ${offset} is truncated or exceeds window limit.`,
			{
				code: 'FORMAT',
				context: { offset },
			},
		)
	}

	// Reads a classic `xref` table or PDF 1.5+ `/XRef` stream at `offset` in one initial read.
	async #readXRefAtOffset(
		source: PDFSourceInterface,
		offset: number,
		limits: PDFLimits,
		signal?: AbortSignal,
	): Promise<{ readonly entries: ReadonlyMap<number, PDFXRefEntry>; readonly trailer: PDFDict }> {
		const firstWindow = await source.read(
			offset,
			Math.min(PDF_XREF_WINDOW_BYTES, source.size - offset),
			signal,
		)
		if (decodeLatin1(firstWindow.subarray(0, 16)).trimStart().startsWith('xref')) {
			const initialClassic = this.#parseXRefTable(firstWindow, limits.depth.objects)
			if (initialClassic !== undefined) return initialClassic
			return this.#readClassicXRefAtOffset(source, offset, limits, signal)
		}
		return this.#readXRefStreamAtOffset(source, offset, limits, signal, firstWindow)
	}

	// Reads a classic `xref` table at `offset`, expanding the read window if the table exceeds 4 KiB.
	async #readClassicXRefAtOffset(
		source: PDFSourceInterface,
		offset: number,
		limits: PDFLimits,
		signal?: AbortSignal,
	): Promise<{ readonly entries: ReadonlyMap<number, PDFXRefEntry>; readonly trailer: PDFDict }> {
		const maxWindow = Math.min(
			source.size - offset,
			Math.max(PDF_XREF_WINDOW_BYTES, limits.stream.bytes),
		)
		let winLen = Math.min(PDF_XREF_WINDOW_BYTES * 2, maxWindow)
		for (let attempt = 0; attempt < 24; attempt += 1) {
			const window = await source.read(offset, winLen, signal)
			const parsed = this.#parseXRefTable(window, limits.depth.objects)
			if (parsed !== undefined) return parsed
			if (winLen >= maxWindow) break
			winLen = Math.min(maxWindow, winLen * 2)
		}
		throw new PDFError(`Classic xref table at offset ${offset} is truncated or malformed.`, {
			code: 'FORMAT',
			context: { offset },
		})
	}

	// Reads a single `/XRef` cross-reference stream at `offset` and parses its entries and dictionary.
	async #readXRefStreamAtOffset(
		source: PDFSourceInterface,
		offset: number,
		limits: PDFLimits,
		signal?: AbortSignal,
		prefetched?: Uint8Array<ArrayBuffer>,
	): Promise<{ readonly entries: ReadonlyMap<number, PDFXRefEntry>; readonly trailer: PDFDict }> {
		const prefetchedParsed =
			prefetched !== undefined
				? this.#parseIndirectObject(prefetched, 0, limits.depth.objects)
				: undefined
		const { parsed, window } =
			prefetchedParsed !== undefined && prefetched !== undefined
				? { parsed: prefetchedParsed, window: prefetched }
				: await this.#readIndirectAtOffset(source, offset, limits, signal)
		if (!isPDFDict(parsed.value) || parsed.stream === undefined) {
			throw new PDFError(`Expected /XRef stream object at offset ${offset}.`, {
				code: 'FORMAT',
				context: { offset },
			})
		}
		const dict = parsed.value
		if (dict.get('Encrypt') !== undefined) {
			throw new PDFError('Encrypted PDF documents are not supported.', { code: 'ENCRYPTED' })
		}
		const declaredLength = dict.get('Length')
		if (!isPDFNonNegativeInteger(declaredLength)) {
			throw new PDFError('/XRef stream missing valid integer /Length.', { code: 'FORMAT' })
		}
		if (declaredLength > limits.stream.bytes) {
			throw new PDFError(`/XRef stream length ${declaredLength} exceeds limit.`, {
				code: 'LIMIT',
				context: { bytes: declaredLength, limit: limits.stream.bytes },
			})
		}
		const streamStart = offset + parsed.stream
		if (streamStart + declaredLength > source.size) {
			throw new PDFError('/XRef stream payload runs past source end.', { code: 'FORMAT' })
		}
		const raw =
			parsed.stream + declaredLength <= window.length
				? new Uint8Array(window.subarray(parsed.stream, parsed.stream + declaredLength))
				: await source.read(streamStart, declaredLength, signal)
		const stream: PDFStream = { category: 'stream', dictionary: dict, raw }
		const decoded = this.#inflater.decode(stream)
		return { entries: this.#parseXRefStreamEntries(dict, decoded), trailer: dict }
	}

	// Reads the header, tail `startxref`, `/Prev` chain, catalog, and page count, then publishes the state.
	async #open(signal: AbortSignal | undefined): Promise<void> {
		checkPDFSignal(signal, 'Opening the PDF')
		const source = this.#source
		const limits = this.#limits
		if (source.size < 8) {
			throw new PDFError('PDF source is too small to contain a valid PDF document.', {
				code: 'FORMAT',
				context: { size: source.size },
			})
		}
		const headBytes = await source.read(0, Math.min(PDF_HEADER_SCAN_BYTES, source.size), signal)
		const version = this.#parseHeader(headBytes)
		if (version === undefined) {
			throw new PDFError('PDF source is missing a valid %PDF- header.', { code: 'FORMAT' })
		}
		const initialTailLength = Math.min(PDF_TAIL_INITIAL_BYTES, source.size)
		const initialTail = await source.read(
			source.size - initialTailLength,
			initialTailLength,
			signal,
		)
		const initialStartXRef = this.#parseStartXRef(initialTail)
		const firstXRefOffset =
			initialStartXRef !== undefined
				? initialStartXRef
				: source.size > initialTailLength
					? this.#parseStartXRef(
							await source.read(
								source.size - Math.min(PDF_TAIL_SCAN_BYTES, source.size),
								Math.min(PDF_TAIL_SCAN_BYTES, source.size),
								signal,
							),
						)
					: undefined
		if (firstXRefOffset === undefined || firstXRefOffset >= source.size) {
			throw new PDFError('PDF trailer is missing a valid startxref offset.', {
				code: 'FORMAT',
				context: { startxref: firstXRefOffset },
			})
		}
		const mergedXRef = new Map<number, PDFXRefEntry>()
		const seenOffsets = new Set<number>()
		let primaryTrailer: PDFDict | undefined = undefined
		let nextOffset: number | undefined = firstXRefOffset
		for (let hop = 0; hop <= limits.hops; hop += 1) {
			if (nextOffset === undefined) break
			if (hop === limits.hops) {
				throw new PDFError(`XRef /Prev chain exceeded limit of ${limits.hops} hops.`, {
					code: 'LIMIT',
					context: { hops: hop, limit: limits.hops },
				})
			}
			if (seenOffsets.has(nextOffset)) {
				throw new PDFError(`Cyclic xref /Prev pointer at offset ${nextOffset}.`, {
					code: 'CYCLE',
					context: { offset: nextOffset },
				})
			}
			seenOffsets.add(nextOffset)
			if (nextOffset < 0 || nextOffset >= source.size) {
				throw new PDFError(`XRef offset ${nextOffset} is out of bounds.`, {
					code: 'FORMAT',
					context: { offset: nextOffset, size: source.size },
				})
			}
			const section = await this.#readXRefAtOffset(source, nextOffset, limits, signal)
			if (section.trailer.get('Encrypt') !== undefined) {
				throw new PDFError('Encrypted PDF documents are not supported.', { code: 'ENCRYPTED' })
			}
			if (primaryTrailer === undefined) primaryTrailer = section.trailer
			for (const [id, entry] of section.entries) {
				if (!mergedXRef.has(id)) mergedXRef.set(id, entry)
			}
			const hybridStm: PDFObject | undefined = section.trailer.get('XRefStm')
			if (isPDFNonNegativeInteger(hybridStm) && !seenOffsets.has(hybridStm)) {
				seenOffsets.add(hybridStm)
				const hybrid = await this.#readXRefStreamAtOffset(source, hybridStm, limits, signal)
				if (hybrid.trailer.get('Encrypt') !== undefined) {
					throw new PDFError('Encrypted PDF documents are not supported.', { code: 'ENCRYPTED' })
				}
				for (const [id, entry] of hybrid.entries) {
					if (!mergedXRef.has(id)) mergedXRef.set(id, entry)
				}
			}
			const prev: PDFObject | undefined = section.trailer.get('Prev')
			if (prev === undefined) {
				nextOffset = undefined
			} else if (isPDFNonNegativeInteger(prev)) {
				nextOffset = prev
			} else {
				throw new PDFError('XRef trailer /Prev entry is not a valid byte offset.', {
					code: 'FORMAT',
				})
			}
		}
		if (primaryTrailer === undefined) {
			throw new PDFError('No PDF trailer dictionary was found.', { code: 'FORMAT' })
		}
		const rootRef = primaryTrailer.get('Root')
		if (!isPDFRef(rootRef)) {
			throw new PDFError('PDF trailer is missing a valid /Root catalog reference.', {
				code: 'FORMAT',
			})
		}
		this.#xref = mergedXRef
		const catalog = await this.#resolveWithPath(rootRef, new Set<number>(), signal)
		if (!isPDFDict(catalog)) {
			throw new PDFError('PDF /Root catalog is not a dictionary.', { code: 'FORMAT' })
		}
		const pages = catalog.get('Pages')
		if (!isPDFRef(pages)) {
			throw new PDFError('PDF catalog is missing a valid /Pages reference.', { code: 'FORMAT' })
		}
		const pagesRoot = await this.#resolveWithPath(pages, new Set<number>(), signal)
		if (!isPDFDict(pagesRoot)) {
			throw new PDFError('PDF /Pages root is not a dictionary.', { code: 'FORMAT' })
		}
		const rawCount = pagesRoot.get('Count')
		const count = isPDFRef(rawCount)
			? await this.#resolveWithPath(rawCount, new Set<number>(), signal)
			: rawCount
		if (!isPDFNonNegativeInteger(count)) {
			throw new PDFError('PDF /Pages root is missing a valid integer /Count.', { code: 'FORMAT' })
		}
		this.#state = { version, trailer: primaryTrailer, catalog, pages, count }
	}

	// Parses the `%PDF-M.N` file header version from the leading bytes of a PDF file.
	#parseHeader(bytes: Uint8Array): string | undefined {
		const text = decodeLatin1(bytes.subarray(0, Math.min(bytes.length, PDF_HEADER_SCAN_BYTES)))
		const match = /%PDF-(\d+\.\d+)/u.exec(text)
		return match?.[1]
	}

	// Parses the last `startxref` byte offset from a trailing PDF byte window.
	#parseStartXRef(bytes: Uint8Array): number | undefined {
		const text = decodeLatin1(bytes)
		const matches = [...text.matchAll(/startxref\s+(\d+)\s*%%EOF/gu)]
		const last = matches.at(-1)
		if (last === undefined) return undefined
		const offset = Number(last[1])
		return isPDFNonNegativeInteger(offset) ? offset : undefined
	}

	// Parses an indirect PDF object `<id> <gen> obj <value>` starting at `offset`.
	#parseIndirectObject(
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

	// Parses a classic PDF `xref` cross-reference table and its following `trailer` dictionary.
	#parseXRefTable(
		bytes: Uint8Array,
		maxDepth = PDF_DEFAULT_LIMITS.depth.objects,
	):
		| { readonly entries: ReadonlyMap<number, PDFXRefEntry>; readonly trailer: PDFDict }
		| undefined {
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

	// Parses decoded PDF 1.5+ `/XRef` cross-reference stream entries using `/W`, `/Size`, and `/Index`.
	#parseXRefStreamEntries(dict: PDFDict, decoded: Uint8Array): ReadonlyMap<number, PDFXRefEntry> {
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

	// Parses `/ObjStm` header object-number/offset pairs and slices each embedded object payload.
	#parseObjectStreamSlices(
		bytes: Uint8Array,
		count: number,
		first: number,
	): ReadonlyMap<number, Uint8Array<ArrayBuffer>> {
		if (
			!isPDFNonNegativeInteger(count) ||
			!isPDFNonNegativeInteger(first) ||
			first > bytes.length
		) {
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
}
