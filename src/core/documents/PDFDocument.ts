import type {
	PDFDictionary,
	PDFDocumentInterface,
	PDFDocumentOptions,
	PDFDocumentState,
	PDFIndirectObjectResult,
	PDFLimitPolicy,
	PDFObject,
	PDFPageInherited,
	PDFPageInterface,
	PDFReadProfile,
	PDFReference,
	PDFSourceInterface,
	PDFStream,
	PDFXRefEntry,
	PDFXRefSection,
} from '../types.js'
import { decodeLatin1 } from '@orkestrel/codec'
import { isNonNegativeInteger, isSafeInteger, pickDefined } from '@orkestrel/contract'
import {
	PDF_ENCRYPTED_MESSAGE,
	PDF_HEADER_SCAN_BYTES,
	PDF_OBJECT_STREAM_CACHE_LIMIT,
	PDF_TAIL_INITIAL_BYTES,
	PDF_TAIL_SCAN_BYTES,
	PDF_OBJECT_WINDOW_BYTES,
	PDF_XREF_WINDOW_BYTES,
} from '../constants.js'
import { PDFError } from '../errors.js'
import { PDFStreamDecoder } from '../filters/PDFStreamDecoder.js'
import {
	checkPDFBox,
	checkPDFSignal,
	intersectPDFBox,
	normalizePDFRotate,
	readPDFIndirectObject,
	readPDFObjectStreamSlices,
	readPDFValue,
	readPDFXRefStreamEntries,
	readPDFXRefTable,
	resolvePDFLimits,
} from '../helpers.js'
import { parsePDFBox, parsePDFHeader, parsePDFStartXRef } from '../parsers.js'
import { PDFMeteredSource } from '../sources/PDFMeteredSource.js'
import { isPDFDictionary, isPDFName, isPDFReference } from '../validators.js'
import { PDFPage } from './PDFPage.js'

/**
 * Provides random-access indirect object resolution, bounded stream decoding, and lazy `/Pages`
 * traversal over a PDF byte source.
 *
 * @remarks
 * Construction reads nothing. {@link PDFDocument.open} reads the header, the tail `startxref`, the
 * `/Prev` cross-reference chain, the catalog, and the page count; every other member refuses with
 * `STATE` until it settles. {@link createPDFDocument} returns an opened document. The first call to
 * `open` keeps its promise, so a rejected `open` stays rejected on that instance: construct a fresh
 * `PDFDocument` to retry.
 *
 * @example
 * ```ts
 * const document = new PDFDocument(createPDFInMemorySource(bytes))
 * await document.open()
 * document.count // 1
 * ```
 */
export class PDFDocument implements PDFDocumentInterface {
	readonly #source: PDFMeteredSource
	readonly #limits: PDFLimitPolicy
	readonly #decoder: PDFStreamDecoder
	readonly #signal: AbortSignal | undefined
	readonly #objectCache = new Map<number, PDFObject>()
	readonly #objectStreamCache = new Map<
		number,
		{ readonly slices: ReadonlyMap<number, Uint8Array<ArrayBuffer>>; readonly bytes: number }
	>()
	readonly #verifiedParents = new Set<number>()
	readonly #pageCache = new Map<number, PDFPage>()
	#objectStreamBytes = 0
	#opening: Promise<void> | undefined = undefined
	#xref: ReadonlyMap<number, PDFXRefEntry> | undefined = undefined
	#state: PDFDocumentState | undefined = undefined

	/**
	 * Creates an unopened document over a random-access byte source.
	 *
	 * @param source - Random-access byte source holding the PDF
	 * @param options - Optional safety cap overrides, raw inflater, and the signal that cancels {@link PDFDocument.open}
	 * @throws {@link PDFError} With `LIMIT` when the cap overrides are malformed, or `FORMAT` when `inflate` is not a function
	 */
	constructor(source: PDFSourceInterface, options?: PDFDocumentOptions) {
		this.#source = new PDFMeteredSource(source)
		this.#limits = resolvePDFLimits(options?.limits)
		this.#decoder = new PDFStreamDecoder({
			limits: this.#limits.stream,
			...pickDefined({ inflate: options?.inflate }),
		})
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
	get trailer(): PDFDictionary {
		return this.#current().trailer
	}

	/** Holds the resolved `/Root` catalog dictionary. */
	get catalog(): PDFDictionary {
		return this.#current().catalog
	}

	/** Holds the cumulative byte-read profile recorded for this document. */
	get reads(): PDFReadProfile {
		return this.#source.profile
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
		if (!isNonNegativeInteger(index) || !isSafeInteger(index) || index >= state.count) {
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
	 * @param reference - Indirect reference to resolve
	 * @param signal - Optional abort signal cancelling reads
	 * @returns Resolved object value, or `null` when free or absent
	 */
	async resolve(reference: PDFReference, signal?: AbortSignal): Promise<PDFObject> {
		checkPDFSignal(signal, 'Resolving an indirect PDF object')
		this.#current()
		return this.#resolveWithPath(reference, new Set<number>(), signal)
	}

	/**
	 * Decodes a {@link PDFStream} through its `/Filter` chain and `/DecodeParms` predictors under the stream caps.
	 *
	 * @param stream - Parsed PDF stream object
	 * @returns Decoded byte array
	 * @throws {@link PDFError} With `STATE` before {@link PDFDocument.open} settles, and with `FORMAT`, `LIMIT`, or `UNSUPPORTED` on a bad stream
	 */
	decode(stream: PDFStream): Uint8Array<ArrayBuffer> {
		this.#current()
		return this.#decoder.decode(stream)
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
		ref: PDFReference,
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
		if (isPDFDictionary(parsed.value) && parsed.stream !== undefined) {
			const rawLength = parsed.value.get('Length')
			const resolvedLength = isPDFReference(rawLength)
				? await this.#resolveWithPath(rawLength, nextActive, signal)
				: rawLength
			if (!isNonNegativeInteger(resolvedLength) || !isSafeInteger(resolvedLength)) {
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
		const parsed = readPDFValue(slice, 0, this.#limits.depth.objects, 0)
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
			{ category: 'reference', id: streamId, generation: 0 },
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
		const nVal = isPDFReference(rawN) ? await this.#resolveWithPath(rawN, active, signal) : rawN
		const firstVal = isPDFReference(rawFirst)
			? await this.#resolveWithPath(rawFirst, active, signal)
			: rawFirst
		if (
			!isNonNegativeInteger(nVal) ||
			!isSafeInteger(nVal) ||
			!isNonNegativeInteger(firstVal) ||
			!isSafeInteger(firstVal)
		) {
			throw new PDFError(`/ObjStm ${streamId} missing valid /N or /First.`, {
				code: 'FORMAT',
				context: { streamId },
			})
		}
		const decoded = this.#decoder.decode(stmObj)
		const slices = readPDFObjectStreamSlices(decoded, nVal, firstVal)
		this.#writeCachedObjectStream(streamId, slices, decoded.byteLength)
		return slices
	}

	async #findPage(
		nodeRef: PDFReference,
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
		if (!isPDFDictionary(node)) {
			throw new PDFError(`PDF /Pages or /Page node ${nodeRef.id} is not a dictionary.`, {
				code: 'FORMAT',
				context: { id: nodeRef.id },
			})
		}
		await this.#verifyParentChain(nodeRef.id, node.get('Parent'), signal)
		const nextInherited = await this.#mergeInherited(node, inherited, signal)
		const rawKids = node.get('Kids')
		const kids = isPDFReference(rawKids) ? await this.resolve(rawKids, signal) : rawKids
		if (kids === undefined) {
			if (targetOffset !== 0) {
				throw new PDFError(`Page index ${pageIndex} could not be located in /Pages tree.`, {
					code: 'FORMAT',
					context: { index: pageIndex },
				})
			}
			const mediaBox = checkPDFBox(nextInherited.mediaBox ?? [0, 0, 612, 792], this.#limits.extent)
			const cropBox =
				nextInherited.cropBox !== undefined
					? intersectPDFBox(mediaBox, checkPDFBox(nextInherited.cropBox, this.#limits.extent))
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
		return this.#findKid(
			nodeRef,
			kids,
			0,
			targetOffset,
			pageIndex,
			nextInherited,
			nextAncestors,
			depth,
			signal,
		)
	}

	// Walks `/Kids` from `index`, skipping the pages each earlier sibling counts, until `remaining` falls inside one.
	async #findKid(
		nodeRef: PDFReference,
		kids: readonly PDFObject[],
		index: number,
		remaining: number,
		pageIndex: number,
		inherited: PDFPageInherited,
		ancestors: ReadonlySet<number>,
		depth: number,
		signal: AbortSignal | undefined,
	): Promise<PDFPage> {
		if (index >= kids.length) {
			throw new PDFError(`Page index ${pageIndex} exceeded /Pages /Count.`, {
				code: 'FORMAT',
				context: { index: pageIndex },
			})
		}
		const kid = kids[index]
		if (!isPDFReference(kid)) {
			throw new PDFError(`PDF /Pages node ${nodeRef.id} /Kids entry is not a reference.`, {
				code: 'FORMAT',
				context: { id: nodeRef.id },
			})
		}
		if (ancestors.has(kid.id)) {
			throw new PDFError(`Cyclic /Pages /Kids reference to object ${kid.id}.`, {
				code: 'CYCLE',
				context: { id: kid.id },
			})
		}
		const kidDict = await this.resolve(kid, signal)
		if (!isPDFDictionary(kidDict)) {
			throw new PDFError(`PDF /Pages child ${kid.id} is not a dictionary.`, {
				code: 'FORMAT',
				context: { id: kid.id },
			})
		}
		const kidType = kidDict.get('Type')
		const isIntermediate =
			kidDict.get('Kids') !== undefined || (isPDFName(kidType) && kidType.value === 'Pages')
		if (!isIntermediate) {
			return remaining === 0
				? this.#findPage(kid, pageIndex, 0, inherited, ancestors, depth + 1, signal)
				: this.#findKid(
						nodeRef,
						kids,
						index + 1,
						remaining - 1,
						pageIndex,
						inherited,
						ancestors,
						depth,
						signal,
					)
		}
		const rawSubCount = kidDict.get('Count')
		const subCount = isPDFReference(rawSubCount)
			? await this.resolve(rawSubCount, signal)
			: rawSubCount
		if (!isNonNegativeInteger(subCount) || !isSafeInteger(subCount)) {
			throw new PDFError(`PDF /Pages node ${kid.id} is missing valid integer /Count.`, {
				code: 'FORMAT',
				context: { id: kid.id },
			})
		}
		return remaining < subCount
			? this.#findPage(kid, pageIndex, remaining, inherited, ancestors, depth + 1, signal)
			: this.#findKid(
					nodeRef,
					kids,
					index + 1,
					remaining - subCount,
					pageIndex,
					inherited,
					ancestors,
					depth,
					signal,
				)
	}

	// Walks the `/Parent` chain from `parent` upward in O(depth), caching verified ancestors and refusing cycles or depth overflows.
	async #verifyParentChain(
		nodeId: number,
		initialParent: PDFObject | undefined,
		signal: AbortSignal | undefined,
	): Promise<void> {
		if (this.#verifiedParents.has(nodeId)) return
		const seen = new Set<number>([nodeId])
		const chain: number[] = [nodeId]
		let current: PDFObject | undefined = initialParent
		for (let hop = 0; current !== undefined && current !== null; hop += 1) {
			if (hop > this.#limits.depth.pages) {
				throw new PDFError(
					`PDF /Parent chain exceeded depth limit of ${this.#limits.depth.pages}.`,
					{
						code: 'LIMIT',
						context: { id: nodeId },
					},
				)
			}
			if (!isPDFReference(current)) {
				throw new PDFError(`PDF /Pages node ${nodeId} carries non-reference /Parent.`, {
					code: 'FORMAT',
					context: { id: nodeId },
				})
			}
			if (seen.has(current.id)) {
				throw new PDFError(`Cyclic /Parent pointer at object ${current.id}.`, {
					code: 'CYCLE',
					context: { id: current.id },
				})
			}
			if (this.#verifiedParents.has(current.id)) break
			seen.add(current.id)
			chain.push(current.id)
			const parentDict = await this.resolve(current, signal)
			if (!isPDFDictionary(parentDict)) {
				throw new PDFError(`PDF /Parent object ${current.id} is not a dictionary.`, {
					code: 'FORMAT',
					context: { id: current.id },
				})
			}
			current = parentDict.get('Parent')
		}
		for (const id of chain) this.#verifiedParents.add(id)
	}

	async #mergeInherited(
		node: PDFDictionary,
		inherited: PDFPageInherited,
		signal: AbortSignal | undefined,
	): Promise<PDFPageInherited> {
		const rawMedia = node.get('MediaBox')
		const resolvedMedia = isPDFReference(rawMedia) ? await this.resolve(rawMedia, signal) : rawMedia
		const mediaBox = resolvedMedia !== undefined ? parsePDFBox(resolvedMedia) : inherited.mediaBox
		if (resolvedMedia !== undefined && mediaBox === undefined) {
			throw new PDFError('Invalid PDF /MediaBox array.', { code: 'FORMAT' })
		}
		const rawCrop = node.get('CropBox')
		const resolvedCrop = isPDFReference(rawCrop) ? await this.resolve(rawCrop, signal) : rawCrop
		const cropBox = resolvedCrop !== undefined ? parsePDFBox(resolvedCrop) : inherited.cropBox
		if (resolvedCrop !== undefined && cropBox === undefined) {
			throw new PDFError('Invalid PDF /CropBox array.', { code: 'FORMAT' })
		}
		const rawRotate = node.get('Rotate')
		const resolvedRotate = isPDFReference(rawRotate)
			? await this.resolve(rawRotate, signal)
			: rawRotate
		const rotate = normalizePDFRotate(resolvedRotate, inherited.rotate ?? 0)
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
		const entry = this.#objectStreamCache.get(id)
		if (entry === undefined) return undefined
		this.#objectStreamCache.delete(id)
		this.#objectStreamCache.set(id, entry)
		return entry.slices
	}

	#writeCachedObjectStream(
		id: number,
		slices: ReadonlyMap<number, Uint8Array<ArrayBuffer>>,
		bytes: number,
	): void {
		const existing = this.#objectStreamCache.get(id)
		if (existing !== undefined) {
			this.#objectStreamCache.delete(id)
			this.#objectStreamBytes -= existing.bytes
		}
		if (bytes > this.#limits.stream.bytes) return
		while (
			this.#objectStreamCache.size >= PDF_OBJECT_STREAM_CACHE_LIMIT ||
			(this.#objectStreamCache.size > 0 &&
				this.#objectStreamBytes + bytes > this.#limits.stream.bytes)
		) {
			const oldestKey = this.#objectStreamCache.keys().next().value
			if (oldestKey === undefined) break
			const oldest = this.#objectStreamCache.get(oldestKey)
			this.#objectStreamCache.delete(oldestKey)
			if (oldest !== undefined) this.#objectStreamBytes -= oldest.bytes
		}
		this.#objectStreamCache.set(id, { slices, bytes })
		this.#objectStreamBytes += bytes
	}

	// Reads an indirect object at `offset` from `source`, growing the read window if truncated before `endobj`.
	async #readIndirectAtOffset(
		source: PDFSourceInterface,
		offset: number,
		limits: PDFLimitPolicy,
		signal?: AbortSignal,
	): Promise<{
		readonly parsed: PDFIndirectObjectResult
		readonly window: Uint8Array<ArrayBuffer>
	}> {
		if (!isNonNegativeInteger(offset) || !isSafeInteger(offset) || offset >= source.size) {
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
			Math.max(PDF_OBJECT_WINDOW_BYTES, limits.stream.bytes),
		)
		return this.#readIndirectWindow(
			source,
			offset,
			Math.min(PDF_OBJECT_WINDOW_BYTES, maxWindow),
			maxWindow,
			limits,
			signal,
		)
	}

	// Reads `length` bytes at `offset` and parses an indirect object, doubling the window until `maxWindow`.
	async #readIndirectWindow(
		source: PDFSourceInterface,
		offset: number,
		length: number,
		maxWindow: number,
		limits: PDFLimitPolicy,
		signal: AbortSignal | undefined,
	): Promise<{
		readonly parsed: PDFIndirectObjectResult
		readonly window: Uint8Array<ArrayBuffer>
	}> {
		const window = await source.read(offset, length, signal)
		const parsed = readPDFIndirectObject(window, 0, limits.depth.objects)
		if (parsed !== undefined) return { parsed, window }
		if (length >= maxWindow) {
			throw new PDFError(
				`Indirect object at offset ${offset} is truncated or exceeds window limit.`,
				{
					code: 'FORMAT',
					context: { offset },
				},
			)
		}
		return this.#readIndirectWindow(
			source,
			offset,
			Math.min(maxWindow, length * 2),
			maxWindow,
			limits,
			signal,
		)
	}

	// Reads a classic `xref` table or PDF 1.5+ `/XRef` stream at `offset` in one initial read.
	async #readXRefAtOffset(
		source: PDFSourceInterface,
		offset: number,
		limits: PDFLimitPolicy,
		signal?: AbortSignal,
	): Promise<PDFXRefSection> {
		const firstWindow = await source.read(
			offset,
			Math.min(PDF_XREF_WINDOW_BYTES, source.size - offset),
			signal,
		)
		if (decodeLatin1(firstWindow.subarray(0, 16)).trimStart().startsWith('xref')) {
			const initialClassic = readPDFXRefTable(firstWindow, limits.depth.objects)
			if (initialClassic !== undefined) return initialClassic
			const maxWindow = Math.min(
				source.size - offset,
				Math.max(PDF_XREF_WINDOW_BYTES, limits.stream.bytes),
			)
			return this.#readClassicXRefWindow(
				source,
				offset,
				Math.min(PDF_XREF_WINDOW_BYTES * 2, maxWindow),
				maxWindow,
				limits,
				signal,
			)
		}
		return this.#readXRefStreamAtOffset(source, offset, limits, signal, firstWindow)
	}

	// Reads a classic `xref` table at `offset`, doubling the read window until `maxWindow` when the table is cut off.
	async #readClassicXRefWindow(
		source: PDFSourceInterface,
		offset: number,
		length: number,
		maxWindow: number,
		limits: PDFLimitPolicy,
		signal: AbortSignal | undefined,
	): Promise<PDFXRefSection> {
		const window = await source.read(offset, length, signal)
		const parsed = readPDFXRefTable(window, limits.depth.objects)
		if (parsed !== undefined) return parsed
		if (length >= maxWindow) {
			throw new PDFError(`Classic xref table at offset ${offset} is truncated or malformed.`, {
				code: 'FORMAT',
				context: { offset },
			})
		}
		return this.#readClassicXRefWindow(
			source,
			offset,
			Math.min(maxWindow, length * 2),
			maxWindow,
			limits,
			signal,
		)
	}

	// Reads a single `/XRef` cross-reference stream at `offset` and parses its entries and dictionary.
	async #readXRefStreamAtOffset(
		source: PDFSourceInterface,
		offset: number,
		limits: PDFLimitPolicy,
		signal?: AbortSignal,
		prefetched?: Uint8Array<ArrayBuffer>,
	): Promise<PDFXRefSection> {
		const prefetchedParsed =
			prefetched !== undefined
				? readPDFIndirectObject(prefetched, 0, limits.depth.objects)
				: undefined
		const { parsed, window } =
			prefetchedParsed !== undefined && prefetched !== undefined
				? { parsed: prefetchedParsed, window: prefetched }
				: await this.#readIndirectAtOffset(source, offset, limits, signal)
		if (!isPDFDictionary(parsed.value) || parsed.stream === undefined) {
			throw new PDFError(`Expected /XRef stream object at offset ${offset}.`, {
				code: 'FORMAT',
				context: { offset },
			})
		}
		const dict = parsed.value
		if (dict.get('Encrypt') !== undefined) {
			throw new PDFError(PDF_ENCRYPTED_MESSAGE, { code: 'ENCRYPTED' })
		}
		const declaredLength = dict.get('Length')
		if (!isNonNegativeInteger(declaredLength) || !isSafeInteger(declaredLength)) {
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
		const decoded = this.#decoder.decode(stream)
		return { entries: readPDFXRefStreamEntries(dict, decoded), trailer: dict }
	}

	// Reads the `/Prev` chain of cross-reference sections from `offset`, newest first, each hybrid `/XRefStm` after its table.
	async #readXRefChain(
		source: PDFSourceInterface,
		offset: number,
		hop: number,
		seen: ReadonlySet<number>,
		limits: PDFLimitPolicy,
		signal: AbortSignal | undefined,
	): Promise<readonly PDFXRefSection[]> {
		if (hop >= limits.hops) {
			throw new PDFError(`XRef /Prev chain exceeded limit of ${limits.hops} hops.`, {
				code: 'LIMIT',
				context: { hops: hop, limit: limits.hops },
			})
		}
		if (seen.has(offset)) {
			throw new PDFError(`Cyclic xref /Prev pointer at offset ${offset}.`, {
				code: 'CYCLE',
				context: { offset },
			})
		}
		if (offset < 0 || offset >= source.size) {
			throw new PDFError(`XRef offset ${offset} is out of bounds.`, {
				code: 'FORMAT',
				context: { offset, size: source.size },
			})
		}
		const visited = new Set(seen)
		visited.add(offset)
		const section = await this.#readXRefAtOffset(source, offset, limits, signal)
		if (section.trailer.get('Encrypt') !== undefined) {
			throw new PDFError(PDF_ENCRYPTED_MESSAGE, { code: 'ENCRYPTED' })
		}
		const hybridStm: PDFObject | undefined = section.trailer.get('XRefStm')
		const hybridOffset =
			isNonNegativeInteger(hybridStm) && isSafeInteger(hybridStm) && !visited.has(hybridStm)
				? hybridStm
				: undefined
		const hybrid =
			hybridOffset === undefined
				? undefined
				: await this.#readXRefStreamAtOffset(source, hybridOffset, limits, signal)
		if (hybrid?.trailer.get('Encrypt') !== undefined) {
			throw new PDFError(PDF_ENCRYPTED_MESSAGE, { code: 'ENCRYPTED' })
		}
		const prev: PDFObject | undefined = section.trailer.get('Prev')
		if (prev !== undefined && (!isNonNegativeInteger(prev) || !isSafeInteger(prev))) {
			throw new PDFError('XRef trailer /Prev entry is not a valid byte offset.', {
				code: 'FORMAT',
			})
		}
		const head = hybrid === undefined ? [section] : [section, hybrid]
		if (prev === undefined) return head
		const next = new Set(visited)
		if (hybridOffset !== undefined) next.add(hybridOffset)
		return [...head, ...(await this.#readXRefChain(source, prev, hop + 1, next, limits, signal))]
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
		const version = parsePDFHeader(headBytes)
		if (version === undefined) {
			throw new PDFError('PDF source is missing a valid %PDF- header.', { code: 'FORMAT' })
		}
		const initialTailLength = Math.min(PDF_TAIL_INITIAL_BYTES, source.size)
		const initialTail = await source.read(
			source.size - initialTailLength,
			initialTailLength,
			signal,
		)
		const initialStartXRef = parsePDFStartXRef(initialTail)
		const firstXRefOffset =
			initialStartXRef !== undefined
				? initialStartXRef
				: source.size > initialTailLength
					? parsePDFStartXRef(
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
		const sections = await this.#readXRefChain(
			source,
			firstXRefOffset,
			0,
			new Set<number>(),
			limits,
			signal,
		)
		const primaryTrailer = sections[0]?.trailer
		if (primaryTrailer === undefined) {
			throw new PDFError('No PDF trailer dictionary was found.', { code: 'FORMAT' })
		}
		// The chain lists the newest section first and `Map` keeps the last write, so feed it oldest first.
		const mergedXRef = new Map(
			sections.toReversed().flatMap((section) => Array.from(section.entries)),
		)
		if (mergedXRef.size > 1_000_000) {
			throw new PDFError('Merged XRef table entry count exceeds limit of 1000000.', {
				code: 'LIMIT',
				context: { entries: mergedXRef.size, limit: 1_000_000 },
			})
		}
		const rootRef = primaryTrailer.get('Root')
		if (!isPDFReference(rootRef)) {
			throw new PDFError('PDF trailer is missing a valid /Root catalog reference.', {
				code: 'FORMAT',
			})
		}
		this.#xref = mergedXRef
		const catalog = await this.#resolveWithPath(rootRef, new Set<number>(), signal)
		if (!isPDFDictionary(catalog)) {
			throw new PDFError('PDF /Root catalog is not a dictionary.', { code: 'FORMAT' })
		}
		const pages = catalog.get('Pages')
		if (!isPDFReference(pages)) {
			throw new PDFError('PDF catalog is missing a valid /Pages reference.', { code: 'FORMAT' })
		}
		const pagesRoot = await this.#resolveWithPath(pages, new Set<number>(), signal)
		if (!isPDFDictionary(pagesRoot)) {
			throw new PDFError('PDF /Pages root is not a dictionary.', { code: 'FORMAT' })
		}
		const rawCount = pagesRoot.get('Count')
		const count = isPDFReference(rawCount)
			? await this.#resolveWithPath(rawCount, new Set<number>(), signal)
			: rawCount
		if (!isNonNegativeInteger(count) || !isSafeInteger(count)) {
			throw new PDFError('PDF /Pages root is missing a valid integer /Count.', { code: 'FORMAT' })
		}
		this.#state = { version, trailer: primaryTrailer, catalog, pages, count }
	}
}
