import type {
	PDFDict,
	PDFDocumentInterface,
	PDFLimits,
	PDFObject,
	PDFPageInherited,
	PDFPageInterface,
	PDFReadMetrics,
	PDFRef,
	PDFStream,
	PDFTrailerState,
	PDFXRefEntry,
} from '../types.js'
import type { PDFMeteredSource } from '../sources/PDFMeteredSource.js'
import { PDF_OBJSTM_CACHE_LIMIT } from '../constants.js'
import { PDFError } from '../errors.js'
import {
	checkPDFSignal,
	decodePDFStream,
	intersectPDFBox,
	normalizePDFRotate,
	readIndirectAtOffset,
	validatePDFBox,
} from '../helpers.js'
import { parseObjStmSlices, parsePDFBox, parsePDFValue } from '../parsers.js'
import { isPDFNonNegativeInteger, isPDFDict, isPDFName, isPDFRef } from '../validators.js'
import { PDFPage } from './PDFPage.js'

/**
 * Provides random-access indirect object resolution, bounded stream decoding, and lazy `/Pages`
 * traversal over an opened PDF document.
 *
 * @example
 * ```ts
 * const document = await openPDF(bytes)
 * document.count // 1
 * const page = await document.page(0)
 * ```
 */
export class PDFDocument implements PDFDocumentInterface {
	readonly #source: PDFMeteredSource
	readonly #version: string
	readonly #trailer: PDFDict
	readonly #catalog: PDFDict
	readonly #pagesRef: PDFRef
	readonly #count: number
	readonly #xref: ReadonlyMap<number, PDFXRefEntry>
	readonly #limits: PDFLimits
	readonly #objectCache = new Map<number, PDFObject>()
	readonly #objStmCache = new Map<number, ReadonlyMap<number, Uint8Array<ArrayBuffer>>>()
	readonly #pageCache = new Map<number, PDFPage>()

	/**
	 * Creates a PDF document handle over already-validated trailer, catalog, and cross-reference state.
	 *
	 * @param source - Metered random-access byte source
	 * @param state - Parsed PDF version, primary trailer, and merged cross-reference table
	 * @param catalog - Resolved `/Root` catalog dictionary
	 * @param pagesRef - Indirect reference to the `/Pages` root node
	 * @param count - Declared total page count from `/Pages`
	 * @param limits - Validated safety limits enforced across reads and decoding
	 */
	constructor(
		source: PDFMeteredSource,
		state: PDFTrailerState,
		catalog: PDFDict,
		pagesRef: PDFRef,
		count: number,
		limits: PDFLimits,
	) {
		this.#source = source
		this.#version = state.version
		this.#trailer = state.trailer
		this.#catalog = catalog
		this.#pagesRef = pagesRef
		this.#count = count
		this.#xref = state.xref
		this.#limits = limits
	}

	/** Holds the PDF header version string. */
	get version(): string {
		return this.#version
	}

	/** Holds the declared page count from the `/Pages` root. */
	get count(): number {
		return this.#count
	}

	/** Holds the primary trailer dictionary. */
	get trailer(): PDFDict {
		return this.#trailer
	}

	/** Holds the resolved `/Root` catalog dictionary. */
	get catalog(): PDFDict {
		return this.#catalog
	}

	/** Holds cumulative byte-read metrics recorded for this document. */
	get reads(): PDFReadMetrics {
		return this.#source.metrics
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
		if (!isPDFNonNegativeInteger(index) || index >= this.#count) {
			throw new PDFError(`Page index ${String(index)} is out of bounds for ${this.#count} pages.`, {
				code: 'FORMAT',
				context: { index, count: this.#count },
			})
		}
		const cached = this.#pageCache.get(index)
		if (cached !== undefined) return cached
		const resolved = await this.#findPage(
			this.#pagesRef,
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
	 * Resolves an indirect reference from the source or `/ObjStm`, caching results in an LRU cache.
	 *
	 * @param ref - Indirect reference to resolve
	 * @param signal - Optional abort signal cancelling reads
	 * @returns Resolved object value, or `null` when free or absent
	 */
	async resolve(ref: PDFRef, signal?: AbortSignal): Promise<PDFObject> {
		checkPDFSignal(signal, 'Resolving an indirect PDF object')
		return this.#resolveWithPath(ref, new Set<number>(), signal)
	}

	/**
	 * Decodes a {@link PDFStream} through its `/Filter` chain and `/DecodeParms` predictors under limits.
	 *
	 * @param stream - Parsed PDF stream object
	 * @returns Decoded byte array
	 */
	decode(stream: PDFStream): Uint8Array<ArrayBuffer> {
		return decodePDFStream(stream, this.#limits)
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
		const entry = this.#xref.get(ref.id)
		if (entry === undefined || entry.category === 'free') return null
		const nextActive = new Set(active)
		nextActive.add(ref.id)
		if (entry.category === 'compressed') {
			return this.#resolveCompressed(ref.id, entry.streamId, nextActive, signal)
		}
		const { parsed, window } = await readIndirectAtOffset(
			this.#source,
			entry.offset,
			this.#limits,
			signal,
		)
		if (isPDFDict(parsed.value) && parsed.streamOffset !== undefined) {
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
			if (resolvedLength > this.#limits.maxStreamBytes) {
				throw new PDFError(
					`Stream object ${ref.id} length ${resolvedLength} exceeds limit of ${this.#limits.maxStreamBytes} bytes.`,
					{ code: 'LIMIT', context: { id: ref.id, bytes: resolvedLength } },
				)
			}
			const streamStart = entry.offset + parsed.streamOffset
			if (streamStart + resolvedLength > this.#source.size) {
				throw new PDFError(`Stream object ${ref.id} runs past source end.`, {
					code: 'FORMAT',
					context: { id: ref.id, streamStart, length: resolvedLength, size: this.#source.size },
				})
			}
			const raw =
				parsed.streamOffset + resolvedLength <= window.length
					? new Uint8Array(
							window.subarray(parsed.streamOffset, parsed.streamOffset + resolvedLength),
						)
					: await this.#source.read(streamStart, resolvedLength, signal)
			const streamObj: PDFStream = { category: 'stream', dict: parsed.value, raw }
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
		const cachedStm = this.#readCachedObjStm(streamId)
		const slices =
			cachedStm !== undefined ? cachedStm : await this.#loadObjStm(streamId, active, signal)
		const slice = slices.get(targetId)
		if (slice === undefined) return null
		const parsed = parsePDFValue(slice, 0, this.#limits.maxObjectDepth, 0)
		if (parsed === undefined) {
			throw new PDFError(`Compressed object ${targetId} in /ObjStm ${streamId} is truncated.`, {
				code: 'FORMAT',
				context: { id: targetId, streamId },
			})
		}
		this.#writeCachedObject(targetId, parsed[0])
		return parsed[0]
	}

	async #loadObjStm(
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
		const stmType = stmObj.dict.get('Type')
		if (stmType !== undefined && (!isPDFName(stmType) || stmType.value !== 'ObjStm')) {
			throw new PDFError(`Object stream ${streamId} carries unexpected /Type.`, {
				code: 'FORMAT',
				context: { streamId },
			})
		}
		const rawN = stmObj.dict.get('N')
		const rawFirst = stmObj.dict.get('First')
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
		const decoded = decodePDFStream(stmObj, this.#limits)
		const slices = parseObjStmSlices(decoded, nVal, firstVal)
		this.#writeCachedObjStm(streamId, slices)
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
		if (depth > this.#limits.maxPagesDepth) {
			throw new PDFError(`PDF /Pages tree depth exceeded limit of ${this.#limits.maxPagesDepth}.`, {
				code: 'LIMIT',
				context: { depth, maxPagesDepth: this.#limits.maxPagesDepth },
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
			const mediaBox = validatePDFBox(
				nextInherited.mediaBox ?? [0, 0, 612, 792],
				this.#limits.maxBoxExtent,
			)
			const cropBox =
				nextInherited.cropBox !== undefined
					? intersectPDFBox(
							mediaBox,
							validatePDFBox(nextInherited.cropBox, this.#limits.maxBoxExtent),
						)
					: mediaBox
			const rotate = nextInherited.rotate ?? 0
			return new PDFPage(
				{
					index: pageIndex,
					reference: nodeRef,
					mediaBox,
					cropBox,
					rotate,
					dictionary: node,
					...(nextInherited.resources !== undefined
						? { inheritedResources: nextInherited.resources }
						: {}),
				},
				this,
				this.#limits,
			)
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
		for (let hop = 0; hop <= this.#limits.maxPagesDepth; hop += 1) {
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
		throw new PDFError(`PDF /Parent chain exceeded depth limit of ${this.#limits.maxPagesDepth}.`, {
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
		while (this.#objectCache.size >= this.#limits.maxCacheEntries) {
			const oldest = this.#objectCache.keys().next().value
			if (oldest === undefined) break
			this.#objectCache.delete(oldest)
		}
		this.#objectCache.set(id, value)
	}

	#readCachedObjStm(id: number): ReadonlyMap<number, Uint8Array<ArrayBuffer>> | undefined {
		const value = this.#objStmCache.get(id)
		if (value === undefined) return undefined
		this.#objStmCache.delete(id)
		this.#objStmCache.set(id, value)
		return value
	}

	#writeCachedObjStm(id: number, value: ReadonlyMap<number, Uint8Array<ArrayBuffer>>): void {
		if (this.#objStmCache.has(id)) this.#objStmCache.delete(id)
		while (this.#objStmCache.size >= PDF_OBJSTM_CACHE_LIMIT) {
			const oldest = this.#objStmCache.keys().next().value
			if (oldest === undefined) break
			this.#objStmCache.delete(oldest)
		}
		this.#objStmCache.set(id, value)
	}
}
